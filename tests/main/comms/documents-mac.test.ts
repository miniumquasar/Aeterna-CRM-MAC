/**
 * A client's documents on a Mac (split out of tests/main/comms/documents.test.ts
 * by topic, P9.77g, to keep each file under 800 lines; the set-up below is
 * copied from it): stored documents (P9.73), pasting into a client's
 * documents (P9.73a), and opening a document to edit and filing the edited
 * copy back (P9.73b), with mac-documents.ts's Electron seam a stand-in.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentCategory } from '@shared/contracts/comms'
import { decryptFile, documentKeys } from '@main/backup/crypto'
import { MAX_DOCUMENT_BYTES, OPENED_COPY_LIFETIME_MS, isInside, markFailedMessage, removeOpenedCopies, setDocumentsKey, type DocumentDeps } from '@main/records/comms/documents'
import {
  EDITED_COPY_LIFETIME_MS,
  NOT_ON_THIS_COMPUTER,
  discardEditedCopy,
  dragDocument,
  dragStoredDocument,
  editedCopies,
  fileEditedCopy,
  forgetEditedCopies,
  forgetIcons,
  iconFor,
  openToEdit,
  pasteFromClipboard,
  setMacDocumentsShell,
  type DragSource,
  type MacDocumentsShell,
  type MacIcon
} from '@main/records/comms/mac-documents'
import { electronCommsPlatform, electronCommsPlatformFor, pathOfFileUrl, setCommsPlatform, type ClipboardItem } from '@main/records/comms/platform'
import { TEST_DB_KEY } from '../../helpers/db'
import { manager, partner, practice, staff, type Practice } from './helpers'

/** A stored document's content, decrypted as the app would. */
async function storedText(path: string, key = TEST_DB_KEY): Promise<string> {
  const parts: Buffer[] = []
  await decryptFile(documentKeys(key), 'stored', path, (plain) => {
    parts.push(plain)
  })
  return Buffer.concat(parts).toString('utf8')
}

/** The temporary folder's variables before each test gave it a private one (TMPDIR here, TEMP and TMP on Windows). */
let tempEnv: Record<'TMPDIR' | 'TEMP' | 'TMP', string | undefined>
let privateTemp: string
// Each test gets a private temporary folder, so removeOpenedCopies and removeStaleEditedCopies,
// which also sweep copies an earlier run left in the temporary folder, count and remove only this
// file's own, not those of test files running beside it at the same time (P9.73w's gate counted
// 7 opened copies for 3, and 5 for 1).
beforeEach(() => {
  tempEnv = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP }
  privateTemp = mkdtempSync(join(tmpdir(), 'aeterna-documents-test-'))
  for (const name of ['TMPDIR', 'TEMP', 'TMP'] as const) process.env[name] = privateTemp
})
afterEach(() => {
  for (const name of ['TMPDIR', 'TEMP', 'TMP'] as const) {
    if (tempEnv[name] === undefined) delete process.env[name]
    else process.env[name] = tempEnv[name]
  }
  rmSync(privateTemp, { recursive: true, force: true })
})

/**
 * A stand-in for what mac-documents.ts asks of Electron: it records each call,
 * gives an icon named after the file's extension, and keeps each drag started.
 */
interface MacStandIn extends MacDocumentsShell {
  calls: string[]
  drags: Array<{ senderId: number; file: string; icon: MacIcon }>
  /** The icon the Mac gives next is empty. */
  emptyIcon: boolean
  /** The window that asked has gone. */
  senderGone: boolean
}

function macStandIn(): MacStandIn {
  const mac: MacStandIn = {
    calls: [],
    drags: [],
    emptyIcon: false,
    senderGone: false,
    async fileIcon(path) {
      mac.calls.push(`fileIcon ${path}`)
      const empty = mac.emptyIcon
      return { isEmpty: () => empty, toDataURL: () => (empty ? 'data:image/png;base64,' : `data:image/png;base64,${Buffer.from(`icon ${extname(path)}`).toString('base64')}`) }
    },
    async sender(senderId) {
      mac.calls.push(`sender ${senderId}`)
      if (mac.senderGone) return null
      return { startDrag: (item) => void mac.drags.push({ senderId, ...item }) }
    }
  }
  return mac
}

