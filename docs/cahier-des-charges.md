# Cahier des charges : app de notes open source

1 janv. 2027 · @Ludo

## Vision et principes

Seedmancer est une app de notes open source et auto-hébergeable qui réunit l’inbox d’idées, la base de connaissances, l’écriture au stylet et la lecture. Elle est d’abord faite pour un seul utilisateur, puis ouverte à tous.

Elle se distingue par son inbox : une idée jetée à la volée y est enrichie, reliée aux autres et relancée si elle dort.

Le code est publié sous licence AGPL : toute version modifiée proposée en ligne doit partager son code.

1. **Ne jamais perdre une note.** Chaque changement est enregistré sur l’appareil avant toute synchro.
2. **Simple sans configuration.** Aucun plugin n’est nécessaire pour les usages de base.
3. **L’IA assiste, l’humain décide.** Elle ne réécrit jamais un original sans accord.
4. **Tout changement a un auteur**, humain ou IA, et peut être annulé.
5. **Les données restent ouvertes.** Tout s’exporte dans des formats courants.

## Périmètre

La v1 remplace Trilium au quotidien, permet d’écrire au stylet et fait vivre l’inbox. Les canevas infinis, la reMarkable et les livres viennent ensuite, mais le modèle de données les prévoit dès le départ.

| Domaine | v1 | Ensuite |
| --- | --- | --- |
| Capture | Texte, lien, photo, mémo vocal transcrit | Extension de navigateur, partage natif iOS et Android |
| Notes | Texte riche, cartes à marqueurs, liens, types, métadonnées, images, pages papier au stylet | Canevas infinis, gestes du Pencil Pro dans l’app native |
| Inbox | Enrichissement, liens, relances, tableau de bord | Journal du matin sur la reMarkable |
| Historique | Auteurs, comparaison, retour arrière, corbeille | Relecture de l’encre trait par trait |
| Recherche | Mots exacts et sens, réponses avec sources | Recherche dans l’écriture manuscrite |
| Documents | Pièces jointes importées et consultables | PDF annotés et signés, EPUB, CBZ et CBR |
| Appareils | Web installable sur iPad, iPhone, Mac, Android et Windows | App iPad native, reMarkable 2 |
| Partage | Export Markdown et HTML | Liens de partage, export PDF |

### Stylet en v1

- Pages blanches, lignées ou quadrillées, réunies en cahiers
- Stylo sensible à la pression, surligneur, gomme par trait et lasso pour déplacer ou redimensionner
- Écriture au stylet et défilement au doigt, sans trace laissée par la paume
- Images et texte tapé posés n’importe où sur la page
- Traits enregistrés sous forme vectorielle, avec le même historique et la même synchro que le texte
- Fonctionne avec l’Apple Pencil et les autres stylets reconnus par le navigateur

## Données, historique et corbeille

Le journal des changements est la source de vérité : l’état d’une note se reconstruit en le rejouant.

| Objet | Contenu principal |
| --- | --- |
| Document | Identifiant stable, type, titre, espace, niveau de confidentialité |
| Bloc | Texte, image, encre ou fichier, avec un identifiant stable qui sert de cible aux citations |
| Métadonnée | Champ par défaut ou personnalisé, défini par le type de document |
| Lien | Source, cible, nature, auteur |
| Changement | Opération, auteur, date, appareil, raison, lot |
| Fichier | Empreinte, format, taille, document d’origine |

### Historique

- L’auteur est l’utilisateur, une IA (modèle, projet, session) ou un import. Le serveur le déduit du jeton utilisé, jamais de ce que l’IA déclare.
- Une proposition d’IA acceptée garde les deux noms : écrite par l’IA, acceptée par l’utilisateur.
- Chaque passage affiche son auteur.
- Revenir en arrière crée une nouvelle version. Rien n’est écrasé.
- Tous les changements d’une session d’IA s’annulent d’un coup. Si l’utilisateur a modifié les mêmes passages, l’app lui demande de trancher.
- Une note, ou toute la base, peut être consultée telle qu’elle était à une date donnée.

