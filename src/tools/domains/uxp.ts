/**
 * Direct access to Premiere's UXP API: look up a command, then run code that
 * uses it. Existing CEP tools stay for operations UXP does not have.
 */
import { z } from 'zod';
import { UxpNotConnectedError, UxpStillRunningError } from '../../bridge/uxp.js';
import type { ToolContext, ToolModule } from '../context.js';
import { UXP_API, UXP_API_OLDEST, UXP_API_REMOVED, UXP_API_VERSION } from '../uxp-api.js';

const RULES = [
  'In scope: ppro (the premierepro module), project (active project or null), sequence (active sequence or null), edit(), log(). Use return to send data back.',
  'Await every call. Some methods changed between async and sync across versions, and awaiting works for both.',
  'Make changes with edit("Undo label", () => [actions]). It holds the project lock Premiere 26.3+ requires and makes one undo step. Its callback must not be async: await what you need first, then create the actions inside it.',
  'Methods named create...Action only describe a change. Nothing happens until edit() runs them.',
  'Times are TickTime: ppro.TickTime.createWithSeconds(2.5). Names ending in Static belong to ppro itself, for example ProjectStatic.getActiveProject is ppro.Project.getActiveProject().',
  'getValueAtTime may return the value or { value }. Handle both.',
  'Not in UXP: razor cuts, clip speed, adding, deleting or locking tracks, linking audio and video, audio transitions. Use the regular tools (search_tools) for those.',
  'The code runs on Premiere\'s own thread. Avoid long loops without an await, which freeze the app.',
  'exportSequenceFrame adds the extension itself, so pass a name without one.',
  'After an edit, read the state back and confirm it before telling the user it worked.',
];

const EXAMPLE = `const track = await sequence.getVideoTrack(0);
const clips = await track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
edit('Disable first clip', () => [clips[0].createSetDisabledAction(true)]);
return { name: await clips[0].getName(), disabled: await clips[0].isDisabled() };`;

export const uxpTools: ToolModule[] = [
  {
    name: 'search_uxp_api',
    description: 'Looks up Premiere Pro\'s UXP JavaScript API: classes, methods, signatures, and the version each one was first documented in. Also returns the rules and an example for run_uxp_code. Call this before writing UXP code.',
    inputSchema: z.object({
      query: z.string().min(1).max(200).describe('What you want to do or a class or method name, for example "keyframe", "Sequence", or "export frame"'),
      limit: z.number().int().min(1).max(80).optional().describe('Maximum matches (default 20)'),
    }),
    run: (_ctx, args) => searchUxpApi(args.query, args.limit),
  },
  {
    name: 'run_uxp_code',
    description: 'Runs JavaScript you write against Premiere Pro\'s UXP API in the open project. Prefer this for multi-step edits, transcripts, title text, or anything without a dedicated tool. Requires Premiere 25.6+ and the Premiere Pro MCP (UXP) panel. Look commands up with search_uxp_api first. The code can change or delete anything in the project, so do only what the user asked for.',
    inputSchema: z.object({
      code: z.string().min(1).max(200000).describe('Body of an async function. In scope: ppro, project, sequence, edit(label, () => [actions]), log(). Use return for the result.'),
      timeoutSeconds: z.number().min(1).max(600).optional().describe('How long to wait for the result (default 60)'),
    }),
    run: (ctx, args) => runUxpCode(ctx, args.code, args.timeoutSeconds),
  },
];

const words = (text: string): string[] => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function searchUxpApi(query: string, limit = 20): any {
  const terms = [...new Set(words(query))];
  const exact = query.trim().toLowerCase();
  const scored = UXP_API.map((entry) => {
    const [name, signature, doc] = entry;
    const nameWords = words(name);
    const text = `${signature} ${doc}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (nameWords.includes(term)) score += 6;
      else if (name.toLowerCase().includes(term)) score += 3;
      else if (text.includes(term)) score += 1;
    }
    const owner = name.split('.')[0]!.toLowerCase();
    if (owner === exact || owner === `${exact}static`) score += 20;
    if (name.toLowerCase().endsWith(`.${exact}`) || name.toLowerCase() === exact) score += 30;
    return { entry, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.entry[0].localeCompare(b.entry[0]));

  return {
    success: true,
    apiVersion: UXP_API_VERSION,
    matches: scored.slice(0, limit).map(({ entry: [name, signature, doc, since] }) => ({
      name,
      signature,
      ...(doc && { doc }),
      ...(since && { since }),
    })),
    totalMatches: scored.length,
    versions: `since is the first of Adobe\'s published API definitions that lists the command, so it may be missing in older Premiere versions. Check with typeof before relying on it. Without since it was already listed in ${UXP_API_OLDEST}. Removed by ${UXP_API_VERSION}: ${UXP_API_REMOVED.join(', ')}.`,
    rules: RULES,
    example: EXAMPLE,
  };
}

export async function runUxpCode(ctx: ToolContext, code: string, timeoutSeconds = 60): Promise<any> {
  if (!ctx.bridge.runUxpCode) return { success: false, error: 'This bridge does not support UXP.' };
  try {
    const outcome = await ctx.bridge.runUxpCode(code, timeoutSeconds * 1000);
    if (outcome.success) return outcome;
    return {
      ...outcome,
      retry: false,
      nextStep: 'Edits made before the error are still in the project. Read the state back before trying again, and do not repeat steps that already worked.',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UxpNotConnectedError) {
      return {
        success: false,
        status: 'uxp_unavailable',
        retry: false,
        userActionRequired: true,
        error: message,
        nextStep: 'Nothing ran. Ask the user to run premiere-pro-mcp --install-uxp if the panel is not installed, then open Window > UXP Plugins > Premiere Pro MCP (UXP) with a project open. It needs Premiere 25.6 or newer. The regular tools work without it.',
      };
    }
    if (error instanceof UxpStillRunningError) {
      return {
        success: false,
        status: 'unknown_outcome',
        retry: false,
        error: message,
        nextStep: 'The code may still be running or may have finished. Read the project state before doing anything else, and do not run it again blindly.',
      };
    }
    return { success: false, retry: false, error: message };
  }
}
