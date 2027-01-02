# Seedmancer

App de notes auto-hébergée. Le cahier des charges est dans `docs/cahier-des-charges.md`, la synchro dans `docs/synchro.md`, l'accès des IA dans `docs/mcp.md`. Lire les deux avant de toucher au journal.

## Règles

- **Ne jamais perdre une note.** Tout changement de `local.ts`, `sync.ts` ou `store.ts` vient avec un test de coupure.
- L'auteur d'un changement est déduit du jeton par le serveur, jamais lu dans la requête.
- Une IA propose, l'utilisateur décide. Une IA ne purge jamais et ne lit pas une note « locale uniquement ».
- Toute lecture par une IA passe par `Store.search` ou `Store.readable`, avec l'espace de sa clé.
- Ne jamais retirer un type de bloc de `packages/editor` : Yjs effacerait ces blocs des notes existantes. En ajouter un oblige à augmenter `SCHEMA` dans `packages/core/src/changes.ts`.
- Ne jamais renommer `title` ou `body` dans `packages/core/src/replay.ts`, ni modifier une migration SQL déjà publiée : en ajouter une nouvelle.
- Seul `apps/server/src/store.ts` parle à SQLite. Seul `apps/web/src/local.ts` parle à IndexedDB.
- Interface et documentation en français, simples et directes. Code en anglais, commentaires en français.

## Vérifier

`pnpm typecheck && pnpm exec tsc -p . && pnpm test && pnpm build && pnpm e2e`

Chromium déjà installé ailleurs : `CHROMIUM_PATH=/chemin/vers/chrome pnpm e2e`.