### Corbeille

- Une note supprimée y reste sans limite de durée, avec ses liens, ses métadonnées et son historique.
- Elle disparaît de la recherche et du contexte de l’IA.
- Seul l’utilisateur peut purger. La purge efface contenu, versions, pièces jointes et index sur le serveur, puis sur chaque appareil à sa prochaine synchro.
- Un marqueur anonyme empêche un appareil resté hors ligne de faire réapparaître la note.
- Une note purgée subsiste dans les anciennes sauvegardes jusqu’à leur rotation.

## Inbox et IA

L’IA passe par une API par défaut, avec la clé de l’utilisateur. L’app est conçue pour qu’un modèle local puisse la remplacer, pour tout ou pour certaines tâches. Ce branchement est livré après la v1.

### Parcours d’une idée

1. **Capturée :** l’original est enregistré tel quel, même hors ligne.
2. **Enrichie :** l’IA ajoute, à part, un résumé, des questions, des sources et des liens possibles.
3. **À développer :** l’idée entre dans le tableau de bord, avec ses synergies avec d’autres idées ou notes.
4. **Décidée :** l’utilisateur la développe, la range dans la base de connaissances ou l’archive.

L’enrichissement démarre dès qu’une idée arrive et comprend une recherche de sources sur le web. Le plafond de dépense s’y applique.

Une idée sans activité depuis 30 jours (réglable) est relancée avec une piste concrète, pas un simple rappel.

### API ou modèle local

- Chaque tâche a son propre réglage : enrichissement, réponses, transcription et index de sens.
- Deux types de connexion suffisent au départ : l’API de Claude et les serveurs compatibles avec l’API d’OpenAI, ce que proposent Ollama et LM Studio.
- Changer le modèle de l’index de sens impose de le reconstruire. L’app le fait en arrière-plan et garde l’ancien index en attendant.
- Sans IA disponible, la capture, les notes et la recherche par mots fonctionnent toujours.
- Un plafond de dépense mensuel bloque les tâches automatiques une fois atteint.

### Notes confidentielles

Une note marquée « locale uniquement » n’est jamais envoyée à une API externe, y compris pour l’index de sens ou la transcription. Elle est aussi invisible pour Claude via MCP, car ce qu’il lit quitte le serveur. Sans modèle local, elle reste simplement sans IA.

Par défaut, l’IA a accès aux notes. L’utilisateur marque les exceptions, note par note ou pour un espace entier.

### Garde-fous contre les erreurs

- Chaque affirmation tirée des notes cite un bloc précis. Le serveur vérifie que le bloc existe et que l’extrait cité s’y trouve.
- Sans source, l’IA répond qu’elle n’a rien trouvé dans les notes.
- Un texte d’IA non relu est signalé, moins bien classé et jamais utilisé comme preuve.
- Une source web est enregistrée avec son adresse, sa date de consultation et l’extrait utilisé.
- Ces contrôles ne détectent pas un passage réel mal interprété. L’extrait reste donc visible à côté de la réponse.

## Claude via MCP

Claude peut alimenter l’inbox et la base de connaissances depuis un projet comme we-fly, avec un jeton limité à l’espace de ce projet.

En v1, seuls les agents lancés sur une machine reliée à Tailscale, comme Claude Code sur Mac, peuvent se connecter. Claude sur le web ou sur téléphone n’y a pas accès.

### Outils

| Outil | Effet | Réponse |
| --- | --- | --- |
| `search` | Cherche par mots et par sens, filtre par type et date | 10 résultats au plus : titre, résumé d’une ligne, identifiant |
| `outline` | Montre le plan d’une note | Titres et identifiants de blocs |
| `read_blocks` | Lit des passages choisis | Texte limité à environ 2 000 tokens, avec une suite si besoin |
| `add_to_inbox` | Dépose une idée | Identifiant |
| `create_note` | Crée une note marquée « non relue » | Identifiant et doublons possibles |
| `propose_edit` | Propose une modification | Comparaison en attente de validation |

