// Petite sauvegarde au format Trilium pour les tests. Contenu inventé.
import { DatabaseSync } from 'node:sqlite'

export function sampleBackup(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE notes (noteId TEXT PRIMARY KEY, title TEXT, isProtected INT DEFAULT 0, type TEXT, mime TEXT, blobId TEXT, isDeleted INT DEFAULT 0, utcDateCreated TEXT, utcDateModified TEXT);
    CREATE TABLE branches (branchId TEXT PRIMARY KEY, noteId TEXT, parentNoteId TEXT, notePosition INT, prefix TEXT, isDeleted INT DEFAULT 0);
    CREATE TABLE attributes (attributeId TEXT PRIMARY KEY, noteId TEXT, type TEXT, name TEXT, value TEXT, position INT, isDeleted INT DEFAULT 0);
    CREATE TABLE attachments (attachmentId TEXT PRIMARY KEY, ownerId TEXT, role TEXT, mime TEXT, title TEXT, isProtected INT DEFAULT 0, position INT DEFAULT 0, blobId TEXT, isDeleted INT DEFAULT 0);
    CREATE TABLE revisions (revisionId TEXT PRIMARY KEY, noteId TEXT, type TEXT, mime TEXT, title TEXT, isProtected INT DEFAULT 0, blobId TEXT, utcDateLastEdited TEXT, utcDateCreated TEXT);
    CREATE TABLE blobs (blobId TEXT PRIMARY KEY, content TEXT);`)
  const blob = (id, content) => db.prepare('INSERT INTO blobs VALUES (?, ?)').run(id, content)
  const note = (id, parent, position, title, content, type = 'text', mime = 'text/html') => {
    blob(`b_${id}`, content)
    db.prepare("INSERT INTO notes (noteId, title, type, mime, blobId, utcDateCreated, utcDateModified) VALUES (?, ?, ?, ?, ?, '2025-02-03 09:00:00.000Z', '2026-05-06 18:20:00.000Z')").run(id, title, type, mime, `b_${id}`)
    db.prepare('INSERT INTO branches (branchId, noteId, parentNoteId, notePosition) VALUES (?, ?, ?, ?)').run(`${parent}_${id}`, id, parent, position)
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 140"><rect width="320" height="140" fill="#d8ecf7"/><path d="M0 140 90 50l60 50 60-80 110 120z" fill="#4c7d6d"/><circle cx="260" cy="35" r="16" fill="#ff6f8f"/></svg>'
  note('voyages', 'root', 10, 'Voyages', '', 'book', '')
  note('alpes', 'voyages', 10, 'Semaine dans les Alpes', `<h2>Étapes</h2><figure class="table"><table><thead><tr><th>Jour</th><th>Lieu</th></tr></thead><tbody><tr><td>Lundi</td><td><strong>Annecy</strong></td></tr><tr><td>Mardi</td><td>Chamonix</td></tr></tbody></table></figure><figure class="image" style="width:60%;"><img src="api/attachments/img1/image/crete.svg"></figure><aside class="admonition warning"><p>Réserver le refuge</p></aside><p>Prévoir la <a class="reference-link" href="#root/voyages/liste">Liste de départ</a>.</p>`)
  note('liste', 'voyages', 20, 'Liste de départ', '<ul class="todo-list"><li><label class="todo-list__label"><input type="checkbox" disabled="disabled" checked="checked"><span class="todo-list__label__description">Passeport</span></label></li><li><label class="todo-list__label"><input type="checkbox" disabled="disabled"><span class="todo-list__label__description">Chargeur</span></label></li></ul>')
  note('pdf', 'alpes', 10, 'Plan de la ville.pdf', Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj trailer<</Root 1 0 R>>'), 'file', 'application/pdf')
  note('croquis', 'root', 20, 'Croquis du chalet', '{"elements":[]}', 'canvas', 'application/json')
  const plan = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="#9cc7e0"/><rect x="300" y="200" width="600" height="400" fill="#b9c98d"/></svg>'
  note('jdr', 'root', 30, 'Jeu de rôle', '', 'render', '')
  note('rendu', 'jdr', 10, 'Carte (rendu)', '<div class="carte"></div>', 'code', 'text/html')
  note('script', 'rendu', 10, 'Carte (script)', "L.imageOverlay('api/images/plan/plan.svg', [[0, 0], [800, 1200]])", 'code', 'application/javascript;env=frontend')
  note('marqueurs', 'rendu', 20, 'Marqueurs (JSON)', JSON.stringify([{ lat: 600, lng: 300, title: 'Bourg', note: 'Bourg', link: { noteId: 'liste' } }, { lat: 200, lng: 900, title: 'Port', note: 'Quai nord' }]), 'code', 'application/json')
  note('plan', 'jdr', 20, 'plan.svg', plan, 'image', 'image/svg+xml')
  db.prepare("INSERT INTO attributes (attributeId, noteId, type, name, value, position) VALUES ('r1', 'jdr', 'relation', 'renderNote', 'rendu', 10)").run()
  blob('b_img1', Buffer.from(svg))
  db.prepare("INSERT INTO attachments (attachmentId, ownerId, role, mime, title, blobId) VALUES ('img1', 'alpes', 'image', 'image/svg+xml', 'crete.svg', 'b_img1'), ('exp', 'croquis', 'image', 'image/svg+xml', 'canvas-export.svg', 'b_img1')").run()
  blob('b_r1', '<p>Idée : une semaine en montagne</p>')
  db.prepare("INSERT INTO revisions (revisionId, noteId, type, mime, title, blobId, utcDateLastEdited, utcDateCreated) VALUES ('r1', 'alpes', 'text', 'text/html', 'Alpes ?', 'b_r1', '2025-03-01 10:00:00.000Z', '2025-03-01 10:00:00.000Z')").run()
  db.prepare("INSERT INTO attributes (attributeId, noteId, type, name, value, position) VALUES ('a1', 'alpes', 'label', 'saison', 'été', 10)").run()
  db.close()
}
