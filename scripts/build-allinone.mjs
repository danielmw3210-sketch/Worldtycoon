import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const runtimeFile of ['server.js', 'package.json']) {
  const filePath = path.join(projectRoot, 'server', 'l2-solana', runtimeFile);
  if (!fs.existsSync(filePath)) throw new Error(`The bundled L2 runtime is incomplete: ${filePath}`);
}
const viteCli = path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js');
if (!fs.existsSync(viteCli)) throw new Error('Vite is not installed; run npm ci before building the All-in-One app.');

const result = spawnSync(process.execPath, [viteCli, 'build'], {
  cwd: projectRoot,
  env: { ...process.env, VITE_ENABLE_L2_EXPERIMENT: 'true' },
  stdio: 'inherit'
});
if (result.error) throw result.error;
if (result.status !== 0) process.exitCode = result.status ?? 1;
else if (process.argv.includes('--renderer-only')) process.exitCode = 0;
else {
  const builderCli = path.join(projectRoot, 'node_modules', 'electron-builder', 'cli.js');
  if (!fs.existsSync(builderCli)) throw new Error('electron-builder is not installed; run npm ci before packaging.');
  const target = process.platform === 'win32' ? ['--win', 'nsis'] : ['--dir'];
  const packageResult = spawnSync(process.execPath, [
    builderCli, '--config', 'electron-builder.allinone.cjs', ...target, '--publish', 'never'
  ], {
    cwd: projectRoot,
    env: { ...process.env, VITE_ENABLE_L2_EXPERIMENT: 'true' },
    stdio: 'inherit'
  });
  if (packageResult.error) throw packageResult.error;
  process.exitCode = packageResult.status ?? 1;
}
