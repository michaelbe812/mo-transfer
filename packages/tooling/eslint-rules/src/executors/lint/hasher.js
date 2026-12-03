// Hasher des Executors `@mo-transfer/tooling-eslint-rules:lint` (executors.json → `hasher`).
//
// Gecacht wird jeder Lauf, auch die, die die Baseline schreiben (`suppressAll`, `suppressRule`,
// `pruneSuppressions`): eslint-suppressions.json ist Output des Targets (nx.json → targetDefaults → lint →
// `outputs`), ein Treffer stellt die Datei wieder her. Das Ergebnis hängt nur an den Inputs (Quellen, Config,
// Overrides, bisheriger Stand der Datei — sie liegt im Projektordner und ist damit selbst Input).
//
// Ausnahme `fix`: ESLint ändert dabei Quelldateien, die kein Output sind — ein Treffer spielte nur die alte
// Ausgabe ab und fixte nichts. `fix`-Läufe bekommen deshalb einen einmaligen Hash. Alle anderen Läufe:
// unverändert der Standard-Hash von Nx.
const { randomUUID } = require('crypto');
const { hashArray } = require('@nx/devkit');

async function lintHasher(task, context) {
  const hash = await context.hasher.hashTask(task, context.taskGraph, context.env);
  if (!task.overrides?.fix) return hash;
  return { ...hash, value: hashArray([hash.value, 'eslint:fix', randomUUID()]) };
}

module.exports = lintHasher;
module.exports.default = lintHasher;
