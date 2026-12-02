import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import test from 'node:test';

const require = createRequire(import.meta.url);
const cli = require('../../index.js');
const spawn = require('cross-spawn');
const helper = require.resolve('../../bin/shopify-cli-launcher.js');
const pathKey =
  Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'PATH';

// The range bounds and each JSON contract: legacy v3, legacy v4, v5.
for (const version of ['3.94.3', '4.9.0', '4.9.6', '5.0.0', '5.1.0']) {
  test(`${version}: npm-style shim handles probing, captured output and inherited streams`, async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'shopify shim with spaces '));
    const oldPath = process.env[pathKey];
    const script = path.join(root, 'fixture.cjs');
    const calls = path.join(root, 'calls.jsonl');
    writeFileSync(
      script,
      `const fs=require('fs'); const args=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n'); if(args[0]==='version')console.log(${JSON.stringify(version)}); else if(args[0]==='fail'){console.log(JSON.stringify({error:{message:'fixture failure'}}));console.error('separate diagnostic');process.exit(1);}else console.log(JSON.stringify(args));`
    );
    writeFileSync(
      path.join(root, process.platform === 'win32' ? 'shopify.cmd' : 'shopify'),
      process.platform === 'win32'
        ? `@echo off\r\n"${process.execPath}" "%~dp0fixture.cjs" %*\r\n`
        : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`,
      { mode: 0o755 }
    );
    process.env[pathKey] = root + path.delimiter + oldPath;
    try {
      assert.equal(cli.assertShopifyCli(), version);
      assert.equal(cli.assertShopifyCli(), version);
      assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 1);
      const literal = 'spaces & echo untouched ^ %PATH% (value)';
      const result = await cli.captureShopify(['echo', literal], version);
      assert.equal(result.code, 0);
      assert.deepEqual(JSON.parse(result.stdout), ['echo', literal]);
      const failed = await cli.captureShopify(['fail'], version);
      assert.equal(failed.code, 1);
      assert.equal(JSON.parse(failed.stdout).error.message, 'fixture failure');
      assert.match(failed.stderr, /separate diagnostic/);
      const child = spawn(process.execPath, [helper, 'echo', literal]);
      let output = '';
      child.stdout.on('data', data => (output += data));
      const [code] = await once(child, 'close');
      assert.equal(code, 0);
      assert.deepEqual(JSON.parse(output), ['echo', literal]);
    } finally {
      process.env[pathKey] = oldPath;
      rmSync(root, { recursive: true, force: true });
    }
  });
}
