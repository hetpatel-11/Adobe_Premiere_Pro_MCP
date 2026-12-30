/**
 * Tools added because an editing session had to drive Premiere's UI by hand:
 * a real adjustment layer, taking an effect off, saving a project that is not
 * active, exports longer than one call may block, and seeing a modal dialog.
 * None of these tests reaches Premiere or System Events.
 */
import { mkdtempSync, promises as fs, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleScriptString, isDialogWindow, parseWindowList } from '../../utils/premiere-ui.js';
import { createAdjustmentLayer, newItemIds } from '../../tools/domains/dialogs.js';
import { exportJobScript, exportTools, getExportJobStatus } from '../../tools/domains/export.js';
import { effectsTools } from '../../tools/domains/effects.js';
import { projectTools } from '../../tools/domains/project.js';
import { PremiereProBridge } from '../../bridge/index.js';

const ctxWith = (bridge: Record<string, unknown>) => ({ bridge, logger: console, listTools: () => [], listAdvertisedTools: () => [] }) as any;
const tool = (list: any[], name: string) => list.find((t) => t.name === name);

describe('Premiere window helpers', () => {
  it('parses the System Events window list and spots dialogs', () => {
    const windows = parseWindowList('Project.prproj\tAXStandardWindow\tfalse\nAdjustment Layer\tAXDialog\ttrue\nmissing value\tmissing value\tfalse\n');
    expect(windows).toEqual([
      { name: 'Project.prproj', subrole: 'AXStandardWindow', modal: false },
      { name: 'Adjustment Layer', subrole: 'AXDialog', modal: true },
      { name: '', subrole: '', modal: false },
    ]);
    expect(windows.filter(isDialogWindow).map((w) => w.name)).toEqual(['Adjustment Layer']);
  });

  it('escapes AppleScript string literals', () => {
    expect(appleScriptString('say "hi" \\ there')).toBe('"say \\"hi\\" \\\\ there"');
  });
});

describe('create_adjustment_layer', () => {
  it('finds the one new item by diffing before and after', () => {
    expect(newItemIds(['a', 'b'], ['a', 'b', 'c'])).toEqual(['c']);
    expect(newItemIds(['a'], ['a'])).toEqual([]);
  });

  it('refuses before touching any menu when another project is active', async () => {
    const executeScript = jest.fn(async () => ({ success: true, projectPath: '/p/Other.prproj', ids: [] }));
    const result = await createAdjustmentLayer(ctxWith({ executeScript }), { expectedProjectPath: '/p/Reel.prproj' });
    expect(result).toMatchObject({ success: false, activeProjectPath: '/p/Other.prproj' });
    expect(executeScript).toHaveBeenCalledTimes(1);
  });
});

describe('start_export_job', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-export-job-'));
  const preset = join(dir, 'vertical.epr');
  writeFileSync(preset, '<preset/>');

  it('returns a jobId before the render finishes, then reports done', async () => {
    let finish: (value: unknown) => void = () => {};
    const executeScript = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
    const output = join(dir, 'reel.mp4');

    const started: any = await tool(exportTools, 'start_export_job').run(ctxWith({ executeScript }), {
      sequenceId: 'seq-1', outputPath: output, presetPath: preset,
    });
    expect(started).toMatchObject({ success: true, status: 'running' });
    expect(executeScript.mock.calls[0]).toEqual([expect.stringContaining('exportAsMediaDirect'), 1800000]);
    expect(await getExportJobStatus(started.jobId)).toMatchObject({ status: 'running' });

    writeFileSync(output, 'video');
    finish({ success: true, elapsedMs: 25000, bytes: 5 });
    await new Promise((resolve) => setImmediate(resolve));

    expect(await getExportJobStatus(started.jobId)).toMatchObject({ status: 'done', outputBytes: 5 });
  });

  it('records a failed render', async () => {
    const executeScript = jest.fn(async () => { throw new Error('Premiere is not running scripts'); });
    const started: any = await tool(exportTools, 'start_export_job').run(ctxWith({ executeScript }), {
      sequenceId: 'seq-1', outputPath: join(dir, 'other.mp4'), presetPath: preset,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(await getExportJobStatus(started.jobId)).toMatchObject({ status: 'failed', error: 'Premiere is not running scripts' });
  });

  it('renders the sourceRange as the matching work area type', async () => {
    const executeScript = jest.fn(() => new Promise(() => {}));
    await tool(exportTools, 'start_export_job').run(ctxWith({ executeScript }), {
      sequenceId: 'seq-1', outputPath: join(dir, 'inout.mp4'), presetPath: preset, sourceRange: 'in_out',
    });
    expect(executeScript.mock.calls[0][0]).toMatch(/exportAsMediaDirect\([^)]*, 1\)/);
  });

  it('refuses a second job for the same output while the first is still rendering', async () => {
    const executeScript = jest.fn(() => new Promise(() => {}));
    const args = { sequenceId: 'seq-1', outputPath: join(dir, 'twice.mp4'), presetPath: preset };
    expect(await tool(exportTools, 'start_export_job').run(ctxWith({ executeScript }), args)).toMatchObject({ success: true });
    expect(await tool(exportTools, 'start_export_job').run(ctxWith({ executeScript }), args)).toMatchObject({ success: false });
    expect(executeScript).toHaveBeenCalledTimes(1);
  });
});

