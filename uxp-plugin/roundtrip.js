// Named native operations only: this queue cannot execute ExtendScript or arbitrary JavaScript.
const COMMAND = /^uxp-command-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;

async function dispatch(request, ppro, host, transcripts) {
    if (['get_transcript_status', 'transcribe_clip', 'export_transcript'].includes(request.method)) {
        return transcripts.run(request.method, request.params, request.expiresAt);
    }
    if (request.method !== 'get_active_sequence') {
        throw Object.assign(new Error('Unsupported native UXP operation.'), { code: 'UNSUPPORTED_OPERATION' });
    }
    if (request.params !== undefined) throw Object.assign(new Error('Active sequence requests take no parameters.'), { code: 'INVALID_REQUEST' });
    if (!ppro.Project || typeof ppro.Project.getActiveProject !== 'function') {
        throw Object.assign(new Error('Native Project API unavailable in this Premiere build.'), { code: 'API_UNAVAILABLE' });
    }
    const project = await ppro.Project.getActiveProject();
    if (!project) throw Object.assign(new Error('Open a project first.'), { code: 'NO_PROJECT' });
    const sequence = await project.getActiveSequence();
    return { hostVersion: String(host.version || 'unknown'), projectName: project.name, sequenceName: sequence ? sequence.name : null };
}

function createRoundtripBridge({ ppro, host, onStatus, schedule = setTimeout, cancel = clearTimeout, now = Date.now }) {
    const transcripts = require('./transcript.js').createTranscriptController({ ppro, host });
    let folder = null;
    let generation = 0;
    let timer = null;
    let inFlight = null;

    async function processFile(file, id, token) {
        let request;
        try {
            const raw = await file.read();
            if (raw.length > 32768) throw new Error('Request exceeds 32 KiB.');
            request = JSON.parse(raw);
        } catch (error) {
            // Consume malformed requests once; use the filename ID, never payload paths.
            await file.delete();
            if (generation === token) await reply(id, { ok: false, error: { code: 'INVALID_REQUEST', message: 'Malformed UXP request.' } });
            return;
        }
        await file.delete();
        if (generation !== token) return;
        const valid = request && request.protocol === 1 && request.id === id &&
            typeof request.method === 'string' && Number.isFinite(request.expiresAt) &&
            Object.keys(request).every(key => ['protocol', 'id', 'method', 'expiresAt', 'params'].includes(key));
        if (!valid) {
            await reply(id, { ok: false, error: { code: 'INVALID_REQUEST', message: 'Invalid UXP request envelope.' } });
            return;
        }
        // Never execute abandoned requests after the client has already timed out.
        if (request.expiresAt <= now() || request.expiresAt > now() + 60000) return;
        let response;
        try { response = { ok: true, result: await dispatch(request, ppro, host, transcripts) }; }
        catch (error) { response = { ok: false, error: { code: error.code || 'HOST_ERROR', message: error.message || String(error) } }; }
        if (generation === token && now() < request.expiresAt) await reply(id, response);
    }

    async function reply(id, response) {
        const output = await folder.createFile(`uxp-response-${id}.json`, { overwrite: true });
        await output.write(JSON.stringify({ protocol: 1, id, ...response }));
    }

    async function poll(token) {
        if (generation !== token || !folder) return;
        try {
            const files = await folder.getEntries();
            for (const file of files) {
                if (generation !== token) break;
                const match = file.isFile && COMMAND.exec(file.name);
                if (match) await processFile(file, match[1], token);
            }
        } catch (error) {
            if (generation === token) onStatus(`UXP bridge error: ${error.message || error}`);
        }
        if (generation === token) timer = schedule(() => { inFlight = poll(token); }, 250);
    }

    function invalidate() {
        const token = ++generation;
        if (timer !== null) cancel(timer);
        timer = null;
        return token;
    }

    async function stop() {
        const token = invalidate();
        const previous = inFlight;
        if (previous) await previous;
        if (generation === token) {
            inFlight = null;
            folder = null;
        }
    }

    return {
        async start(selectedFolder) {
            const token = invalidate();
            const previous = inFlight;
            if (previous) await previous;
            // A stop or newer connect may have arrived while the old poll finished.
            if (generation !== token) return;
            folder = selectedFolder;
            onStatus(`Native bridge connected: ${folder.nativePath}`);
            inFlight = poll(token);
        },
        stop,
    };
}

module.exports = { createRoundtripBridge, dispatch };