Aucun outil ne renvoie une note entière par défaut. Une clé anti-doublon évite de créer deux fois la même note si un appel est relancé.

Chaque écriture porte le projet et la session. Claude y ajoute le commit ou le fichier d’origine quand il existe.

### Droits

| Action | Utilisateur | IA de l’inbox | Claude via MCP |
| --- | --- | --- | --- |
| Lire les notes | Toutes | Selon confidentialité | Espace du projet |
| Ajouter à l’inbox | Oui | Non | Oui |
| Créer une note | Oui | Proposition | Oui, non relue |
| Modifier une note | Oui | Proposition | Proposition |
| Mettre à la corbeille | Oui | Proposition | Proposition |
| Purger | Oui | Jamais | Jamais |

Le contenu des notes et des pages web est traité comme des données. Une instruction trouvée dans une note ne donne aucun droit supplémentaire à l’IA.

## Migration depuis Trilium

Toutes les notes sont reprises avant que l’inbox ne serve au quotidien. Trilium n’est jamais modifié et reste la référence jusqu’à validation.

### Inventaire du 1er janvier 2027

La base contient 489 notes et pèse 438 Mo. Aucune note n’est protégée, ce qui simplifie la reprise.

| Élément | Nombre | Reprise |
| --- | --- | --- |
| Notes texte | 424 | Converties en notes |
| PDF | 25 | Fichiers consultables, annotation après la v1 |
| Recherches enregistrées | 15 | Requête conservée et signalée, à recréer à l’étape 3 |
| Images | 12 | Fichiers |
| Canevas | 6 | Original et aperçu conservés, modifiables après la v1 |
| Code | 4 | Blocs de code, jamais exécutés |
| Autres (book, render, webView) | 3 | Original conservé et signalé, jamais exécuté. Une carte se refait avec le type « Carte » |
| Pièces jointes | 327 | Reliées à leur note, dont 195 images et 132 icônes ou couvertures de liens |
| Révisions | 437 | Versions antérieures dans l’historique |
| Notes clonées | 2 | Un document à plusieurs emplacements |
| Relations et labels | 926 et 229 | Liens et métadonnées |

Onze contenus dépassent 5 Mo. Les fichiers sont donc envoyés à part, hors du journal.

### Déroulement

L’import lit une sauvegarde de la base Trilium plutôt qu’un export ZIP : elle contient aussi les révisions, les dates et les relations.

1. **Lecture** d’une copie de sauvegarde, sans accès à la base active.
2. **Essai à blanc** avec un rapport, sans rien enregistrer.
3. **Import**, relançable sans doublons grâce aux identifiants d’origine.
4. **Contrôle** : comparaison avec les totaux de l’inventaire et vérification manuelle d’un échantillon.

| Dans Trilium | Dans l’app |
| --- | --- |
| Arborescence | Espaces et dossiers |
| Note clonée | Un seul document à plusieurs emplacements |
| Label | Métadonnée ou étiquette |
| Relation | Lien typé |
| Lien interne | Lien vers le document importé |
| Pièce jointe | Fichier relié au document |
| Note protégée | À déverrouiller avant l’export, sinon listée dans le rapport |
| Type non pris en charge | Original conservé et signalé |

Le HTML d’origine est gardé à côté de chaque note convertie. Les changements portent l’auteur « Import Trilium ».

## Architecture proposée

*Diagram: Tout passe par un seul serveur, qui signe chaque changement (Architecture proposée · clients, serveur, stockage et modèles)*

