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
    if (!api || !api.hasTranscript) throw new Error('Transcript API unavailable in this Premiere build.');
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error('Open a project first.');
    const selection = await ppro.ProjectUtils.getSelection(project);
    const items = selection && await selection.getItems();
    if (!items || items.length !== 1) throw new Error('Select one source clip in the Project panel.');
    const clip = await ppro.ClipProjectItem.cast(items[0]);
    if (!clip) throw new Error('Select a source clip, not a bin.');
    const exists = await api.hasTranscript(clip);
    if (action === 'transcribe') {
        if (exists) return 'Transcript already exists. Choose an export format.';
        if (!api.transcribeClipProjectItem) throw new Error('Native transcription unavailable in this Premiere build.');
        const result = await api.transcribeClipProjectItem(clip);
        if (result === false) throw new Error('Premiere rejected transcription.');
        return await api.hasTranscript(clip) ? 'Transcript ready.' : 'Requested. Wait for Premiere to finish before saving.';
    }
    if (!exists) throw new Error('No transcript yet. Transcribe first or wait for Premiere to finish.');
    const raw = await api.exportToJSON(clip);
    const output = action === 'txt' ? readableTranscript(raw) : raw;
    if (!output) throw new Error('Premiere returned an empty transcript.');
    const file = await require('uxp').storage.localFileSystem.getFileForSaving(`transcript.${action}`, { types: [action] });
    if (!file) return 'Save canceled.';
    await file.write(output);
    return `Saved ${file.name}.`;
}

const buttons = Array.from(document.querySelectorAll('button'));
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
