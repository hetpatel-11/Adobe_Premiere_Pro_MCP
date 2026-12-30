/**
 * Tools added because an editing session had to drive Premiere's UI by hand:
 * a real adjustment layer, taking an effect off, saving a project that is not
 * active, exports longer than one call may block, and seeing a modal dialog.
 * None of these tests reaches Premiere or System Events.
 */
import { appleScriptString, isDialogWindow, parseWindowList } from '../../utils/premiere-ui.js';
import { createAdjustmentLayer, newItemIds } from '../../tools/domains/dialogs.js';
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

describe('save_project', () => {
  it('passes projectPath through so a non-active project can be saved', async () => {
    const saveProject = jest.fn(async () => ({ success: true, path: '/p/Reel.prproj', name: 'Reel' }));
    const result: any = await tool(projectTools, 'save_project').run(ctxWith({ saveProject }), { projectPath: '/p/Reel.prproj' });
    expect(saveProject).toHaveBeenCalledWith('/p/Reel.prproj');
    expect(result).toMatchObject({ success: true, path: '/p/Reel.prproj' });
  });
});

