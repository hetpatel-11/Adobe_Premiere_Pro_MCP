/** Opt-in, read-only native UXP queue. Never sends scripts to the CEP queue. */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface NativeActiveSequence {
  hostVersion: string;
  projectName: string;
  sequenceName: string | null;
}

export class UxpBridge {
  constructor(private readonly directory: string) {}

  async getActiveSequence(timeoutMs = 10000): Promise<NativeActiveSequence> {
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
      await fs.writeFile(staging, JSON.stringify({ protocol: 1, id, method: 'get_active_sequence', expiresAt }), { mode: 0o600 });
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
            const result = parsed.result;
            if (!result || typeof result.hostVersion !== 'string' || typeof result.projectName !== 'string' ||
                !(result.sequenceName === null || typeof result.sequenceName === 'string')) {
              throw new Error('Invalid UXP active-sequence response.');
            }
            return result;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error(invalidResponse || `UXP bridge timed out. Open MCP Transcripts and connect its read-only bridge to ${this.directory}. CEP does not answer native UXP requests.`);
    } finally {
      await Promise.all([staging, command, response].map(file => fs.unlink(file).catch(() => {})));
    }
  }
}
