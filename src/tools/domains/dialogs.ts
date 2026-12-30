/**
 * Premiere's modal dialogs, and the one item that can only be made through one.
 *
 * A modal dialog stops every ExtendScript call until it closes, so these tools
 * work through macOS System Events rather than the CEP bridge. Premiere 26 has
 * no scripting API that creates an adjustment layer (no DOM call, no UXP call,
 * and QE newAdjustmentLayer is absent), so create_adjustment_layer drives
 * File > New > Adjustment Layer and accepts its dialog.
 */
import { z } from 'zod';
import type { ToolContext, ToolModule } from '../context.js';
import {
  clickPremiereMenu,
  isDialogWindow,
  listPremiereWindows,
  pressInPremiere,
  type PremiereWindow,
} from '../../utils/premiere-ui.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const dialogsTools: ToolModule[] = [
  {
    name: 'premiere_dialog',
    description: 'Sees and closes a modal dialog open in Premiere Pro (macOS). A modal dialog blocks every other Premiere tool until it closes; tools report "Premiere is not running scripts" when that happens. inspect lists Premiere\'s windows and whether scripts are blocked. accept brings Premiere to the front and presses Return (the dialog\'s default button, usually OK); cancel presses Escape. Field values cannot be typed: Premiere\'s dialogs do not expose their controls to macOS. Needs Accessibility permission for the app running this server.',
    inputSchema: z.object({
      action: z.enum(['inspect', 'accept', 'cancel']).describe('inspect: list windows only. accept: press Return. cancel: press Escape.'),
    }),
    run: (ctx, args) => premiereDialog(ctx, args.action),
  },
  {
    name: 'create_adjustment_layer',
    description: 'Creates a real Adjustment Layer project item through File > New > Adjustment Layer, accepting the dialog\'s defaults (the active sequence\'s size, timebase and pixel aspect ratio), and returns its projectItemId. Premiere 26 has no scripting API for this, so it drives the menu (macOS, English UI, Accessibility permission needed). The item lands in the active project; pass expectedProjectPath when several projects are open. Place it with add_adjustment_layer.',
    inputSchema: z.object({
      expectedProjectPath: z.string().optional().describe('Absolute .prproj path the item must be created in. Refuses to act if a different project is active.'),
      name: z.string().min(1).optional().describe('Rename the new item, e.g. "Grade"'),
    }),
    run: (ctx, args) => createAdjustmentLayer(ctx, args),
  },
];

async function scriptsBlocked(ctx: ToolContext): Promise<{ blocked: boolean | null; pendingForMs?: number }> {
  const beat = ctx.bridge.getBridgeActivity ? await ctx.bridge.getBridgeActivity() : null;
  if (!beat || beat.evalKind == null) return { blocked: beat ? false : null };
  const pendingForMs = beat.evalStartedAt ? Date.now() - beat.evalStartedAt : 0;
  // Only a stuck ping proves a block; a long command may simply be working.
  return { blocked: beat.evalKind === 'ping' && pendingForMs > 3000, pendingForMs };
}

export async function premiereDialog(ctx: ToolContext, action: 'inspect' | 'accept' | 'cancel'): Promise<any> {
  const before = await listPremiereWindows();
  if (!before.ok) return { success: false, tool: 'premiere_dialog', error: before.error, permissionMissing: before.permissionMissing };
  const dialogsBefore = (before.value ?? []).filter(isDialogWindow);

  if (action === 'inspect') {
    return {
      success: true,
      windows: before.value,
      dialogs: dialogsBefore.map((w) => w.name),
      scripts: await scriptsBlocked(ctx),
      note: 'A dialog may not be marked as one: if scripts are blocked and no dialog is listed, a dialog is still the likely cause.',
    };
  }

  const pressed = await pressInPremiere(action === 'accept' ? 'return' : 'escape');
  if (!pressed.ok) return { success: false, tool: 'premiere_dialog', error: pressed.error, permissionMissing: pressed.permissionMissing };
  await sleep(800);
  const after = await listPremiereWindows();
  const dialogsAfter = after.ok ? (after.value ?? []).filter(isDialogWindow) : [];
  return {
    success: true,
    action,
    keyPressed: action === 'accept' ? 'Return' : 'Escape',
    dialogsBefore: dialogsBefore.map((w) => w.name),
    dialogsAfter: dialogsAfter.map((w) => w.name),
    scripts: await scriptsBlocked(ctx),
    note: 'The key goes to whichever Premiere window has focus. Check dialogsAfter and scripts.blocked; if still blocked, inspect again.',
  };
}

