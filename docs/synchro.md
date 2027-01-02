# Journal et synchro

Le journal des changements est la source de vérité. L'état d'une note se reconstruit en rejouant ses changements.

## Trajet d'une frappe

1. **Brouillon** : la mise à jour Yjs est écrite dans IndexedDB sans attendre le disque physique.
2. **Envoi** : les brouillons d'une note sont réunis en un changement doté d'un identifiant unique, confirmé sur le disque. Cela arrive à chaque pause, et au plus tard toutes les 4 secondes.
3. **Journal** : le serveur attribue un rang et un auteur, puis le changement redescend vers tous les appareils.

Une entrée ne quitte une étape que dans la transaction qui l'inscrit à la suivante. Un envoi accepté reste donc dans la file jusqu'à son retour par le journal.

## Garanties, et où elles sont testées

| Situation | Comportement | Test |
| --- | --- | --- |
| App tuée pendant la frappe | Tout ce qui a été écrit sur l'appareil revient | `e2e/app.spec.ts` |
| Réponse du serveur perdue | Le renvoi est reconnu grâce à l'identifiant | `apps/web/test/sync.test.ts` |
| Modifications simultanées | Yjs les fusionne | les deux |
| Serveur remplacé ou restauré | Le curseur n'est plus reconnu, les appareils renvoient tout | `apps/web/test/sync.test.ts` |
| Note purgée | Contenu effacé du disque, retour impossible | `apps/server/test/store.test.ts` |
| Remise à zéro voulue | Chaque appareil efface sa copie au lieu de la renvoyer | `apps/web/test/sync.test.ts` |
| App plus ancienne que le serveur | Aucun échange, les changements attendent la mise à jour | `apps/web/test/sync.test.ts` |
| Carte modifiée sur deux appareils | Marqueurs fusionnés un par un, textes lettre par lettre | `apps/web/test/sync.test.ts` |
| Serveur perdu avec ses fichiers | Chaque appareil rend d'abord les fichiers qu'il a gardés, puis les notes | `apps/web/test/sync.test.ts` |
| Serveur tué en pleine écriture | Tout changement confirmé est là, l'index de recherche lui correspond | `apps/server/test/mcp.test.ts` |
| Proposition d'IA acceptée, puis coupure | Le texte et la réponse tiennent en un seul changement | `apps/web/test/sync.test.ts` |
| Import interrompu ou relancé | Une note est importée entière ou pas du tout, sans doublon | `apps/server/test/trilium.test.ts` |

## Fichiers

Les images et pièces jointes ne passent pas par le journal. Elles sont rangées sous leur empreinte SHA-256 dans `data/files`, demandées à la première lecture, puis gardées sur l'appareil. Un fichier est effacé quand la dernière note qui le cite est purgée.

L'image d'une nouvelle carte part vers le serveur avant la création de la note. Créer une carte demande donc une connexion. La modifier, non.

## Cartes

Une carte est une note dont le champ `map` désigne une image de `files`. Ses marqueurs sont dans le même document Yjs que le texte, sous le nom `markers` : ils suivent le même journal et le même historique. Leur position va de 0 à 1 depuis le coin haut gauche de l'image. Une app plus ancienne ne les affiche pas, mais ne les efface pas non plus.

## Limites connues

- App tuée : les toutes dernières millisecondes de frappe peuvent manquer, le temps d'une écriture sur l'appareil.
- Coupure de courant : les 4 dernières secondes environ peuvent manquer.
- Une modification faite hors ligne sur une note purgée ailleurs est perdue : la purge l'emporte.
- Après la restauration d'une vieille sauvegarde du serveur, les changements renvoyés par un appareil portent le nom de son utilisateur, même s'ils venaient d'une IA.
- L'historique montre l'auteur de chaque version, pas encore celui de chaque passage.
- La synchro interroge le serveur toutes les 5 secondes quand l'app est visible.
