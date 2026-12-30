/**
 * Tools added because an editing session had to drive Premiere's UI by hand:
 * a real adjustment layer, taking an effect off, saving a project that is not
 * active, exports longer than one call may block, and seeing a modal dialog.
 * None of these tests reaches Premiere or System Events.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleScriptString, isDialogWindow, parseWindowList } from '../../utils/premiere-ui.js';
import { createAdjustmentLayer, newItemIds } from '../../tools/domains/dialogs.js';
import { exportTools, getExportJobStatus } from '../../tools/domains/export.js';
import { projectTools } from '../../tools/domains/project.js';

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
});

describe('save_project', () => {
  it('passes projectPath through so a non-active project can be saved', async () => {
    const saveProject = jest.fn(async () => ({ success: true, path: '/p/Reel.prproj', name: 'Reel' }));
    const result: any = await tool(projectTools, 'save_project').run(ctxWith({ saveProject }), { projectPath: '/p/Reel.prproj' });
    expect(saveProject).toHaveBeenCalledWith('/p/Reel.prproj');
    expect(result).toMatchObject({ success: true, path: '/p/Reel.prproj' });
  });
});

