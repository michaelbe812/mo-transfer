// In-process engine: ESLint's public Node API (`ESLint` class from `eslint`) in the Nx task process, like
// @nx/eslint:lint — no second Node process, which cost ~150 ms per task (README → Benchmark). Bulk suppressions come
// from suppressions.js, the CLI behaviour (options, output, exit code) is rebuilt from the public API only.
// Mirrors `eslint <patterns>` run in `cwd` (ESLint 9 lib/cli.js); lint.contract.spec.mjs checks it against the CLI.
const { existsSync } = require('fs');
const { resolve } = require('path');
const { Suppressions } = require('./suppressions');

/** ESLint majors the contract tests have verified. Any other version → CLI (lint.js), never a guess. */
const VERIFIED_MAJORS = [9];

const toArray = (value) => (value === undefined ? [] : [].concat(value));

/** The ESLint package of the workspace (as the CLI engine uses it), public entry point only. */
function loadESLint(workspaceRoot) {
  return require(require.resolve('eslint', { paths: [workspaceRoot] })).ESLint;
}

function isVerifiedVersion(version) {
  return VERIFIED_MAJORS.includes(Number(String(version).split('.')[0]));
}

/** Option conflicts the CLI rejects with exit 2 before linting. */
function optionConflict(options) {
  const suppressRule = toArray(options.suppressRule).length > 0;
  if (options.suppressAll && suppressRule) return 'The --suppress-all option and the --suppress-rule option cannot be used together.';
  if (options.suppressAll && options.pruneSuppressions) return 'The --suppress-all option and the --prune-suppressions option cannot be used together.';
  if (suppressRule && options.pruneSuppressions) return 'The --suppress-rule option and the --prune-suppressions option cannot be used together.';
  return undefined;
}

/**
 * Lints `cwd` like the ESLint CLI would there. Returns the CLI exit code: 0 ok, 1 lint errors / too many warnings,
 * 2 config or usage error, unused suppressions. Throws only on unexpected failures (lint.js then falls back).
 * @param {object} options executor options (schema.json)
 * @param {{ cwd: string, workspaceRoot: string, log: { info: (text: string) => void, error: (text: string) => void }, ESLint?: any }} env
 */
async function runInProcess(options, { cwd, workspaceRoot, log, ESLint = loadESLint(workspaceRoot) }) {
  const conflict = optionConflict(options);
  if (conflict) {
    log.error(conflict);
    return 2;
  }
  const suppressRules = toArray(options.suppressRule);
  const writesSuppressions = options.suppressAll || suppressRules.length > 0;
  const suppressionsFile = resolve(cwd, options.suppressionsLocation || 'eslint-suppressions.json');
  if (options.suppressionsLocation && !existsSync(suppressionsFile) && !writesSuppressions) {
    log.error('The suppressions file does not exist. Please run the command with `--suppress-all` or `--suppress-rule` to create it.');
    return 2;
  }

  const maxWarnings = options.maxWarnings ?? -1;
  const engine = new ESLint({
    cwd,
    fix: Boolean(options.fix) && (options.quiet ? (message) => message.severity === 2 : true),
    // CLI: in quiet mode warn-rules don't run at all, unless maxWarnings needs them
    ruleFilter: options.quiet && maxWarnings === -1 ? (rule) => rule.severity === 2 : () => true,
  });
  let results = await engine.lintFiles(toArray(options.lintFilePatterns ?? '.'));
  if (options.fix) await ESLint.outputFixes(results);

  let unused = {};
  if (writesSuppressions || options.pruneSuppressions || existsSync(suppressionsFile)) {
    const suppressions = new Suppressions({ filePath: suppressionsFile, cwd });
    if (writesSuppressions) await suppressions.suppress(results, options.suppressAll ? undefined : suppressRules);
    if (options.pruneSuppressions) await suppressions.prune(results);
    ({ results, unused } = suppressions.apply(results, await suppressions.load()));
  }

  const errorCount = results.reduce((sum, result) => sum + result.errorCount, 0);
  const warningCount = results.reduce((sum, result) => sum + result.warningCount, 0);
  const tooManyWarnings = maxWarnings >= 0 && warningCount > maxWarnings;
  const formatter = await engine.loadFormatter('stylish');
  const output = await formatter.format(
    options.quiet ? ESLint.getErrorResults(results) : results,
    tooManyWarnings ? { maxWarningsExceeded: { maxWarnings, foundWarnings: warningCount } } : {},
  );
  if (output) log.info(output);

  if (!errorCount && tooManyWarnings) log.error(`ESLint found too many warnings (maximum: ${maxWarnings}).`);
  if (!options.passOnUnprunedSuppressions && Object.keys(unused).length > 0) {
    log.error('There are suppressions left that do not occur anymore. Consider re-running the command with `--prune-suppressions`.');
    return 2;
  }
  return errorCount || tooManyWarnings ? 1 : 0;
}

module.exports = { runInProcess, loadESLint, isVerifiedVersion, VERIFIED_MAJORS };
