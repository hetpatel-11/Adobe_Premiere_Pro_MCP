#!/usr/bin/env node
// Read-only check of the UXP panel; needs no MCP client and no CEP panel.
import { PremiereProBridge } from '../dist/bridge/index.js';

try {
  console.log(JSON.stringify(await new PremiereProBridge().getNativeActiveSequence(30000), null, 2));
} catch (error) {
  console.error(error.message || String(error));
  process.exitCode = 1;
}
