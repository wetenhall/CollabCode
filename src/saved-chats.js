import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, toNamespacedPath } from 'node:path'

const sessionId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

// Archiving is local to CollabCode. Never modify Codex's index or put
// conversation identifiers in a shared project snapshot.
export function chatHistory({ id, root }, db, change) {
  const chats = savedChats(root)
  if (change) {
    if (change.root !== root) throw Error('Project folder changed. Reopen the chat list.')
    const chat = chats.find((c) => c.id === change.sessionId)
    if (!chat || typeof change.archived !== 'boolean')
      throw Error('Codex has no saved copy of this chat in this folder. Try again after it saves.')
    if (change.archived) {
      const name = typeof change.name === 'string' ? change.name.trim().slice(0, 120) : ''
      db.prepare(
        'INSERT OR REPLACE INTO chat_archive(project,root,session,name,archivedAt) VALUES (?,?,?,?,?)',
      ).run(id, root, chat.id, name || chat.name, Date.now())
    } else
      db.prepare('DELETE FROM chat_archive WHERE project=? AND root=? AND session=?').run(
        id,
        root,
        chat.id,
      )
  }
  const archived = new Map(
    db
      .prepare('SELECT session,name,archivedAt FROM chat_archive WHERE project=? AND root=?')
      .all(id, root)
      .map((row) => [row.session, row]),
  )
  return chats.map((chat) => {
    const row = archived.get(chat.id)
    return row ? { id: chat.id, name: row.name, archivedAt: row.archivedAt } : chat
  })
}

// A read-only adapter for the local Codex thread index. Never parse rollouts,
// collect console output or copy conversation metadata into a shared document.
// Codex's native resume picker remains available if its schema changes.
export function savedChats(root) {
  let db
  try {
    const home = process.env.CODEX_HOME || join(homedir(), '.codex')
    db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(threads)')
        .all()
        .map((c) => c.name),
    )
    const label = columns.has('name') ? "coalesce(nullif(trim(name), ''),title)" : 'title'
    const pinned = columns.has('is_pinned') ? 'is_pinned DESC,' : ''
    const cwd = process.platform === 'win32' ? 'cwd COLLATE NOCASE' : 'cwd'
    const rows = db
      .prepare(
        `
      SELECT id, substr(${label}, 1, 120) AS label
      FROM threads
      WHERE ${cwd} IN (?, ?) AND archived = 0 AND source IN ('cli','vscode','appServer')
      ORDER BY ${pinned} updated_at DESC, id DESC
    `,
      )
      .all(root, toNamespacedPath(root))
    return rows
      .filter((row) => sessionId.test(row.id))
      .map((row) => ({
        id: row.id,
        name: row.label?.split(/[\r\n]/)[0].trim() || 'Codex chat',
      }))
  } catch {
    return []
  } finally {
    db?.close()
  }
}
