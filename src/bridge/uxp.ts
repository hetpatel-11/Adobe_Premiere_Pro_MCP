/** Opt-in, named native UXP operations. Never sends scripts to the CEP queue. */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface NativeActiveSequence {
  hostVersion: string;
  projectName: string;
  sequenceName: string | null;
}

export interface NativeClipIdentity {
  hostVersion: string;
  projectName: string;
  clipId: string;
  clipName: string;
}
export interface NativeTranscriptStatus extends NativeClipIdentity {
  hasTranscript: boolean;
  status: 'ready' | 'requested' | 'not_available' | 'failed';
  message: string;
  error?: string;
}
export interface NativeTranscriptionRequest extends NativeClipIdentity {
  status: 'requested' | 'already_exists';
  hasTranscript: boolean;
  message?: string;
}
export interface NativeTranscriptExport extends NativeClipIdentity {
  format: 'txt' | 'json';
  content: string;
  segmentCount: number;
  speakerCount: number;
  timing: 'source-relative';
  timestampFormat: string;
}
function identity(value: any): value is NativeClipIdentity {
  return !!value && ['hostVersion', 'projectName', 'clipId', 'clipName'].every(key => typeof value[key] === 'string') && value.clipId.length > 0;
}

export class UxpBridge {
  constructor(private readonly directory: string) {}

  async getActiveSequence(timeoutMs = 10000): Promise<NativeActiveSequence> {
    const result = await this.request('get_active_sequence', undefined, timeoutMs);
    if (!result || typeof result.hostVersion !== 'string' || typeof result.projectName !== 'string' ||
        !(result.sequenceName === null || typeof result.sequenceName === 'string')) throw new Error('Invalid UXP active-sequence response.');
    return result;
  }

  async getTranscriptStatus(clipId?: string, timeoutMs = 10000): Promise<NativeTranscriptStatus> {
    const result = await this.request('get_transcript_status', clipId === undefined ? {} : { clipId: this.clipId(clipId) }, timeoutMs);
    if (!identity(result) || typeof (result as any).hasTranscript !== 'boolean' ||
        !['ready', 'requested', 'not_available', 'failed'].includes((result as any).status)) throw new Error('Invalid UXP transcript status.');
    return result as NativeTranscriptStatus;
  }

  async transcribeClip(clipId: string, timeoutMs = 10000): Promise<NativeTranscriptionRequest> {
    const result = await this.request('transcribe_clip', { clipId: this.clipId(clipId) }, timeoutMs);
    if (!identity(result) || !['requested', 'already_exists'].includes((result as any).status) || typeof (result as any).hasTranscript !== 'boolean') throw new Error('Invalid UXP transcription response.');
    return result as NativeTranscriptionRequest;
  }

  async exportTranscript(clipId: string, format: 'txt' | 'json', timeoutMs = 30000): Promise<NativeTranscriptExport> {
    if (!['txt', 'json'].includes(format)) throw new Error('Transcript format must be txt or json.');
    const result = await this.request('export_transcript', { clipId: this.clipId(clipId), format }, timeoutMs);
    if (!identity(result) || (result as any).format !== format || typeof (result as any).content !== 'string' || !(result as any).content.trim() ||
        !Number.isInteger((result as any).segmentCount) || (result as any).segmentCount < 1 || !Number.isInteger((result as any).speakerCount) || (result as any).speakerCount < 0 ||
        (result as any).timing !== 'source-relative') throw new Error('Invalid UXP transcript export.');
    return result as NativeTranscriptExport;
  }

  private clipId(value: string): string {
    if (typeof value !== 'string' || !value.trim() || value.includes('\u0000')) throw new Error('A native clipId from get_transcript_status is required.');
    return value;
  }

  private async request(method: string, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<any> {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
      throw new Error('UXP timeout must be between 100 and 60000 ms.');
    }
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const command = join(this.directory, `uxp-command-${id}.json`);
    const staging = join(this.directory, `.uxp-command-${id}.tmp`);
    const response = join(this.directory, `uxp-response-${id}.json`);
    const expiresAt = Date.now() + timeoutMs;
    let invalidResponse = '';
    try {
      await fs.writeFile(staging, JSON.stringify({ protocol: 1, id, method, expiresAt, ...(params === undefined ? {} : { params }) }), { mode: 0o600 });
      await fs.rename(staging, command);
      while (Date.now() < expiresAt) {
        let raw: string | undefined;
        try {
          raw = await fs.readFile(response, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (raw !== undefined) {
          let parsed;
          // UXP File.write may become visible before its contents are complete.
          // Retry a torn JSON read, but never accept a different request's reply.
          try { parsed = JSON.parse(raw); } catch { invalidResponse = 'Incomplete or invalid JSON response.'; }
          if (parsed !== undefined) {
            if (parsed?.protocol !== 1 || parsed?.id !== id || typeof parsed?.ok !== 'boolean') {
              throw new Error('Invalid UXP response envelope.');
            }
            if (!parsed.ok) {
              throw new Error(`UXP ${parsed.error?.code || 'ERROR'}: ${parsed.error?.message || 'Request failed.'}`);
            }
            return parsed.result;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error(invalidResponse || `UXP bridge timed out. Open MCP Transcripts and connect its native bridge to ${this.directory}. CEP does not answer native UXP requests.`);
    } finally {
      await Promise.all([staging, command, response].map(file => fs.unlink(file).catch(() => {})));
    }
  }
}
