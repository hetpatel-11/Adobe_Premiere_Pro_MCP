/**
 * Talking to Premiere's own windows through macOS System Events.
 *
 * Needed because a modal dialog in Premiere blocks every ExtendScript call
 * until it closes, so nothing that goes through the CEP bridge can see or close
 * it, and some things (File > New > Adjustment Layer) have no scripting API at
 * all on Premiere 26: only the menu and its dialog create one.
 *
 * Everything here is macOS only and needs the app that runs this server to
 * have Accessibility permission (System Settings > Privacy & Security).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface PremiereWindow {
  name: string;
  subrole: string;
  modal: boolean;
}

export interface UiResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
  permissionMissing?: boolean;
}

/** Premiere's process is named "Adobe Premiere Pro 2026" and so on. */
const PROCESS = 'first application process whose name starts with "Adobe Premiere Pro"';

const ACCESSIBILITY_HINT =
  'macOS refused UI scripting. Give the app that runs this MCP server (your terminal, Claude, or Cursor) ' +
  'Accessibility permission in System Settings > Privacy & Security > Accessibility, and allow it to control ' +
  'System Events when macOS asks, then retry.';

/** Escapes text for an AppleScript string literal. */
export function appleScriptString(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export async function runAppleScript(source: string, timeoutMs = 10000): Promise<UiResult<string>> {
  if (process.platform !== 'darwin') {
    return { ok: false, error: 'Premiere window control is only implemented on macOS.' };
  }
  // A test that forgets to mock this would press keys in the developer's real Premiere.
  if (process.env.JEST_WORKER_ID) return { ok: false, error: 'UI scripting is disabled under tests.' };
  try {
    const { stdout } = await execFileAsync('osascript', ['-e', source], { timeout: timeoutMs });
    return { ok: true, value: stdout.replace(/\n$/, '') };
  } catch (error: any) {
    const message = String(error?.stderr || error?.message || error);
    // -1719 / -25211: no Accessibility permission; -1743: not allowed to send Apple events.
    if (/-1719|-25211|-1743|assistive access|not allowed/i.test(message)) {
      return { ok: false, permissionMissing: true, error: ACCESSIBILITY_HINT + ' (' + message.trim() + ')' };
    }
    if (/Can.t get application process|Invalid index/i.test(message)) {
      return { ok: false, error: 'Adobe Premiere Pro is not running.' };
    }
    return { ok: false, error: message.trim() };
  }
}

/** One line per window: name, subrole, AXModal, separated by tabs. */
export function parseWindowList(raw: string): PremiereWindow[] {
  return raw.split('\n').filter((line) => line.trim() !== '').map((line) => {
    const [name = '', subrole = '', modal = ''] = line.split('\t');
    return {
      name: name === 'missing value' ? '' : name,
      subrole: subrole === 'missing value' ? '' : subrole,
      modal: modal === 'true',
    };
  });
}

/** A dialog is a window that says it is modal, or that macOS classes as a dialog. */
export function isDialogWindow(window: PremiereWindow): boolean {
  return window.modal || window.subrole === 'AXDialog' || window.subrole === 'AXSystemDialog';
}

export async function listPremiereWindows(): Promise<UiResult<PremiereWindow[]>> {
  const result = await runAppleScript(`
    tell application "System Events"
      set p to ${PROCESS}
      set out to ""
      repeat with w in windows of p
        set wName to "missing value"
        set wRole to "missing value"
        set wModal to "false"
        try
          set wName to (name of w) as text
        end try
        try
          set wRole to (subrole of w) as text
        end try
        try
          set wModal to (value of attribute "AXModal" of w) as text
        end try
        set out to out & wName & tab & wRole & tab & wModal & linefeed
      end repeat
      return out
    end tell`, 5000);
  if (!result.ok) return result as UiResult<never>;
  return { ok: true, value: parseWindowList(result.value ?? '') };
}

/**
 * Brings Premiere to the front and presses Return (accept) or Escape (cancel)
 * in whatever window has focus, which is the modal dialog when one is open.
 * Key presses rather than clicks: Premiere's dialogs do not expose their
 * buttons to accessibility, and clicks sent to a background window are ignored.
 */
export async function pressInPremiere(key: 'return' | 'escape'): Promise<UiResult<string>> {
  const keyCode = key === 'return' ? 36 : 53;
  return runAppleScript(`
    tell application "System Events"
      set p to ${PROCESS}
      set frontmost of p to true
      delay 0.3
      if not (frontmost of p) then error "Premiere did not come to the front"
      key code ${keyCode}
      return name of p
    end tell`);
}

/**
 * Clicks a Premiere menu item, e.g. ["File", "New", "Adjustment Layer"].
 * The last entry matches by prefix so "Adjustment Layer..." and "Adjustment
 * Layer…" both work. English menus only.
 *
 * A plain click: Premiere 26 drops it when sent under "ignoring application
 * responses" (the item reports clicked, no dialog opens), and on 26.0.2 the
 * click returns at once even when it opens a modal dialog. The 5 s cap keeps a
 * build that does wait for the dialog from hanging; that timeout (-1712) means sent.
 */
export async function clickPremiereMenu(path: string[]): Promise<UiResult<string>> {
  if (path.length < 2) return { ok: false, error: 'A menu path needs a menu and an item.' };
  const [top, ...rest] = path;
  const last = rest.pop() as string;
  let menu = `menu 1 of menu bar item ${appleScriptString(top as string)} of menu bar 1 of p`;
  for (const name of rest) menu = `menu 1 of menu item ${appleScriptString(name)} of ${menu}`;
  const item = `(first menu item of ${menu} whose name starts with ${appleScriptString(last)})`;
  const result = await runAppleScript(`
    tell application "System Events"
      set p to ${PROCESS}
      set frontmost of p to true
      delay 0.3
      set target to ${item}
      if not (enabled of target) then error "MENU_DISABLED"
      set itemName to name of target
      try
        with timeout of 5 seconds
          click target
        end timeout
      on error errMsg number errNum
        if errNum is not -1712 then error errMsg number errNum
      end try
    end tell
    return itemName`);
  if (!result.ok && /MENU_DISABLED/.test(result.error ?? '')) {
    return { ok: false, error: `Premiere's menu item ${path.join(' > ')} is disabled right now. Click into the Project panel of the right project, then retry.` };
  }
  return result;
}
