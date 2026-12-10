// Executor `@mo-transfer/eslint-tooling:lint` — the `lint` target of every project (nx.json targetDefaults).
//
// Lints the project root like `eslint .` there (ESLint finds the flat config from the project root upwards:
// apps/client's own eslint.config.mjs, otherwise the root one), with bulk suppressions (eslint-suppressions.json).
// @nx/eslint:lint can't: ESLint 9's Node API knows no suppressions, it rejects the options ("Unknown options").
//
// Two engines, same behaviour (lint.contract.spec.mjs runs every case through both and compares):
// - in-process (default): ESLint's public Node API in the Nx task process, suppressions from suppressions.js —
//   as fast as @nx/eslint:lint. Used only for ESLint majors the contract tests verified (VERIFIED_MAJORS).
// - cli: the ESLint CLI in a child process, suppressions native — ~150 ms more per task (extra Node process).
// `engine: "auto"` takes in-process and falls back to the CLI on an unverified ESLint version or any unexpected
// in-process failure (missing API, changed result shape, …), with a warning. Config errors end up in the CLI too and
// fail there with ESLint's own message. Partial side effects are safe to repeat: fix, suppress and prune are
// idempotent.
//
// `suppressAll` / `suppressRule` / `pruneSuppressions` write the baseline. Every run is cacheable:
// eslint-suppressions.json is the target's output (nx.json), a cache hit restores it. `fix` is cached like with
// @nx/eslint:lint (no own hasher: Nx hashes tasks with a custom hasher outside its batch, one extra daemon
// round trip, ~75 ms per run); fixed sources are no output, so fix with --skip-nx-cache. ESLint writes an empty `{}` into every project it touches; a `{}` the run created is
// removed again (no file before, no file after — a hit restores that correctly). A file that existed before
// stays, even as `{}` after a prune: Nx restores outputs but never deletes a file that a cached run removed,
// so deleting it would leave a stale baseline behind on the next hit. See docs/eslint-suppressions.md.
const { existsSync, readFileSync, rmSync } = require('fs');
const { join } = require('path');
const { runCli } = require('./run-cli');
const { runInProcess, loadESLint, isVerifiedVersion } = require('./run-in-process');

const DEFAULT_SUPPRESSIONS = 'eslint-suppressions.json';
const toArray = (value) => (value === undefined ? [] : [].concat(value));
const consoleLog = { info: (text) => console.log(text), error: (text) => console.error(text), warn: (text) => console.warn(text) };

/** ESLint writes `{}` even when nothing is suppressed — remove it, but only if this run created it. */
function removeCreatedEmptySuppressions(file, existedBefore) {
  if (existedBefore || !existsSync(file)) return;
  const suppressions = JSON.parse(readFileSync(file, 'utf-8'));
  if (Object.keys(suppressions).length === 0) rmSync(file);
}

/**
 * Runs in `cwd` like the CLI child process: process.cwd() for configs/plugins that read it, and the resolved path
 * (symlinks, e.g. macOS /var → /private/var) for file paths in output and suppression keys.
 */
async function inProcessIn(cwd, run) {
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    return await run(process.cwd());
  } finally {
    process.chdir(previous);
  }
}

/**
 * Picks the engine and falls back to the CLI. Returns the ESLint exit code.
 * @param {object} options executor options
 * @param {{ cwd: string, workspaceRoot: string, log?: typeof consoleLog }} env
 * @param {{ inProcess?: typeof runInProcess, cli?: typeof runCli, loadESLint?: typeof loadESLint }} engines injectable for tests
 */
async function lint(options, env, engines = {}) {
  const { inProcess = runInProcess, cli = runCli, loadESLint: load = loadESLint } = engines;
  const { engine = 'auto', ...eslintOptions } = options;
  const log = env.log ?? consoleLog;
  if (engine === 'cli') return cli(eslintOptions, env);

  let ESLint;
  try {
    ESLint = load(env.workspaceRoot);
    if (engine === 'auto' && !isVerifiedVersion(ESLint.version)) {
      log.warn(`[eslint-tooling] ESLint ${ESLint.version} is not verified for the in-process engine (lint.contract.spec.mjs), using the ESLint CLI.`);
      return cli(eslintOptions, env);
    }
    return await inProcessIn(env.cwd, (cwd) => inProcess(eslintOptions, { ...env, cwd, log, ESLint }));
  } catch (error) {
    if (engine === 'in-process') throw error;
    log.warn(`[eslint-tooling] in-process ESLint failed, falling back to the ESLint CLI: ${error?.stack ?? error}`);
    return cli(eslintOptions, env);
  }
}

async function lintExecutor(options, context) {
  const projectRoot = join(context.root, context.projectsConfigurations.projects[context.projectName].root);
  const suppressionsFile = join(projectRoot, options.suppressionsLocation ?? DEFAULT_SUPPRESSIONS);
  const existedBefore = existsSync(suppressionsFile);

  const code = await lint(options, { cwd: projectRoot, workspaceRoot: context.root });

  if (options.suppressAll || toArray(options.suppressRule).length || options.pruneSuppressions) {
    removeCreatedEmptySuppressions(suppressionsFile, existedBefore);
  }
  return { success: code === 0 };
}

module.exports = lintExecutor;
module.exports.default = lintExecutor;
module.exports.lint = lint;
