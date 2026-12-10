# ESLint-Suppressions (Baseline)

Neue Lint-Regeln gehen sofort als `"error"` live, auch wenn der Bestand sie noch verletzt. Die vorhandenen Verstöße stehen als Baseline in `eslint-suppressions.json` (ESLint [Bulk Suppressions](https://eslint.org/docs/latest/use/suppressions), ab ESLint 9.24). `nx lint` schlägt nur fehl, wenn etwas dazukommt, und die Baseline schrumpft mit jedem Fix.

## Wie es funktioniert

- **Eine Datei pro Projekt**, neben der `project.json` (nur bei Projekten mit Baseline; ein Projekt, dessen Baseline per Prune leer wurde, behält `{}`). Jedes `lint`-Target läuft über den Executor `@mo-transfer/eslint-tooling:lint` (`packages/eslint-tooling`) (`nx.json` → `targetDefaults` → `lint`, in `project.json` nur `"lint": {}`). Er lintet den Projektordner wie `eslint .` dort und liest/schreibt `eslint-suppressions.json` daneben — per Default im Nx-Task-Prozess über ESLints öffentliche Node-API (Engines und Fallback: unten).
- **Inhalt: Zähler pro Datei und Regel**, keine Zeilen:
  ```json
  { "src/button.spec.ts": { "@typescript-eslint/explicit-function-return-type": { "count": 1 } } }
  ```
- **Nur Errors.** Regeln auf `"warn"` werden nie unterdrückt, eine Regel für die Baseline also erst auf `"error"` stellen.
- **Zähler überschritten:** ESLint meldet **alle** Verstöße dieser Regel in dieser Datei, nicht nur den neuen (welcher neu ist, weiß es ohne Zeilen nicht). Neue Dateien und Regeln ohne Eintrag: normal gemeldet.
- **Zähler unterschritten** (etwas gefixt): `nx lint` ist rot mit _„There are suppressions left that do not occur anymore“_. Absicht: der Fix kommt zusammen mit der kleineren Baseline (`pnpm lint:prune`) in den Commit, die Baseline wächst nie still zurück.

## Befehle

```sh
# Baseline für alle aktuellen Errors (z. B. nach dem Scharfschalten einer Regel)
pnpm lint:suppress                                   # = nx run-many -t lint --suppressAll
# nur bestimmte Regeln (wiederholbar) — vorzuziehen, damit nicht nebenbei echte neue Fehler in die Baseline rutschen
nx run-many -t lint --suppressRule=@typescript-eslint/explicit-function-return-type
# nach dem Fixen: Einträge, die nicht mehr vorkommen, entfernen
pnpm lint:prune                                      # = nx run-many -t lint --pruneSuppressions
# einzelnes Projekt / Auswahl
nx lint nx-metrics --pruneSuppressions
pnpm lint:prune --projects=nx-metrics,tooling-openapi
```

Optionen des Executors (`packages/eslint-tooling/src/executors/lint/schema.json`): `engine` (`auto`/`in-process`/`cli`), `fix`, `quiet`, `maxWarnings`, `lintFilePatterns` (Default `.`), `suppressAll`, `suppressRule`, `pruneSuppressions`, `passOnUnprunedSuppressions`, `suppressionsLocation`. Nach `suppressAll`/`suppressRule`/`pruneSuppressions` löscht er die leere `{}`-Datei, die ESLint in jedes berührte Projekt schreibt, aber nur, wenn es vorher keine Datei gab (Grund: Cache, unten).

## Workflow

1. Regel in `eslint.config.mjs` als `"error"` eintragen.
2. `pnpm lint:suppress --suppress-rule <regel>` (vorher ggf. Autofix: `nx run-many -t lint --fix --skip-nx-cache`, damit nichts Autofixbares in die Baseline geht).
3. Regel + `eslint-suppressions.json`-Dateien zusammen committen. CI (`nx affected -t lint`) ist grün, neuer Code muss die Regel einhalten.
4. Abbau nach und nach (z. B. „wer die Datei anfasst, räumt sie auf“): fixen, `pnpm lint:prune`, beides committen.

Stand der Baseline: `git ls-files '**/eslint-suppressions.json'` (Projekte ohne Datei oder mit `{}` haben keine Schulden).

## Nx

- **Cache/affected:** die Datei liegt im Projektordner, ist also über `default` Input von `lint` (eine geänderte Baseline invalidiert genau dieses Projekt). Aus `production` ausgenommen (`!{projectRoot}/eslint-suppressions.json`), `build` hängt nicht daran.
- **Alle Läufe sind gecacht, auch `suppressAll`/`suppressRule`/`pruneSuppressions`:** `eslint-suppressions.json` ist `outputs` des `lint`-Targets (`nx.json`), ein Treffer stellt die Datei wieder her. Das Ergebnis hängt nur an den Inputs: Quellen, Config, Overrides und der bisherige Stand der Datei (selbst Input). Auch `fix` ist gecacht, wie bei `@nx/eslint:lint`: geänderte Quelldateien sind kein Output. Ein Treffer ist nur möglich, wenn die Quellen exakt im Zustand vor einem früheren fix-Lauf sind (Revert, Remote-Cache), dann fixt er nichts und das nächste `lint` meldet es. Zum sicheren Fixen deshalb `--skip-nx-cache`. Kein eigener Hasher dagegen: Tasks mit eigenem Hasher hasht Nx außerhalb seines Bündels, ein zusätzlicher Daemon-Roundtrip (~75 ms pro Aufruf).
- **Warum `{}` nach Prune stehen bleibt:** Nx stellt Outputs wieder her, löscht aber keine Datei, die ein gecachter Lauf entfernt hatte. Ein Prune, der die Datei löscht, hinterließe beim nächsten Treffer die alte Baseline (dann rot: *suppressions left*). Deshalb löscht der Executor nur `{}`-Dateien, die der Lauf selbst angelegt hat (vorher keine Datei, nachher keine Datei: auch als Treffer korrekt). Ein schuldenfreies Projekt behält `{}`. Löschen per Hand ist unkritisch, ein normaler Lauf braucht keine Datei.
- **Nx-Daemon:** wird die Datei wenige Sekunden nach einem Nx-Lauf von außen geändert (Skript, `git checkout -- …`), kann der Daemon beim nächsten Treffer noch „existing outputs match the cache, left as is“ melden und die Datei stehen lassen (getestet: direkt danach ja, nach 10 s nicht; ohne Daemon nie). Gilt für alle Nx-Outputs. Folge ist ein lauter Fehler (*suppressions left*), kein stiller Durchlauf; Abhilfe: `--skip-nx-cache`.
- **`move`/`rename`:** die Generatoren verschieben alle Dateien eines Lib-Ordners; die Schlüssel sind relativ zum Projektordner und bleiben gültig. Eine **Datei** innerhalb eines Projekts umbenennen verliert dagegen ihren Eintrag, die Verstöße tauchen wieder auf (`pnpm lint:suppress --suppress-rule …` oder fixen).
- **Warum ein eigener Executor statt `@nx/eslint:lint`:** der Nx-Executor ruft die ESLint-Node-API auf, und die wendet mit ESLint 9 keine Suppressions an. Getestet (`shared-ui`, ESLint 9.39, Nx 23.1): ohne Option meldet er die unterdrückten Verstöße (rot), mit `suppressionsLocation`/`suppressAll` bricht er ab (_Invalid Options: Unknown options_). Auch die Node-API von ESLint 10 hilft nicht, `@nx/eslint:lint` setzt `applySuppressions` nicht. Zudem ist er deprecated (Entfernung in Nx 24).
- **Engines (`engine`, Default `auto`):** `in-process` nutzt wie `@nx/eslint:lint` die öffentliche `ESLint`-Klasse im Task-Prozess; die Suppressions wendet `suppressions.js` selbst an (dokumentiertes Dateiformat, keine internen ESLint-Pfade). `cli` startet die ESLint-CLI als Kindprozess (Suppressions nativ), kostet aber ~150 ms pro Task (zweiter Node-Prozess, ESLint + Config neu geladen). `auto` nimmt in-process und fällt sofort auf die CLI zurück, wenn die ESLint-Major nicht geprüft ist (`VERIFIED_MAJORS`) oder in-process unerwartet wirft (Warnung im Log). Vertragstests (`nx test eslint-tooling`) schicken jeden Fall durch die echte CLI und in-process und vergleichen Exit-Code, Ausgabe, Datei byte-genau und Quellen; sie schlagen bei einem ESLint-Major-Update in jedem Fall fehl (dann prüfen, `VERIFIED_MAJORS` erweitern). Benchmark: [`packages/eslint-tooling`](../packages/eslint-tooling/README.md#benchmark). Der eigene Executor bleibt explizit in `targetDefaults` und gilt für alle Projekte (Libs, `client`, `client-e2e`, Tooling); sein Code (`packages/eslint-tooling/src/**`) ist `lint`-Input.
- **`suppressionsLocation`:** `--suppressions-location` reicht der Executor nur bei abweichendem Pfad durch, mit dem Flag verlangt ESLint die Datei, Projekte ohne Baseline würden rot.
- **IDE:** das ESLint-Plugin der IDE kennt die Baseline nicht und zeigt die unterdrückten Verstöße weiter an. Das ist gewollt: beim Anfassen der Datei sieht man, was aufzuräumen ist.

## Aktuell scharfgeschaltet

| Regel                                                                                                           | Baseline beim Einführen                                                                                   |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@typescript-eslint/explicit-function-return-type` (`allowExpressions: true`, nur `.ts`, ohne generierten Code) | 147 Verstöße in 10 Projekten (größte: `nx-remote-cache-custom` 46, `tooling-openapi` 39, `nx-metrics` 34) |
