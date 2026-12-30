/** Exercise the server and the actual UXP queue code together, with a filesystem
 * adapter standing in for UXP storage and only the native host API stubbed. */
import { promises as fs, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { UxpBridge, UxpNotConnectedError, UxpStillRunningError } from '../../bridge/uxp.js';

type NativePanel = { start(folder: unknown): Promise<void>; stop(): Promise<void> };
const plugin = join(__dirname, '../../../uxp-plugin');
const source = readFileSync(join(plugin, 'roundtrip.js'), 'utf8');
// Loaded in this realm, as the panel does, so results compare as plain objects.
const runCodeModule = require(join(plugin, 'run-code.js'));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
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

describe('native UXP round trip', () => {
  let directory: string;
  let panel: NativePanel;
  let getActiveProject: jest.Mock;
  let getActiveSequence: jest.Mock;
  let client: UxpBridge;
  beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), 'premiere-uxp-test-'));
    getActiveSequence = jest.fn().mockResolvedValue({ name: 'Interview — v02' });
    getActiveProject = jest.fn().mockResolvedValue({ name: 'Scratch project', getActiveSequence });
    const context = { module: { exports: {} }, setTimeout, clearTimeout, require: () => runCodeModule };
    runInNewContext(source, context);
    const api = context.module.exports as { createRoundtripBridge(options: unknown): NativePanel };
    panel = api.createRoundtripBridge({
      ppro: { Project: { getActiveProject } }, host: { version: '26.5.3' }, onStatus: jest.fn(),
    });
    client = new UxpBridge(directory, 400);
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
  it('runs code and returns its value and logs', async () => {
    await expect(client.runCode('log("hi", { a: 1 }); return { name: project.name, seq: sequence.name };', 3000)).resolves.toEqual({
      success: true, hostVersion: '26.5.3', logs: ['hi {"a":1}'], result: { name: 'Scratch project', seq: 'Interview — v02' },
    });
    expect(await fs.readdir(directory)).toEqual([]);
  });
  it('reports a thrown error and a syntax error as failures', async () => {
    await expect(client.runCode('log("a"); throw new Error("boom")', 3000)).resolves.toMatchObject({ success: false, error: 'boom', logs: ['a'] });
    await expect(client.runCode('return {{', 3000)).resolves.toMatchObject({ success: false });
  });
  it('says nothing ran when the panel never takes the request', async () => {
    await panel.stop();
    await expect(client.runCode('return 1', 5000)).rejects.toBeInstanceOf(UxpNotConnectedError);
    expect(await fs.readdir(directory)).toEqual([]);
  });
  it('never claims nothing ran if the panel took the request at the deadline', async () => {
    await panel.stop();
    const pending = client.runCode('return 1', 250);
    const outcome = expect(pending).rejects.toBeInstanceOf(UxpStillRunningError);
    // Taken after the last look at the queue, just before the timeout.
    await sleep(215);
    for (const name of await fs.readdir(directory)) if (name.startsWith('uxp-command-')) await fs.unlink(join(directory, name));
    await outcome;
  });
  it('says the outcome is unknown when code outlives the timeout', async () => {
    await expect(client.runCode('await new Promise(() => {})', 900)).rejects.toBeInstanceOf(UxpStillRunningError);
    // The panel is still busy with it; drop the panel rather than wait.
    panel = { start: async () => {}, stop: async () => {} };
  });
  it('rejects invalid timeouts before publishing a command', async () => {
    await expect(client.getActiveSequence(Infinity)).rejects.toThrow('timeout must');
    expect(getActiveProject).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual([]);
  });
});

