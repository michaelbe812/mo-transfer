# @mo-transfer/eslint-tooling

Executor `lint` für das `lint`-Target aller Projekte (`nx.json` → `targetDefaults` → `lint`, in `project.json` nur `"lint": {}`). Projekt `eslint-tooling` (`type:tooling`, `tooling:eslint-tooling`), ohne Abhängigkeit auf andere Tooling-Libs. Die Namensregeln (`blueprint/*`) liegen weiter in [`packages/tooling/eslint-rules`](../tooling/eslint-rules/README.md).

| Datei | Inhalt |
|---|---|
| `executors.json` | registriert `lint` (Implementation, Schema; bewusst kein Hasher, siehe unten) |
| `src/executors/lint/lint.js` | Engine-Wahl + Fallback, löscht `{}`, das der Lauf selbst angelegt hat |
| `src/executors/lint/run-in-process.js` | Engine `in-process` (Default): ESLints öffentliche Node-API (`ESLint` aus `eslint`) im Nx-Task-Prozess, wie `@nx/eslint:lint` |
| `src/executors/lint/suppressions.js` | Bulk Suppressions auf dem dokumentierten Dateiformat (ESLint 9 hat sie nur in der CLI, intern) |
| `src/executors/lint/run-cli.js` | Engine `cli`: ESLint-CLI im Kindprozess, Suppressions nativ (Referenz + Fallback) |
| `src/executors/lint/schema.json` | Optionen: `engine`, `fix`, `quiet`, `maxWarnings`, `lintFilePatterns`, `suppressAll`, `suppressRule`, `pruneSuppressions`, `passOnUnprunedSuppressions`, `suppressionsLocation` |

**Engines:** `engine: "auto"` (Default) nimmt in-process und fällt sofort auf die CLI zurück, wenn die ESLint-Major nicht durch die Vertragstests geprüft ist (`VERIFIED_MAJORS` in `run-in-process.js`) oder in-process unerwartet wirft (Warnung im Log). `in-process` ohne Fallback, `cli` nur CLI. Keine internen ESLint-Pfade.

**Tests** (`nx test eslint-tooling`): `lint.contract.spec.mjs` schickt jeden Fall (Suppress, Prune, Zähler über/unter, Warnings, quiet, maxWarnings, fix, suppressionsLocation, Konflikte, Teilpfade) durch die echte ESLint-CLI und in-process und vergleicht Exit-Code, stdout/stderr, `eslint-suppressions.json` byte-genau und die Quellen; dazu Fallback-Fälle und die genutzte öffentliche API. Ein ESLint-Major-Update lässt den Test „verified major“ immer fehlschlagen → Verhalten prüfen, `VERIFIED_MAJORS` erweitern. Mutationsprobe: 9 eingebaute Fehler, jeder macht mindestens einen Test rot.

**Cache:** gecacht inkl. `suppress*`/`prune` (`eslint-suppressions.json` ist Output). `fix` ist gecacht wie bei `@nx/eslint:lint`, zum sicheren Fixen `--skip-nx-cache`. Ein eigener Hasher („fix nie aus dem Cache“) kostete einen zusätzlichen Daemon-Roundtrip (~75 ms pro Nx-Aufruf), weil Nx Tasks mit eigenem Hasher außerhalb seines Hash-Bündels hasht. `src/**` (ohne Specs) ist `lint`-Input aller Projekte. Kein Build: Nx lädt das CJS direkt. Details: [`docs/eslint-suppressions.md`](../../docs/eslint-suppressions.md).

## Benchmark

Ohne Nx-Cache, ohne Generate-Tasks, M1 Max, abwechselnd gemessen, Median (Spanne). `@nx/eslint:lint` schlägt in 10 Projekten fehl (ignoriert die Suppressions), ist also nur als Tempo-Referenz dabei.

| Szenario | eslint-tooling (in-process) | `@nx/eslint:lint` | eslint-tooling `engine: cli` |
|---|---|---|---|
| 58 Projekte, parallel 3 (5×) | 26,69 s (25,32–27,13) | 26,29 s (25,91–26,89) | 29,27 s (28,40–30,05) |
| 58 Projekte, seriell (2×) | 65,61 s (65,13–66,08) | 65,72 s (65,59–65,85) | 72,89 s (72,57–73,21) |
| `shared-ui` (5×) | 2,03 s | 2,07 s | 2,16 s |
| `nx-metrics` (5×) | 2,32 s | 2,27 s | 2,45 s |
| `client` (5×) | 2,09 s | 2,02 s | 2,17 s |

Pro Task (Nx-Profil) Median-Δ zu `@nx/eslint:lint` 1,5–5,5 ms, also gleichauf; die Spannen überlappen in jedem Szenario. Die CLI-Engine kostet ~150 ms pro Task (zweiter Node-Prozess). Vorher außerdem gemessen: ein eigener Hasher +75 ms pro Nx-Aufruf (zusätzlicher Daemon-Roundtrip), `require('@nx/devkit')` im Hasher +120 ms – beides deshalb nicht mehr da.
