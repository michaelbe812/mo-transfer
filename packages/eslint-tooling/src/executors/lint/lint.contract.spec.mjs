// Contract: the in-process engine behaves exactly like the ESLint CLI (the reference, suppressions native there).
// Every case runs on two identical fixture copies — once through the real CLI (`engine: "cli"`), once in-process —
// and compares exit code, stdout, stderr, eslint-suppressions.json (byte for byte) and the source files.
// An ESLint update that changes the CLI's suppression semantics, output or file layout fails here.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { lint } = require('./lint.js');

const workspaceRoot = join(import.meta.dirname, '../../../../..');

const FIXTURE = {
  'eslint.config.mjs': `export default [{
  files: ['**/*.js'],
  rules: { 'no-unused-vars': 'error', 'no-debugger': 'error', 'prefer-const': 'error', 'no-console': 'warn', eqeqeq: 'warn' },
}];
`,
  'src/a.js': "let unusedA = 1;\nlet unusedB = 2;\ndebugger;\nconsole.log('a');\n",
  'src/b.js': 'export const ok = 1;\nexport const same = ok == 1;\n',
  'src/sub/c.js': 'debugger;\n',
};

let root;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'eslint-tooling-contract-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let fixtureCount = 0;
function createFixture() {
  const dir = join(root, String(fixtureCount++));
  for (const [file, content] of Object.entries(FIXTURE)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

/** All files of the fixture (relative path → content), the config excluded. */
function snapshotFiles(dir) {
  const files = {};
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name !== 'eslint.config.mjs') files[relative(dir, path)] = readFileSync(path, 'utf-8');
    }
  };
  walk(dir);
  return files;
}

/** Absolute fixture paths and Node's own warnings out, trailing whitespace off. */
function normalize(text, dir) {
  return text
    .split(realpathSync(dir))
    .join('<dir>')
    .split('\n')
    .filter((line) => !line.startsWith('(node:') && !line.startsWith('(Use `node'))
    .join('\n')
    .trimEnd();
}

async function runCliEngine(options, dir) {
  const { spawn } = require('node:child_process');
  // runCli with piped stdio so the output can be compared; same args as the executor's CLI engine
  const { eslintArgs, eslintBin } = require('./run-cli.js');
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [eslintBin(workspaceRoot), ...eslintArgs(options)], { cwd: dir });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stdout: normalize(stdout, dir), stderr: normalize(stderr, dir) }));
  });
}

async function runInProcessEngine(options, dir) {
  let stdout = '';
  let stderr = '';
  const log = { info: (text) => (stdout += `${text}\n`), error: (text) => (stderr += `${text}\n`), warn: (text) => (stderr += `${text}\n`) };
  const code = await lint({ ...options, engine: 'in-process' }, { cwd: dir, workspaceRoot, log });
  return { code, stdout: normalize(stdout, dir), stderr: normalize(stderr, dir) };
}

/**
 * Runs the steps on a CLI copy and an in-process copy of the fixture, asserting equality after every step.
 * @param {Array<{ options?: object, before?: (dir: string) => void }>} steps
 */
async function expectSameBehaviour(steps) {
  const cliDir = createFixture();
  const inProcessDir = createFixture();
  const outcomes = [];
  for (const { options = {}, before } of steps) {
    before?.(cliDir);
    before?.(inProcessDir);
    const cli = await runCliEngine(options, cliDir);
    const inProcess = await runInProcessEngine(options, inProcessDir);
    expect({ ...inProcess, files: snapshotFiles(inProcessDir) }).toEqual({ ...cli, files: snapshotFiles(cliDir) });
    outcomes.push(cli);
  }
  return outcomes;
}

const addViolation = (dir) => writeFileSync(join(dir, 'src/a.js'), `${readFileSync(join(dir, 'src/a.js'), 'utf-8')}let unusedC = 3;\n`);
const fixDebugger = (dir) => writeFileSync(join(dir, 'src/sub/c.js'), 'export {};\n');
const deleteFile = (dir) => rmSync(join(dir, 'src/sub/c.js'));
const fixAll = (dir) => {
  writeFileSync(join(dir, 'src/a.js'), "console.log('a');\n");
  fixDebugger(dir);
};

