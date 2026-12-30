/**
 * A modal dialog in Premiere stops every ExtendScript call until it closes.
 * Before this, each tool sat out its full timeout and then said "Quit Premiere";
 * now the panel's stuck app.version ping is the signal, and the call fails in
 * seconds, says a dialog is open, and withdraws the command so it cannot run
 * later when the dialog closes.
 */
import { PremiereProBridge, HOST_UNRESPONSIVE_MS } from '../../bridge/index.js';
import { promises as fs } from 'fs';
import path from 'path';

jest.mock('fs', () => ({
  promises: {
    mkdir: jest.fn(), access: jest.fn(), readdir: jest.fn(), writeFile: jest.fn(),
    readFile: jest.fn(), unlink: jest.fn(), rename: jest.fn(), rm: jest.fn(),
  },
}));
jest.mock('node:crypto', () => ({ randomUUID: jest.fn(() => 'test-uuid-modal') }));
jest.mock('../../utils/premiere-ui.js', () => ({
  isDialogWindow: (w: { modal: boolean }) => w.modal,
  listPremiereWindows: jest.fn(async () => ({ ok: true, value: [
    { name: 'Project.prproj', subrole: 'AXStandardWindow', modal: false },
    { name: 'Adjustment Layer', subrole: 'AXDialog', modal: true },
  ] })),
}));

describe('bridge with a modal dialog open in Premiere', () => {
  const mockFs = fs as jest.Mocked<typeof fs>;
  const dir = '/tmp/premiere-mcp-bridge-modal-test';
  const heartbeatPath = path.join(dir, 'bridge-heartbeat.json');
  const commandPath = path.join(dir, 'command-test-uuid-modal.json');

  const heartbeat = (extra: Record<string, unknown>) => {
    mockFs.readFile.mockImplementation(async (file) => {
      if (String(file) === heartbeatPath) return JSON.stringify({ t: Date.now(), started: true, scriptOkAt: Date.now() - 30000, ...extra });
      throw new Error('ENOENT');
    });
  };

  const readyBridge = async () => {
    const bridge = new PremiereProBridge();
    await bridge.initialize();
    return bridge;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.PREMIERE_TEMP_DIR = dir;
    mockFs.mkdir.mockResolvedValue(undefined);
    mockFs.access.mockRejectedValue(new Error('Not found'));
    mockFs.writeFile.mockResolvedValue(undefined);
    mockFs.rename.mockResolvedValue(undefined);
    mockFs.unlink.mockResolvedValue(undefined);
  });

  afterEach(() => { delete process.env.PREMIERE_TEMP_DIR; });

  it('fails in seconds, names the dialog, and withdraws the command when the ping is stuck', async () => {
    heartbeat({ evalKind: 'ping', evalStartedAt: Date.now() - HOST_UNRESPONSIVE_MS - 1000, evalCommandId: null });
    const bridge = await readyBridge();
    const started = Date.now();

    await expect(bridge.executeScript('return 1;', 60000)).rejects.toThrow(/modal dialog[\s\S]*Adjustment Layer[\s\S]*did not run/);

    expect(Date.now() - started).toBeLessThan(5000);
    expect(mockFs.unlink).toHaveBeenCalledWith(commandPath);
  });

  it('keeps waiting while a ping is only briefly pending', async () => {
    heartbeat({ evalKind: 'ping', evalStartedAt: Date.now(), evalCommandId: null });
    const bridge = await readyBridge();

    await expect(bridge.executeScript('return 1;', 1800)).rejects.toThrow(/timeout/i);
  });

  it('does not call a long-running command of its own a dialog, and says it may still finish', async () => {
    heartbeat({ evalKind: 'command', evalStartedAt: Date.now() - 20000, evalCommandId: 'test-uuid-modal' });
    const bridge = await readyBridge();

    await expect(bridge.executeScript('return 1;', 1800)).rejects.toThrow(/running this command for \d+s[\s\S]*may yet finish/);
  });

  it('says another command held Premiere when the slot belongs to someone else', async () => {
    heartbeat({ evalKind: 'command', evalStartedAt: Date.now() - 20000, evalCommandId: 'other-session' });
    const bridge = await readyBridge();

    await expect(bridge.executeScript('return 1;', 1800)).rejects.toThrow(/another command[\s\S]*withdrawn/);
  });

  it('withdraws the command before it spends time naming the dialog', async () => {
    heartbeat({ evalKind: 'ping', evalStartedAt: Date.now() - HOST_UNRESPONSIVE_MS - 1000, evalCommandId: null });
    const ui = jest.requireMock('../../utils/premiere-ui.js');
    let withdrawnFirst: boolean | null = null;
    ui.listPremiereWindows.mockImplementationOnce(async () => {
      withdrawnFirst = mockFs.rename.mock.calls.some((c: unknown[]) => c[0] === commandPath);
      return { ok: true, value: [] };
    });
    const bridge = await readyBridge();
    await expect(bridge.executeScript('return 1;', 60000)).rejects.toThrow(/did not run/);
    expect(withdrawnFirst).toBe(true);
  });

  it('does not promise the command did not run when the panel took it as it was withdrawn', async () => {
    const stuckAt = Date.now() - HOST_UNRESPONSIVE_MS - 1000;
    mockFs.readFile.mockImplementation(async (file) => {
      if (String(file) !== heartbeatPath) throw new Error('ENOENT');
      const withdrawn = mockFs.rename.mock.calls.some((c: unknown[]) => c[0] === commandPath);
      return JSON.stringify(withdrawn
        ? { t: Date.now() + 1, started: true, scriptOkAt: null, evalKind: 'command', evalStartedAt: Date.now(), evalCommandId: 'test-uuid-modal' }
        : { t: Date.now(), started: true, scriptOkAt: null, evalKind: 'ping', evalStartedAt: stuckAt, evalCommandId: null });
    });
    const bridge = await readyBridge();
    const error: Error = await bridge.executeScript('return 1;', 60000).catch((e) => e);
    expect(error.message).not.toMatch(/did not run/);
    expect(error.message).toMatch(/do not retry/i);
  });

  it('says it cannot tell when the panel moved on to something else', async () => {
    const stuckAt = Date.now() - HOST_UNRESPONSIVE_MS - 1000;
    mockFs.readFile.mockImplementation(async (file) => {
      if (String(file) !== heartbeatPath) throw new Error('ENOENT');
      const withdrawn = mockFs.rename.mock.calls.some((c: unknown[]) => c[0] === commandPath);
      return JSON.stringify({ t: Date.now() + 1, started: true, scriptOkAt: null,
        evalKind: withdrawn ? null : 'ping', evalStartedAt: withdrawn ? null : stuckAt, evalCommandId: null });
    });
    const bridge = await readyBridge();
    const error: Error = await bridge.executeScript('return 1;', 60000).catch((e) => e);
    expect(error.message).not.toMatch(/did not run/);
    expect(error.message).toMatch(/could not be confirmed/);
  });
});
