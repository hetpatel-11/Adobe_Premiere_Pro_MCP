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

import { createHash } from 'node:crypto';

const RELEASE = 'b6.1.1';
// SHA-256 of compressed assets from the upstream GitHub release, including for mirrors.
const digests: Record<string, string> = {
  'darwin-arm64': '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
  'darwin-x64': '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
  'linux-arm': '64b115a12f0ab77c277e3c418aae8b40ef881e75e746a0e2d066a206b9bc5172',
  'linux-arm64': '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0',
  'linux-ia32': '169b27c078a8ecedb814cac67afccf15a9868d63e9d74ef86088adefaa500d00',
  'linux-x64': 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa',
  'win32-x64': '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
};
const BASE = process.env.PREMIERE_MCP_FFMPEG_URL || `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`;

let resolved: Promise<string> | undefined;

function works(bin: string): boolean {
  try { return spawnSync(bin, ['-version'], { stdio: 'ignore', timeout: 10000 }).status === 0; } catch { return false; }
}

export function ffmpegCacheDir(): string {
  return process.env.PREMIERE_MCP_CACHE_DIR || join(homedir(), '.premiere-mcp', 'bin');
}

function cachedPath(): string {
  return join(ffmpegCacheDir(), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
}

async function download(): Promise<void> {
  const platform = `${process.platform}-${process.arch}`;
  if (!digests[platform]) throw new Error(`No verified FFmpeg download for ${platform}. Set FFMPEG_PATH.`);
  const asset = `ffmpeg-${platform}.gz`;
  const url = `${BASE}/${asset}`;
  let res: Response;
  try { res = await fetch(url, { signal: AbortSignal.timeout(120000) }); } catch (e: any) {
    throw new Error(`Could not download ffmpeg from ${url}: ${e?.message ?? e}. Install ffmpeg manually or set FFMPEG_PATH.`);
  }
  if (!res.ok) {
    throw new Error(`Could not download ffmpeg (${res.status} for ${asset}). Install ffmpeg manually or set FFMPEG_PATH.`);
  }
  const archive = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== digests[platform]) {
    throw new Error(`FFmpeg checksum mismatch for ${asset}. Download discarded.`);
  }
  const binary = gunzipSync(archive, { maxOutputLength: 256 * 1024 * 1024 });
  mkdirSync(ffmpegCacheDir(), { recursive: true });
  const target = cachedPath();
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, binary, { flag: 'wx', mode: 0o600 });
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
