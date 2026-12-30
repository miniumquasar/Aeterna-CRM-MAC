/**
 * A client's files on a Mac, while the practice keeps client folders: what
 * the Files tab does there beyond the other systems, as the Documents tab did
 * for stored documents (records/comms/mac-documents.ts, OD-142).
 *
 *   drag out   a file dragged out of the window to Finder or Mail hands over
 *              a copy in a private temporary folder, never the client's own
 *              file: Finder moves what it is handed when both are on one
 *              disk, and that would take the file out of the client's folder.
 *              A sealed file hands over the read-only copy opening it makes
 *   scan inbox a scan waiting in the person's scan inbox (records/comms/
 *              scan-inbox.ts) added to the client's folder, or sealed, under
 *              the name the person gives, by the same add as every other
 *              file; the scan then goes to the Bin
 *
 * Each refuses with `unavailable` anywhere but on a Mac, before it reads
 * anything. Owned by the files domain.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { AddFilesResult, ScanFiled } from '@shared/contracts/files'
import type { Actor } from '@shared/domain/roles'
import type { Db } from '../db/connection'
import { UserFacingError } from '../ipc/errors'
import { record, requiredId, requiredText } from '../ipc/input'
import { openedCopyFor } from '../records/comms/documents'
import { dragDocument, macDocumentsShell, macOnly, storedNameFor } from '../records/comms/mac-documents'
import { newCopyFolder, rememberCopy, removeCopyFolder } from '../records/comms/opened-copies'
import type { CommsPlatform } from '../records/comms/platform'
import { scanAt } from '../records/comms/scan-inbox'
import { REACH_LIMIT_MS, within } from './location'
import { fileFor, goneWords, pathOf, type OpenDeps } from './open'

/** What starts the name of the folder a scan is copied into under its new name. */
const SCAN_PREFIX = 'aeterna-scan-'

/** The file a drag hands over: a copy, whatever kind of file it is. */
async function copyToDrag(db: Db, actor: Actor, id: number, deps: OpenDeps): Promise<string> {
  const file = fileFor(db, actor, id)
  if (file.document_id !== null) return (await openedCopyFor(db, actor, file.document_id, deps.documents())).path
  const place = await deps.place()
  const from = await pathOf(db, file, place)
  const dir = newCopyFolder()
  const to = join(dir, file.file_name)
  try {
    // Time for a large file from a slow share, a second for each megabyte beyond the first answer.
    await within((place.limitMs ?? REACH_LIMIT_MS) + file.size_bytes / 1024, () => copyFile(from, to))
  } catch {
    removeCopyFolder(dir)
    throw new UserFacingError('unavailable', goneWords(file.file_name))
  }
  rememberCopy(dir)
  return to
}

/** Drags a client's file out of the window that asked (files.startDrag). */
export async function dragClientFile(db: Db, actor: Actor, req: unknown, deps: OpenDeps, senderId: number): Promise<void> {
  macOnly()
  const path = await copyToDrag(db, actor, requiredId(record(req).id, 'id', 'The file'), deps)
  const source = await macDocumentsShell().sender(senderId)
  if (!source) throw new UserFacingError('unavailable', 'The window the drag started from has closed.')
  await dragDocument(source, path)
}

/**
 * Adds a scan from the scan inbox to a client's files under the name given,
 * then moves the scan to the Bin (files.fromScanInbox). `add` is the add every
 * other file goes through, settled for this client and this sub-folder; a
 * scan it leaves out stays in the inbox.
 */
export async function addFromScanInbox(db: Db, req: unknown, add: (sources: readonly string[]) => Promise<AddFilesResult>, platform: Pick<CommsPlatform, 'trashItem'>): Promise<ScanFiled> {
  macOnly()
  const body = record(req)
  const title = requiredText(body.title, 'title', 'A name for the file', { max: 160 })
  const scan = scanAt(db, body.name)
  const dir = mkdtempSync(join(tmpdir(), SCAN_PREFIX))
  try {
    const staged = join(dir, storedNameFor(title, extname(scan)))
    copyFileSync(scan, staged)
    const result = await add([staged])
    if (result.added.length === 0) throw new UserFacingError('unavailable', result.skipped[0]?.reason ?? 'The scan couldn’t be added.')
    let movedToBin = false
    try {
      if (platform.trashItem) {
        await platform.trashItem(scan)
        movedToBin = true
      }
    } catch {
      /* added; the scan stays in the inbox */
    }
    return { ...result, movedToBin }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
