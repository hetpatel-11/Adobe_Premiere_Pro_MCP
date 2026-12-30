/**
 * Another MCP session can switch Premiere's active project while the
 * Adjustment Layer dialog is up. The diff of no-media items must then fail
 * instead of taking an item of the other project for the new layer.
 */
import { createAdjustmentLayer } from '../../tools/domains/dialogs.js';

jest.mock('../../utils/premiere-ui.js', () => ({
  isDialogWindow: (w: { modal: boolean }) => w.modal,
  listPremiereWindows: jest.fn(async () => ({ ok: true, value: [{ name: 'Adjustment Layer', subrole: 'AXDialog', modal: true }] })),
  clickPremiereMenu: jest.fn(async () => ({ ok: true })),
  pressInPremiere: jest.fn(async () => ({ ok: true })),
}));

const ctxWith = (executeScript: jest.Mock) => ({ bridge: { executeScript }, logger: console }) as any;

describe('create_adjustment_layer when the active project changes mid-way', () => {
  it('fails and renames nothing when the second snapshot is from another project', async () => {
    const executeScript = jest.fn()
      .mockResolvedValueOnce({ success: true, projectPath: '/p/Reel.prproj', ids: ['a'] })
      .mockResolvedValueOnce({ success: true, projectPath: '/p/Other.prproj', ids: ['x'] })
      .mockResolvedValue({ success: true, name: 'renamed' });
    const result = await createAdjustmentLayer(ctxWith(executeScript), { name: 'Grade' });
    expect(result).toMatchObject({ success: false, projectPathBefore: '/p/Reel.prproj', projectPathAfter: '/p/Other.prproj' });
    expect(executeScript).toHaveBeenCalledTimes(2);
  });

  it('checks the project again inside the rename script', async () => {
    const executeScript = jest.fn()
      .mockResolvedValueOnce({ success: true, projectPath: '/p/Reel.prproj', ids: ['a'] })
      .mockResolvedValueOnce({ success: true, projectPath: '/p/Reel.prproj', ids: ['a', 'b'] })
      .mockResolvedValue({ success: true, name: 'Grade' });
    const result = await createAdjustmentLayer(ctxWith(executeScript), { name: 'Grade' });
    expect(result).toMatchObject({ success: true, projectItemId: 'b', name: 'Grade' });
    expect(executeScript.mock.calls[2][0]).toContain('app.project.path');
    expect(executeScript.mock.calls[2][0]).toContain(JSON.stringify('/p/Reel.prproj'));
  });
});
