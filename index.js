const spawn = require('cross-spawn');
const execa = require('execa');
const spawnSync = spawn.sync;

// The adapters below read one JSON contract per major: legacy for 3 and 4, v5 for 5. Shopify CLI
// auto-upgrades within the installed major, so a release range is accepted rather than exact
// releases; a new major needs its own adapter first.
const SUPPORTED_RANGE = '3.94.3, 4.9.0 or later within v4, and any v5 release';
const INSTALL_TARGETS = { 3: '3.94.3', 4: '4', 5: '5' };
/** Stable releases only: a prerelease may change the JSON contract before its major ships. */
const isSupportedVersion = version => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version || '');
  if (!match) return false;
  const [major, minor] = match.slice(1, 3).map(Number);
  return version === '3.94.3' || (major === 4 && minor >= 9) || major === 5;
};
const checked = new Map();
const legacy = version => !version.startsWith('5.');
const installHelp = major => {
  const target = INSTALL_TARGETS[major];
  return `Supported Shopify CLI releases: ${SUPPORTED_RANGE}. ${target ? `To update within v${major}, run npm install -g @shopify/cli@${target}. ` : 'To install the current major, run npm install -g @shopify/cli@5. '}Use the package manager that owns your installation; do not replace a Homebrew installation with a competing npm global copy.`;
};

/**
 * From 5.1.0 Theme Check skips the custom checks its config requires (this theme's
 * `theme_check/*.js`) unless the operator allows them, and still reports the theme valid. Earlier
 * releases run them and reject the flag. An explicit `--[no-]allow-custom-checks` is kept.
 */
const customCheckArgs = (args, version) => {
  const [major, minor] = version.split('.').map(Number);
  return args[0] === 'theme' &&
    args[1] === 'check' &&
    major === 5 &&
    minor >= 1 &&
    !args.some(arg => /^--(no-)?allow-custom-checks$/.test(arg))
    ? ['--allow-custom-checks']
    : [];
};

/** Inspect the executable resolved through PATH, once per working directory. */
const assertShopifyCli = (cwd = process.cwd()) => {
  const key = JSON.stringify([cwd, process.env.PATH]);
  if (checked.has(key)) return checked.get(key);
  const result = spawnSync('shopify', ['version'], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, CI: '1', SHOPIFY_CLI_NO_ANALYTICS: '1' },
  });
  if (result.error?.code === 'ENOENT')
    throw new Error(`Shopify CLI was not found on PATH. ${installHelp()}`);
  if (result.error || result.status !== 0) {
    const detail = result.error?.code || result.signal || result.stderr?.trim();
    throw new Error(
      `Could not verify Shopify CLI (exit ${result.status ?? 'unknown'}). ${String(detail || '').slice(0, 1000)} ${installHelp()}`
    );
  }
  const match = result.stdout
    .trim()
    .match(/^(?:@shopify\/cli\/)?v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\s|$)/m);
  const version = match?.[1];
  if (!isSupportedVersion(version))
    throw new Error(
      `Unsupported Shopify CLI ${version || 'version output'}. ${installHelp(version?.split('.')[0])}`
    );
  // Theme-root DESIGN.md syncs from 4.8.4 (docs/design-md.md); stderr keeps the warning out of JSON output.
  if (version.startsWith('3.'))
    process.stderr.write(
      `Shopify CLI ${version} does not push or pull DESIGN.md; 4.8.4 and later do.\n`
    );
  checked.set(key, version);
  return version;
};

const machineArgs = (args, version) => [
  ...args,
  ...(args.includes('--json') || args.includes('--output')
    ? []
    : legacy(version) && args[0] === 'theme' && args[1] === 'check'
      ? ['--output', 'json']
      : ['--json']),
  ...(version.startsWith('3.') || args.includes('--no-input') ? [] : ['--no-input']),
  ...customCheckArgs(args, version),
];

/** Legacy Theme Check may append a known agent hint after the complete report. */
const parseShopifyResult = (stdout, environment, version = '5.0.1') => {
  let result;
  try {
    result = JSON.parse(
      legacy(version)
        ? stdout.replace(/^\s*<claude-code-hint\b[^>]*\/>\s*$/gm, '').trim()
        : stdout
    );
  } catch {
    throw new Error('Shopify CLI did not return one valid JSON document.');
  }
  if (
    !result ||
    typeof result !== 'object' ||
    (!legacy(version) && Array.isArray(result))
  )
    throw new Error('Shopify CLI returned an invalid result.');
  if (!legacy(version) && environment !== undefined && !result.error) {
    const entries = result.environments;
    if (
      !Array.isArray(entries) ||
      entries.length !== 1 ||
      entries[0]?.environment !== environment
    )
      throw new Error(
        `Shopify CLI did not return the requested environment: ${environment}.`
      );
    result = entries[0].error ? { error: entries[0].error } : entries[0].result;
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw new Error(`Shopify CLI returned no result for environment: ${environment}.`);
  }
  if (result.error)
    throw new Error(result.error.message || 'Shopify CLI returned a fatal error.');
  return result;
};