/** Project path plus every item with no media that is not a bin or a sequence. */
const SNAPSHOT_SCRIPT = `
  if (!app.project) return JSON.stringify({ success: false, error: "No project is open" });
  var ids = [];
  function walk(item) {
    for (var i = 0; i < item.children.numItems; i++) {
      var child = item.children[i];
      if (!child) continue;
      if (child.type === ProjectItemType.BIN) { walk(child); continue; }
      try { if (child.isSequence && child.isSequence()) continue; } catch (eSeq) {}
      var mediaPath = "";
      try { mediaPath = child.getMediaPath ? String(child.getMediaPath() || "") : ""; } catch (ePath) {}
      if (mediaPath === "") ids.push(String(child.nodeId));
    }
  }
  walk(app.project.rootItem);
  return JSON.stringify({ success: true, projectPath: String(app.project.path || ""), ids: ids });
`;

/** Pure: the ids present after that were not there before. */
export function newItemIds(before: string[], after: string[]): string[] {
  const seen = new Set(before);
  return after.filter((id) => !seen.has(id));
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

export async function createAdjustmentLayer(ctx: ToolContext, args: { expectedProjectPath?: string; name?: string }): Promise<any> {
  const fail = (error: string, extra: Record<string, unknown> = {}) => ({ success: false, tool: 'create_adjustment_layer', error, ...extra });
  let before: any;
  try {
    before = await ctx.bridge.executeScript(SNAPSHOT_SCRIPT, 15000);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  if (!before?.success) return fail(before?.error || 'Could not read the project before creating the layer');
  if (args.expectedProjectPath && !samePath(before.projectPath, args.expectedProjectPath)) {
    return fail('A different project is active, and File > New always creates in the active project. Activate the right one with open_project first.', {
      activeProjectPath: before.projectPath, expectedProjectPath: args.expectedProjectPath,
    });
  }

  const clicked = await clickPremiereMenu(['File', 'New', 'Adjustment Layer']);
  if (!clicked.ok) return fail(clicked.error || 'Could not open File > New > Adjustment Layer', { permissionMissing: clicked.permissionMissing });

  // Wait for the dialog to come up before pressing Return, or the key lands in the timeline.
  let dialog: PremiereWindow | undefined;
  for (let i = 0; i < 10 && !dialog; i++) {
    await sleep(300);
    const windows = await listPremiereWindows();
    dialog = windows.ok ? (windows.value ?? []).find(isDialogWindow) : undefined;
  }
  if (!dialog) await sleep(1000); // not every dialog is marked modal; give it time anyway

  const pressed = await pressInPremiere('return');
  if (!pressed.ok) return fail(pressed.error || 'Could not accept the dialog', { permissionMissing: pressed.permissionMissing, dialogOpen: true });

  let after: any;
  try {
    after = await ctx.bridge.executeScript(SNAPSHOT_SCRIPT, 15000);
  } catch (error) {
    return fail((error instanceof Error ? error.message : String(error)) +
      ' The Adjustment Layer dialog may still be open: run premiere_dialog with action inspect, then accept or cancel.');
  }
  if (!after?.success) return fail(after?.error || 'Could not read the project after creating the layer');
  if (!samePath(after.projectPath, before.projectPath)) {
    return fail('The active project changed while the dialog was open (another session may have switched it), so the new item cannot be told apart. Check both projects in Premiere.', {
      projectPathBefore: before.projectPath, projectPathAfter: after.projectPath,
    });
  }
  const created = newItemIds(before.ids ?? [], after.ids ?? []);
  if (created.length !== 1) {
    return fail(created.length === 0
      ? 'No new item appeared. The dialog may have been cancelled or the menu item did nothing; check Premiere.'
      : 'More than one new item appeared; not guessing which is the adjustment layer.', { newItemIds: created, dialogSeen: dialog?.name ?? null });
  }

  const projectItemId = created[0] as string;
  let name: string | null = null;
  if (args.name) {
    const renamed = await ctx.bridge.executeScript(`
      if (!app.project || String(app.project.path) !== ${JSON.stringify(before.projectPath)}) return JSON.stringify({ success: false, error: "The active project changed before the rename; not renaming" });
      var item = __findProjectItem(${JSON.stringify(projectItemId)});
      if (!item) return JSON.stringify({ success: false, error: "New item not found" });
      item.name = ${JSON.stringify(args.name)};
      return JSON.stringify({ success: true, name: String(item.name) });
    `, 15000).catch((error: unknown) => ({ success: false, error: String(error) }));
    if (!renamed?.success) return fail('Created, but renaming failed: ' + renamed?.error, { projectItemId });
    name = renamed.name;
  }
  return {
    success: true,
    created: true,
    mediaType: 'adjustment_layer',
    projectItemId,
    name,
    projectPath: after.projectPath,
    dialogSeen: dialog?.name ?? null,
    next: 'Place it with add_adjustment_layer { projectItemId, trackIndex, startTime, endTime }.',
  };
}
