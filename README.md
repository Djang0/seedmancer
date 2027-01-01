# Seedmancer

Notes, idées et base de connaissances, open source et auto-hébergeables.

**État : étape 1 sur 6.** Le socle fonctionne, mais l'app n'est pas encore prête à recevoir vos seules copies de notes importantes. Gardez votre outil actuel jusqu'à la fin de l'étape 2.

## Ce qui marche

- Notes avec mise en forme de base, filtre par mots
- Écriture hors ligne, enregistrée sur l'appareil à mesure de la frappe
- Synchro entre appareils, avec fusion des modifications simultanées
- Historique avec auteur, aperçu et retour en arrière
- Corbeille et effacement définitif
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
| `packages/ink` | Moteur d'encre, sans dépendance |
| `apps/server` | Serveur Hono et SQLite |
| `apps/web` | App React installable |
| `docs` | Cahier des charges et fonctionnement de la synchro |

## Licence

[AGPL-3.0](LICENSE)
