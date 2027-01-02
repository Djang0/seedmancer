# Seedmancer

Notes, idées et base de connaissances, open source et auto-hébergeables.

**État : étape 3 sur 6.** Le socle, l'import Trilium, la recherche et l'accès de Claude fonctionnent. Gardez Trilium et ses sauvegardes tant que vous n'avez pas vérifié vos notes importées.

## Ce qui marche

- Notes avec mise en forme de base
- Recherche dans tout le texte, même hors ligne
- Accès de Claude par MCP : un espace par clé, idées et notes à relire, modifications à valider ([détails](docs/mcp.md))
- Écriture hors ligne, enregistrée sur l'appareil à mesure de la frappe
- Synchro entre appareils, avec fusion des modifications simultanées
- Historique avec auteur, aperçu et retour en arrière
- Corbeille et effacement définitif
- Dossiers, étiquettes, images et fichiers joints
- Import depuis Trilium, avec les anciennes versions
- Cartes : une image zoomable et des marqueurs, avec nom, description et note liée
- Reprise d'une carte Trilium faite avec une note de rendu, sans exécuter son script
- Banc d'essai du stylet (`#/encre`)

## Installer

Il faut Docker et Tailscale sur le serveur.

```sh
git clone https://github.com/Djang0/seedmancer && cd seedmancer
SEEDMANCER_USER=Ludo docker compose up -d --build
docker compose logs seedmancer    # affiche la clé d'accès, une seule fois
tailscale serve --bg 8787         # HTTPS, uniquement dans votre réseau Tailscale
```

Ouvrez l'adresse donnée par Tailscale, puis ajoutez l'app à l'écran d'accueil. Le HTTPS est indispensable : sans lui, le navigateur désactive le mode hors ligne.

N'utilisez pas `tailscale funnel`, qui exposerait l'app sur Internet.

### Sauvegarder

La base est un fichier SQLite dans le volume `seedmancer-data`. Ne copiez pas ce fichier pendant que le serveur tourne. Arrêtez-le d'abord :

```sh
docker compose stop
docker run --rm -v seedmancer_seedmancer-data:/data -v "$PWD":/out node:22-slim tar czf /out/seedmancer-sauvegarde.tgz -C /data .
docker compose start
```

## Importer depuis Trilium

L'import lit une sauvegarde, jamais la base active. Trilium n'est pas modifié.

1. Dans Trilium : Options, Sauvegarde, puis lancez une sauvegarde.
2. Indiquez à Seedmancer le dossier `backup` de Trilium, puis redémarrez-le :

   ```sh
   echo 'TRILIUM_BACKUPS=/chemin/vers/trilium-data/backup' >> .env
   docker compose up -d --build
   ```

3. Dans Seedmancer : Importer, Analyser, lisez le rapport, puis Importer.

Relancer l'import ne crée pas de doublon. Une note modifiée dans Seedmancer n'est jamais écrasée. Le HTML d'origine reste joint à chaque note.

Si le dossier apparaît vide, vérifiez que l'utilisateur 1000 a le droit de le lire.

## Tout effacer et recommencer

Ne supprimez pas la base à la main : les appareils croiraient que le serveur a perdu ses données et lui renverraient toutes les notes.

Faites d'abord une sauvegarde (voir plus haut), puis :

```sh
docker compose stop seedmancer
docker compose run --rm seedmancer node --disable-warning=ExperimentalWarning main.mjs vider-les-notes
docker compose up -d
```

Toutes les notes, leur historique et leurs fichiers sont effacés. Les clés d'accès sont gardées. Chaque appareil se vide à sa prochaine synchro, y compris de ce qu'il n'avait pas encore envoyé.

## Développer

Node 22.13 ou plus récent, et pnpm.

```sh
pnpm install
pnpm dev          # serveur sur 8787, app sur 5173
pnpm test         # journal, synchro, coupures réseau
pnpm build && pnpm exec playwright install chromium && pnpm e2e
```

| Dossier | Contenu |
| --- | --- |
| `packages/core` | Format du journal, partagé par l'app et le serveur |
| `packages/editor` | Blocs qu'une note peut contenir |
| `packages/ink` | Moteur d'encre, sans dépendance |
| `apps/server` | Serveur Hono et SQLite |
| `apps/web` | App React installable |
| `docs` | Cahier des charges, synchro et accès des IA |

## Licence

[AGPL-3.0](LICENSE)
