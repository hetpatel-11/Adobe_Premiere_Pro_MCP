/**
 * Tools added because an editing session had to drive Premiere's UI by hand:
 * a real adjustment layer, taking an effect off, saving a project that is not
 * active, exports longer than one call may block, and seeing a modal dialog.
 * None of these tests reaches Premiere or System Events.
 */
import { appleScriptString, isDialogWindow, parseWindowList } from '../../utils/premiere-ui.js';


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

