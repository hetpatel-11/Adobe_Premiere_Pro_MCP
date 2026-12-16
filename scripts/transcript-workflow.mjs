#!/usr/bin/env node
// Exercise the actual MCP handlers locally without changing the installed MCP server.
import { PremiereProBridge } from '../dist/bridge/index.js';
import { PremiereProTools } from '../dist/tools/index.js';
const [command, ...rest] = process.argv.slice(2);
const methods = { status: 'get_transcript_status', transcribe: 'transcribe_clip', export: 'export_transcript' };
const args = {};
try {
  if (!methods[command]) throw new Error('Usage: transcript-workflow.mjs status | transcribe --clip-id ID | export --clip-id ID --format txt|json --output /new/file');
  for (let i = 0; i < rest.length; i += 2) {
    const key = { '--clip-id': 'clipId', '--format': 'format', '--output': 'outputPath' }[rest[i]];
    if (!key || !rest[i + 1] || Object.hasOwn(args, key)) throw new Error('Unknown, repeated or incomplete option.');
    args[key] = rest[i + 1];
  }
  const result = await new PremiereProTools(new PremiereProBridge()).executeTool(methods[command], args);
  console.log(JSON.stringify(result, null, 2));
  if (!result.success) process.exitCode = 1;
} catch (error) {
  console.error(error.message || String(error)); process.exitCode = 1;
}
