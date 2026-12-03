// Executor `@mo-transfer/tooling-eslint-rules:lint` — the `lint` target of every project (nx.json targetDefaults).
//
// Runs the ESLint CLI in the project root (= `eslint .`), not the Node API like @nx/eslint:lint: bulk
// suppressions (eslint-suppressions.json) are CLI-only in ESLint 9, @nx/eslint:lint rejects the options
// ("Unknown options: suppressAll") and would report every suppressed error. ESLint finds the flat config
// from the project root upwards (apps/client's own eslint.config.mjs, otherwise the root one).
//
// `suppressAll` / `suppressRule` / `pruneSuppressions` write the baseline. Every run is cacheable:
// eslint-suppressions.json is the target's output (nx.json), a cache hit restores it (hasher.js: only `fix`
// is never cached). ESLint writes an empty `{}` into every project it touches; a `{}` the run created is
// removed again (no file before, no file after — a hit restores that correctly). A file that existed before
// stays, even as `{}` after a prune: Nx restores outputs but never deletes a file that a cached run removed,
// so deleting it would leave a stale baseline behind on the next hit. See docs/eslint-suppressions.md.
const { spawn } = require('child_process');
const { existsSync, readFileSync, rmSync } = require('fs');
const { dirname, join } = require('path');

const DEFAULT_SUPPRESSIONS = 'eslint-suppressions.json';
const toArray = (value) => (value === undefined ? [] : [].concat(value));

function eslintArgs(options) {
  const args = [...toArray(options.lintFilePatterns ?? '.')];
  if (options.fix) args.push('--fix');
  if (options.quiet) args.push('--quiet');
  if (options.maxWarnings !== undefined && options.maxWarnings >= 0) args.push('--max-warnings', String(options.maxWarnings));
  if (options.suppressAll) args.push('--suppress-all');
  for (const rule of toArray(options.suppressRule)) args.push('--suppress-rule', rule);
  if (options.pruneSuppressions) args.push('--prune-suppressions');
  if (options.passOnUnprunedSuppressions) args.push('--pass-on-unpruned-suppressions');
  // only a non-default location: with the flag ESLint fails when the file is missing (projects without baseline)
  if (options.suppressionsLocation && options.suppressionsLocation !== DEFAULT_SUPPRESSIONS) args.push('--suppressions-location', options.suppressionsLocation);
  return args;
}

/** ESLint writes `{}` even when nothing is suppressed — remove it, but only if this run created it. */
function removeCreatedEmptySuppressions(file, existedBefore) {
  if (existedBefore || !existsSync(file)) return;
  const suppressions = JSON.parse(readFileSync(file, 'utf-8'));
  if (Object.keys(suppressions).length === 0) rmSync(file);
}

async function lintExecutor(options, context) {
  const projectRoot = join(context.root, context.projectsConfigurations.projects[context.projectName].root);
  const suppressionsFile = join(projectRoot, options.suppressionsLocation ?? DEFAULT_SUPPRESSIONS);
  const existedBefore = existsSync(suppressionsFile);
  const eslintBin = join(dirname(require.resolve('eslint/package.json', { paths: [context.root] })), 'bin', 'eslint.js');

  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [eslintBin, ...eslintArgs(options)], { cwd: projectRoot, stdio: 'inherit' });
    child.on('error', (error) => {
      console.error(error);
      resolve(1);
    });
    child.on('close', (exitCode) => resolve(exitCode ?? 1));
  });

  if (options.suppressAll || toArray(options.suppressRule).length || options.pruneSuppressions) {
    removeCreatedEmptySuppressions(suppressionsFile, existedBefore);
  }
  return { success: code === 0 };
}

module.exports = lintExecutor;
module.exports.default = lintExecutor;