describe('in-process engine ≡ ESLint CLI', () => {
  it('without baseline: errors reported, exit 1', async () => {
    const [run] = await expectSameBehaviour([{}]);
    expect(run.code).toBe(1);
  });

  it('suppressAll writes the baseline, warnings stay', async () => {
    const [suppress, plain] = await expectSameBehaviour([{ options: { suppressAll: true } }, {}]);
    expect([suppress.code, plain.code]).toEqual([0, 0]);
    expect(plain.stdout).toContain('no-console');
  });

  it('suppressRule: only the given rules', async () => {
    const runs = await expectSameBehaviour([{ options: { suppressRule: ['no-unused-vars'] } }, { options: { suppressRule: ['no-debugger', 'prefer-const'] } }, {}]);
    expect(runs.map((run) => run.code)).toEqual([1, 0, 0]);
  });

  it('count exceeded: all violations of the rule reported', async () => {
    const [, exceeded] = await expectSameBehaviour([{ options: { suppressAll: true } }, { before: addViolation }]);
    expect(exceeded.code).toBe(1);
  });

  it('fewer violations: unused suppressions fail (exit 2), passOnUnprunedSuppressions passes', async () => {
    const runs = await expectSameBehaviour([
      { options: { suppressAll: true } },
      { before: fixDebugger },
      { options: { passOnUnprunedSuppressions: true } },
    ]);
    expect(runs.map((run) => run.code)).toEqual([0, 2, 0]);
  });

  it('prune: lowers counts, drops fixed rules and deleted files', async () => {
    const runs = await expectSameBehaviour([
      { options: { suppressAll: true } },
      { before: (dir) => writeFileSync(join(dir, 'src/a.js'), "let unusedA = 1;\nconsole.log('a');\n"), options: { pruneSuppressions: true } },
      { before: deleteFile, options: { pruneSuppressions: true } },
      {},
    ]);
    expect(runs.map((run) => run.code)).toEqual([0, 0, 0, 0]);
  });

  it('prune to empty: file layout of an empty baseline', async () => {
    const runs = await expectSameBehaviour([{ options: { suppressAll: true } }, { before: fixAll, options: { pruneSuppressions: true } }]);
    expect(runs.map((run) => run.code)).toEqual([0, 0]);
  });

  it('suppress on a clean project writes an empty file', async () => {
    await expectSameBehaviour([{ before: fixAll, options: { suppressAll: true } }]);
  });

  it('quiet: errors only', async () => {
    await expectSameBehaviour([{ options: { quiet: true } }, { options: { suppressAll: true } }, { options: { quiet: true } }]);
  });

  it('maxWarnings: too many warnings fail, also with quiet', async () => {
    const runs = await expectSameBehaviour([
      { options: { suppressAll: true } },
      { options: { maxWarnings: 0 } },
      { options: { maxWarnings: 5 } },
      { options: { maxWarnings: 0, quiet: true } },
      { options: { maxWarnings: 0 }, before: addViolation },
    ]);
    expect(runs.map((run) => run.code)).toEqual([0, 1, 0, 1, 1]);
  });

  it('fix: same source changes, also quiet (errors only)', async () => {
    await expectSameBehaviour([{ options: { fix: true } }]);
    await expectSameBehaviour([{ options: { fix: true, quiet: true } }]);
    await expectSameBehaviour([{ options: { suppressAll: true } }, { options: { fix: true } }]);
  });

  it('suppressionsLocation: missing file fails, suppress creates it', async () => {
    const runs = await expectSameBehaviour([
      { options: { suppressionsLocation: 'baseline.json' } },
      { options: { suppressionsLocation: 'baseline.json', suppressAll: true } },
      { options: { suppressionsLocation: 'baseline.json' } },
    ]);
    expect(runs.map((run) => run.code)).toEqual([2, 0, 0]);
  });

  it('option conflicts: exit 2', async () => {
    for (const options of [
      { suppressAll: true, suppressRule: ['no-debugger'] },
      { suppressAll: true, pruneSuppressions: true },
      { suppressRule: ['no-debugger'], pruneSuppressions: true },
    ]) {
      const [run] = await expectSameBehaviour([{ options }]);
      expect(run.code).toBe(2);
    }
  });

  it('lintFilePatterns: subfolder only, keys relative to the project', async () => {
    await expectSameBehaviour([{ options: { lintFilePatterns: ['src/sub'], suppressAll: true } }, { options: { lintFilePatterns: ['src/sub'] } }, {}]);
  });
});

