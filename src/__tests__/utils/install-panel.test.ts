import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(__dirname, '../../../scripts/install-panel.mjs');

describe('CEP panel installer', () => {
  let root: string;
  let source: string;
  let target: string;
  const write = (dir: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
  };
  const install = () => execFileSync(process.execPath, [script, source, target], { stdio: 'pipe' });
  const link = (to: string) => symlinkSync(to, target, process.platform === 'win32' ? 'junction' : 'dir');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'install-panel-'));
    source = join(root, 'source');
    target = join(root, 'extensions', 'MCPBridgeCEP');
    write(source, { 'CSXS/manifest.xml': 'ours', 'index.html': 'ours' });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('replaces another panel, removing its leftovers at every level', () => {
    write(target, { 'index.html': 'theirs', 'host.jsx': 'x', '.debug': 'x', 'CSXS/extra.xml': 'x', 'lib/a.js': 'x' });
    write(join(root, 'extensions', 'OtherPanel'), { 'index.html': 'other' });
    install();
    expect(readdirSync(target).sort()).toEqual(['CSXS', 'index.html']);
    expect(readdirSync(join(target, 'CSXS'))).toEqual(['manifest.xml']);
    expect(readFileSync(join(target, 'index.html'), 'utf8')).toBe('ours');
    expect(existsSync(join(root, 'extensions', 'OtherPanel', 'index.html'))).toBe(true);
  });

  it('replaces a developer link without touching the checkout it points to', () => {
    const checkout = join(root, 'checkout');
    write(checkout, { 'index.html': 'theirs', 'host.jsx': 'work' });
    mkdirSync(join(root, 'extensions'));
    link(checkout);
    install();
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(checkout, 'index.html'), 'utf8')).toBe('theirs');
    expect(readFileSync(join(checkout, 'host.jsx'), 'utf8')).toBe('work');
  });

  it('removes a link inside the folder without following it', () => {
    const outside = join(root, 'outside');
    write(outside, { 'keep.txt': 'keep' });
    mkdirSync(target, { recursive: true });
    symlinkSync(outside, join(target, 'lib'), process.platform === 'win32' ? 'junction' : 'dir');
    install();
    expect(existsSync(join(target, 'lib'))).toBe(false);
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
  });

  it('keeps a developer link to this panel', () => {
    mkdirSync(join(root, 'extensions'));
    link(source);
    install();
    expect(lstatSync(target).isSymbolicLink()).toBe(true);
    expect(readdirSync(source).sort()).toEqual(['CSXS', 'index.html']);
  });

  it.each(['install-panel.mjs', 'verify-cep-signature.mjs'])('runs %s through a linked directory', (name) => {
    const linked = join(root, 'linked-scripts');
    symlinkSync(join(script, '..'), linked, process.platform === 'win32' ? 'junction' : 'dir');
    // Both must fail loudly here; exiting 0 would mean the script never ran.
    expect(() => execFileSync(process.execPath, [join(linked, name), join(root, 'nothing')], { stdio: 'pipe' })).toThrow();
  });

  it('changes nothing when the source panel is missing', () => {
    write(target, { 'index.html': 'theirs' });
    rmSync(source, { recursive: true });
    expect(install).toThrow();
    expect(readFileSync(join(target, 'index.html'), 'utf8')).toBe('theirs');
  });
});
