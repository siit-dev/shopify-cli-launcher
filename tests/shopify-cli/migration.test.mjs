import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const launcherPath = require.resolve('../../index.js');
const binPath = require.resolve('../../bin/shopify-cli-launcher.js');
const pathKey =
  Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'PATH';
const {
  SUPPORTED_RANGE,
  isSupportedVersion,
  machineArgs,
  parseShopifyResult,
  normalizeThemeCheck,
  normalizeThemeResult,
} = require(launcherPath);

const fixture = t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'shopify-v5-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  const script = path.join(bin, 'fixture.cjs');
  writeFileSync(
    script,
    `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CLI_CALLS, JSON.stringify(args) + '\\n');
if (args[0] === 'version') {
  console.log(process.env.CLI_VERSION);
  process.exit(Number(process.env.CLI_VERSION_EXIT));
}
console.log(process.env.CLI_OUTPUT);
console.error(process.env.CLI_DIAGNOSTICS || '');
process.exit(Number(process.env.CLI_EXIT));
`
  );
  writeFileSync(
    path.join(bin, process.platform === 'win32' ? 'shopify.cmd' : 'shopify'),
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "%~dp0fixture.cjs" %*\r\n`
      : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 }
  );
  const env = {
    ...process.env,
    [pathKey]: bin,
    CLI_CALLS: path.join(root, 'calls'),
    CLI_VERSION: '5.0.1',
    CLI_VERSION_EXIT: '0',
    CLI_EXIT: '0',
    CLI_OUTPUT: '{"themes":[]}',
  };
  const run = (args, extra = {}) =>
    spawnSync(process.execPath, args, {
      cwd: root,
      env: { ...env, ...extra },
      encoding: 'utf8',
    });
  const evaluate = (expression, extra = {}) =>
    run(
      [
        '-e',
        `Promise.resolve().then(() => ${expression}).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); if (error.result) console.log(JSON.stringify(error.result)); process.exitCode = 1; });`,
      ],
      extra
    );
  const calls = () =>
    readFileSync(env.CLI_CALLS, 'utf8').trim().split('\n').map(JSON.parse);
  return { root, run, evaluate, calls };
};

test('the supported range is 3.94.3, 4.9.0 and later within v4, and every stable v5 release', () => {
  for (const version of [
    '3.94.3',
    '4.9.0',
    '4.9.6',
    '4.10.0',
    '5.0.0',
    '5.1.0',
    '5.12.3',
  ])
    assert.equal(isSupportedVersion(version), true, version);
  for (const version of [
    '3.94.2',
    '3.95.0',
    '4.8.9',
    '6.0.0',
    '5.1.0-rc.1',
    '5.1',
    'unknown',
    undefined,
  ])
    assert.equal(isSupportedVersion(version), false, String(version));
});

test('the guard rejects missing, old, future, prerelease and failed version probes before running commands', t => {
  const f = fixture(t);
  for (const version of ['3.94.2', '4.8.9', '6.0.0', '5.1.0-rc.1', 'unknown']) {
    const result = f.run([binPath, 'theme', 'push'], { CLI_VERSION: version });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsupported Shopify CLI/);
    assert.ok(result.stderr.includes(SUPPORTED_RANGE));
  }
  assert.ok(f.calls().every(args => args[0] === 'version'));
  for (const [version, target] of [
    ['3.94.2', '3.94.3'],
    ['4.8.9', '4'],
    ['5.1.0-rc.1', '5'],
    ['6.0.0', '5'],
  ]) {
    const result = f.run([binPath], { CLI_VERSION: version });
    assert.ok(result.stderr.includes(`npm install -g @shopify/cli@${target}. `), version);
  }
  const missing = f.run([binPath], { [pathKey]: path.join(f.root, 'absent') });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not found on PATH/);
  const failed = f.run([binPath], { CLI_VERSION_EXIT: '1' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Could not verify/);
});

test('the guard accepts supported releases, caches the probe and preserves command exit codes', t => {
  const f = fixture(t);
  for (const [index, version] of [
    '3.94.3',
    '4.9.0',
    '4.9.6',
    '5.0.0',
    '5.1.0',
  ].entries()) {
    const result = f.evaluate(
      `(() => { const cli = require(${JSON.stringify(launcherPath)}); cli.assertShopifyCli(); cli.assertShopifyCli(); return 'ok'; })()`,
      { CLI_VERSION: version }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.calls().length, index + 1);
  }
  const failedCommand = f.run([binPath, 'theme', 'check'], { CLI_EXIT: '7' });
  assert.equal(failedCommand.status, 7);
});

test('Theme Check allows the custom checks from 5.1.0, which skips them by default', t => {
  assert.deepEqual(machineArgs(['theme', 'check'], '5.1.0'), [
    'theme',
    'check',
    '--json',
    '--no-input',
    '--allow-custom-checks',
  ]);
  for (const version of ['3.94.3', '4.9.6', '5.0.0'])
    assert.ok(
      !machineArgs(['theme', 'check'], version).includes('--allow-custom-checks')
    );
  assert.deepEqual(machineArgs(['theme', 'check', '--no-allow-custom-checks'], '5.1.0'), [
    'theme',
    'check',
    '--no-allow-custom-checks',
    '--json',
    '--no-input',
  ]);
  assert.ok(!machineArgs(['theme', 'push'], '5.1.0').includes('--allow-custom-checks'));
  const f = fixture(t);
  for (const [version, allowed] of [
    ['5.1.0', true],
    ['5.0.0', false],
  ]) {
    const result = f.run([binPath, 'theme', 'check', '-a'], { CLI_VERSION: version });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.calls().at(-1).includes('--allow-custom-checks'), allowed, version);
  }
});

test('named environments are unwrapped exactly and fatal errors remain failures', () => {
  assert.deepEqual(
    parseShopifyResult(
      '{"environments":[{"environment":"dev","result":{"themes":[]}}]}',
      'dev'
    ),
    { themes: [] }
  );
  assert.throws(
    () => parseShopifyResult('{"environments":[]}', 'dev'),
    /requested environment/
  );
  assert.throws(
    () =>
      parseShopifyResult('{"environments":[{"environment":"other","result":{}}]}', 'dev'),
    /requested environment/
  );
  assert.throws(
    () =>
      parseShopifyResult(
        '{"environments":[{"environment":"dev","error":{"message":"Denied"}}]}',
        'dev'
      ),
    /Denied/
  );
  assert.throws(() => parseShopifyResult('{"error":{"message":"No auth"}}'), /No auth/);
  assert.throws(() => parseShopifyResult('{}\n{}'), /one valid JSON document/);
});

test('normalization preserves legacy errors, clamps unknown positions and rejects unexpected reports', () => {
  const file = {
    path: '/theme/a.liquid',
    errorCount: 1,
    warningCount: 0,
    infoCount: 0,
    offenses: [
      {
        check: 'Syntax',
        severity: 'error',
        message: 'bad',
        start_row: -1,
        start_column: -1,
        end_row: 0,
        end_column: 2,
      },
    ],
  };
  const report = normalizeThemeCheck([file]);
  assert.equal(report.valid, false);
  assert.equal(report.issues[0].startRow, 1);
  assert.equal(report.issues[0].startColumn, 1);
  assert.equal(report.issues[0].endColumn, 3);
  assert.throws(() => normalizeThemeCheck({}), /no validation report/);
  assert.throws(() => normalizeThemeCheck([{}]), /Invalid legacy/);
  assert.deepEqual(normalizeThemeResult('list', [], '3.94.3'), { themes: [] });
});

test('shared normalization rejects inconsistent legacy counts before callers can see an empty report', () => {
  for (const offenses of [
    [],
    [
      {
        check: 'Syntax',
        severity: 'warning',
        message: 'bad',
        start_row: 0,
        start_column: 0,
        end_row: 0,
        end_column: 1,
      },
    ],
  ]) {
    assert.throws(
      () =>
        normalizeThemeCheck([
          {
            path: '/theme/a.liquid',
            offenses,
            errorCount: 1,
            warningCount: 0,
            infoCount: 0,
          },
        ]),
      /counts/
    );
  }
});

test('shared normalization rejects contradictory flat report counters', () => {
  assert.throws(
    () =>
      normalizeThemeCheck({
        valid: true,
        issues: [],
        errorCount: 1,
        warningCount: 0,
        infoCount: 0,
      }),
    /counts/
  );
});