describe('export job script, run against a stand-in ExtendScript File', () => {
  // The script as Premiere would run it: a function body using File and __findSequence.
  let renders = 0;
  const run = (disk: Record<string, { length: number; modified: number }>, exportWrites: boolean, allowOverwrite = true) => {
    class File {
      exists: boolean; length: number; modified: Date;
      constructor(p: string) { const f = disk[p]; this.exists = !!f; this.length = f?.length ?? 0; this.modified = new Date(f?.modified ?? 0); }
    }
    const sequence = { exportAsMediaDirect: (p: string) => { renders++; if (exportWrites) disk[p] = { length: 99, modified: Date.now() + 5000 }; return 'No Error'; } };
    const body = exportJobScript('seq-1', '/out/reel.mp4', '/p.epr', 'entire', allowOverwrite);
    return JSON.parse(new Function('File', '__findSequence', body)(File, () => sequence));
  };

  it('does not count an old file left at the output path as this render', () => {
    expect(run({ '/out/reel.mp4': { length: 1000, modified: Date.now() - 60000 } }, false)).toMatchObject({ success: false });
  });

  it('counts a file this render replaced', () => {
    expect(run({ '/out/reel.mp4': { length: 1000, modified: Date.now() - 60000 } }, true)).toMatchObject({ success: true, bytes: 99 });
  });

  it('does not render over a file that appeared after the job was queued, without allowOverwrite', () => {
    renders = 0;
    const result = run({ '/out/reel.mp4': { length: 1000, modified: Date.now() - 60000 } }, true, false);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('allowOverwrite') });
    expect(renders).toBe(0);
  });

  it('counts a new file', () => {
    expect(run({}, true)).toMatchObject({ success: true });
    expect(run({}, false)).toMatchObject({ success: false });
  });
});

describe('remove_effect', () => {
  it('hands UXP the clip as sequence, track and start time', async () => {
    const executeScript = jest.fn(async () => ({ success: true, sequenceId: 'guid-1', trackIndex: 0, startSeconds: 12.5 }));
    const executeUxp = jest.fn(async () => ({ removed: 'Lumetri Color', componentsBefore: 3, componentsAfter: 2 }));
    const result: any = await tool(effectsTools, 'remove_effect').run(ctxWith({ executeScript, executeUxp }), { clipId: 'clip-9', effectName: 'Lumetri Color' });
    expect(executeUxp).toHaveBeenCalledWith('remove_effect', { sequenceId: 'guid-1', trackIndex: 0, startSeconds: 12.5, effectName: 'Lumetri Color' });
    expect(result).toMatchObject({ success: true, componentsAfter: 2 });
  });

  it('stops when the clip is not found, without calling UXP', async () => {
    const executeUxp = jest.fn();
    const result: any = await tool(effectsTools, 'remove_effect').run(
      ctxWith({ executeScript: async () => ({ success: false, error: 'Clip not found: x' }), executeUxp }), { clipId: 'x', effectName: 'Blur' });
    expect(result).toMatchObject({ success: false, error: 'Clip not found: x' });
    expect(executeUxp).not.toHaveBeenCalled();
  });
});

describe('save_project', () => {
  it('passes projectPath through so a non-active project can be saved', async () => {
    const saveProject = jest.fn(async () => ({ success: true, path: '/p/Reel.prproj', name: 'Reel' }));
    const result: any = await tool(projectTools, 'save_project').run(ctxWith({ saveProject }), { projectPath: '/p/Reel.prproj' });
    expect(saveProject).toHaveBeenCalledWith('/p/Reel.prproj');
    expect(result).toMatchObject({ success: true, path: '/p/Reel.prproj' });
  });
});

describe('UXP mailbox', () => {
  const realTemp = process.env.PREMIERE_TEMP_DIR;
  afterEach(() => {
    if (realTemp === undefined) delete process.env.PREMIERE_TEMP_DIR; else process.env.PREMIERE_TEMP_DIR = realTemp;
  });

  it('says the UXP companion is missing when it has no heartbeat', async () => {
    process.env.PREMIERE_TEMP_DIR = mkdtempSync(join(tmpdir(), 'mcp-uxp-'));
    const bridge = new PremiereProBridge();
    await bridge.initialize();
    await expect(bridge.executeUxp('remove_effect', {})).rejects.toThrow(/UXP companion is not running/);
  });

  it('round-trips a command the way the panel claims and answers it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-uxp-'));
    process.env.PREMIERE_TEMP_DIR = dir;
    const mailbox = join(dir, 'uxp');
    await fs.mkdir(mailbox, { recursive: true });
    const beat = () => fs.writeFile(join(mailbox, 'uxp-heartbeat.json'), JSON.stringify({ t: Date.now() }));
    await beat();
    // Stand-in for uxp-plugin/bridge.js: claim by rename, answer in the same file.
    const panel = setInterval(async () => {
      await beat();
      const name = (await fs.readdir(mailbox)).find((n) => n.startsWith('uxp-command-'));
      if (!name) return;
      const running = join(mailbox, name.replace('uxp-command-', 'uxp-running-'));
      await fs.rename(join(mailbox, name), running);
      const command = JSON.parse(await fs.readFile(running, 'utf8'));
      expect(command.expiresAt).toBeGreaterThan(Date.now());
      await fs.writeFile(running, JSON.stringify({ success: true, result: { echoed: command.args } }));
      await fs.rename(running, join(mailbox, `uxp-response-${command.id}.json`));
    }, 50);
    try {
      const bridge = new PremiereProBridge();
      await bridge.initialize();
      await expect(bridge.executeUxp('remove_effect', { effectName: 'Blur' })).resolves.toEqual({ echoed: { effectName: 'Blur' } });
    } finally {
      clearInterval(panel);
    }
  });
});
