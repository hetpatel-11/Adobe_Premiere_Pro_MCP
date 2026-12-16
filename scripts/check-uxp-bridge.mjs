#!/usr/bin/env node
// Read-only native smoke test; no MCP client, CEP panel or editing commands required.
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { PremiereProBridge } from '../dist/bridge/index.js';
const base = process.platform === 'win32' ? process.env.TEMP || process.env.TMP || 'C:\\Temp' : '/tmp';
const directory = join(process.env.PREMIERE_TEMP_DIR || join(base, 'premiere-mcp-bridge'), 'uxp');
await mkdir(directory, { recursive: true, mode: 0o700 });
console.log(`UXP bridge folder: ${directory}`);
if (process.argv.includes('--prepare')) {
  console.log('Load the UXP panel, choose Connect bridge folder, and select the directory above. Then rerun without --prepare.');
} else {
  try {
    const result = await new PremiereProBridge().getNativeActiveSequence(30000);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message || String(error));
    process.exitCode = 1;
  }
}
