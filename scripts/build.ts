// Builds the committed bundles with @openchamber/sdk's openchamber-guest-bundle
// script. OpenChamber installs the package as-is and never compiles TypeScript.
import { mkdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const bundler = resolve(root, 'node_modules', '@openchamber', 'sdk', 'scripts', 'bundle-guest.ts');

const targets = [
  { entry: 'src/panel/main.ts', out: 'panel/main.js', node: false },
  { entry: 'src/service/main.ts', out: 'service/main.js', node: true },
];

for (const target of targets) {
  const outPath = resolve(root, target.out);
  mkdirSync(resolve(outPath, '..'), { recursive: true });
  const result = Bun.spawnSync(
    [process.execPath, bundler, ...(target.node ? ['--node'] : []), target.entry, target.out],
    { cwd: root, stdout: 'inherit', stderr: 'inherit' },
  );
  if (result.exitCode !== 0) {
    console.error(`Failed to bundle ${target.entry}`);
    process.exit(result.exitCode ?? 1);
  }
  console.log(`${target.out}  ${(statSync(outPath).size / 1024).toFixed(1)} KB`);
}
