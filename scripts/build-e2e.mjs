/**
 * Builds an extension used only by browser tests, never packaged.
 * npm runs scripts with cmd.exe on Windows, which has no `NAME=value command`
 * form, so the environment is set here.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const BUILDS = {
  'provider-hosts': { MOTION_E2E_PROVIDER_HOSTS: '1', MOTION_BUILD_OUTDIR: 'dist-e2e-provider' },
  keychain: {
    MOTION_E2E_KEYCHAIN: '1',
    MOTION_E2E_PROVIDER_HOSTS: '1',
    MOTION_BUILD_OUTDIR: 'dist-e2e-keychain',
  },
};
const env = BUILDS[process.argv[2]];
if (!env) throw new Error(`Choose a test build: ${Object.keys(BUILDS).join(', ')}.`);

const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
const { status } = spawnSync(process.execPath, [vite, 'build'], {
  env: { ...process.env, ...env },
  stdio: 'inherit',
});
process.exit(status ?? 1);
