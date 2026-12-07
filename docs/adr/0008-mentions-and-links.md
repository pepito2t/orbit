# 0008 — @mentions, liens et références

- Statut : accepté
- Date : 2026-12-07

## Décision

- **Une mention est un nœud atomique** `mention { id, label, wiki }` dans l'éditeur. Elle s'affiche comme une pill vivante : titre, type et statut de tâche lus dans un cache partagé, rechargé après chaque écriture. Le survol affiche un aperçu ; un clic ouvre, `⇧` clic ouvre dans un split.
- **Markdown** :
  - `[Titre](orbit://block/<id>)` pour n'importe quel block ;
  - `[[Nom]]`, `[[Nom|alias]]`, `[[Nom#titre]]` pour une note de coffre. Le texte entre crochets est conservé tel quel, pour qu'un fichier relu puis réécrit ne change pas.
- Dans une note de coffre, mentionner une autre note du coffre écrit un `[[wikilien]]`, pour qu'Obsidian le comprenne.
- **Liens** : à chaque sauvegarde, l'éditeur envoie la liste des cibles mentionnées, avec la phrase qui les contient. Le store remplace tous les liens sortants du doc dans la même transaction que le contenu. Les cibles disparues sont ignorées.
- **Notes de coffre jamais ouvertes** : leurs liens viennent du Markdown, lu en Rust (`orbit-docs::extract_links`, blocs de code ignorés). Un `[[Nom]]` se résout sans tenir compte de la casse vers un fichier du même coffre.
- **References** : un panneau sous chaque doc et chaque tâche liste les backlinks avec leur contexte.

## Conséquences

- Il n'y a qu'un lien par paire source → cible (ADR 0002) : la phrase affichée est celle de la première mention.
- Un `[[wikilien]]` vers un fichier absent reste du texte en pointillés. Il devient un lien dès que le fichier apparaît, car le coffre est relié de nouveau à chaque ajout ou suppression de fichier.