/** Internal report shape: flat issues and one-based positions for both contracts. */
const normalizeThemeCheck = report => {
  const issues = Array.isArray(report)
    ? report.flatMap(file => {
        if (typeof file?.path !== 'string' || !Array.isArray(file.offenses))
          throw new Error('Invalid legacy Theme Check report.');
        for (const severity of ['error', 'warning', 'info']) {
          if (
            file[`${severity}Count`] !==
            file.offenses.filter(issue => issue?.severity === severity).length
          )
            throw new Error('Theme Check counts do not match its offenses.');
        }
        return file.offenses.map(offense => {
          if (
            !['start_row', 'start_column', 'end_row', 'end_column'].every(key =>
              Number.isInteger(offense?.[key])
            )
          )
            throw new Error('Shopify Theme Check returned an invalid issue.');
          return {
            filePath: file.path,
            check: offense.check,
            severity: offense.severity,
            message: offense.message,
            startRow: Math.max(offense.start_row + 1, 1),
            startColumn: Math.max(offense.start_column + 1, 1),
            endRow: Math.max(offense.end_row + 1, 1),
            endColumn: Math.max(offense.end_column + 1, 1),
          };
        });
      })
    : report?.issues;
  if (
    !Array.isArray(issues) ||
    (!Array.isArray(report) && typeof report.valid !== 'boolean')
  )
    throw new Error('Shopify Theme Check returned no validation report.');
  for (const issue of issues) {
    if (
      typeof issue.filePath !== 'string' ||
      typeof issue.check !== 'string' ||
      typeof issue.message !== 'string' ||
      !['error', 'warning', 'info'].includes(issue.severity) ||
      !['startRow', 'startColumn', 'endRow', 'endColumn'].every(
        key => Number.isInteger(issue[key]) && issue[key] > 0
      )
    )
      throw new Error('Shopify Theme Check returned an invalid issue.');
  }
  if (!Array.isArray(report)) {
    for (const severity of ['error', 'warning', 'info']) {
      const count = report[`${severity}Count`];
      if (
        count !== undefined &&
        count !== issues.filter(issue => issue.severity === severity).length
      )
        throw new Error('Theme Check counts do not match its issues.');
    }
  }
  if (!Array.isArray(report) && report.valid === false && issues.length === 0)
    throw new Error('Shopify Theme Check returned a failed report without issues.');
  const errorCount = issues.filter(issue => issue.severity === 'error').length;
  return {
    valid: Array.isArray(report) ? errorCount === 0 : report.valid,
    issues,
    errorCount,
    warningCount: issues.filter(issue => issue.severity === 'warning').length,
    infoCount: issues.filter(issue => issue.severity === 'info').length,
  };
};

const normalizeThemeResult = (command, result, version) => {
  if (command === 'check') return normalizeThemeCheck(result);
  if (command === 'list') {
    const themes = legacy(version) ? result : result.themes;
    if (!Array.isArray(themes) || themes.some(theme => !/^\d+$/.test(String(theme?.id))))
      throw new Error('Shopify CLI returned an invalid themes array.');
    return { themes: themes.map(theme => ({ ...theme, id: String(theme.id) })) };
  }
  if (command === 'push' && !legacy(version)) {
    return result.theme?.id
      ? { ...result, theme: { ...result.theme, id: String(result.theme.id) } }
      : result;
  }
  if (command === 'push' && legacy(version)) {
    if (!result.theme?.id) throw new Error('Shopify CLI returned no uploaded theme.');
    const issues = Object.entries(result.theme.errors || {}).flatMap(
      ([filePath, messages]) => messages.map(message => ({ filePath, message }))
    );
    return {
      ...result,
      theme: { ...result.theme, id: String(result.theme.id) },
      status: result.theme.warning || issues.length ? 'partial' : 'success',
      issues,
    };
  }
  if (command === 'info' && legacy(version))
    return {
      ...result,
      developmentThemeId:
        result.development_theme_id == null ? null : String(result.development_theme_id),
    };
  return result;
};

/** Nonzero exits retain stdout so validation reports are not lost. */
const captureShopify = async (args, version = assertShopifyCli()) => {
  try {
    const { stdout, stderr } = await execa('shopify', args, {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 10 * 60 * 1000,
    });
    return { code: 0, stdout, stderr, version };
  } catch (error) {
    if (!Number.isInteger(error.exitCode) || error.signal || error.timedOut) {
      throw new Error(
        `Shopify ${args.slice(0, 2).join(' ')} could not complete (${error.code || error.signal || 'process failure'}).`
      );
    }
    return { code: error.exitCode, stdout: error.stdout, stderr: error.stderr, version };
  }
};

const runShopifyJson = async (args, environment) => {
  const version = assertShopifyCli();
  const plainDelete = legacy(version) && args[0] === 'theme' && args[1] === 'delete';
  const { code, stdout, stderr } = await captureShopify(
    plainDelete ? args : machineArgs(args, version),
    version
  );
  if (stderr) process.stderr.write(stderr);
  const result = plainDelete
    ? { status: 'success' }
    : normalizeThemeResult(
        args[1],
        parseShopifyResult(stdout, environment, version),
        version
      );
  if (code !== 0 || ['partial', 'cancelled', 'skipped'].includes(result.status)) {
    const issues = result.issues
      ?.map(issue => `${issue.filePath}: ${issue.message}`)
      .join('; ');
    const failure = new Error(
      `Shopify ${args.slice(0, 2).join(' ')} did not complete (status ${result.status || 'unknown'}, exit ${code}). ${issues || ''}`
    );
    failure.result = result;
    throw failure;
  }
  return result;
};

module.exports = {
  SUPPORTED_RANGE,
  isSupportedVersion,
  assertShopifyCli,
  customCheckArgs,
  machineArgs,
  parseShopifyResult,
  normalizeThemeCheck,
  normalizeThemeResult,
  captureShopify,
  runShopifyJson,
  runCli,
};

function runCli(args) {
  try {
    const version = assertShopifyCli();
    if (args.length) {
      const child = spawnSync('shopify', [...args, ...customCheckArgs(args, version)], {
        stdio: 'inherit',
      });
      if (child.error)
        throw new Error(`Could not start Shopify CLI: ${child.error.code}.`);
      if (child.signal) process.kill(process.pid, child.signal);
      else process.exitCode = child.status ?? 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
