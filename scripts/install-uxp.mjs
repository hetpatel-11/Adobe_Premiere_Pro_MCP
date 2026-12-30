#!/usr/bin/env node
// Packages uxp-plugin/ as a .ccx (a zip) and hands it to Adobe's own installer.
//   install-uxp.mjs                 install into Premiere
//   install-uxp.mjs --build <file>  only write the .ccx
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'uxp-plugin');

function crc32(data) {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

/** Fixed timestamps, so the same plugin always gives the same file. */
export function buildCcx(directory = source) {
  const files = readdirSync(directory).filter((name) => !name.startsWith('.')).sort();
  const parts = [];
  const index = [];
  let offset = 0;
  for (const name of files) {
    const data = readFileSync(join(directory, name));
    const packed = deflateRawSync(data);
    const label = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(0x5a21, 8); // 2025-01-01
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(label.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, label, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    index.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, label]));
    parts.push(local);
    offset += local.length;
  }
  const directoryBytes = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directoryBytes, end]);
}

/** Adobe's installer exits 0 even when it fails, so read what it printed. */
export function installFailure(output) {
  const status = /status\s*=\s*(-?\d+)/i.exec(output)?.[1];
  if (status === '-631') return 'Sign in to the Creative Cloud desktop app, then run this again.';
  if (/failed/i.test(output)) return `Adobe's plugin installer failed${status ? ` (status ${status})` : ''}. Install the .ccx from the GitHub release by double-clicking it instead.`;
  return null;
}

function adobeInstaller() {
  const upi = 'Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent';
  if (process.platform === 'darwin') return [`/Library/Application Support/Adobe/${upi}/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent`, '--install'];
  if (process.platform === 'win32') return [join(process.env.CommonProgramFiles ?? 'C:\\Program Files\\Common Files', 'Adobe', upi, 'UnifiedPluginInstallerAgent.exe'), '/install'];
  throw new Error('The UXP panel needs Premiere on macOS or Windows.');
}

function install() {
  const [installer, flag] = adobeInstaller();
  if (!existsSync(installer)) throw new Error('Adobe\'s plugin installer was not found. Install or update the Creative Cloud desktop app, then run this again.');
  const work = mkdtempSync(join(tmpdir(), 'premiere-mcp-uxp-'));
  try {
    const ccx = join(work, 'com.mcp.premiere.uxpbridge_premierepro.ccx');
    writeFileSync(ccx, buildCcx());
    const { stdout, stderr, status, error } = spawnSync(installer, [flag, ccx], { encoding: 'utf8', timeout: 180000 });
    if (error) throw error;
    const failure = installFailure(`${stdout}\n${stderr}`) ?? (status === 0 ? null : `Adobe's plugin installer exited with ${status}.`);
    if (failure) throw new Error(failure);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  // The panel and the server meet here; see uxp-plugin/bridge.js.
  mkdirSync(join(homedir(), '.premiere-mcp-bridge', 'uxp'), { recursive: true, mode: 0o700 });
  console.log('UXP panel installed. In Premiere 25.6 or newer, open Window > UXP Plugins > Premiere Pro MCP (UXP).');
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const [flag, output] = process.argv.slice(2);
    if (flag === '--build' && output) writeFileSync(resolve(output), buildCcx());
    else if (flag) throw new Error('Usage: install-uxp.mjs [--build <file.ccx>]');
    else install();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
