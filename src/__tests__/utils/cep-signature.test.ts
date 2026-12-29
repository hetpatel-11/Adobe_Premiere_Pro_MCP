import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(__dirname, '../../..');

function verify(panel: string): string {
  try {
    execFileSync(process.execPath, [join(root, 'scripts/verify-cep-signature.mjs'), panel], { stdio: 'pipe' });
    return 'valid';
  } catch (error) {
    return String((error as { stderr: Buffer }).stderr);
  }
}

// Exercises the checker, not the committed panel: contributors cannot re-sign,
// so a stale signature is caught at packaging time instead of failing their PRs.
describe('CEP signature check', () => {
  let panel: string;
  beforeEach(() => {
    panel = mkdtempSync(join(tmpdir(), 'cep-signature-'));
    writeFileSync(join(panel, 'index.html'), 'hello');
    cpSync(join(panel, 'index.html'), join(panel, 'META-INF', 'signatures.xml'), { recursive: true });
    writeFileSync(join(panel, 'META-INF', 'signatures.xml'),
      '<Reference URI="index.html"><DigestValue>LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=</DigestValue></Reference>');
  });
  afterEach(() => rmSync(panel, { recursive: true, force: true }));

  it('accepts files that match their signed digests', () => {
    expect(verify(panel)).toBe('valid');
  });
  it('rejects a file changed after signing', () => {
    appendFileSync(join(panel, 'index.html'), '\n');
    expect(verify(panel)).toContain('index.html changed after signing');
  });
  it('rejects a file added after signing', () => {
    writeFileSync(join(panel, 'extra.js'), '');
    expect(verify(panel)).toContain('extra.js is not covered by the signature');
  });
  it('rejects a signed file that is missing', () => {
    rmSync(join(panel, 'index.html'));
    expect(verify(panel)).toContain('index.html was signed but is missing');
  });
  it('rejects an unsigned panel', () => {
    rmSync(join(panel, 'META-INF'), { recursive: true });
    expect(verify(panel)).toContain('signatures.xml is missing');
  });
});
