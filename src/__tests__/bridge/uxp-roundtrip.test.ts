/** Exercise the server and the actual UXP queue code together, with a filesystem
 * adapter standing in for UXP storage and only the native host API stubbed. */
import { promises as fs, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { UxpBridge } from '../../bridge/uxp.js';

type NativePanel = { start(folder: unknown): Promise<void>; stop(): Promise<void> };
const source = readFileSync(join(__dirname, '../../../uxp-plugin/roundtrip.js'), 'utf8');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function transcriptModule() {
  const context = { module: { exports: {} } };
  runInNewContext(readFileSync(join(__dirname, '../../../uxp-plugin/transcript.js'), 'utf8'), context);
  return context.module.exports;
}

function folderAdapter(directory: string) {
  return {
    nativePath: directory,
    async getEntries() {
      return (await fs.readdir(directory)).map(name => ({
        name, isFile: true,
        read: () => fs.readFile(join(directory, name), 'utf8'),
        delete: () => fs.unlink(join(directory, name)),
      }));
    },
    async createFile(name: string) {
      return { write: (data: string) => fs.writeFile(join(directory, name), data) };
    },
  };
}

describe('read-only native UXP round trip', () => {
  let directory: string;
  let panel: NativePanel;
  let getActiveProject: jest.Mock;
  let getActiveSequence: jest.Mock;
  let client: UxpBridge;
  beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), 'premiere-uxp-test-'));
    getActiveSequence = jest.fn().mockResolvedValue({ name: 'Interview — v02' });
    getActiveProject = jest.fn().mockResolvedValue({ name: 'Scratch project', getActiveSequence });
    const context = { module: { exports: {} }, setTimeout, clearTimeout, require: (name: string) => { if (name === './transcript.js') return transcriptModule(); throw new Error(name); } };
    runInNewContext(source, context);
    const api = context.module.exports as { createRoundtripBridge(options: unknown): NativePanel };
    panel = api.createRoundtripBridge({
      ppro: { Project: { getActiveProject } }, host: { version: '26.5.3' }, onStatus: jest.fn(),
    });
    client = new UxpBridge(directory);
    await panel.start(folderAdapter(directory));
  });
  afterEach(async () => { await panel.stop(); await fs.rm(directory, { recursive: true, force: true }); });

  async function send(overrides: Record<string, unknown> = {}) {
    const id = randomUUID();
    const command = join(directory, `uxp-command-${id}.json`);
    await fs.writeFile(command, JSON.stringify({ protocol: 1, id, method: 'get_active_sequence', expiresAt: Date.now() + 3000, ...overrides }));
    return { id, command, response: join(directory, `uxp-response-${id}.json`) };
  }
  async function responseAt(file: string) {
    for (let i = 0; i < 30; i++) {
      try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { await sleep(50); }
    }
    throw new Error('No response');
  }

  it('returns the real native project and sequence result and cleans the queue', async () => {
    await expect(client.getActiveSequence(2000)).resolves.toEqual({ hostVersion: '26.5.3', projectName: 'Scratch project', sequenceName: 'Interview — v02' });
    expect(getActiveProject).toHaveBeenCalledTimes(1);
    expect(getActiveSequence).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(directory)).toEqual([]);
  });
  it('reports no active sequence without claiming a fake sequence', async () => {
    getActiveSequence.mockResolvedValue(null);
    await expect(client.getActiveSequence(2000)).resolves.toMatchObject({ sequenceName: null });
  });
  it('propagates native host errors', async () => {
    getActiveProject.mockResolvedValue(null);
    await expect(client.getActiveSequence(2000)).rejects.toThrow('UXP NO_PROJECT: Open a project first.');
    expect(await fs.readdir(directory)).toEqual([]);
  });
  it('rejects arbitrary script payloads before touching Premiere', async () => {
    const req = await send({ script: 'app.project.closeDocument()' });
    expect((await responseAt(req.response)).error.code).toBe('INVALID_REQUEST');
    expect(getActiveProject).not.toHaveBeenCalled();
  });
  it('rejects unknown operations', async () => {
    const req = await send({ method: 'execute_script' });
    expect((await responseAt(req.response)).error.code).toBe('UNSUPPORTED_OPERATION');
    expect(getActiveProject).not.toHaveBeenCalled();
  });
  it('rejects a request ID that differs from its filename', async () => {
    const req = await send({ id: '../outside' });
    const response = await responseAt(req.response);
    expect(response.id).toBe(req.id);
    expect(response.error.code).toBe('INVALID_REQUEST');
    expect(getActiveProject).not.toHaveBeenCalled();
  });
  it('consumes malformed JSON once and returns a correlated error', async () => {
    await panel.stop();
    const id = randomUUID();
    await fs.writeFile(join(directory, `uxp-command-${id}.json`), '{');
    await panel.start(folderAdapter(directory));
    expect((await responseAt(join(directory, `uxp-response-${id}.json`))).error.code).toBe('INVALID_REQUEST');
    expect(getActiveProject).not.toHaveBeenCalled();
  });
  it('discards expired requests without calling the native API', async () => {
    await panel.stop();
    const req = await send({ expiresAt: Date.now() - 1 });
    await panel.start(folderAdapter(directory));
    await sleep(100);
    expect(getActiveProject).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual([]);
    await expect(fs.stat(req.response)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('ignores CEP files and staging files', async () => {
    await fs.writeFile(join(directory, 'command-cep.json'), '{}');
    await fs.writeFile(join(directory, '.uxp-command-partial.tmp'), '{');
    await expect(client.getActiveSequence(2000)).resolves.toHaveProperty('sequenceName');
    expect((await fs.readdir(directory)).sort()).toEqual(['.uxp-command-partial.tmp', 'command-cep.json']);
  });
  it('disconnects without consuming further requests and cleans up on timeout', async () => {
    await panel.stop();
    await expect(client.getActiveSequence(200)).rejects.toThrow('UXP bridge timed out');
    expect(getActiveProject).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual([]);
  });
  it('drops a late host result after disconnect', async () => {
    let release!: (value: unknown) => void;
    getActiveSequence.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const req = await send();
    for (let i = 0; i < 30 && !release; i++) await sleep(50);
    expect(release).toBeDefined();
    const stopped = panel.stop();
    release({ name: 'Late result' });
    await stopped;
    await expect(fs.stat(req.response)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('does not reconnect after a stop arrives during an in-flight request', async () => {
    let release!: (value: unknown) => void;
    getActiveSequence.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    await send();
    for (let i = 0; i < 30 && !release; i++) await sleep(50);
    const restarting = panel.start(folderAdapter(directory));
    const stopped = panel.stop();
    release({ name: 'Old result' });
    await Promise.all([restarting, stopped]);
    getActiveProject.mockClear();
    await send();
    await sleep(350);
    expect(getActiveProject).not.toHaveBeenCalled();
  });
  it('rejects invalid timeouts before publishing a command', async () => {
    await expect(client.getActiveSequence(Infinity)).rejects.toThrow('timeout must');
    expect(getActiveProject).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual([]);
  });
});

describe('native panel lifecycle registration', () => {
  function loadPanel() {
    const elements = new Map<string, any>();
    const events: Record<string, () => Promise<void>> = {};
    for (const id of ['status', 'bridge-status', 'connect-bridge', 'disconnect-bridge']) {
      elements.set(id, { textContent: '', disabled: false, addEventListener: (_: string, callback: () => Promise<void>) => { events[id] = callback; } });
    }
    const native = { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
    const setup = jest.fn();
    const getFolder = jest.fn().mockResolvedValue({ nativePath: '/selected/uxp' });
    const uxp = { host: { version: '26.5.3' }, storage: { localFileSystem: { getFolder } }, entrypoints: { setup } };
    runInNewContext(readFileSync(join(__dirname, '../../../uxp-plugin/bridge.js'), 'utf8'), {
      document: { querySelectorAll: () => [], getElementById: (id: string) => elements.get(id) },
      require: (name: string) => {
        if (name === 'uxp') return uxp;
        if (name === 'premierepro') return {};
        if (name === './transcript.js') return transcriptModule();
        if (name === './roundtrip.js') return { createRoundtripBridge: () => native };
        throw new Error(`Unexpected module ${name}`);
      },
    });
    const manifest = JSON.parse(readFileSync(join(__dirname, '../../../uxp-plugin/manifest.json'), 'utf8'));
    return { native, events, getFolder, lifecycle: setup.mock.calls[0][0].panels[manifest.entrypoints[0].id] };
  }
  it('registers the manifest panel and connects only after explicit folder selection', async () => {
    const { native, lifecycle, events } = loadPanel();
    expect(native.start).not.toHaveBeenCalled();
    lifecycle.show();
    await events['connect-bridge']!();
    expect(native.start).toHaveBeenCalledWith({ nativePath: '/selected/uxp' });
    await lifecycle.hide();
    expect(native.stop).toHaveBeenCalledTimes(1);
  });
  it('does not reconnect when a folder picker resolves after the panel is hidden', async () => {
    const { native, lifecycle, events, getFolder } = loadPanel();
    let select!: (value: unknown) => void;
    getFolder.mockImplementation(() => new Promise(resolve => { select = resolve; }));
    lifecycle.show();
    const connecting = events['connect-bridge']!();
    await lifecycle.hide();
    select({ nativePath: '/selected/uxp' });
    await connecting;
    expect(native.start).not.toHaveBeenCalled();
  });
});
