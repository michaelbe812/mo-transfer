// Bulk suppressions on the documented file format (https://eslint.org/docs/latest/use/suppressions):
// `{ "<file relative to cwd, posix>": { "<ruleId>": { "count": n } } }`.
//
// ESLint 9 implements this only inside its CLI (lib/cli.js → lib/services/suppressions-service.js, neither exported),
// the Node API knows no suppressions. This is an own implementation against the public LintResult shape, so the
// in-process engine (run-in-process.js) needs no internal ESLint path. Same semantics as ESLint's service — the
// contract tests (lint.contract.spec.mjs) run every case through the real ESLint CLI and compare output, exit code
// and the written file byte for byte.
const { existsSync } = require('fs');
const { readFile, writeFile } = require('fs/promises');
const { relative, resolve, sep, posix } = require('path');

/** Errors (severity 2) with a rule, counted per rule. Warnings are never suppressed. */
function countViolationsByRule(messages) {
  const totals = {};
  for (const message of messages) {
    if (message.severity === 2 && message.ruleId) {
      totals[message.ruleId] ??= { count: 0 };
      totals[message.ruleId].count++;
    }
  }
  return totals;
}

/** errorCount/warningCount/… of a LintResult, recomputed from its messages. */
function statsOf(messages) {
  const stats = { errorCount: 0, fatalErrorCount: 0, warningCount: 0, fixableErrorCount: 0, fixableWarningCount: 0 };
  for (const message of messages) {
    if (message.fatal || message.severity === 2) {
      stats.errorCount++;
      if (message.fatal) stats.fatalErrorCount++;
      if (message.fix) stats.fixableErrorCount++;
    } else {
      stats.warningCount++;
      if (message.fix) stats.fixableWarningCount++;
    }
  }
  return stats;
}

/**
 * JSON with sorted keys and ESLint's exact layout (json-stable-stringify-without-jsonify, space 2): an empty
 * object is `{\n}` at the top and `{\n  }` nested, unlike JSON.stringify. Byte-identical output keeps the file
 * stable in git and in the Nx cache whichever engine wrote it.
 */
function stableStringify(value, level = 0) {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const indent = '\n' + '  '.repeat(level);
  const entries = Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${indent}  ${JSON.stringify(key)}: ${stableStringify(value[key], level + 1)}`);
  return `{${entries.join(',')}${indent}}`;
}

class Suppressions {
  /** @param {{ filePath: string, cwd: string }} options */
  constructor({ filePath, cwd }) {
    this.filePath = filePath;
    this.cwd = cwd;
  }

  relativePath(filePath) {
    return relative(this.cwd, filePath).split(sep).join(posix.sep);
  }

  async load() {
    let data;
    try {
      data = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
    try {
      return JSON.parse(data);
    } catch (cause) {
      throw new Error(`Failed to parse suppressions file at ${this.filePath}`, { cause });
    }
  }

  save(suppressions) {
    return writeFile(this.filePath, stableStringify(suppressions));
  }

  /** Writes the current errors into the file — all rules, or only `rules`. */
  async suppress(results, rules) {
    const suppressions = await this.load();
    for (const result of results) {
      const file = this.relativePath(result.filePath);
      const violations = countViolationsByRule(result.messages);
      for (const ruleId in violations) {
        if (rules && !rules.includes(ruleId)) continue;
        suppressions[file] ??= {};
        suppressions[file][ruleId] = violations[ruleId];
      }
    }
    return this.save(suppressions);
  }

  /** Lowers counts / removes entries that no longer occur, drops entries of deleted files. */
  async prune(results) {
    const suppressions = await this.load();
    const { unused } = this.apply(results, suppressions);
    for (const file in unused) {
      if (!suppressions[file]) continue;
      for (const rule in unused[file]) {
        if (!suppressions[file][rule]) continue;
        if (suppressions[file][rule].count === unused[file][rule].count) delete suppressions[file][rule];
        else suppressions[file][rule].count -= unused[file][rule].count;
      }
      if (Object.keys(suppressions[file]).length === 0) delete suppressions[file];
    }
    for (const file of Object.keys(suppressions)) {
      if (!existsSync(resolve(this.cwd, file))) delete suppressions[file];
    }
    return this.save(suppressions);
  }

  /**
   * Per file and rule: violations ≤ count → all messages of that rule move to `suppressedMessages`; more → all are
   * reported (which one is new is unknown without lines). Returns cloned results plus the unused part of the file.
   */
  apply(results, suppressions) {
    const filtered = structuredClone(results);
    const unused = {};
    for (const result of filtered) {
      const file = this.relativePath(result.filePath);
      const fileSuppressions = suppressions[file];
      if (!fileSuppressions) continue;
      const violations = countViolationsByRule(result.messages);
      let suppressed = false;
      for (const ruleId in violations) {
        if (!fileSuppressions[ruleId]) continue;
        const allowed = fileSuppressions[ruleId].count;
        const actual = violations[ruleId].count;
        if (actual <= allowed) {
          const moved = result.messages.filter((message) => message.ruleId === ruleId);
          for (const message of moved) message.suppressions = [{ kind: 'file', justification: '' }];
          result.suppressedMessages = result.suppressedMessages.concat(moved);
          result.messages = result.messages.filter((message) => message.ruleId !== ruleId);
          suppressed = true;
        }
        if (actual < allowed) {
          unused[file] ??= {};
          unused[file][ruleId] = { count: allowed - actual };
        }
      }
      for (const ruleId in fileSuppressions) {
        if (violations[ruleId]) continue;
        unused[file] ??= {};
        unused[file][ruleId] = fileSuppressions[ruleId];
      }
      if (suppressed) Object.assign(result, statsOf(result.messages));
    }
    return { results: filtered, unused };
  }
}

module.exports = { Suppressions, countViolationsByRule, statsOf, stableStringify };
