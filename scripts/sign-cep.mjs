// Signs cep-plugin/ in place, so npm, the MCPB bundle and a git checkout all
// carry the same signed panel. Run after any change to cep-plugin/, including
// the version bump in mcp-version.json, and commit the result.
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { signatureProblems } from './verify-cep-signature.mjs';

const TOOL_URL = 'https://raw.githubusercontent.com/Adobe-CEP/CEP-Resources/master/ZXPSignCMD/4.1.3/macOS/ZXPSignCmd';
const TOOL_SHA256 = 'bc773fae0b97416fc7a462e7dadcc00270428a9913480c9b78b5606ff1cfb095';
const TIMESTAMP_URL = 'http://timestamp.digicert.com';

if (process.platform !== 'darwin') throw new Error('Signing currently supports macOS only.');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const panel = join(root, 'cep-plugin');
const certificate = process.env.ZXP_CERT_PATH
  || join(homedir(), 'Library', 'Application Support', 'Adobe_Premiere_Pro_MCP', 'signing', 'premiere-mcp-self-signed.p12');
if (!existsSync(certificate)) {
  throw new Error(`No signing certificate at ${certificate}. Restore it, or run npm run create:self-signed-zxp-cert.`);
}

const work = mkdtempSync(join(tmpdir(), 'premiere-mcp-sign-'));
let password;
// Child-process errors quote the full command line, which contains the password.
function run(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const detail = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim() || `exit ${error.status}`;
    throw new Error(`${command.split('/').pop()} failed: ${password ? detail.replaceAll(password, '***') : detail}`);
  }
}

try {
  let tool = process.env.ZXP_SIGN_CMD;
  if (!tool) {
    const response = await fetch(TOOL_URL);
    if (!response.ok) throw new Error(`Could not download ZXPSignCmd: HTTP ${response.status}`);
    const binary = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(binary).digest('hex') !== TOOL_SHA256) {
      throw new Error('Downloaded ZXPSignCmd does not match the pinned checksum.');
    }
    tool = join(work, 'ZXPSignCmd');
    writeFileSync(tool, binary);
    chmodSync(tool, 0o700);
  }

  password = process.env.ZXP_CERT_PASSWORD
    || run('security', ['find-generic-password', '-s', 'adobe-premiere-pro-mcp-zxp-signing', '-a', 'certificate-password', '-w']).trim();

  const source = join(work, 'source');
  const archive = join(work, 'panel.zxp');
  const signed = join(work, 'signed');
  cpSync(panel, source, {
    recursive: true,
    filter: (path) => !/(^|\/)(META-INF|mimetype|\.DS_Store)$/.test(path.slice(panel.length)),
  });
  run(tool, ['-sign', source, archive, certificate, password, '-tsa', TIMESTAMP_URL]);
  run(tool, ['-verify', archive]);
  mkdirSync(signed);
  run('unzip', ['-q', archive, '-d', signed]);

  rmSync(join(panel, 'META-INF'), { recursive: true, force: true });
  cpSync(join(signed, 'META-INF'), join(panel, 'META-INF'), { recursive: true });
  cpSync(join(signed, 'mimetype'), join(panel, 'mimetype'));
  const problems = signatureProblems(panel);
  if (problems.length) throw new Error(`Signed panel failed verification: ${problems.join('; ')}`);
  console.log(`Signed CEP panel ${JSON.parse(readFileSync(join(panel, 'mcp-version.json'), 'utf8')).version}. Commit cep-plugin/.`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
