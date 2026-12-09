# @mo-transfer/eslint-tooling

Executor `lint` für das `lint`-Target aller Projekte (`nx.json` → `targetDefaults` → `lint`, in `project.json` nur `"lint": {}`). Projekt `eslint-tooling` (`type:tooling`, `tooling:eslint-tooling`), ohne Abhängigkeit auf andere Tooling-Libs. Die Namensregeln (`blueprint/*`) liegen weiter in [`packages/tooling/eslint-rules`](../tooling/eslint-rules/README.md).

| Datei | Inhalt |
|---|---|
| `executors.json` | registriert `lint` (Implementation, Hasher, Schema) |
| `src/executors/lint/lint.js` | ESLint-CLI im Projektordner (= `eslint .`) statt Node-API wie `@nx/eslint:lint`: nur die CLI kennt in ESLint 9 Bulk Suppressions (`eslint-suppressions.json` pro Projekt). Löscht `{}`, das der Lauf selbst angelegt hat |
| `src/executors/lint/hasher.js` | Standard-Hash von Nx, nur `fix` bekommt einen einmaligen Hash (nie aus dem Cache) |
| `src/executors/lint/schema.json` | Optionen: `fix`, `quiet`, `maxWarnings`, `lintFilePatterns`, `suppressAll`, `suppressRule`, `pruneSuppressions`, `passOnUnprunedSuppressions`, `suppressionsLocation` |

Gecacht inkl. `suppress*`/`prune` (`eslint-suppressions.json` ist Output des Targets). `src/**` ist `lint`-Input aller Projekte. Kein Build: Nx lädt das CJS direkt, aufgelöst über den Workspace-Link in der Root-`package.json`. Details: [`docs/eslint-suppressions.md`](../../docs/eslint-suppressions.md).
