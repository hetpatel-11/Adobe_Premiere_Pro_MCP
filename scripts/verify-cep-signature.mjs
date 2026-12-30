// Fails when cep-plugin/ no longer matches its signature. Premiere rejects a
// panel whose files changed after signing, so a stale signature must not ship.
// This checks digests only and needs no Adobe tool; sign-cep.mjs runs Adobe's
// full cryptographic verification when it signs.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function signatureProblems(panelDirectory) {
  const signaturePath = join(panelDirectory, 'META-INF', 'signatures.xml');
  if (!existsSync(signaturePath)) return ['META-INF/signatures.xml is missing'];
  const signed = new Map();
  const reference = /<Reference URI="([^"#]+)">([\s\S]*?)<\/Reference>/g;
  for (const [, uri, body] of readFileSync(signaturePath, 'utf8').matchAll(reference)) {
    signed.set(decodeURIComponent(uri), body.match(/<DigestValue>([\s\S]*?)<\/DigestValue>/)?.[1].replace(/\s/g, ''));
  }
  const problems = signed.size ? [] : ['signatures.xml lists no files'];
  const files = readdirSync(panelDirectory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => relative(panelDirectory, join(entry.parentPath ?? entry.path, entry.name)).split(sep).join('/'))
    .filter((file) => file !== 'META-INF/signatures.xml');
  for (const file of files) {
    if (!signed.has(file)) {
      problems.push(`${file} is not covered by the signature`);
    } else if (createHash('sha256').update(readFileSync(join(panelDirectory, file))).digest('base64') !== signed.get(file)) {
      problems.push(`${file} changed after signing`);
    }
  }
  for (const file of signed.keys()) {
    if (!files.includes(file)) problems.push(`${file} was signed but is missing`);
  }
  return problems;
}

// Real paths: npm often runs this through a linked directory, and import.meta.url
// is already resolved.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const problems = signatureProblems(process.argv[2] ? resolve(process.argv[2]) : join(root, 'cep-plugin'));
  if (problems.length) {
    console.error(`CEP panel signature is out of date:\n- ${problems.join('\n- ')}\nThe maintainer must run: npm run sign:cep`);
    process.exit(1);
  }
}
