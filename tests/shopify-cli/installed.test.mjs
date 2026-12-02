import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const bin = process.env.SHOPIFY_CLI_MATRIX_BIN;
const version = process.env.SHOPIFY_CLI_MATRIX_VERSION;
const require = createRequire(import.meta.url);
const cli = require('../../index.js');

test(
  'installed CLI contract: help, validation output and locations',
  { skip: !bin },
  t => {
    assert.ok(cli.isSupportedVersion(version));
    const env = { ...process.env, CI: '1', SHOPIFY_CLI_NO_ANALYTICS: '1' };
    const run = args =>
      spawnSync(bin, args, {
        env,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 64 * 1024 * 1024,
      });
    const found = run(['version']);
    assert.equal(found.status, 0, found.stderr);
    assert.match(found.stdout, new RegExp(version.replace(/\./g, '\\.')));
    const help = run(['theme', 'delete', '--help']);
    assert.equal(help.status, 0, help.stderr);
    if (version.startsWith('3.')) assert.ok(!/--json\b/.test(help.stdout));
    if (version.startsWith('5.')) assert.ok(/--json\b/.test(help.stdout));
    const root = mkdtempSync(path.join(tmpdir(), 'cli-contract-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(path.join(root, 'snippets'));
    writeFileSync(
      path.join(root, '.theme-check.yml'),
      'extends: []\nLiquidHTMLSyntaxError:\n  enabled: true\n  severity: error\n'
    );
    for (const broken of [false, true]) {
      writeFileSync(
        path.join(root, 'snippets/fixture.liquid'),
        broken ? '{% if %}\n' : '{{ "ok" }}\n'
      );
      const result = run(
        cli.machineArgs(
          ['theme', 'check', '--path', root, '--fail-level', 'error'],
          version
        )
      );
      assert.equal(result.status, broken ? 1 : 0, result.stderr);
      const report = cli.normalizeThemeCheck(
        cli.parseShopifyResult(result.stdout, undefined, version)
      );
      assert.equal(report.valid, !broken);
      if (broken) {
        assert.ok(
          report.issues.some(
            issue =>
              issue.filePath.endsWith('fixture.liquid') &&
              issue.startRow === 1 &&
              issue.startColumn >= 1
          )
        );
        if (process.env.SHOPIFY_CLI_REPORT_OUT)
          writeFileSync(process.env.SHOPIFY_CLI_REPORT_OUT, result.stdout);
      }
    }
    // A required custom check must report on every release; 5.1+ skips it unless allowed.
    mkdirSync(path.join(root, 'theme_check'));
    writeFileSync(
      path.join(root, 'theme_check/fixture-custom-check.js'),
      `module.exports = { checks: [{ meta: { code: 'FixtureCustomCheck', name: 'Fixture custom check', docs: { description: 'Reports every slice filter.', recommended: true }, type: 'LiquidHtml', severity: 0, schema: {}, targets: [] }, create: context => ({ async LiquidFilter(node) { if (node.name === 'slice') context.report({ message: 'Fixture custom check', startIndex: node.position.start, endIndex: node.position.end }); } }) }] };\n`
    );
    writeFileSync(
      path.join(root, '.theme-check.yml'),
      'extends: []\nrequire:\n  - ./theme_check/fixture-custom-check.js\nFixtureCustomCheck:\n  enabled: true\n  severity: error\n'
    );
    writeFileSync(path.join(root, 'snippets/fixture.liquid'), '{{ "ok" | slice: 1 }}\n');
    const custom = run(
      cli.machineArgs(
        ['theme', 'check', '--path', root, '--fail-level', 'error'],
        version
      )
    );
    assert.equal(custom.status, 1, custom.stderr);
    assert.ok(
      cli
        .normalizeThemeCheck(cli.parseShopifyResult(custom.stdout, undefined, version))
        .issues.some(issue => issue.check === 'FixtureCustomCheck')
    );
  }
);
