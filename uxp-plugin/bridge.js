// Native UXP companion. Never claim CEP commands or publish a CEP heartbeat;
// its own mailbox (below) uses separate uxp-* files in a uxp/ subfolder.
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

// MCP mailbox: the server reaches the native UXP API through this for what
// ExtendScript cannot do on Premiere 26 (taking an effect off a clip). A fixed
// list of actions, never code from the file, and only while this panel is open.
// shortcut: the default macOS bridge directory only; PREMIERE_TEMP_DIR and
// Windows paths are not read here. Add a path field if anyone needs them.
const MAILBOX = '/tmp/premiere-mcp-bridge/uxp';
const mailboxFs = require('fs');

async function removeEffect({ sequenceId, trackIndex, startSeconds, effectName }) {
    const ppro = require('premierepro');
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error('No active project.');
    let sequence = null;
    if (sequenceId && ppro.Guid && typeof ppro.Guid.fromString === 'function') {
        sequence = await project.getSequence(ppro.Guid.fromString(sequenceId));
    }
    if (!sequence) sequence = await project.getActiveSequence();
    if (!sequence) throw new Error('Sequence not found in the active project.');
    if (sequenceId && sequence.guid && String(sequence.guid) !== String(sequenceId)) {
        throw new Error('Sequence ' + sequenceId + ' is not in the active project.');
    }
    const track = await sequence.getVideoTrack(trackIndex);
    if (!track) throw new Error('Video track ' + trackIndex + ' not found.');
    const items = await track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    let item = null;
    for (const candidate of items || []) {
        const start = await candidate.getStartTime();
        if (Math.abs(start.seconds - startSeconds) < 0.01) { item = candidate; break; }
    }
    if (!item) throw new Error('No clip starts at ' + startSeconds + 's on video track ' + trackIndex + '.');
    const chain = await item.getComponentChain();
    const before = chain.getComponentCount();
    const names = [];
    let target = null;
    for (let i = 0; i < before; i++) {
        const component = chain.getComponentAtIndex(i);
        const display = await component.getDisplayName();
        const match = typeof component.getMatchName === 'function' ? await component.getMatchName() : '';
        names.push(display);
        if (!target && (display === effectName || match === effectName)) target = component;
    }
    if (!target) throw new Error('No "' + effectName + '" on that clip. It has: ' + names.join(', ') + '.');
    project.lockedAccess(() => {
        const action = chain.createRemoveComponentAction(target);
        project.executeTransaction((compound) => { compound.addAction(action); }, 'Remove ' + effectName);
    });
    const after = (await item.getComponentChain()).getComponentCount();
    if (after !== before - 1) {
        throw new Error('Premiere did not take "' + effectName + '" off the clip (components before ' + before + ', after ' + after + ').');
    }
    return { removed: effectName, componentsBefore: before, componentsAfter: after };
}

const MAILBOX_ACTIONS = { remove_effect: removeEffect };
let mailboxBusy = false;

async function pollMailbox() {
    if (mailboxBusy) return;
    mailboxBusy = true;
    try {
        await mailboxFs.writeFile(MAILBOX + '/uxp-heartbeat.json', JSON.stringify({ t: Date.now() }), { encoding: 'utf-8' });
        const names = await mailboxFs.readdir(MAILBOX);
        const name = names.find(entry => entry.indexOf('uxp-command-') === 0 && /\.json$/.test(entry));
        if (!name) return;
        // Claimed by renaming, so a command runs at most once; the same file then
        // becomes the response, so the mailbox never needs anything deleted here.
        const running = MAILBOX + '/' + name.replace('uxp-command-', 'uxp-running-');
        await mailboxFs.rename(MAILBOX + '/' + name, running);
        const command = JSON.parse(await mailboxFs.readFile(running, { encoding: 'utf-8' }));
        let response;
        try {
            // A command the server already gave up on must not run when the panel opens later.
            if (typeof command.expiresAt === 'number' && Date.now() > command.expiresAt) throw new Error('Command expired before the UXP panel picked it up.');
            const action = MAILBOX_ACTIONS[command.action];
            if (!action) throw new Error('Unknown UXP action: ' + command.action);
            response = { success: true, result: await action(command.args || {}) };
        } catch (error) {
            response = { success: false, error: error.message || String(error) };
        }
        await mailboxFs.writeFile(running, JSON.stringify(response), { encoding: 'utf-8' });
        await mailboxFs.rename(running, MAILBOX + '/uxp-response-' + command.id + '.json');
    } catch (error) {
        // The directory exists only once the server has asked for something.
    } finally {
        mailboxBusy = false;
    }
}

setInterval(pollMailbox, 400);
