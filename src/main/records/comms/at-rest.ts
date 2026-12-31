/**
 * Files stored encrypted in the data folder: the keys, writing one, and
 * opening a copy of one. The documents store (documents.ts) and the messages
 * domain's held files (src/main/messages/held-files.ts) keep theirs this way,
 * so both are opened by the same key, both are copied into a backup as they
 * are, and a held file becomes a stored document by being moved.
 *
 *   keys       derived from the database key (GAP-SC-15, OD-13), read from
 *              the key file and checked against the open database
 *   writing    AES-256-GCM in 1 MiB chunks (src/main/backup/crypto.ts), under
 *              a working name, then renamed into place, so a half-written file
 *              is never taken for a stored one
 *   opening    a read-only copy, marked as from the internet, in a private
 *              temporary folder that is removed half an hour later, at the
 *              next opening after that, or when the app closes
 *              (opened-copies.ts)
 *
 * Owned by the comms domain.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { MAX_DOCUMENT_BYTES } from '@shared/domain/comms'
import { decryptFile, documentKeys, encryptFile, isStoredDocument, type ContentKeys } from '../../backup/crypto'
import { backupEnvironment } from '../../backup/environment'
import type { Db } from '../../db/connection'
import { UserFacingError, conflict } from '../../ipc/errors'
import { removeWithRetry, renameWithRetry, withRetry } from '../../system/atomic-write'
import { OPENED_COPY_LIFETIME_MS, markFailedMessage, markFromInternet, newCopyFolder, rememberCopy, removeCopyFolder, removeOpenedCopies } from './opened-copies'

/** The database key to use instead of the key file's (tests); null stores plain files; undefined reads the key file. */
let keyOverride: string | null | undefined

/** Sets the database key documents are encrypted with (tests); undefined goes back to the key file. */
export function setDocumentsKey(databaseKeyHex: string | null | undefined): void {
  keyOverride = databaseKeyHex
}

export const KEY_UNREADABLE = 'Documents can’t be stored or opened just now: the database key file can’t be read. Restart AETERNA CRM; if it says the key is missing, unlock it with the recovery sheet.'

/**
 * The keys stored documents are encrypted with: derived from the database
 * key, read from the key file and checked against the open database (once a
 * run). Null only for a database held in memory (tests), whose documents are
 * stored plain; an on-disk database whose key can't be read refuses.
 */
export function atRestKeys(db: Db): ContentKeys | null {
  if (keyOverride !== undefined) return keyOverride === null ? null : documentKeys(keyOverride)
  const env = backupEnvironment(db)
  if (env.ok) return documentKeys(env.env.key)
  if (!db.name || db.name === ':memory:') return null
  throw new UserFacingError('unavailable', KEY_UNREADABLE)
}

/** A name beside `target` for the file while it is written; renamed into place once complete. */
export const workingName = (target: string): string => join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.partial`)

/** True when the stored file is encrypted at rest (false for a plain file from an earlier version). */
export const isEncryptedAtRest = (path: string): Promise<boolean> => isStoredDocument(path)

/**
 * The file to hand to its app: a stored one decrypted into a private
 * temporary folder, marked as from the internet, read-only, under its own
 * name (so it opens in the right app); a plain file from an earlier version
 * is used where it is, unless `copyPlain` asks for a copy of it, which is
 * then copied, marked and made read-only the same way (P9.73u: a drag out
 * never hands over the stored file). `fileName` is one safe part of a path
 * (safeFileName()).
 */
export async function readableCopy(db: Db, path: string, fileName: string, copyPlain = false): Promise<string> {
  const encrypted = await isEncryptedAtRest(path)
  if (!encrypted && !copyPlain) return path
  const keys = encrypted ? atRestKeys(db) : null
  if (encrypted && !keys) throw new UserFacingError('unavailable', KEY_UNREADABLE)
  removeOpenedCopies(OPENED_COPY_LIFETIME_MS)
  const dir = newCopyFolder()
  const target = join(dir, fileName)
  let marking = false
  try {
    const out = await open(target, 'wx', 0o600)
    try {
      if (keys) {
        await decryptFile(keys, 'stored', path, async (plain) => {
          await out.write(plain)
        })
      } else {
        await out.writeFile(await readFile(path))
      }
    } finally {
      await out.close()
    }
    // Marked while the copy can still be written: Windows won't write a stream of a read-only file.
    marking = true
    markFromInternet(target)
    marking = false
    chmodSync(target, 0o400)
  } catch {
    removeCopyFolder(dir)
    if (marking) throw new UserFacingError('unavailable', markFailedMessage(fileName, process.platform))
    throw new UserFacingError('conflict', `“${fileName}” couldn’t be opened: the stored file has been changed or damaged outside the app.`)
  }
  rememberCopy(dir)
  return target
}

// ── Writing ─────────────────────────────────────────────────────────────────

/** The encrypted copy of a file being sealed did not read back as what was read from the file. */
export const NOT_READ_BACK = 'The encrypted copy didn’t read back as the file, so it wasn’t kept. Try again.'

/** Makes a folder's own list of names durable, where the system lets a folder be synced. Windows doesn't, and keeps a journal of its own. Never fails. */
export async function syncFolder(dir: string): Promise<void> {
  try {
    const folder = await open(dir, 'r')
    try {
      await folder.sync()
    } finally {
      await folder.close()
    }
  } catch {
    /* not on this system */
  }
}

/**
 * Writes `source` into the store at `target`: encrypted at rest (plain for a
 * database held in memory), under a working name, then renamed into place.
 * Gives the size of what was read, and its fingerprint where it was
 * encrypted. A failure leaves nothing behind and is passed on.
 *
 * `readBack` is for a file whose original is about to go: before the
 * encrypted copy is given its place it is read back whole and must come to
 * what was read, and its place is then made durable.
 */
export async function writeStored(keys: ContentKeys | null, source: string | Buffer, target: string, readBack = false): Promise<{ bytes: number; sha256: string | null }> {
  const working = workingName(target)
  try {
    mkdirSync(dirname(target), { recursive: true })
    let written: { bytes: number; sha256: string | null }
    if (keys) {
      written = await encryptFile(keys, 'stored', source, working)
      if (written.bytes > MAX_DOCUMENT_BYTES) throw Object.assign(new Error('too large'), { code: 'EFBIG' })
      if (readBack) {
        const back = await decryptFile(keys, 'stored', working, null).catch(() => null)
        if (!back || back.sha256 !== written.sha256 || back.bytes !== written.bytes) throw conflict(NOT_READ_BACK)
      }
    } else {
      withRetry(() => (typeof source === 'string' ? copyFileSync(source, working) : writeFileSync(working, source, { mode: 0o600 })))
      written = { bytes: statSync(working).size, sha256: null }
    }
    if (existsSync(target)) throw Object.assign(new Error('taken'), { code: 'EEXIST' })
    renameWithRetry(working, target)
    if (readBack) await syncFolder(dirname(target))
    return written
  } catch (err) {
    try {
      removeWithRetry(working)
    } catch {
      /* never written */
    }
    throw err
  }
}
