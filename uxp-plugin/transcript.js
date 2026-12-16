// Native transcript operations and the shared, source-relative text formatter.
function failure(code, message) { return Object.assign(new Error(message), { code }); }
function clock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw failure('INVALID_TRANSCRIPT', 'Transcript timing must be finite and non-negative.');
    const ms = Math.round(seconds * 1000);
    const pad = (n, width = 2) => String(n).padStart(width, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}
function parseTranscript(raw) {
    let data;
    try { data = JSON.parse(raw); } catch (_) { throw failure('INVALID_TRANSCRIPT', 'Premiere returned invalid transcript JSON.'); }
    if (!data || !Array.isArray(data.segments) || !data.segments.length) throw failure('EMPTY_TRANSCRIPT', 'Premiere returned no transcript segments.');
    return data;
}
function formatTranscript(raw) {
    const data = parseTranscript(raw);
    const names = new Map((Array.isArray(data.speakers) ? data.speakers : []).map(s => [s.id, s.name]));
    const blocks = data.segments.map(segment => {
        if (!Number.isFinite(segment.start) || !Number.isFinite(segment.duration) || segment.start < 0 || segment.duration < 0) {
            throw failure('INVALID_TRANSCRIPT', 'A transcript segment has invalid timing.');
        }
        const text = typeof segment.text === 'string' && segment.text.trim() ? segment.text :
            (Array.isArray(segment.words) ? segment.words : []).map(word => typeof word.text === 'string' ? word.text : '').filter(Boolean).join(' ');
        const speaker = names.get(segment.speaker) || 'Unknown';
        return `${clock(segment.start)} - ${clock(segment.start + segment.duration)}\n${String(speaker).replace(/\s+/g, ' ').trim()}\n${text.replace(/\s+/g, ' ').trim()}`;
    });
    if (!data.segments.some(s => (s.text && s.text.trim()) || (Array.isArray(s.words) && s.words.some(w => w.text)))) {
        throw failure('EMPTY_TRANSCRIPT', 'Premiere returned no readable transcript text.');
    }
    return blocks.join('\n\n') + '\n';
}

