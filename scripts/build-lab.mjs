import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

const buildVariables = {
  NEXT_PUBLIC_GATEWAY_URL: 'ws://127.0.0.1:3347',
  NEXT_PUBLIC_GATEWAY_HTTP_URL: 'http://127.0.0.1:3347',
  NEXT_PUBLIC_SENTRY_DSN: '',
  SENTRY_DSN: '',
};

const toolchainVariables = new Set([
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES',
  'PROGRAMFILES(X86)', 'PROGRAMW6432', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'HOME', 'LANG', 'LC_ALL', 'XDG_CACHE_HOME',
]);

if (process.argv[2] === '--print-config') {
  console.log(JSON.stringify(buildVariables, null, 2));
} else {
  const require = createRequire(import.meta.url);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    toolchainVariables.has(name.toUpperCase())));
  const build = spawnSync(process.execPath, [require.resolve('next/dist/bin/next'), 'build', '--webpack'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...env, ...buildVariables },
    stdio: 'inherit',
  });
  if (build.error) console.error(build.error.message);
  process.exitCode = build.status ?? (build.signal ? 128 + (constants.signals[build.signal] ?? 0) : 1);
}
