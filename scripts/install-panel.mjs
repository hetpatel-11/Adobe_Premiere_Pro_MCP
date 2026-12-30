// Copies the CEP panel into Adobe's extensions folder and clears out files that
// are not part of it. Premiere can reject a signed panel when unsigned files sit
// beside it, and the archived premiere-pro-mcp package used this same folder.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function removeStale(source, target) {
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const installed = join(target, entry.name);
    const shipped = lstatSync(join(source, entry.name), { throwIfNoEntry: false });
    if (entry.isDirectory() && shipped?.isDirectory()) {
      removeStale(join(source, entry.name), installed);
    } else if (!entry.isFile() || !shipped?.isFile()) {
      // Also covers links and file/folder mismatches, which would break the copy
      // or send it to wherever the link points. rmSync never follows a link.
      rmSync(installed, { recursive: true, force: true });
    }
  }
}

export function installPanel(source, target) {
  if (!existsSync(join(source, 'CSXS', 'manifest.xml'))) throw new Error(`No CEP panel found at ${source}.`);
  const link = lstatSync(target, { throwIfNoEntry: false });
  if (link?.isSymbolicLink()) {
    // A developer link. Leave ours alone; drop any other without touching the
    // checkout it points to.
    if (existsSync(target) && realpathSync(target) === realpathSync(source)) return;
    unlinkSync(target);
  }
  mkdirSync(target, { recursive: true });
  // Clear first, then overwrite in place so a running panel keeps its folder.
  removeStale(source, target);
  cpSync(source, target, { recursive: true, force: true });
}

// Real paths: npm often runs this through a linked directory, and import.meta.url
// is already resolved.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [source, target] = process.argv.slice(2);
  if (!source || !target) throw new Error('Usage: install-panel.mjs <source> <target>');
  installPanel(resolve(source), resolve(target));
}
