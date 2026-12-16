import { promises as fs, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { UxpBridge } from '../../bridge/uxp.js';
import { PremiereProTools } from '../../tools/index.js';

function load(name: string): any {
  const context = { module: { exports: {} }, setTimeout, clearTimeout, require: (child: string) => {
    if (child !== './transcript.js') throw new Error(`Unexpected module ${child}`);
    return load('transcript.js');
  } };
  runInNewContext(readFileSync(join(__dirname, '../../../uxp-plugin', name), 'utf8'), context);
  return context.module.exports;
}
const native = load('transcript.js');
const raw = JSON.stringify({ language: 'en-us', speakers: [{ id: 'a', name: 'Host' }, { id: 'b', name: 'Guest' }], segments: [
  { start: .5, duration: 1.88, speaker: 'a', words: [{ start: .5, duration: 1.88, text: 'Hello.' }] },
  { start: 2.46, duration: 2.16, speaker: 'b', words: [{ start: 2.46, duration: 1, text: 'Good' }, { start: 3.46, duration: 1.16, text: 'morning.' }] },
] });
const expected = '00:00:00.500 - 00:00:02.380\nHost\nHello.\n\n00:00:02.460 - 00:00:04.620\nGuest\nGood morning.\n';
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function host() {
  const api = { hasTranscript: jest.fn().mockResolvedValue(false), transcribeClipProjectItem: jest.fn().mockResolvedValue(true), exportToJSON: jest.fn().mockResolvedValue(raw) };
  const item = { name: 'Scratch.wav', getId: jest.fn().mockReturnValue('native-clip-1') };
  const clip = { isSequence: jest.fn().mockResolvedValue(false) };
  const getItems = jest.fn().mockResolvedValue([item]);
  const ppro = { Project: { getActiveProject: jest.fn().mockResolvedValue({ name: 'Scratch.prproj' }) }, ProjectUtils: { getSelection: jest.fn().mockResolvedValue({ getItems }) }, ClipProjectItem: { cast: jest.fn().mockReturnValue(clip) }, Transcript: api };
  const config = { ppro, host: { version: '26.5.4' } };
  return { api, item, clip, getItems, ppro, config, controller: native.createTranscriptController(config) };
}

describe('speaker-labelled, source-relative text', () => {
  it('preserves labels, words and millisecond timing', () => { expect(native.formatTranscript(raw)).toBe(expected); });
  it('rounds a millisecond rollover correctly rather than guessing frame rate', () => { expect(native.clock(59.999999)).toBe('00:01:00.000'); });
  it('keeps Unknown when Premiere has no speaker name', () => {
    const x = JSON.parse(raw); x.speakers = []; expect(native.formatTranscript(JSON.stringify(x))).toContain('\nUnknown\n');
  });
  it('preserves extra speaker identities rather than merging them automatically', () => {
    const x = JSON.parse(raw); x.speakers.push({ id: 'c', name: 'Speaker 3' }); x.segments[1].speaker = 'c';
    expect(native.formatTranscript(JSON.stringify(x))).toContain('\nSpeaker 3\n');
  });
  it.each([-1, NaN, Infinity])('rejects invalid source times %s', value => { expect(() => native.clock(value)).toThrow('timing'); });
  it('rejects missing/invalid transcript data without returning a fake empty export', () => {
    for (const value of ['{', '{}', '{"segments":[]}']) expect(() => native.formatTranscript(value)).toThrow();
    const x = JSON.parse(raw); x.segments[0].duration = -1; expect(() => native.formatTranscript(JSON.stringify(x))).toThrow('timing');
  });
});

describe('native transcript controller', () => {
  it('discovers the selected source ID and reports the limits of unavailable status', async () => {
    const h = host(); const result = await h.controller.run('get_transcript_status');
    expect(result).toMatchObject({ clipId: 'native-clip-1', clipName: 'Scratch.wav', status: 'not_available', hasTranscript: false });
    expect(result.message).toContain('does not distinguish');
  });
  it('returns ready only when Premiere confirms a transcript', async () => {
    const h = host(); h.api.hasTranscript.mockResolvedValue(true);
    expect(await h.controller.run('get_transcript_status')).toMatchObject({ status: 'ready', hasTranscript: true });
  });
  it('does not transcribe a different selection than the requested clip ID', async () => {
    const h = host(); await expect(h.controller.run('transcribe_clip', { clipId: 'other' })).rejects.toMatchObject({ code: 'CLIP_CHANGED' });
    expect(h.api.transcribeClipProjectItem).not.toHaveBeenCalled();
  });
  it('rejects bins, sequences and multiple selection', async () => {
    const h = host(); h.getItems.mockResolvedValue([]); await expect(h.controller.run('get_transcript_status')).rejects.toMatchObject({ code: 'SELECTION_REQUIRED' });
    h.getItems.mockResolvedValue([h.item]); h.ppro.ClipProjectItem.cast.mockReturnValue(null as never); await expect(h.controller.run('get_transcript_status')).rejects.toMatchObject({ code: 'SOURCE_CLIP_REQUIRED' });
    h.ppro.ClipProjectItem.cast.mockReturnValue(h.clip); h.clip.isSequence.mockResolvedValue(true); await expect(h.controller.run('get_transcript_status')).rejects.toMatchObject({ code: 'SOURCE_CLIP_REQUIRED' });
  });
  it('preserves existing transcripts and never starts a retranscription', async () => {
    const h = host(); h.api.hasTranscript.mockResolvedValue(true);
    expect(await h.controller.run('transcribe_clip', { clipId: 'native-clip-1' })).toMatchObject({ status: 'already_exists' });
    expect(h.api.transcribeClipProjectItem).not.toHaveBeenCalled();
  });
  it('returns before a long transcription finishes and prevents duplicate requests', async () => {
    const h = host(); let finish!: (value: boolean) => void;
    h.api.transcribeClipProjectItem.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    expect(await h.controller.run('transcribe_clip', { clipId: 'native-clip-1' })).toMatchObject({ status: 'requested', hasTranscript: false });
    await tick(); expect(h.api.transcribeClipProjectItem).toHaveBeenCalledTimes(1);
    expect(await h.controller.run('get_transcript_status')).toMatchObject({ status: 'requested' });
    await h.controller.run('transcribe_clip', { clipId: 'native-clip-1' }); expect(h.api.transcribeClipProjectItem).toHaveBeenCalledTimes(1);
    h.api.hasTranscript.mockResolvedValue(true); finish(true); await tick();
    expect(await h.controller.run('get_transcript_status')).toMatchObject({ status: 'ready' });
  });
  it.each([false, new Error('native failure')])('exposes failed/rejected native transcription requests', async value => {
    const h = host(); if (value instanceof Error) h.api.transcribeClipProjectItem.mockRejectedValue(value); else h.api.transcribeClipProjectItem.mockResolvedValue(value);
    await h.controller.run('transcribe_clip', { clipId: 'native-clip-1' }); await tick();
    expect(await h.controller.run('get_transcript_status')).toMatchObject({ status: 'failed', hasTranscript: false });
  });
  it('does not start transcription after the transport deadline', async () => {
    const h = host(); await expect(h.controller.run('transcribe_clip', { clipId: 'native-clip-1' }, Date.now() - 1)).rejects.toMatchObject({ code: 'REQUEST_EXPIRED' });
    expect(h.api.transcribeClipProjectItem).not.toHaveBeenCalled();
  });
  it('rejects extra script/force options and missing IDs', async () => {
    const h = host();
    for (const p of [{ clipId: 'native-clip-1', script: 'anything' }, { force: true }, {}]) await expect(h.controller.run('transcribe_clip', p)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(h.api.transcribeClipProjectItem).not.toHaveBeenCalled();
  });
  it('exports exactly the native JSON and formats text from that same data', async () => {
    const h = host(); h.api.hasTranscript.mockResolvedValue(true);
    expect(await h.controller.run('export_transcript', { clipId: 'native-clip-1', format: 'json' })).toMatchObject({ content: raw, segmentCount: 2, speakerCount: 2 });
    expect(await h.controller.run('export_transcript', { clipId: 'native-clip-1', format: 'txt' })).toMatchObject({ content: expected, timing: 'source-relative' });
  });
  it('rejects export before a transcript exists', async () => {
    const h = host(); await expect(h.controller.run('export_transcript', { clipId: 'native-clip-1', format: 'txt' })).rejects.toMatchObject({ code: 'NO_TRANSCRIPT' });
    expect(h.api.exportToJSON).not.toHaveBeenCalled();
  });
  it('does not invent durable job state after a panel reload', async () => {
    const h = host(); await h.controller.run('transcribe_clip', { clipId: 'native-clip-1' });
    expect(await native.createTranscriptController(h.config).run('get_transcript_status')).toMatchObject({ status: 'not_available' });
  });
});

describe('named transcript queue and MCP exports', () => {
  let directory: string; let panel: any; let h: ReturnType<typeof host>; let tools: PremiereProTools; let client: UxpBridge;
  beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), 'uxp-transcript-test-')); h = host(); h.api.hasTranscript.mockResolvedValue(true);
    panel = load('roundtrip.js').createRoundtripBridge({ ...h.config, onStatus: jest.fn() });
    await panel.start({ nativePath: directory,
      getEntries: async () => (await fs.readdir(directory)).map(name => ({ name, isFile: true, read: () => fs.readFile(join(directory, name), 'utf8'), delete: () => fs.unlink(join(directory, name)) })),
      createFile: async (name: string) => ({ write: (text: string) => fs.writeFile(join(directory, name), text) }),
    });
    client = new UxpBridge(directory);
    tools = new PremiereProTools({ getNativeTranscriptStatus: client.getTranscriptStatus.bind(client), transcribeNativeClip: client.transcribeClip.bind(client), exportNativeTranscript: client.exportTranscript.bind(client) } as never);
  });
  afterEach(async () => { await panel.stop(); await fs.rm(directory, { recursive: true, force: true }); });
  it('routes status, transcription and export through the actual native queue', async () => {
    const status = await tools.executeTool('get_transcript_status', {}); expect(status).toMatchObject({ success: true, status: 'ready', clipId: 'native-clip-1' });
    expect(await tools.executeTool('transcribe_clip', { clipId: status.clipId })).toMatchObject({ status: 'already_exists' });
    const outputPath = join(directory, 'new.txt');
    expect(await tools.executeTool('export_transcript', { clipId: status.clipId, format: 'txt', outputPath })).toMatchObject({ success: true, segmentCount: 2, outputPath });
    expect(await fs.readFile(outputPath, 'utf8')).toBe(expected);
  });
  it('preserves an existing destination without calling the native exporter', async () => {
    const outputPath = join(directory, 'existing.json'); await fs.writeFile(outputPath, 'keep me');
    expect(await tools.executeTool('export_transcript', { clipId: 'native-clip-1', format: 'json', outputPath })).toMatchObject({ success: false, errorCode: 'output_exists' });
    expect(await fs.readFile(outputPath, 'utf8')).toBe('keep me'); expect(h.api.exportToJSON).not.toHaveBeenCalled();
  });
  it('rejects invalid paths and script options before native work', async () => {
    expect(await tools.executeTool('export_transcript', { clipId: 'native-clip-1', format: 'txt', outputPath: 'relative.txt' })).toMatchObject({ success: false });
    expect(await tools.executeTool('transcribe_clip', { clipId: 'native-clip-1', script: 'arbitrary' })).toMatchObject({ success: false, status: 'validation' });
    expect(h.api.transcribeClipProjectItem).not.toHaveBeenCalled(); expect(h.api.exportToJSON).not.toHaveBeenCalled();
  });
});