describe('fallback to the CLI', () => {
  const quietLog = () => {
    const warnings = [];
    const ignore = () => undefined;
    return { warnings, log: { info: ignore, error: ignore, warn: (text) => warnings.push(text) } };
  };
  const cli = async () => 42;

  it('in-process throws → CLI, with a warning', async () => {
    const { warnings, log } = quietLog();
    const code = await lint({}, { cwd: workspaceRoot, workspaceRoot, log }, { cli, inProcess: async () => { throw new Error('boom'); } });
    expect(code).toBe(42);
    expect(warnings.join()).toContain('falling back to the ESLint CLI: Error: boom');
  });

  it('ESLint API not loadable → CLI', async () => {
    const { warnings, log } = quietLog();
    const code = await lint({}, { cwd: workspaceRoot, workspaceRoot, log }, { cli, loadESLint: () => { throw new Error('no ESLint export'); } });
    expect(code).toBe(42);
    expect(warnings.join()).toContain('no ESLint export');
  });

  it('unverified ESLint major → CLI, in-process not even tried', async () => {
    const { warnings, log } = quietLog();
    const inProcess = async () => { throw new Error('must not run'); };
    const code = await lint({}, { cwd: workspaceRoot, workspaceRoot, log }, { cli, inProcess, loadESLint: () => ({ version: '10.0.0' }) });
    expect(code).toBe(42);
    expect(warnings.join()).toContain('ESLint 10.0.0 is not verified');
  });

  it('broken suppressions file: in-process throws, auto ends in the CLI (same exit code as plain CLI)', async () => {
    const dir = createFixture();
    writeFileSync(join(dir, 'eslint-suppressions.json'), '{ broken');
    const { warnings, log } = quietLog();
    const viaAuto = await lint({}, { cwd: dir, workspaceRoot, log }, { cli: (options, env) => require('./run-cli.js').runCli(options, { ...env, stdio: 'ignore' }) });
    const viaCli = await runCliEngine({}, dir);
    expect(warnings.join()).toContain('Failed to parse suppressions file');
    expect(viaAuto).toBe(viaCli.code);
    expect(viaAuto).not.toBe(0);
  });

  it('engine "in-process": no fallback, the error surfaces', async () => {
    const { log } = quietLog();
    await expect(lint({ engine: 'in-process' }, { cwd: workspaceRoot, workspaceRoot, log }, { cli, inProcess: async () => { throw new Error('boom'); } })).rejects.toThrow('boom');
  });

  it('engine "cli": CLI only', async () => {
    const inProcess = async () => { throw new Error('must not run'); };
    expect(await lint({ engine: 'cli' }, { cwd: workspaceRoot, workspaceRoot }, { cli, inProcess })).toBe(42);
  });
});

describe('installed ESLint', () => {
  const { ESLint } = require(require.resolve('eslint', { paths: [workspaceRoot] }));
  const { VERIFIED_MAJORS } = require('./run-in-process.js');

  it('is a major the contract above verified — after a major upgrade: re-run, check, extend VERIFIED_MAJORS', () => {
    expect(VERIFIED_MAJORS).toContain(Number(ESLint.version.split('.')[0]));
  });

  it('has the public API the in-process engine uses', async () => {
    for (const method of ['outputFixes', 'getErrorResults']) expect(typeof ESLint[method]).toBe('function');
    const engine = new ESLint({ cwd: createFixture(), ruleFilter: () => true, fix: () => true });
    for (const method of ['lintFiles', 'loadFormatter']) expect(typeof engine[method]).toBe('function');
    const [result] = await engine.lintFiles(['src/sub/c.js']);
    expect(result).toMatchObject({ filePath: expect.any(String), messages: expect.any(Array), suppressedMessages: expect.any(Array), errorCount: 1 });
  });

  it('CLI has the suppression flags (reference engine and fallback)', () => {
    const help = require('node:child_process').execFileSync(process.execPath, [require('./run-cli.js').eslintBin(workspaceRoot), '--help'], { encoding: 'utf-8' });
    for (const flag of ['--suppress-all', '--suppress-rule', '--prune-suppressions', '--pass-on-unpruned-suppressions', '--suppressions-location']) expect(help).toContain(flag);
  });
});

it('fixture copies are isolated', () => {
  expect(existsSync(join(createFixture(), 'eslint-suppressions.json'))).toBe(false);
});
