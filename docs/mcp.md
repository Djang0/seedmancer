# Accès des IA par MCP

Claude Code, ou un autre agent MCP, se connecte à `https://<adresse Tailscale>/mcp` avec une clé. En v1, l'agent doit tourner sur une machine reliée à Tailscale.

## Donner accès à un projet

1. Dans Seedmancer : Accès des IA, tapez le nom de l'espace (par exemple `we-fly`), puis Créer une clé.
2. Lancez la commande affichée dans le dossier du projet. La clé n'est montrée qu'une fois.
3. Pour que Claude lise des notes existantes, ouvrez la note ou son dossier et changez son espace, en bas de page. « Appliquer aussi aux notes rangées dedans » déplace tout un dossier.

Une clé se révoque au même endroit, avec effet immédiat.

## Ce qu'une clé permet

| Outil | Effet |
| --- | --- |
| `search` | 10 notes au plus, par mots, avec filtres de type et de date |
| `outline` | Titres et identifiants de blocs d'une note |
| `read_blocks` | Passages choisis, environ 2 000 tokens à la fois |
| `add_to_inbox` | Dépose une idée, à relire |
| `create_note` | Crée une note, à relire, et signale les doublons possibles |
| `propose_edit` | Propose une modification, sans effet avant votre accord |

- L'espace et l'auteur viennent de la clé, jamais des paramètres d'un outil.
- La clé d'une IA n'ouvre ni la synchro, ni les fichiers, ni l'import. Celle de l'utilisateur est refusée sur `/mcp`.
- Le journal refuse qu'une IA jette, restaure, purge ou réponde à une proposition.

## Ce que l'IA ne voit pas

L'index de recherche (`search_docs` et `search_text`) contient exactement ce qui est lisible par une IA. Une note absente de l'index est donc illisible, même avec son identifiant. N'y figurent jamais :

- les notes à la corbeille ou purgées ;
- les notes « locale uniquement ».

L'index est mis à jour dans la même transaction que le journal. Il se reconstruit au démarrage s'il manque des notes.

## Blocs et propositions

L'identifiant d'un bloc est celui que Yjs lui donne à sa création. Il ne change pas quand on modifie le texte.

Une proposition est une mise à jour Yjs gardée à part dans le journal. L'accepter crée un changement ordinaire qui la cite : l'historique montre l'IA et l'utilisateur. La comparaison est calculée sur la note telle qu'elle est au moment de décider.

## Appels relancés et sessions

- Une clé anti-doublon (`key`), ou à défaut le contenu, donne son identifiant à la note. Un appel relancé ne crée donc rien de plus, et une note que vous avez jetée ne revient pas.
- MCP n'a plus de session. Le serveur réunit sous un même identifiant les écritures d'une clé séparées de moins de 30 minutes. Deux agents simultanés avec la même clé partagent donc une session.

## Langage de recherche

Le même dans l'app et pour les IA : des mots, une `"expression exacte"`, `#étiquette` ou `#étiquette=valeur`. Les accents et les majuscules ne comptent pas.

L'app cherche sur l'appareil, même hors ligne, et trouve aussi un morceau de mot. Côté serveur, la recherche part du début des mots.

## Pas encore là

- La recherche par sens, qui demande un modèle : elle arrive avec l'étape 5.
- La confidentialité pour un espace entier. Sans clé, un espace est déjà invisible par MCP.
- Proposer une mise à la corbeille, et annuler d'un coup toute une session d'IA.
