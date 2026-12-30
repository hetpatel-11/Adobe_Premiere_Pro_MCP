import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { UxpNotConnectedError, UxpStillRunningError } from '../../bridge/uxp.js';
import { runUxpCode, searchUxpApi } from '../../tools/domains/uxp.js';

const context = (run: () => Promise<unknown>) => ({ bridge: { runUxpCode: run } }) as never;

describe('search_uxp_api', () => {
  it.each([
    ['exportSequenceFrame', 'ExporterStatic.exportSequenceFrame'],
    ['Sequence', 'Sequence.'],
    ['executeTransaction', 'Project.executeTransaction'],
  ])('puts the best match for %s first', (query, expected) => {
    expect(searchUxpApi(query).matches[0].name.startsWith(expected)).toBe(true);
  });
  it('marks commands that were documented later', () => {
    expect(searchUxpApi('MogrtText.setText').matches[0]).toMatchObject({ since: '27.0.0' });
    expect(searchUxpApi('executeTransaction').matches[0]).not.toHaveProperty('since');
  });
});

describe('run_uxp_code', () => {
  it('passes a result through', async () => {
    await expect(runUxpCode(context(async () => ({ success: true, result: 3 })), 'x')).resolves.toEqual({ success: true, result: 3 });
  });
  it('separates code that never ran from code with an unknown outcome', async () => {
    const fail = (error: Error) => runUxpCode(context(async () => { throw error; }), 'x');
    await expect(fail(new UxpNotConnectedError('x'))).resolves.toMatchObject({ status: 'uxp_unavailable', retry: false, userActionRequired: true });
    await expect(fail(new UxpStillRunningError('x'))).resolves.toMatchObject({ status: 'unknown_outcome', retry: false });
  });
});

describe('UXP package', () => {
  it('holds every plugin file intact', () => {
    const work = mkdtempSync(join(tmpdir(), 'ccx-'));
    try {
      const file = join(work, 'plugin.ccx');
      const root = join(__dirname, '../../..');
      execFileSync(process.execPath, [join(root, 'scripts/install-uxp.mjs'), '--build', file]);
      const zip = readFileSync(file);
      const names: string[] = [];
      for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
        const packed = zip.readUInt32LE(at + 18);
        const length = zip.readUInt16LE(at + 26);
        const name = zip.toString('utf8', at + 30, at + 30 + length);
        const body = zip.subarray(at + 30 + length, at + 30 + length + packed);
        expect(inflateRawSync(body)).toEqual(readFileSync(join(root, 'uxp-plugin', name)));
        names.push(name);
        at += 30 + length + packed;
      }
      expect(names).toEqual(['bridge.js', 'index.html', 'manifest.json', 'mark.png', 'roundtrip.js', 'run-code.js']);
    } finally { rmSync(work, { recursive: true, force: true }); }
  });
});
