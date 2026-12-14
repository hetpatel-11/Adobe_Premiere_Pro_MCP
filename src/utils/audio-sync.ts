/**
 * Waveform alignment: find where a short clip's audio occurs inside a longer
 * recording using normalized cross-correlation (FFT, overlap-save).
 *
 * Audio is decoded to mono 4 kHz PCM with ffmpeg, which is plenty for
 * locating speech or music and keeps a two-hour recording near 115 MB.
 */
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';

export const SYNC_SAMPLE_RATE = 4000;

export interface AlignmentResult {
  /** Seconds into the reference where the clip's first sample sits. */
  offsetSeconds: number;
  /** Peak normalized correlation, 0..1. */
  score: number;
  /** Peak divided by the best peak found more than 0.5 s away; higher is clearer. */
  peakRatio: number;
  /** Combined 0..1 judgement used against minConfidence. */
  confidence: number;
}


let resolved: Promise<string> | undefined;

function works(bin: string): boolean {
  try { return spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; }
}

function cacheDir(): string {
  return process.env.PREMIERE_MCP_CACHE_DIR || join(homedir(), '.premiere-mcp', 'ffmpeg');
}

function cachedBinary(): string | undefined {
  try {
    const dir = cacheDir();
    const pkg = join(dir, 'node_modules', 'ffmpeg-static');
    if (!existsSync(pkg)) return undefined;
    const bin = join(pkg, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    return existsSync(bin) && works(bin) ? bin : undefined;
  } catch { return undefined; }
}

function installFfmpeg(): Promise<void> {
  return new Promise((resolve, reject) => {
    const dir = cacheDir();
    mkdirSync(dir, { recursive: true });
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const env = { ...process.env, PATH: `${dirname(process.execPath)}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}` };
    const child = spawn(npm, ['install', '--prefix', dir, 'ffmpeg-static', '--no-audit', '--no-fund', '--loglevel=error'],
      { env, shell: process.platform === 'win32' });
    let err = '';
    child.stderr?.on('data', (c: Buffer) => { err += c.toString(); });
    child.on('error', (e) => reject(new Error(`Could not run npm to install ffmpeg: ${e.message}`)));
    child.on('close', (code) => code === 0 ? resolve()
      : reject(new Error(`Automatic ffmpeg install failed (npm exit ${code}): ${err.trim().slice(-300)}`)));
  });
}

/**
 * Locate ffmpeg, installing a private copy on first use if none exists:
 * FFMPEG_PATH, then PATH, then the cache, then `npm install ffmpeg-static` into the cache.
 */
export function resolveFfmpeg(): Promise<string> {
  resolved ??= (async () => {
    const env = process.env.FFMPEG_PATH;
    if (env) {
      if (works(env)) return env;
      throw new Error(`FFMPEG_PATH is set to ${env} but it does not run.`);
    }
    if (works('ffmpeg')) return 'ffmpeg';
    const cached = cachedBinary();
    if (cached) return cached;
    await installFfmpeg();
    const fresh = cachedBinary();
    if (!fresh) throw new Error('ffmpeg was installed but its binary could not be run. Install ffmpeg manually or set FFMPEG_PATH.');
    return fresh;
  })().catch((e) => { resolved = undefined; throw e; });
  return resolved;
}

export function _resetFfmpegResolution(): void { resolved = undefined; }

export async function decodeAudio(
  file: string,
  opts: { startSeconds?: number; durationSeconds?: number; ffmpegPath?: string } = {}
): Promise<Float32Array> {
  const ffmpeg = opts.ffmpegPath || await resolveFfmpeg();
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-nostdin'];
    if (opts.startSeconds) args.push('-ss', String(opts.startSeconds));
    if (opts.durationSeconds) args.push('-t', String(opts.durationSeconds));
    args.push('-i', file, '-vn', '-ac', '1', '-ar', String(SYNC_SAMPLE_RATE), '-f', 'f32le', 'pipe:1');
    const child = spawn(ffmpeg, args);
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(new Error(e.code === 'ENOENT'
        ? 'ffmpeg could not be started. Install ffmpeg or set FFMPEG_PATH.'
        : `Could not start ffmpeg: ${e.message}`)));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg failed for ${file}: ${stderr.trim() || `exit ${code}`}`));
      const buf = Buffer.concat(chunks);
      const copy = new ArrayBuffer(buf.length - (buf.length % 4));
      new Uint8Array(copy).set(buf.subarray(0, copy.byteLength));
      resolve(new Float32Array(copy));
    });
  });
}

function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? -1 : 1);
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] = re[i]! / n; im[i] = im[i]! / n; }
}

/** Normalized cross-correlation score for every lag 0..ref.length-probe.length. */
export function correlate(reference: Float32Array, probe: Float32Array): Float32Array {
  const m = probe.length;
  const lags = reference.length - m + 1;
  if (m < SYNC_SAMPLE_RATE / 2) throw new Error('Clip audio is too short (under 0.5 s) to align.');
  if (lags < 1) throw new Error('The reference recording is shorter than the clip; swap the two files.');

  let size = 1 << 16;
  while (size < m * 4) size <<= 1;
  const step = size - m + 1;

  // Probe spectrum (conjugated) and energy.
  const pr = new Float64Array(size), pi = new Float64Array(size);
  let probeEnergy = 0;
  for (let i = 0; i < m; i++) { pr[i] = probe[i]!; probeEnergy += probe[i]! * probe[i]!; }
  if (probeEnergy < 1e-9) throw new Error('Clip audio is silent; nothing to align.');
  fft(pr, pi, false);
  for (let i = 0; i < size; i++) pi[i] = -pi[i]!;

  // Running energy of each reference window.
  const csum = new Float64Array(reference.length + 1);
  for (let i = 0; i < reference.length; i++) csum[i + 1] = csum[i]! + reference[i]! * reference[i]!;

  const scores = new Float32Array(lags);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let start = 0; start < lags; start += step) {
    re.fill(0); im.fill(0);
    const end = Math.min(reference.length, start + size);
    for (let i = start; i < end; i++) re[i - start] = reference[i]!;
    fft(re, im, false);
    for (let i = 0; i < size; i++) {
      const r = re[i]! * pr[i]! - im[i]! * pi[i]!;
      const q = re[i]! * pi[i]! + im[i]! * pr[i]!;
      re[i] = r; im[i] = q;
    }
    fft(re, im, true);
    const valid = Math.min(step, lags - start);
    for (let k = 0; k < valid; k++) {
      const lag = start + k;
      const e = csum[lag + m]! - csum[lag]!;
      scores[lag] = e > 1e-9 ? re[k]! / Math.sqrt(e * probeEnergy) : 0;
    }
  }
  return scores;
}

export function findAlignment(reference: Float32Array, probe: Float32Array): AlignmentResult {
  const scores = correlate(reference, probe);
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]!) best = i;
  const guard = Math.round(SYNC_SAMPLE_RATE * 0.5);
  let second = 0;
  for (let i = 0; i < scores.length; i++) {
    if (Math.abs(i - best) > guard && scores[i]! > second) second = scores[i]!;
  }
  const score = Math.max(0, scores[best]!);
  const peakRatio = second > 1e-6 ? score / second : 99;
  // Strong match: high score and clearly above every competing peak.
  const confidence = Math.max(0, Math.min(1, Math.min(1, score / 0.5) * Math.min(1, (peakRatio - 1) / 0.5)));
  return { offsetSeconds: best / SYNC_SAMPLE_RATE, score, peakRatio, confidence };
}
