/**
 * The list of backups through a restore (P4.22a): carried from the database a
 * restore replaced into the restored one, so that the backups made since are
 * still listed. Called by restore.ts when the restore is applied.
 */
import type { Db } from '../db/connection'
import { openCopy } from './database-copy'

type BackupListRow = Record<string, unknown> & { id: number; file_path: string }

const columnsOf = (db: Db, table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)

/**
 * Carries the list of backups from the database a restore replaced (its safety
 * copy) into the restored one, and returns how many rows it carried (P4.22a).
 * The restored database is the snapshot a backup takes before its own row is
 * written, so on its own it lists only the backups made before that one. Each
 * row of the list as it was, the backup restored and any made after it among
 * them, is written over the restored database's row for the same file, or
 * added (keeping its id where that is free), with its note and latest test. A
 * person is kept as who made or tested a backup only when the restored
 * database has that same person (the same id, added at the same moment);
 * otherwise it is left empty. Rows only the restored database has are left as
 * they are. Throws when either database can't be opened or written.
 */
export function carryBackupList(replaced: { path: string; key: string }, restored: { path: string; key: string }): number {
  const from = openCopy(replaced.path, replaced.key, { readonly: true })
  let rows: BackupListRow[]
  let people: Map<number, string>
  try {
    if (!from.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backups'").get()) return 0
    rows = from.prepare('SELECT * FROM backups ORDER BY id').all() as BackupListRow[]
    const users = from.prepare('SELECT id, created_at FROM users').all() as Array<{ id: number; created_at: string }>
    people = new Map(users.map((u) => [u.id, u.created_at]))
  } finally {
    from.close()
  }
  if (rows.length === 0) return 0
  const to = openCopy(restored.path, restored.key)
  try {
    const columns = columnsOf(to, 'backups').filter((c) => c !== 'id' && c in rows[0])
    const named = columns.map((c) => `"${c}"`)
    const samePerson = to.prepare('SELECT 1 FROM users WHERE id = ? AND created_at = ?')
    const person = (id: unknown): number | null => (typeof id === 'number' && people.has(id) && samePerson.get(id, people.get(id)) ? id : null)
    const byFile = to.prepare('SELECT id FROM backups WHERE file_path = ?')
    const idTaken = to.prepare('SELECT 1 FROM backups WHERE id = ?')
    const update = to.prepare(`UPDATE backups SET ${columns.map((c, i) => `${named[i]} = @${c}`).join(', ')} WHERE id = @id`)
    const insert = to.prepare(`INSERT INTO backups (id, ${named.join(', ')}) VALUES (@id, ${columns.map((c) => `@${c}`).join(', ')})`)
    to.transaction(() => {
      for (const row of rows) {
        const values: Record<string, unknown> = {}
        for (const c of columns) values[c] = c === 'made_by' || c === 'tested_by' ? person(row[c]) : row[c]
        const same = byFile.get(row.file_path) as { id: number } | undefined
        if (same) update.run({ ...values, id: same.id })
        else insert.run({ ...values, id: idTaken.get(row.id) ? null : row.id })
      }
    })()
  } finally {
    to.close()
  }
  return rows.length
}
