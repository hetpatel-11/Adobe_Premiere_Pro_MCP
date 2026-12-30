/** Queue shared with the UXP panel. Separate from CEP: neither answers for the other. */
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface NativeActiveSequence {
  hostVersion: string;
  projectName: string;
  sequenceName: string | null;
}

export interface UxpCodeResult {
  success: boolean;
  hostVersion?: string;
  result?: unknown;
  error?: string;
  logs?: string[];
}

/** Must match connect() in uxp-plugin/bridge.js. */
export const UXP_QUEUE_DIR = join(homedir(), '.premiere-mcp-bridge', 'uxp');
/** How long the panel has to pick a request up before it counts as not connected. */
const PICKUP_MS = 8000;

/** The panel never took the request, so nothing ran. */
export class UxpNotConnectedError extends Error {}
/** The panel took the request and did not answer in time. It may still finish. */
export class UxpStillRunningError extends Error {}

export class UxpBridge {
  constructor(
    private readonly directory: string = UXP_QUEUE_DIR,
    private readonly pickupMs: number = PICKUP_MS,
  ) {}

  async getActiveSequence(timeoutMs = 10000): Promise<NativeActiveSequence> {
    const result = await this.request('get_active_sequence', {}, timeoutMs);
    if (!result || typeof result.hostVersion !== 'string' || typeof result.projectName !== 'string' ||
        !(result.sequenceName === null || typeof result.sequenceName === 'string')) {
      throw new Error('Invalid UXP active-sequence response.');
    }
    return result;
  }

  async runCode(code: string, timeoutMs = 60000): Promise<UxpCodeResult> {
    const result = await this.request('run_code', { code }, timeoutMs);
    if (typeof result?.success !== 'boolean') throw new Error('Invalid UXP code response.');
    return result;
  }

  private async request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 600000) {
      throw new Error('UXP timeout must be between 100 and 600000 ms.');
    }
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const command = join(this.directory, `uxp-command-${id}.json`);
    const staging = join(this.directory, `.uxp-command-${id}.tmp`);
    const response = join(this.directory, `uxp-response-${id}.json`);
    const startedAt = Date.now();
    const expiresAt = startedAt + timeoutMs;
    const pickupBy = startedAt + Math.min(this.pickupMs, timeoutMs);
    let pickedUp = false;
    try {
      await fs.writeFile(staging, JSON.stringify({ protocol: 1, id, method, expiresAt, ...params }), { mode: 0o600 });
      await fs.rename(staging, command);
      while (Date.now() < expiresAt) {
        const raw = await readIfPresent(response);
        // UXP File.write may become visible before its contents are complete, so
        // retry a torn read, but never accept a different request's reply.
        const parsed = raw === undefined ? undefined : parseJson(raw);
        if (parsed !== undefined) {
          if (parsed?.protocol !== 1 || parsed?.id !== id || typeof parsed?.ok !== 'boolean') {
            throw new Error('Invalid UXP response envelope.');
          }
          if (!parsed.ok) {
            throw new Error(`UXP ${parsed.error?.code || 'ERROR'}: ${parsed.error?.message || 'Request failed.'}`);
          }
          return parsed.result;
        }
        // The panel deletes the request before running it.
        if (!pickedUp) pickedUp = !(await exists(command));
        if (!pickedUp && Date.now() >= pickupBy) {
          pickedUp = !(await takeBack(command));
          if (!pickedUp) break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      // The panel may have taken it since the last look, so only a request we
      // still hold proves that nothing ran.
      if (!pickedUp && Date.now() >= expiresAt) pickedUp = !(await takeBack(command));
      if (pickedUp) throw new UxpStillRunningError(`Premiere accepted the request but did not answer within ${Math.round(timeoutMs / 1000)} s.`);
      throw new UxpNotConnectedError('UXP bridge timed out: the Premiere Pro MCP (UXP) panel is not connected.');
    } finally {
      await Promise.all([staging, command, response].map(file => fs.unlink(file).catch(() => {})));
    }
  }
}

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function parseJson(raw: string): any {
  try { return JSON.parse(raw); } catch { return undefined; }
}

/** True if the request was still waiting, and is now withdrawn. */
async function takeBack(file: string): Promise<boolean> {
  return fs.unlink(file).then(() => true, () => false);
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}
