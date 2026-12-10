// CLI engine: the ESLint CLI in a child process (`eslint <patterns>` in `cwd`). Bulk suppressions are native there.
// Reference behaviour and fallback of the in-process engine (lint.js), ~150 ms slower per task (extra Node process).
const { spawn } = require('child_process');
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

/** The ESLint bin of the workspace (declared in its package.json `bin`). */
function eslintBin(workspaceRoot) {
  const packageJson = require.resolve('eslint/package.json', { paths: [workspaceRoot] });
  return join(dirname(packageJson), require(packageJson).bin.eslint);
}

/**
 * @param {object} options executor options (schema.json)
 * @param {{ cwd: string, workspaceRoot: string, stdio?: import('child_process').StdioOptions }} env
 * @returns {Promise<number>} exit code of the CLI
 */
function runCli(options, { cwd, workspaceRoot, stdio = 'inherit' }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [eslintBin(workspaceRoot), ...eslintArgs(options)], { cwd, stdio });
    child.on('error', (error) => {
      console.error(error);
      resolve(1);
    });
    child.on('close', (exitCode) => resolve(exitCode ?? 1));
  });
}

module.exports = { runCli, eslintArgs, eslintBin };
