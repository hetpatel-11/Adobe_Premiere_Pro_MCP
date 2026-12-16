/** Native UXP source-clip transcripts; independent of CEP script execution. */
import { z } from 'zod';
import { promises as fs } from 'node:fs';
import { isAbsolute, extname } from 'node:path';
import { validateFilePath } from '../../utils/security.js';
import type { ToolModule } from '../context.js';

const clipId = z.string().min(1).describe('Native UXP clipId returned by get_transcript_status; the same source must remain selected in the Project panel. Not a CEP item ID.');
const unavailable = () => ({ success: false, retry: false, errorCode: 'uxp_unavailable', error: 'This transport does not support native transcript operations. Load the matching UXP panel and connect its bridge folder.' });
export const transcriptTools: ToolModule[] = [
  {
    name: 'get_transcript_status',
    description: 'Checks the selected source clip transcript through the native UXP panel (Premiere 26.3+). Returns its native clipId for subsequent calls. not_available cannot distinguish no transcript from work started outside this panel; no percentage/progress is invented. Select exactly one source in the Project panel and keep MCP Transcripts connected.',
    inputSchema: z.object({ clipId: clipId.optional() }).strict(),
    async run(ctx, args) {
      if (!ctx.bridge.getNativeTranscriptStatus) return unavailable();
      return { success: true, ...await ctx.bridge.getNativeTranscriptStatus(args.clipId) };
    },
  },
  {
    name: 'transcribe_clip',
    description: 'Requests native Premiere transcription for the selected source clip, using the native clipId from get_transcript_status. Creates a source transcript only when absent; existing transcripts and speaker corrections are preserved. Returns requested, not completed; poll get_transcript_status. Uses Premiere preferences; speaker-labeling options are not exposed. Requires the connected UXP panel, not CEP.',
    inputSchema: z.object({ clipId }).strict(),
    async run(ctx, args) {
      if (!ctx.bridge.transcribeNativeClip) return unavailable();
      return { success: true, ...await ctx.bridge.transcribeNativeClip(args.clipId) };
    },
  },
  {
    name: 'export_transcript',
    description: 'Exports the selected source clip native transcript to a NEW absolute .txt or .json file. TXT preserves Premiere speaker labels and source-relative HH:MM:SS.mmm timestamps (not sequence or frame timecode); JSON preserves word timing. Never overwrites an existing file. Requires the native clipId from get_transcript_status and the connected UXP panel.',
    inputSchema: z.object({ clipId, format: z.enum(['txt', 'json']), outputPath: z.string().min(1).describe('New absolute destination path ending in the chosen format; its parent folder must exist.') }).strict(),
    async run(ctx, args) {
      const checked = validateFilePath(args.outputPath);
      if (!isAbsolute(args.outputPath) || !checked.valid || extname(args.outputPath).toLowerCase() !== `.${args.format}`) {
        return { success: false, retry: false, errorCode: 'invalid_output_path', error: checked.error || 'Use an absolute outputPath ending in the chosen format.' };
      }
      try {
        await fs.lstat(checked.normalized!);
        return { success: false, retry: false, errorCode: 'output_exists', error: 'Destination already exists; choose a new path. Nothing was overwritten.' };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (!ctx.bridge.exportNativeTranscript) return unavailable();
      const { content, ...metadata } = await ctx.bridge.exportNativeTranscript(args.clipId, args.format);
      await fs.writeFile(checked.normalized!, content, { flag: 'wx', mode: 0o600 });
      return { success: true, ...metadata, outputPath: checked.normalized, bytes: Buffer.byteLength(content, 'utf8') };
    },
  },
];