App web installable · Copie locale des notes · Utilisable hors ligne\
Claude et autres agents · Connexion MCP · Un jeton par projet\
Import Trilium · Archive exportée · Relançable sans doublons\
Serveur auto-hébergé\
Synchro et droits · Identifie chaque auteur · Limite les accès par jeton\
Journal des changements · Source de vérité · Historique et corbeille\
Recherche et IA · Choisit le modèle par tâche · Vérifie les citations\
Stockage · Base SQLite · Dossier de fichiers\
API externe, par défaut · Clé personnelle · Notes autorisées seulement\
Modèle local, en option · Ollama ou LM Studio · Toutes les notes possibles

L’app et Claude passent par les mêmes contrôles : aucun client n’écrit directement dans la base.

| Brique | Proposition | Raison |
| --- | --- | --- |
| Langage | TypeScript partout | Un seul langage pour l’app, le serveur et le MCP |
| Interface | React et Vite, installable comme une app | Un seul code pour tous les écrans |
| Copie locale | IndexedDB | Écriture immédiate, même hors ligne |
| Synchro | Yjs pour le texte, journal maison pour le reste | Fusionne les éditions simultanées |
| Base serveur | SQLite avec recherche plein texte et extension vectorielle | Un seul fichier à sauvegarder |
| Installation | Un conteneur Docker | Mise en place simple sur un serveur personnel |
| Serveur | Hono | Léger, adapté à la synchro, au MCP et aux tâches en arrière-plan |

PostgreSQL deviendrait préférable si des équipes entières utilisaient la même instance. Les accès à la base restent donc isolés dans une seule couche.

### Sécurité

Le serveur est de confiance : il peut lire les notes, ce qui permet la recherche et l’IA même quand les appareils sont éteints.

- Les échanges passent par HTTPS.
- Le disque du serveur et les sauvegardes sont chiffrés.
- Une personne qui prend le contrôle du serveur en marche peut lire les notes. L’app n’est donc accessible que par Tailscale, sans rien exposer sur Internet.
- Un coffre chiffré de bout en bout pourra être ajouté plus tard pour quelques notes très sensibles, sans recherche ni IA côté serveur.

## Étapes et critères d’acceptation

Chaque étape doit être utilisable seule. On ne passe à la suivante que si son critère est rempli.

| Étape | Livré | Critère d’acceptation |
| --- | --- | --- |
| 1. Socle | Notes texte, journal, historique, corbeille, synchro, prototype d’encre testé sur iPad | Deux appareils modifient la même note hors ligne, l’app est fermée de force, et aucun changement n’est perdu |
| 2. Migration | Import Trilium et rapport | Tous les éléments exportés sont importés ou listés avec une raison, et un second import ne crée aucun doublon |
| 3. Recherche et MCP | Recherche, jetons par projet, outils MCP | Claude dépose une idée et une note depuis we-fly, sans pouvoir lire un autre espace ni purger |
| 4. Inbox | Capture mobile, photo et voix | Une idée est capturée en moins de 5 secondes, même hors ligne |
| 5. IA | Enrichissement, tableau de bord, relances | Chaque citation mène au bon passage, et changer de fournisseur ne demande qu’un réglage |
| 6. Stylet | Pages papier, outils d’écriture, lasso, cahiers | Une page entière s’écrit sur iPad sans trait perdu ni marque de paume, et se retrouve à l’identique sur un autre appareil |

Un jeu d’une trentaine de questions tirées de vraies notes sert à mesurer les réponses de l’IA à chaque changement de modèle ou de réglage. Il contient aussi des questions sans réponse dans les notes.

## Risques et questions ouvertes

| Risque | Réponse prévue |
| --- | --- |
| Périmètre trop large pour une personne | Étapes courtes, canevas infinis, reMarkable et livres hors de la v1 |
| Synchro peu fiable | Tests de coupure et de conflit dès l’étape 1 |
| Données locales effacées par Safari | Envoi au serveur dès que possible, avec un indicateur « non synchronisé » visible |
| Journal qui grossit | Instantanés réguliers et fichiers stockés à part |
| Modèle local moins bon | Mesure avec le même jeu de questions, réglage par tâche |

### À trancher

- [ ] Nom Seedmancer : vérifier les domaines et les marques avant la publication
