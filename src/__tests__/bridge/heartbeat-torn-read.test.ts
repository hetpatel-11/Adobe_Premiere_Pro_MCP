/**
 * The panel rewrites bridge-heartbeat.json with writeFileSync every 250 ms, which
 * empties the file before writing it. Measured live (Premiere 26.0.2): 53 reads in
 * a million see it empty. One such read used to make a long command fail with
 * "MCP Bridge is not running" while Premiere was still working on it.
 */
import { PremiereProBridge } from '../../bridge/index.js';
import { promises as fs } from 'fs';
import path from 'path';

jest.mock('fs', () => ({
  promises: {
    mkdir: jest.fn(), access: jest.fn(), readdir: jest.fn(), writeFile: jest.fn(),
    readFile: jest.fn(), unlink: jest.fn(), rename: jest.fn(), rm: jest.fn(),
  },
}));

describe('heartbeat read while the panel is rewriting it', () => {
  const mockFs = fs as jest.Mocked<typeof fs>;
  const dir = '/tmp/premiere-mcp-bridge-torn-test';
  const heartbeatPath = path.join(dir, 'bridge-heartbeat.json');

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.PREMIERE_TEMP_DIR = dir;
    mockFs.mkdir.mockResolvedValue(undefined);
    mockFs.access.mockRejectedValue(new Error('Not found'));
  });
  afterEach(() => { delete process.env.PREMIERE_TEMP_DIR; });

  const bridgeReading = async (reads: string[]) => {
    mockFs.readFile.mockImplementation(async (file) => {
      if (String(file) !== heartbeatPath) throw new Error('ENOENT');
      return reads.length > 1 ? reads.shift() as string : reads[0] as string;
    });
    const bridge = new PremiereProBridge();
    await bridge.initialize();
    return bridge;
  };

  it('reads again when it catches the file empty', async () => {
    const bridge = await bridgeReading(['', JSON.stringify({ t: Date.now(), started: true })]);
    expect(await bridge.getBridgeActivity()).toMatchObject({ started: true });
  });

  it('still reports no panel when the file stays empty', async () => {
    const bridge = await bridgeReading(['']);
    expect(await bridge.getBridgeActivity()).toBeNull();
  });
});
