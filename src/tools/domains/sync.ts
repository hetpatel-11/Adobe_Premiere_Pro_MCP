/**
 * Audio-based clip synchronization (waveform matching).
 */
import { z } from 'zod';
import type { ToolContext, ToolModule } from '../context.js';
import { decodeAudio, findAlignment, SYNC_SAMPLE_RATE } from '../../utils/audio-sync.js';
import { moveClip } from './timeline.js';

export const syncTools: ToolModule[] = [
  {
    name: 'sync_clips_by_audio',
    description: 'Finds where a shorter clip\'s audio occurs inside a longer recording by waveform cross-correlation (downloads ffmpeg automatically on first use if missing), and returns the offset in seconds with a confidence score. By default it only analyses source files and changes nothing. Pass apply to move a timeline clip to referenceTimelineStart + offset, which happens only when confidence >= minConfidence. The reference must contain the clip: if the clip is the longer file, swap them.',
    inputSchema: z.object({
      referenceFile: z.string().describe('Absolute path to the longer recording that contains the clip\'s audio'),
      clipFile: z.string().describe('Absolute path to the shorter clip to locate'),
      probeStartSeconds: z.number().min(0).optional().describe('Where in the clip to start listening (default 0)'),
      probeSeconds: z.number().min(1).max(120).optional().describe('How much of the clip to match (default 20)'),
      minConfidence: z.number().min(0).max(1).optional().describe('Minimum confidence required to apply (default 0.5)'),
      apply: z.object({
        clipId: z.string().describe('Timeline clip ID of the clip to move'),
        referenceTimelineStart: z.number().optional().describe('Timeline time in seconds where the reference recording\'s first sample sits (default 0)')
      }).optional().describe('Move the timeline clip into sync when the match is confident')
    }),
    run: (ctx, args) => syncClipsByAudio(ctx, args),
  },
];

export async function syncClipsByAudio(ctx: ToolContext, args: any): Promise<any> {
  try {
    const probeStart = args.probeStartSeconds ?? 0;
    const probeSeconds = args.probeSeconds ?? 20;
    const minConfidence = args.minConfidence ?? 0.5;

    const [reference, probe] = await Promise.all([
      decodeAudio(args.referenceFile),
      decodeAudio(args.clipFile, { startSeconds: probeStart, durationSeconds: probeSeconds }),
    ]);
    const a = findAlignment(reference, probe);
    // Offset of the clip's first sample = match position minus where we started listening.
    const clipStartInReference = a.offsetSeconds - probeStart;
    const confident = a.confidence >= minConfidence;

    const result: any = {
      success: true,
      clipStartInReferenceSeconds: Number(clipStartInReference.toFixed(3)),
      confidence: Number(a.confidence.toFixed(3)),
      correlation: Number(a.score.toFixed(3)),
      peakRatio: Number(a.peakRatio.toFixed(2)),
      confident,
      referenceSeconds: Number((reference.length / SYNC_SAMPLE_RATE).toFixed(1)),
      applied: false,
    };
    if (!confident) {
      result.message = `No reliable match (confidence ${result.confidence} < ${minConfidence}). The clip may not be in this recording, or the audio is too quiet or different.`;
    }
    if (args.apply) {
      if (!confident) {
        result.success = false;
        result.error = result.message;
      } else {
        const target = (args.apply.referenceTimelineStart ?? 0) + clipStartInReference;
        if (target < 0) {
          result.success = false;
          result.error = `The clip would start at ${target.toFixed(3)}s, before the timeline start. Move the reference later (referenceTimelineStart) and retry.`;
        } else {
          const moved = await moveClip(ctx, args.apply.clipId, target);
          result.applied = !(moved && moved.success === false);
          result.timelineStartSeconds = Number(target.toFixed(3));
          result.move = moved;
          if (!result.applied) result.success = false;
        }
      }
    }
    return result;
  } catch (e: any) {
    return { success: false, error: e?.message ?? String(e) };
  }
}
