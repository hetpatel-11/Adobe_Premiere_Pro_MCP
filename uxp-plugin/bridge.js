// Native UXP companion. Never claim CEP commands or publish a CEP heartbeat.
function readableTranscript(raw) {
    const { segments } = JSON.parse(raw);
    const lines = (segments || []).map(segment => segment.text ||
        (segment.words || []).map(word => word.text).filter(Boolean).join(' '));
    const text = lines.join('\n').trim();
    if (!text) throw new Error('No readable segments. Save JSON to inspect the native transcript.');
    return text + '\n';
}

async function run(action) {
    const ppro = require('premierepro');
    const api = ppro.Transcript;
    if (!api) throw new Error('Transcript API unavailable in this Premiere build.');
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error('Open a project first.');
    const selection = await ppro.ProjectUtils.getSelection(project);
    const items = selection && await selection.getItems();
    if (!items || items.length !== 1) throw new Error('Select one source clip in the Project panel.');
    const clip = await ppro.ClipProjectItem.cast(items[0]);
    if (!clip) throw new Error('Select a source clip, not a bin.');
    if (typeof clip.isSequence === 'function' && await clip.isSequence()) {
        throw new Error('Select a source clip, not a sequence.');
    }
    // Transcription and export shipped in 25.6; hasTranscript arrived in 26.3.
    const canCheck = typeof api.hasTranscript === 'function';
    const exists = canCheck ? await api.hasTranscript(clip) : undefined;
    if (action === 'transcribe') {
        if (exists) return 'Transcript already exists. Choose an export format.';
        if (typeof api.transcribeClipProjectItem !== 'function') throw new Error('Native transcription unavailable in this Premiere build.');
        const result = await api.transcribeClipProjectItem(clip);
        if (result === false) throw new Error('Premiere rejected transcription.');
        return canCheck && await api.hasTranscript(clip) ? 'Transcript ready.' : 'Requested. Wait for Premiere to finish before saving.';
    }
    if (typeof api.exportToJSON !== 'function') throw new Error('Native transcript export unavailable in this Premiere build.');
    if (exists === false) throw new Error('No transcript yet. Transcribe first or wait for Premiere to finish.');
    const raw = await api.exportToJSON(clip);
    if (typeof raw !== 'string' || !raw.trim()) {
        throw new Error('Premiere returned an empty transcript. Transcribe first or wait for Premiere to finish.');
    }
    const output = action === 'txt' ? readableTranscript(raw) : raw;
    const file = await require('uxp').storage.localFileSystem.getFileForSaving(`transcript.${action}`, { types: [action] });
    if (!file) return 'Save canceled.';
    await file.write(output);
    return `Saved ${file.name}.`;
}

const buttons = Array.from(document.querySelectorAll('#transcribe, #txt, #json'));
const statusLine = document.getElementById('status');
for (const button of buttons) {
    button.addEventListener('click', async () => {
        buttons.forEach(item => { item.disabled = true; });
        statusLine.textContent = 'Checking Premiere…';
        try { statusLine.textContent = await run(button.id); }
        catch (error) { statusLine.textContent = error.message || String(error); }
        finally { buttons.forEach(item => { item.disabled = false; }); }
    });
}


// The preview bridge has its own namespace and user-selected folder permission.
// It does not claim CEP commands or report a CEP heartbeat.
const uxp = require('uxp');
const bridgeStatus = document.getElementById('bridge-status');
const nativeBridge = require('./roundtrip.js').createRoundtripBridge({
    ppro: require('premierepro'),
    host: uxp.host,
    onStatus: message => { bridgeStatus.textContent = message; },
});
let panelVisible = false;
let connectionRequest = 0;
const connectButton = document.getElementById('connect-bridge');
const disconnectButton = document.getElementById('disconnect-bridge');
connectButton.addEventListener('click', async () => {
    connectButton.disabled = true;
    const request = ++connectionRequest;
    try {
        const folder = await uxp.storage.localFileSystem.getFolder();
        if (folder && panelVisible && request === connectionRequest) await nativeBridge.start(folder);
    } catch (error) { bridgeStatus.textContent = error.message || String(error); }
    finally { connectButton.disabled = false; }
});
disconnectButton.addEventListener('click', async () => {
    connectionRequest++;
    await nativeBridge.stop();
    bridgeStatus.textContent = 'Read-only bridge disconnected.';
});
uxp.entrypoints.setup({
    panels: {
        transcripts: {
            show() { panelVisible = true; },
            async hide() {
                panelVisible = false;
                connectionRequest++;
                await nativeBridge.stop();
                bridgeStatus.textContent = 'Read-only bridge disconnected. Connect again to resume.';
            },
            async destroy() {
                panelVisible = false;
                connectionRequest++;
                await nativeBridge.stop();
            },
        },
    },
});