describe('edit()', () => {
  function project(accept = true) {
    const applied: unknown[] = [];
    return {
      applied,
      name: 'P',
      getActiveSequence: async () => null,
      lockedAccess: (callback: () => void) => callback(),
      executeTransaction: jest.fn((callback: (compound: unknown) => void) => {
        callback({ addAction: (action: unknown) => { applied.push(action); return true; } });
        return accept;
      }),
    };
  }
  const run = (code: string, active: unknown) => runCodeModule.runCode(code, { Project: { getActiveProject: async () => active } });

  it('applies every action in one named transaction', async () => {
    const p = project();
    expect(await run('return edit("Two", () => ["a", "b"])', p)).toMatchObject({ success: true, result: true });
    expect(p.applied).toEqual(['a', 'b']);
    expect(p.executeTransaction).toHaveBeenCalledTimes(1);
    expect(p.executeTransaction.mock.calls[0]).toHaveLength(2);
  });
  it.each([
    ['throws while building', 'edit("x", () => [missing()])'],
    ['is async', 'edit("x", async () => ["a"])'],
    ['returns nothing', 'edit("x", () => [])'],
  ])('opens no transaction when the callback %s', async (_name, code) => {
    const p = project();
    expect(await run(code, p)).toMatchObject({ success: false });
    expect(p.executeTransaction).not.toHaveBeenCalled();
  });
  it('fails when Premiere rejects the transaction or no project is open', async () => {
    expect(await run('edit("x", () => ["a"])', project(false))).toMatchObject({ success: false, error: expect.stringContaining('did not apply') });
    expect(await run('edit("x", () => ["a"])', null)).toMatchObject({ success: false, error: 'Open a project first.' });
  });
  it('describes host objects, times and loops', async () => {
    class Host { get name() { return 'clip'; } }
    const loop: Record<string, unknown> = { time: { seconds: 1, ticks: '254016000000' }, host: new Host(), list: [1n, undefined] };
    loop.self = loop;
    expect(runCodeModule.describe(loop)).toEqual({ time: { seconds: 1, ticks: '254016000000' }, host: { name: 'clip' }, list: ['1', null], self: '[repeated]' });
  });
});

describe('native panel', () => {
  function loadPanel(getEntryWithUrl: jest.Mock, home = '/Users/me') {
    const status = { textContent: '' };
    const native = { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
    const setup = jest.fn();
    const createEntryWithUrl = jest.fn().mockResolvedValue({ created: true });
    const uxp = { host: {}, storage: { types: { folder: 'folder' }, localFileSystem: { getEntryWithUrl, createEntryWithUrl } }, entrypoints: { setup } };
    runInNewContext(readFileSync(join(plugin, 'bridge.js'), 'utf8'), {
      document: { querySelectorAll: () => [], getElementById: () => status },
      require: (name: string) => ({
        uxp, premierepro: {}, os: { homedir: () => home }, './roundtrip.js': { createRoundtripBridge: () => native },
      } as Record<string, unknown>)[name],
    });
    const manifest = JSON.parse(readFileSync(join(plugin, 'manifest.json'), 'utf8'));
    return { native, status, createEntryWithUrl, manifest, lifecycle: setup.mock.calls[0][0].panels[manifest.entrypoints[0].id] };
  }
  it('connects to the shared folder once, without asking', async () => {
    const find = jest.fn().mockResolvedValue({ found: true });
    const { native, lifecycle } = loadPanel(find);
    lifecycle.show();
    await sleep(10);
    expect(find).toHaveBeenCalledWith('file:/Users/me/.premiere-mcp-bridge/uxp');
    expect(native.start).toHaveBeenCalledTimes(1);
  });
  it('creates the folder when missing and handles Windows paths', async () => {
    const { native, createEntryWithUrl } = loadPanel(jest.fn().mockRejectedValue(new Error('missing')), 'C:\\Users\\A B');
    await sleep(10);
    expect(createEntryWithUrl).toHaveBeenCalledWith('file:/C:/Users/A%20B/.premiere-mcp-bridge/uxp', { type: 'folder' });
    expect(native.start).toHaveBeenCalledWith({ created: true });
  });
  it('grants code no network access', () => {
    const { manifest } = loadPanel(jest.fn().mockResolvedValue({}));
    expect(manifest.requiredPermissions).not.toHaveProperty('network');
  });
});
