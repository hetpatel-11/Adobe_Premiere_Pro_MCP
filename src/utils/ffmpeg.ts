/**
 * Locate ffmpeg, downloading a private copy on first use if the machine has none.
 *
 * Order: FFMPEG_PATH, `ffmpeg` on PATH, the cache, then a direct download of the
 * prebuilt static binary (the same release the ffmpeg-static package ships).
 * No npm, uv, bun or package manager is needed, only Node's built-in fetch.
 */
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { gunzipSync } from 'zlib';

const RELEASE = 'b6.1.1';
const BASE = process.env.PREMIERE_MCP_FFMPEG_URL || `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`;

let resolved: Promise<string> | undefined;

function works(bin: string): boolean {
  try { return spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; }
}

export function ffmpegCacheDir(): string {
  return process.env.PREMIERE_MCP_CACHE_DIR || join(homedir(), '.premiere-mcp', 'bin');
}

function cachedPath(): string {
  return join(ffmpegCacheDir(), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
}

async function download(): Promise<void> {
  const asset = `ffmpeg-${process.platform}-${process.arch}.gz`;
  const url = `${BASE}/${asset}`;
  let res: Response;
  try { res = await fetch(url); } catch (e: any) {
    throw new Error(`Could not download ffmpeg from ${url}: ${e?.message ?? e}. Install ffmpeg manually or set FFMPEG_PATH.`);
  }
  if (!res.ok) {
    throw new Error(`Could not download ffmpeg (${res.status} for ${asset}). Install ffmpeg manually or set FFMPEG_PATH.`);
  }
  const binary = gunzipSync(Buffer.from(await res.arrayBuffer()));
  mkdirSync(ffmpegCacheDir(), { recursive: true });
  const target = cachedPath();
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, binary);
  if (process.platform !== 'win32') chmodSync(tmp, 0o755);
  renameSync(tmp, target);
}

export function ensureFfmpeg(): Promise<string> {
  resolved ??= (async () => {
    const env = process.env.FFMPEG_PATH;
    if (env) {
      if (works(env)) return env;
      throw new Error(`FFMPEG_PATH is set to ${env} but it does not run.`);
    }
    if (works('ffmpeg')) return 'ffmpeg';
    const cached = cachedPath();
    if (existsSync(cached) && works(cached)) return cached;
    await download();
    if (!works(cached)) throw new Error('Downloaded ffmpeg could not be run on this machine. Install ffmpeg manually or set FFMPEG_PATH.');
    return cached;
  })().catch((e) => { resolved = undefined; throw e; });
  return resolved;
}