function createTranscriptController({ ppro, host }) {
    // Native jobs outlive queue requests. No polling loop blocks a long interview.
    const jobs = new Map();
    async function selected(clipId) {
        if (!ppro.ProjectUtils || !ppro.ClipProjectItem || !ppro.Transcript || typeof ppro.Transcript.hasTranscript !== 'function') {
            throw failure('API_UNAVAILABLE', 'Native transcript status requires the UXP Transcript API and Premiere 26.3 or later.');
        }
        const project = await ppro.Project.getActiveProject();
        if (!project) throw failure('NO_PROJECT', 'Open a project first.');
        const selection = await ppro.ProjectUtils.getSelection(project);
        const items = selection && await selection.getItems();
        if (!items || items.length !== 1) throw failure('SELECTION_REQUIRED', 'Select exactly one source clip in the Project panel.');
        const item = items[0];
        const clip = await ppro.ClipProjectItem.cast(item);
        if (!clip || (typeof clip.isSequence === 'function' && await clip.isSequence())) {
            throw failure('SOURCE_CLIP_REQUIRED', 'Select a source clip, not a bin or sequence.');
        }
        const id = await item.getId();
        if (typeof id !== 'string' || !id) throw failure('API_UNAVAILABLE', 'Premiere did not return a source clip ID.');
        if (clipId !== undefined && id !== clipId) throw failure('CLIP_CHANGED', 'The selected source clip changed. Run get_transcript_status and confirm the intended clip before retrying.');
        return { clip, identity: { hostVersion: String(host.version || 'unknown'), projectName: project.name, clipId: id, clipName: item.name } };
    }
    async function run(method, params = {}, expiresAt = Infinity) {
        if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).some(k => !['clipId', 'format'].includes(k))) {
            throw failure('INVALID_REQUEST', 'Invalid transcript parameters.');
        }
        if (params.clipId !== undefined && (typeof params.clipId !== 'string' || !params.clipId.trim())) throw failure('INVALID_REQUEST', 'clipId must be a non-empty string.');
        if (method !== 'get_transcript_status' && !params.clipId) throw failure('INVALID_REQUEST', 'Use get_transcript_status first and pass its native clipId.');
        if (method === 'export_transcript' ? !['txt', 'json'].includes(params.format) : params.format !== undefined) throw failure('INVALID_REQUEST', 'Invalid transcript format.');
        const { clip, identity } = await selected(params.clipId);
        if (Date.now() >= expiresAt) throw failure('REQUEST_EXPIRED', 'The native request expired.');
        const api = ppro.Transcript;
        const exists = await api.hasTranscript(clip);
        if (typeof exists !== 'boolean') throw failure('INVALID_HOST_RESULT', 'Premiere returned an invalid transcript status.');
        const job = jobs.get(identity.clipId);
        const status = exists ? 'ready' : job && ['requested', 'failed'].includes(job.state) ? job.state : 'not_available';
        if (method === 'get_transcript_status') {
            return { ...identity, hasTranscript: exists, status, ...(job && job.error && !exists ? { error: job.error } : {}),
                message: 'Status is not durable across panel reloads; not_available does not distinguish no request from work started elsewhere.' };
        }
        if (method === 'transcribe_clip') {
            if (exists) return { ...identity, status: 'already_exists', hasTranscript: true };
            if (job && job.state === 'requested') return { ...identity, status: 'requested', hasTranscript: false };
            if (typeof api.transcribeClipProjectItem !== 'function') throw failure('API_UNAVAILABLE', 'Native transcription is unavailable in this Premiere build.');
            // Bound session bookkeeping; pending jobs are never silently discarded.
            if (jobs.size >= 64 && !jobs.has(identity.clipId)) {
                const completed = [...jobs].find(([, value]) => value.state !== 'requested');
                if (completed) jobs.delete(completed[0]);
                else throw failure('TOO_MANY_REQUESTS', 'Wait for existing native transcription requests before starting another.');
            }
            const current = { state: 'requested', error: null };
            jobs.set(identity.clipId, current);
            Promise.resolve().then(() => {
                if (Date.now() >= expiresAt) throw failure('REQUEST_EXPIRED', 'Transcription request expired before it started.');
                return api.transcribeClipProjectItem(clip);
            }).then(async accepted => {
                if (accepted !== true) throw new Error('Premiere rejected the transcription request.');
                if (await api.hasTranscript(clip)) current.state = 'ready';
                // If not yet visible, keep requested rather than claiming completion.
            }).catch(error => { current.state = 'failed'; current.error = error.message || String(error); });
            return { ...identity, status: 'requested', hasTranscript: false,
                message: 'Native transcription requested using Premiere preferences. Poll get_transcript_status; this is not a completion result. Speaker-labeling options are not exposed by this tool.' };
        }
        if (method === 'export_transcript') {
            if (!exists) throw failure('NO_TRANSCRIPT', 'No transcript is available yet. Poll get_transcript_status or transcribe first.');
            if (typeof api.exportToJSON !== 'function') throw failure('API_UNAVAILABLE', 'Native transcript export is unavailable in this Premiere build.');
            const raw = await api.exportToJSON(clip);
            if (typeof raw !== 'string' || !raw.trim()) throw failure('EMPTY_TRANSCRIPT', 'Premiere returned an empty transcript.');
            const data = parseTranscript(raw);
            return { ...identity, format: params.format, content: params.format === 'txt' ? formatTranscript(raw) : raw,
                segmentCount: data.segments.length, speakerCount: Array.isArray(data.speakers) ? data.speakers.length : 0,
                timing: 'source-relative', timestampFormat: params.format === 'txt' ? 'HH:MM:SS.mmm' : 'native JSON seconds' };
        }
        throw failure('UNSUPPORTED_OPERATION', 'Unsupported transcript operation.');
    }
    return { run };
}
module.exports = { clock, parseTranscript, formatTranscript, createTranscriptController };