describe('stored documents on a Mac (P9.73)', () => {
  let p: Practice
  let alder: number
  let cedar: number
  let inbox: string
  let mac: MacStandIn
  let deps: DocumentDeps
  const file = (name: string, text = 'contents'): string => {
    const path = join(inbox, name)
    writeFileSync(path, text)
    return path
  }
  const stored = async (name: string, text: string, clientId = alder): Promise<number> => {
    p.platform.chosen = [file(name, text)]
    return (await p.ok('partner', 'documents.add', { clientId })).added[0].id
  }
  beforeEach(async () => {
    setDocumentsKey(TEST_DB_KEY)
    p = practice()
    inbox = mkdtempSync(join(tmpdir(), 'aeterna-inbox-'))
    alder = await p.client('Alder Bakeries Ltd', { assignedToId: staff.id })
    cedar = await p.client('Cedar Consulting Ltd', { assignedToId: manager.id })
    mac = macStandIn()
    setMacDocumentsShell(mac, 'darwin')
    deps = { documentsRoot: p.paths.documents, dataRoot: p.paths.root, platform: p.platform }
  })
  afterEach(() => {
    setMacDocumentsShell(null)
    forgetIcons()
    p.close()
    rmSync(inbox, { recursive: true, force: true })
    setCommsPlatform(null)
    removeOpenedCopies()
    setDocumentsKey(undefined)
  })

  it('drags a stored document out as the read-only copy an opening makes, with the Mac’s icon for its kind, never the stored file', async () => {
    const id = await stored('Accounts 2026.pdf', 'the accounts')
    await dragStoredDocument(p.db, staff, { id }, deps, 7)
    expect(mac.drags).toHaveLength(1)
    const [drag] = mac.drags
    expect(drag.senderId).toBe(7)
    expect(basename(drag.file)).toBe('Accounts 2026.pdf')
    expect(isInside(tmpdir(), drag.file)).toBe(true)
    expect(isInside(p.paths.root, drag.file)).toBe(false)
    expect(readFileSync(drag.file, 'utf8')).toBe('the accounts')
    if (process.platform !== 'win32') {
      expect(statSync(drag.file).mode & 0o222).toBe(0)
      expect(statSync(dirname(drag.file)).mode & 0o077).toBe(0)
    }
    expect(mac.calls).toEqual(['sender 7', `fileIcon ${drag.file}`])
    expect(drag.icon.isEmpty()).toBe(false)
    // The same copy as documents.open's: removed with the others, after its half hour.
    expect(removeOpenedCopies(OPENED_COPY_LIFETIME_MS, Date.now() + OPENED_COPY_LIFETIME_MS)).toBe(1)
    expect(existsSync(drag.file)).toBe(false)
    // Opening is unchanged by it: the copy handed to the app holds what was stored.
    expect(await p.ok('staff', 'documents.open', { id })).toEqual({ shownInFolder: false })
    expect(readFileSync(p.platform.openedPaths[0], 'utf8')).toBe('the accounts')
  })

  it('drags a plain document from an earlier version out as a read-only copy too, never the stored file (P9.73u)', async () => {
    setDocumentsKey(null)
    const id = await stored('Old letter.pdf', 'stored in plain')
    const storedFile = join(p.paths.documents, (p.db.prepare('SELECT rel_path FROM documents WHERE id = ?').get(id) as { rel_path: string }).rel_path)
    expect(readFileSync(storedFile, 'utf8')).toBe('stored in plain')
    await dragStoredDocument(p.db, staff, { id }, deps, 7)
    expect(mac.drags).toHaveLength(1)
    const [drag] = mac.drags
    expect(drag.file).not.toBe(storedFile)
    expect(basename(drag.file)).toBe('Old letter.pdf')
    expect(basename(dirname(drag.file)).startsWith('aeterna-opened-')).toBe(true)
    expect(isInside(p.paths.root, drag.file)).toBe(false)
    expect(readFileSync(drag.file, 'utf8')).toBe('stored in plain')
    if (process.platform !== 'win32') {
      expect(statSync(drag.file).mode & 0o222).toBe(0)
      expect(statSync(dirname(drag.file)).mode & 0o077).toBe(0)
    }
    // Removed with the opened copies after its half hour; the stored file stays as it was.
    expect(removeOpenedCopies(OPENED_COPY_LIFETIME_MS, Date.now() + OPENED_COPY_LIFETIME_MS)).toBe(1)
    expect(existsSync(drag.file)).toBe(false)
    expect(readFileSync(storedFile, 'utf8')).toBe('stored in plain')
    // documents.open still hands a plain file over where it is, as before.
    expect(await p.ok('staff', 'documents.open', { id })).toEqual({ shownInFolder: false })
    expect(p.platform.openedPaths).toEqual([storedFile])
  })

  it('drags only a document the person may see, still in the documents folder, from a window still open', async () => {
    const theirs = await stored('Cedar budget.xlsx', 'cells', cedar)
    await expect(dragStoredDocument(p.db, staff, { id: theirs }, deps, 7)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(dragStoredDocument(p.db, staff, { id: theirs + 99 }, deps, 7)).rejects.toMatchObject({ code: 'not_found' })
    await expect(dragStoredDocument(p.db, staff, {}, deps, 7)).rejects.toMatchObject({ code: 'invalid', field: 'id' })
    const id = await stored('a.pdf', 'pages')
    p.db.prepare("UPDATE documents SET rel_path = '../../database-key.json' WHERE id = ?").run(id)
    await expect(dragStoredDocument(p.db, partner, { id }, deps, 7)).rejects.toMatchObject({ code: 'conflict' })
    p.db.prepare("UPDATE documents SET rel_path = 'CL0001/a.pdf' WHERE id = ?").run(id)
    rmSync(join(p.paths.documents, 'CL0001', 'a.pdf'))
    await expect(dragStoredDocument(p.db, staff, { id }, deps, 7)).rejects.toMatchObject({ code: 'not_found', message: expect.stringMatching(/missing from the documents folder/) })
    const other = await stored('b.pdf', 'pages')
    mac.senderGone = true
    await expect(dragStoredDocument(p.db, staff, { id: other }, deps, 7)).rejects.toMatchObject({ code: 'unavailable' })
    mac.senderGone = false
    mac.emptyIcon = true
    await expect(dragStoredDocument(p.db, staff, { id: other }, deps, 7)).rejects.toMatchObject({ code: 'unavailable' })
    expect(mac.drags).toEqual([])
  })

  it('gives the Mac’s icon for a kind of file by its extension alone, kept for the run, decrypting nothing', async () => {
    const pdf = await iconFor('pdf')
    expect(pdf).toBe(`data:image/png;base64,${Buffer.from('icon .pdf').toString('base64')}`)
    expect(await iconFor('.PDF')).toBe(pdf)
    expect(await iconFor('docx')).not.toBe(pdf)
    expect(mac.calls).toEqual(['fileIcon x.pdf', 'fileIcon x.docx'])
    for (const bad of ['', '../key', 'a/b', 'p d f', 'abcdefghijk', 3, null]) await expect(iconFor(bad)).rejects.toMatchObject({ code: 'invalid' })
    mac.emptyIcon = true
    expect(await iconFor('heic')).toBe('')
    expect(mac.calls).toHaveLength(3)
    expect(p.platform.openedPaths).toEqual([])
  })

  it('refuses on Windows, and anywhere but a Mac, before anything is read or Electron is asked', async () => {
    const id = await stored('Accounts 2026.pdf', 'the accounts')
    const source: DragSource = { startDrag: () => void mac.drags.push({ senderId: 0, file: '', icon: { isEmpty: () => true, toDataURL: () => '' } }) }
    const tries = (): Array<Promise<unknown>> => [dragStoredDocument(p.db, staff, { id }, deps, 7), dragDocument(source, join(inbox, 'x.pdf')), iconFor('pdf')]
    setMacDocumentsShell(mac, 'win32')
    for (const t of tries()) await expect(t).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
    // Off a Mac with Electron itself in place (null), the same, before Electron is loaded.
    if (process.platform !== 'darwin') {
      setMacDocumentsShell(null)
      for (const t of tries()) await expect(t).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
    }
    expect(mac.calls).toEqual([])
    expect(mac.drags).toEqual([])
  })
})

describe('pasting into a client’s documents on a Mac (P9.73a)', () => {
  let p: Practice
  let alder: number
  let cedar: number
  let inbox: string
  let mac: MacStandIn
  let clipboard: ClipboardItem
  let reads: number
  let deps: DocumentDeps
  const file = (name: string, text = 'contents'): string => {
    const path = join(inbox, name)
    writeFileSync(path, text)
    return path
  }
  const paste = (req: unknown, actor = staff): Promise<{ id: number; fileName: string }> => pasteFromClipboard(p.db, actor, req, deps, new Date())
  const storedPath = (id: number): string => join(p.paths.documents, (p.db.prepare('SELECT rel_path FROM documents WHERE id = ?').get(id) as { rel_path: string }).rel_path)
  const counts = (): unknown => p.db.prepare("SELECT (SELECT COUNT(*) FROM documents) AS documents, (SELECT COUNT(*) FROM audit_log WHERE action = 'documents.add') AS audited").get()
  /** Filing folders still holding a file of this name (a folder another test is using holds its own). */
  const leftBehind = (name: string): string[] =>
    readdirSync(tmpdir())
      .filter((d) => d.startsWith('aeterna-filing-'))
      .filter((d) => {
        try {
          return readdirSync(join(tmpdir(), d)).includes(name)
        } catch {
          return false
        }
      })
  beforeEach(async () => {
    setDocumentsKey(TEST_DB_KEY)
    p = practice()
    inbox = mkdtempSync(join(tmpdir(), 'aeterna-inbox-'))
    alder = await p.client('Alder Bakeries Ltd', { assignedToId: staff.id })
    cedar = await p.client('Cedar Consulting Ltd', { assignedToId: manager.id })
    mac = macStandIn()
    setMacDocumentsShell(mac, 'darwin')
    clipboard = { kind: 'none' }
    reads = 0
    deps = {
      documentsRoot: p.paths.documents,
      dataRoot: p.paths.root,
      platform: {
        ...p.platform,
        readClipboardItem: async () => {
          reads += 1
          return clipboard
        }
      }
    }
  })
  afterEach(() => {
    setMacDocumentsShell(null)
    p.close()
    rmSync(inbox, { recursive: true, force: true })
    setCommsPlatform(null)
    setDocumentsKey(undefined)
  })

  it('files a file copied in Finder under the name given, copied in and encrypted like an added one, leaving the original where it was', async () => {
    const source = file('scan 0412.pdf', 'the statement')
    clipboard = { kind: 'file', path: source }
    const doc = await paste({ clientId: alder, name: 'Bank statement March' })
    expect(doc.fileName).toBe('Bank statement March.pdf')
    expect(await storedText(storedPath(doc.id))).toBe('the statement')
    expect(readFileSync(storedPath(doc.id)).includes(Buffer.from('the statement'))).toBe(false)
    expect(readFileSync(source, 'utf8')).toBe('the statement')
    expect(p.db.prepare("SELECT client_id, category, added_by FROM documents WHERE id = ?").get(doc.id)).toEqual({ client_id: alder, category: 'general', added_by: staff.id })
    expect(p.db.prepare("SELECT action, entity_id, client_id FROM audit_log WHERE action = 'documents.add'").all()).toEqual([{ action: 'documents.add', entity_id: String(doc.id), client_id: alder }])
    expect(leftBehind('Bank statement March.pdf')).toEqual([])
    // The same name again is numbered, as the store numbers any name already used.
    expect((await paste({ clientId: alder, name: 'Bank statement March' })).fileName).toBe('Bank statement March (2).pdf')
    // A name that already ends in the file's extension, in any case, keeps it once.
    expect((await paste({ clientId: alder, name: 'Bank statement April.PDF' })).fileName).toBe('Bank statement April.PDF')
    expect(reads).toBe(3)
    expect(mac.calls).toEqual([])
  })

  it('files a picture, such as a screenshot, as PNG', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    clipboard = { kind: 'image', png }
    const doc = await paste({ clientId: alder, name: '  Letter from HMRC  ' })
    expect(doc.fileName).toBe('Letter from HMRC.png')
    const parts: Buffer[] = []
    await decryptFile(documentKeys(TEST_DB_KEY), 'stored', storedPath(doc.id), (plain) => {
      parts.push(plain)
    })
    expect(Buffer.concat(parts).equals(png)).toBe(true)
    expect(leftBehind('Letter from HMRC.png')).toEqual([])
  })

  it('reads the clipboard only for a client the person may work on, and refuses in the store’s words what the store would', async () => {
    file('kept.pdf', 'x')
    clipboard = { kind: 'file', path: join(inbox, 'kept.pdf') }
    await expect(paste({ clientId: cedar, name: 'Theirs' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(paste({ clientId: cedar + 99, name: 'Nobody’s' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(paste({ name: 'No client' })).rejects.toMatchObject({ code: 'invalid', field: 'clientId' })
    await expect(paste({ clientId: alder })).rejects.toMatchObject({ code: 'invalid', field: 'name' })
    await expect(paste({ clientId: alder, name: 'x'.repeat(161) })).rejects.toMatchObject({ code: 'invalid', field: 'name' })
    await expect(paste(null)).rejects.toMatchObject({ code: 'invalid' })
    expect(reads).toBe(0)
    for (const name of ['/', 'CON']) await expect(paste({ clientId: alder, name })).rejects.toMatchObject({ code: 'invalid', field: 'name', message: 'That name can’t be used for a file.' })
    clipboard = { kind: 'none' }
    await expect(paste({ clientId: alder, name: 'Nothing' })).rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/^There’s nothing to paste/) })
    const folder = join(inbox, 'a folder')
    mkdirSync(folder)
    const big = file('big.pdf', '')
    truncateSync(big, MAX_DOCUMENT_BYTES + 1)
    const own = join(p.paths.root, 'own.pdf')
    writeFileSync(own, 'the app’s')
    const refusals: Array<[ClipboardItem, string]> = [
      [{ kind: 'file', path: join(inbox, 'gone.pdf') }, 'The file can’t be found.'],
      [{ kind: 'file', path: folder }, 'Only files can be stored, not folders or shortcuts.'],
      [{ kind: 'file', path: big }, 'The file is larger than 200 MB.'],
      [{ kind: 'file', path: own }, 'The file is part of the app’s own data, so it can’t be stored as a document.']
    ]
    if (process.platform !== 'win32') {
      const link = join(inbox, 'link.pdf')
      symlinkSync(join(inbox, 'kept.pdf'), link)
      refusals.push([{ kind: 'file', path: link }, 'Only files can be stored, not folders or shortcuts.'])
    }
    for (const [item, message] of refusals) {
      clipboard = item
      await expect(paste({ clientId: alder, name: 'Refused' })).rejects.toMatchObject({ code: 'invalid', message })
    }
    expect(counts()).toEqual({ documents: 0, audited: 0 })
    expect(leftBehind('Refused.pdf')).toEqual([])
    // A platform without the Mac's clipboard reader (any but a Mac's) can't paste.
    deps = { ...deps, platform: p.platform }
    await expect(paste({ clientId: alder, name: 'No reader' })).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
  })

  it('refuses on Windows before the clipboard is read, and leaves Windows’ platform the object it was', async () => {
    clipboard = { kind: 'file', path: file('a.pdf') }
    setMacDocumentsShell(mac, 'win32')
    await expect(paste({ clientId: alder, name: 'A' })).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
    if (process.platform !== 'darwin') {
      setMacDocumentsShell(null)
      await expect(paste({ clientId: alder, name: 'A' })).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
      expect(electronCommsPlatform).toBe(electronCommsPlatformFor('win32'))
    }
    expect(reads).toBe(0)
    expect(counts()).toEqual({ documents: 0, audited: 0 })
    const windows = electronCommsPlatformFor('win32')
    expect(electronCommsPlatformFor('win32')).toBe(windows)
    expect(Object.keys(windows).sort()).toEqual(['chooseDocuments', 'copyToClipboard', 'fetch', 'openBrowser', 'openExternal', 'openPath', 'showInFolder'])
    expect(windows.readClipboardItem).toBeUndefined()
    const macPlatform = electronCommsPlatformFor('darwin')
    expect(typeof macPlatform.readClipboardItem).toBe('function')
    for (const key of Object.keys(windows) as Array<keyof typeof windows>) expect(macPlatform[key]).toBe(windows[key])
  })

  it('reads a copied file’s URL as its path, and nothing else as one', () => {
    const path = join(inbox, 'Bank statement #3 (March).pdf')
    expect(pathOfFileUrl(pathToFileURL(path).href)).toBe(path)
    expect(pathOfFileUrl(`${pathToFileURL(path).href}\0\0`)).toBe(path)
    for (const url of ['', 'https://example.com/a.pdf', 'Users/a.pdf', '/Users/a.pdf', 'file:a.pdf']) expect(pathOfFileUrl(url)).toBeNull()
  })
})

describe('opening a document to edit, and filing the edited copy back, on a Mac (P9.73b)', () => {
  let p: Practice
  let alder: number
  let cedar: number
  let inbox: string
  let mac: MacStandIn
  let deps: DocumentDeps
  const stored = async (name: string, text: string, clientId = alder, category: DocumentCategory = 'general'): Promise<number> => {
    const path = join(inbox, name)
    writeFileSync(path, text)
    p.platform.chosen = [path]
    return (await p.ok('partner', 'documents.add', { clientId, category })).added[0].id
  }
  const storedPath = (id: number): string => join(p.paths.documents, (p.db.prepare('SELECT rel_path FROM documents WHERE id = ?').get(id) as { rel_path: string }).rel_path)
  const added = (): unknown => p.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'documents.add'").get()
  /** The folders of copies opened to edit that hold a file of this name (names are this file's own). */
  const editFolders = (name: string): string[] => readdirSync(tmpdir()).filter((d) => d.startsWith('aeterna-edit-') && existsSync(join(tmpdir(), d, name)))
  const listed = (actor = staff, clientId = alder): ReturnType<typeof editedCopies> => editedCopies(p.db, actor, { clientId }, deps)
  beforeEach(async () => {
    setDocumentsKey(TEST_DB_KEY)
    p = practice()
    inbox = mkdtempSync(join(tmpdir(), 'aeterna-inbox-'))
    alder = await p.client('Alder Bakeries Ltd', { assignedToId: staff.id })
    cedar = await p.client('Cedar Consulting Ltd', { assignedToId: manager.id })
    mac = macStandIn()
    setMacDocumentsShell(mac, 'darwin')
    deps = { documentsRoot: p.paths.documents, dataRoot: p.paths.root, platform: p.platform }
  })
  afterEach(() => {
    forgetEditedCopies({ remove: true })
    setMacDocumentsShell(null)
    p.close()
    rmSync(inbox, { recursive: true, force: true })
    setCommsPlatform(null)
    removeOpenedCopies()
    setDocumentsKey(undefined)
  })

  it('opens a writable copy in its app, marks it edited once saved, and files it back as a new document beside the original', async () => {
    const id = await stored('Accounts 2026.pdf', 'draft accounts', alder, 'accounts')
    const view = await openToEdit(p.db, staff, { id }, deps)
    expect(view).toMatchObject({ documentId: id, clientId: alder, fileName: 'Accounts 2026.pdf', edited: false })
    const [copy] = p.platform.openedPaths
    expect(basename(copy)).toBe('Accounts 2026.pdf')
    expect(basename(dirname(copy)).startsWith('aeterna-edit-')).toBe(true)
    expect(isInside(p.paths.root, copy)).toBe(false)
    expect(readFileSync(copy, 'utf8')).toBe('draft accounts')
    if (process.platform !== 'win32') {
      expect(statSync(copy).mode & 0o777).toBe(0o600)
      expect(statSync(dirname(copy)).mode & 0o077).toBe(0)
    }
    expect(listed()).toEqual([view])
    // Not saved yet: nothing to file back.
    await expect(fileEditedCopy(p.db, staff, { id }, deps, new Date())).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/hasn’t been changed/) })
    // Opening it again opens the same copy.
    expect(await openToEdit(p.db, staff, { id }, deps)).toEqual(view)
    expect(p.platform.openedPaths).toEqual([copy, copy])
    expect(editFolders('Accounts 2026.pdf')).toHaveLength(1)
    writeFileSync(copy, 'final accounts, signed')
    await vi.waitFor(() => expect(listed()[0].edited).toBe(true))
    const before = added()
    const doc = await fileEditedCopy(p.db, staff, { id }, deps, new Date())
    expect(doc).toMatchObject({ fileName: 'Accounts 2026 (2).pdf', category: 'accounts', client: expect.objectContaining({ id: alder }) })
    expect(await storedText(storedPath(doc.id))).toBe('final accounts, signed')
    expect(await storedText(storedPath(id))).toBe('draft accounts')
    expect(added()).toEqual({ n: (before as { n: number }).n + 1 })
    expect(existsSync(dirname(copy))).toBe(false)
    expect(listed()).toEqual([])
    await expect(fileEditedCopy(p.db, staff, { id }, deps, new Date())).rejects.toMatchObject({ code: 'not_found' })
    // documents.open still hands over its read-only copy.
    expect(await p.ok('staff', 'documents.open', { id })).toEqual({ shownInFolder: false })
    if (process.platform !== 'win32') expect(statSync(p.platform.openedPaths[2]).mode & 0o222).toBe(0)
  })

  it('keeps a copy for a day across a restart, and removes older ones when it next looks', async () => {
    const kept = await stored('Kept for later.docx', 'kept')
    const old = await stored('Left for days.docx', 'old')
    await openToEdit(p.db, staff, { id: kept }, deps)
    await openToEdit(p.db, staff, { id: old }, deps)
    const [keptCopy, oldCopy] = p.platform.openedPaths
    writeFileSync(keptCopy, 'kept, and changed')
    // A restart: the copies are found again by the notes beside them.
    forgetEditedCopies()
    expect(listed().map((c) => [c.documentId, c.edited]).sort()).toEqual([[kept, true], [old, false]].sort())
    forgetEditedCopies()
    const notePath = join(dirname(oldCopy), '.aeterna-edit.json')
    const note = JSON.parse(readFileSync(notePath, 'utf8')) as { madeAt: number }
    writeFileSync(notePath, JSON.stringify({ ...note, madeAt: Date.now() - EDITED_COPY_LIFETIME_MS - 60_000 }))
    expect(listed().map((c) => c.documentId)).toEqual([kept])
    expect(existsSync(dirname(oldCopy))).toBe(false)
    expect(existsSync(keptCopy)).toBe(true)
    // One made more than a day ago this run goes too.
    const stale = await stored('Made yesterday.xlsx', 'cells')
    await openToEdit(p.db, staff, { id: stale }, deps, Date.now() - EDITED_COPY_LIFETIME_MS - 60_000)
    const staleCopy = p.platform.openedPaths[2]
    expect(listed().map((c) => c.documentId)).toEqual([kept])
    expect(existsSync(dirname(staleCopy))).toBe(false)
    // Filed after the restart, it comes back as a new document like any other.
    expect((await fileEditedCopy(p.db, staff, { id: kept }, deps, new Date())).fileName).toBe('Kept for later (2).docx')
  })

  it('discards a copy, edited or not, leaving the stored document as it was', async () => {
    const id = await stored('Letter.txt', 'dear sir')
    await openToEdit(p.db, staff, { id }, deps)
    const [copy] = p.platform.openedPaths
    writeFileSync(copy, 'dear madam')
    const before = p.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get()
    discardEditedCopy(p.db, staff, { id }, deps)
    expect(existsSync(dirname(copy))).toBe(false)
    expect(listed()).toEqual([])
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get()).toEqual(before)
    expect(await storedText(storedPath(id))).toBe('dear sir')
    expect(() => discardEditedCopy(p.db, staff, { id }, deps)).toThrow(expect.objectContaining({ code: 'not_found' }))
  })

  it('works only on a document the person may see, of a kind that opens in its app, still in the documents folder', async () => {
    const theirs = await stored('Cedar budget.xlsx', 'cells', cedar)
    await expect(openToEdit(p.db, staff, { id: theirs }, deps)).rejects.toMatchObject({ code: 'forbidden' })
    expect(editFolders('Cedar budget.xlsx')).toEqual([])
    await openToEdit(p.db, manager, { id: theirs }, deps)
    expect(listed(manager, cedar)).toHaveLength(1)
    expect(() => listed(staff, cedar)).toThrow(expect.objectContaining({ code: 'forbidden' }))
    await expect(fileEditedCopy(p.db, staff, { id: theirs }, deps, new Date())).rejects.toMatchObject({ code: 'forbidden' })
    expect(() => discardEditedCopy(p.db, staff, { id: theirs }, deps)).toThrow(expect.objectContaining({ code: 'forbidden' }))
    expect(editFolders('Cedar budget.xlsx')).toHaveLength(1)
    const mine = await stored('Notes.md', 'notes')
    await expect(fileEditedCopy(p.db, staff, { id: mine }, deps, new Date())).rejects.toMatchObject({ code: 'not_found' })
    await expect(openToEdit(p.db, staff, { id: theirs + 99 }, deps)).rejects.toMatchObject({ code: 'not_found' })
    await expect(openToEdit(p.db, staff, {}, deps)).rejects.toMatchObject({ code: 'invalid', field: 'id' })
    expect(() => editedCopies(p.db, staff, {}, deps)).toThrow(expect.objectContaining({ code: 'invalid', field: 'clientId' }))
    const script = await stored('run.sh', 'echo hi')
    await expect(openToEdit(p.db, partner, { id: script }, deps)).rejects.toMatchObject({ code: 'conflict' })
    expect(editFolders('run.sh')).toEqual([])
    const gone = await stored('Gone.pdf', 'pages')
    rmSync(storedPath(gone))
    await expect(openToEdit(p.db, staff, { id: gone }, deps)).rejects.toMatchObject({ code: 'not_found' })
    expect(editFolders('Gone.pdf')).toEqual([])
    const unopened = await stored('Unopened.pdf', 'pages')
    const failing: DocumentDeps = { ...deps, platform: { ...p.platform, openPath: async () => 'No application knows how to open it.' } }
    await expect(openToEdit(p.db, staff, { id: unopened }, failing)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/^“Unopened.pdf” couldn’t be opened/) })
    expect(editFolders('Unopened.pdf')).toEqual([])
    expect(listed().map((c) => c.fileName)).toEqual([])
  })

  it('marks the copy as downloaded from the internet on a Mac, and removes it if the mark can’t be written (P9.73x)', async () => {
    const id = await stored('Accounts 2026.pdf', 'draft accounts')
    const runs: Array<{ file: string; args: string[] }> = []
    setMacDocumentsShell({ ...mac, markRunner: (file, args) => void runs.push({ file, args }) }, 'darwin')
    await openToEdit(p.db, staff, { id }, deps)
    const [copy] = p.platform.openedPaths
    // xattr itself never runs here: the recording runner stands in for it.
    expect(runs).toEqual([{ file: '/usr/bin/xattr', args: ['-w', 'com.apple.quarantine', expect.stringMatching(/^0081;[0-9a-f]+;AETERNA CRM;$/), copy] }])
    const other = await stored('Letter.docx', 'dear sir')
    setMacDocumentsShell({ ...mac, markRunner: () => { throw new Error('xattr failed') } }, 'darwin')
    await expect(openToEdit(p.db, staff, { id: other }, deps)).rejects.toMatchObject({ code: 'unavailable', message: markFailedMessage('Letter.docx', 'darwin') })
    expect(editFolders('Letter.docx')).toEqual([])
    expect(p.platform.openedPaths).toEqual([copy])
    expect(listed().map((c) => c.documentId)).toEqual([id])
  })

  it('keeps a saved copy it fails to open again, even before the save is noticed (P9.73v)', async () => {
    const id = await stored('Board minutes.docx', 'first draft')
    await openToEdit(p.db, staff, { id }, deps)
    const [copy] = p.platform.openedPaths
    const failing: DocumentDeps = { ...deps, platform: { ...p.platform, openPath: async () => 'No application knows how to open it.' } }
    // Saved, and opened again in the same tick, before any watch event can arrive.
    writeFileSync(copy, 'second draft, with changes')
    await expect(openToEdit(p.db, staff, { id }, failing)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/^“Board minutes.docx” couldn’t be opened/) })
    expect(readFileSync(copy, 'utf8')).toBe('second draft, with changes')
    expect(listed()).toEqual([expect.objectContaining({ documentId: id, edited: true })])
    // Unsaved, it is kept too: only a copy the failing call made itself is removed.
    const other = await stored('Agenda.docx', 'agenda')
    await openToEdit(p.db, staff, { id: other }, deps)
    await expect(openToEdit(p.db, staff, { id: other }, failing)).rejects.toMatchObject({ code: 'unavailable' })
    expect(editFolders('Agenda.docx')).toHaveLength(1)
    const fresh = await stored('Fresh.docx', 'fresh')
    await expect(openToEdit(p.db, staff, { id: fresh }, failing)).rejects.toMatchObject({ code: 'unavailable' })
    expect(editFolders('Fresh.docx')).toEqual([])
  })

  it('refuses on Windows, and anywhere but a Mac, before anything is read; documents.open keeps its read-only copy', async () => {
    const id = await stored('Accounts 2026.pdf', 'the accounts')
    const tries = (): Array<Promise<unknown>> => [
      openToEdit(p.db, staff, { id }, deps),
      Promise.resolve().then(() => editedCopies(p.db, staff, { clientId: alder }, deps)),
      fileEditedCopy(p.db, staff, { id }, deps, new Date()),
      Promise.resolve().then(() => discardEditedCopy(p.db, staff, { id }, deps))
    ]
    setMacDocumentsShell(mac, 'win32')
    for (const t of tries()) await expect(t).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
    if (process.platform !== 'darwin') {
      setMacDocumentsShell(null)
      for (const t of tries()) await expect(t).rejects.toMatchObject({ code: 'unavailable', message: NOT_ON_THIS_COMPUTER })
    }
    expect(p.platform.openedPaths).toEqual([])
    expect(editFolders('Accounts 2026.pdf')).toEqual([])
    expect(await p.ok('staff', 'documents.open', { id })).toEqual({ shownInFolder: false })
    const [opened] = p.platform.openedPaths
    expect(basename(dirname(opened)).startsWith('aeterna-opened-')).toBe(true)
    if (process.platform !== 'win32') expect(statSync(opened).mode & 0o222).toBe(0)
  })
})
