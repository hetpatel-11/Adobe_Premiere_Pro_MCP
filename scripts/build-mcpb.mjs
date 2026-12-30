import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { signatureProblems } from './verify-cep-signature.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = signatureProblems(join(root, 'cep-plugin'));
if (problems.length) throw new Error(`CEP panel signature is out of date: ${problems.join('; ')}. Run npm run sign:cep.`);
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const outputDirectory = join(root, 'release-artifacts');
const stagingDirectory = join(root, '.mcpb-staging');
const serverDirectory = join(stagingDirectory, 'server');
const outputPath = join(outputDirectory, `adobe-premiere-pro-mcp-${packageJson.version}.mcpb`);

const manifest = {
  manifest_version: '0.3',
  name: 'adobe-premiere-pro-mcp',
  display_name: 'Adobe Premiere Pro MCP',
  version: packageJson.version,
  description: 'Control Adobe Premiere Pro through MCP using the included CEP bridge.',
  long_description: 'A local MCP server for Adobe Premiere Pro. On first launch the bundle installs its CEP bridge for the current user. Restart Premiere Pro, open Window > Extensions > MCP Bridge (CEP), and start the bridge before requesting edits.',
  author: {
    name: 'hetpatel-11',
    url: 'https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP'
  },
  repository: {
    type: 'git',
    url: 'https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP.git'
  },
  documentation: 'https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP#install',
  support: 'https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP/issues',
  server: {
    type: 'node',
    entry_point: 'server/launcher.js',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server/launcher.js']
    }
  },
  tools_generated: true,
  keywords: ['adobe', 'premiere-pro', 'video-editing', 'mcp', 'ai'],
  license: 'MIT',
  compatibility: {
    platforms: ['darwin', 'win32'],
    runtimes: { node: '>=20.0.0' }
  }
};

const launcher = `import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { installPanel } from './install-panel.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const bridgeSource = join(root, 'cep-plugin');
const tempDirectory = process.env.PREMIERE_TEMP_DIR || join(process.platform === 'win32' ? (process.env.TEMP || process.env.TMP || 'C:/Temp') : '/tmp', 'premiere-mcp-bridge');

function signedPanel(target) {
  return existsSync(join(target, 'META-INF', 'signatures.xml'));
}

function installCepBridge() {
  mkdirSync(tempDirectory, { recursive: true });
  let target;
  if (process.platform === 'darwin') {
    target = join(homedir(), 'Library', 'Application Support', 'Adobe', 'CEP', 'extensions', 'MCPBridgeCEP');
    if (signedPanel(target) && !signedPanel(bridgeSource)) return;
    for (let version = 9; version <= 15; version += 1) {
      spawnSync('defaults', ['write', 'com.adobe.CSXS.' + version, 'PlayerDebugMode', '-bool', 'true'], { stdio: 'ignore' });
    }
  } else if (process.platform === 'win32') {
    target = join(process.env.APPDATA || homedir(), 'Adobe', 'CEP', 'extensions', 'MCPBridgeCEP');
    if (signedPanel(target) && !signedPanel(bridgeSource)) return;
    for (let version = 9; version <= 15; version += 1) {
      spawnSync('reg.exe', ['add', 'HKCU\\\\Software\\\\Adobe\\\\CSXS.' + version, '/v', 'PlayerDebugMode', '/t', 'REG_SZ', '/d', '1', '/f'], { stdio: 'ignore' });
    }
  } else {
    throw new Error('Adobe Premiere Pro MCP supports macOS and Windows only.');
  }

  if (!existsSync(bridgeSource)) throw new Error('The bundled CEP bridge is missing. Reinstall the MCP bundle.');
  installPanel(bridgeSource, target);
}

try {
  installCepBridge();
} catch (error) {
  process.stderr.write('Premiere Pro MCP setup failed: ' + (error instanceof Error ? error.message : String(error)) + '\\n');
  process.exit(1);
}

process.env.PREMIERE_TEMP_DIR = tempDirectory;
await import('./dist/index.js');
`;

await rm(stagingDirectory, { recursive: true, force: true });
await mkdir(serverDirectory, { recursive: true });
await cp(join(root, 'dist'), join(serverDirectory, 'dist'), { recursive: true });
await cp(join(root, 'cep-plugin'), join(serverDirectory, 'cep-plugin'), { recursive: true });
await cp(join(root, 'package.json'), join(serverDirectory, 'package.json'));
await cp(join(root, 'package-lock.json'), join(serverDirectory, 'package-lock.json'));
await cp(join(root, 'scripts', 'install-panel.mjs'), join(serverDirectory, 'install-panel.mjs'));
await writeFile(join(serverDirectory, 'launcher.js'), launcher);
await writeFile(join(stagingDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

await execFileAsync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--prefix', serverDirectory], {
  cwd: root,
  maxBuffer: 1024 * 1024
});
await mkdir(outputDirectory, { recursive: true });
await execFileAsync('npx', ['mcpb', 'validate', stagingDirectory], { cwd: root, maxBuffer: 1024 * 1024 });
await execFileAsync('npx', ['mcpb', 'pack', stagingDirectory, outputPath], { cwd: root, maxBuffer: 1024 * 1024 });
await execFileAsync('npx', ['mcpb', 'info', outputPath], { cwd: root, maxBuffer: 1024 * 1024 });

console.log(`MCPB bundle created: ${outputPath}`);
