/**
 * What a client's files do on a Mac beyond the other systems (src/main/files/
 * mac.ts), through the real registry: `files.startDrag` hands Finder a copy
 * and never the client's own file, and `files.fromScanInbox` adds a waiting
 * scan to the client's folder, or sealed, and sends it to the Bin. The Mac,
 * its window, its icons and its Bin are stood in for, so both run here; on
 * any other system each refuses before it reads anything. Everyone, every
 * name and every content is made up.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Role } from '@shared/domain/roles'
import { dataPathsFor, setDataPaths } from '@main/app/paths'
import { createSession } from '@main/auth/service'
import type { Db } from '@main/db/connection'
import { newLocationId, recordPracticeLocation, writeMarker, writePcPath } from '@main/files/location'
import { setFilesSwitches } from '@main/files/switch'
import { bindSession } from '@main/ipc/context'
import { clearClientChangeListeners, clearClientDeleteChecks } from '@main/records/clients'
import { setDocumentsKey } from '@main/records/comms/documents'
import { NOT_ON_THIS_COMPUTER, setMacDocumentsShell } from '@main/records/comms/mac-documents'
import { removeOpenedCopies } from '@main/records/comms/opened-copies'
import { setCommsPlatform } from '@main/records/comms/platform'
import { setInboxFolder, setScanInboxSeam } from '@main/records/comms/scan-inbox'
import { TEST_DB_KEY, actorFor, addClient, createTestDb } from '../../helpers/db'
import { createTestIpc, type TestIpc } from '../../helpers/ipc'
import { fakePlatform } from '../comms/helpers'

const NOW = new Date('2026-07-01T13:32:30.250Z')
const ALDER = 'CL0041 Alder Joinery Ltd'
/** A Mac where no sync program keeps a folder. */
const NO_SYNC = { platform: 'darwin', home: '/Users/made-up', env: {}, realPath: () => null, readText: () => null, registryRoots: () => [] } as const

let scratch = ''
let place = ''
let inbox = ''
let db: Db
let ipc: TestIpc
let alder = 0
let birch = 0
/** What was dragged, and from which window. */
let dragged: Array<{ from: number; file: string }> = []
/** What went to the Bin; null refuses it. */
let bin: string[] | null = []

const as = (role: Role): TestIpc => (bindSession(ipc.senderId, createSession(db, actorFor(role).id, NOW)), ipc)

/** A practice on a Mac, its place chosen and Alder's folder made in it, with a scan inbox that holds two scans. */
async function practice(options: { readOnly?: boolean; platform?: NodeJS.Platform } = {}): Promise<void> {
  db = createTestDb().db
  ipc = createTestIpc(db, { now: () => NOW, readOnly: options.readOnly })
  setDocumentsKey(TEST_DB_KEY)
  alder = addClient(db, { code: 'CL0041', name: 'Alder Joinery Ltd', assignedTo: actorFor('staff').id })
  birch = addClient(db, { code: 'CL0042', name: 'Birch Bakery Ltd', assignedTo: actorFor('partner').id })
  Object.assign(fakePlatform(), {
    trashItem: async (path: string) => {
      if (bin === null) throw new Error('The Bin can’t be reached.')
      bin.push(basename(path))
      rmSync(path)
    }
  })
  const platform = options.platform ?? 'darwin'
  setMacDocumentsShell({ fileIcon: async () => ({ isEmpty: () => false, toDataURL: () => '' }), sender: async (from) => ({ startDrag: ({ file }) => void dragged.push({ from, file }) }) }, platform)
  setScanInboxSeam({ platform: 'darwin', user: 'made-up-mac-user', probe: NO_SYNC })
  setInboxFolder(db, actorFor('partner'), inbox, NOW)
  setScanInboxSeam({ platform, user: 'made-up-mac-user', probe: NO_SYNC })
  const id = newLocationId()
  recordPracticeLocation(db, id, null, NOW)
  await writeMarker(place, id)
  writePcPath(join(scratch, 'this-pc'), id, place, NOW)
  mkdirSync(join(place, ALDER, 'VAT'), { recursive: true })
  db.prepare('INSERT INTO file_folders (client_id, folder_name, made_at) VALUES (?, ?, ?)').run(alder, ALDER, NOW.toISOString())
  for (const name of ['Scan 1.pdf', 'Scan 2.PDF']) writeFileSync(join(inbox, name), `made-up ${name}`)
}
const filesIn = (...parts: string[]): string[] => readdirSync(join(place, ALDER, ...parts)).sort()
const refusal = async (role: Role, channel: 'files.fromScanInbox' | 'files.startDrag', req: unknown): Promise<string> => {
  const answer = await as(role).call(channel, req as never)
  if (answer.ok) throw new Error(`${channel} was not refused.`)
  return `${answer.error.code}: ${answer.error.message}`
}
/** Folders this file's own scans were copied into on the way. */
const onTheWay = (): string[] => readdirSync(tmpdir()).filter((name) => name.startsWith('aeterna-scan-'))

beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'aeterna-files-mac-')))
  place = join(scratch, 'Client folders')
  inbox = join(scratch, 'inbox')
  const dataRoot = join(scratch, 'AppData', 'AETERNA CRM')
  for (const dir of [place, inbox, dataRoot, join(scratch, 'this-pc'), join(scratch, 'home')]) mkdirSync(dir, { recursive: true })
  setDataPaths(dataPathsFor(dataRoot, undefined, { pcFolder: join(scratch, 'this-pc') }))
  setFilesSwitches({ clientFolders: true })
  dragged = []
  bin = []
})
afterEach(() => {
  removeOpenedCopies()
  setFilesSwitches(null)
  setCommsPlatform(null)
  setMacDocumentsShell(null)
  setScanInboxSeam(null)
  setDocumentsKey(undefined)
  clearClientChangeListeners()
  clearClientDeleteChecks()
  rmSync(scratch, { recursive: true, force: true })
})

describe('files.fromScanInbox', () => {
  it('adds a scan under the name given, with its own ending, to the sub-folder chosen, and sends it to the Bin', async () => {
    await practice()
    const filed = await as('staff').ok('files.fromScanInbox', { clientId: alder, name: 'Scan 2.PDF', title: 'Bank statement June', subFolder: 'VAT' })
    expect([filed.added.map((f) => f.fileName), filed.skipped, filed.movedToBin]).toEqual([['Bank statement June.PDF'], [], true])
    expect(readFileSync(join(place, ALDER, 'VAT', 'Bank statement June.PDF'), 'utf8')).toBe('made-up Scan 2.PDF')
    expect([bin, readdirSync(inbox), onTheWay()]).toEqual([['Scan 2.PDF'], ['Scan 1.pdf'], []])
    expect(ipc.events.filter((e) => e.event === 'files.changed').map((e) => (e.payload as { clientIds: number[] }).clientIds)).toEqual([[alder]])
  })

  it('takes one into the encrypted store when it is to be sealed, and nothing into the folder', async () => {
    await practice()
    const filed = await as('staff').ok('files.fromScanInbox', { clientId: alder, name: 'Scan 1.pdf', title: 'Passport', sealAs: 'identity' })
    expect(filed.added).toHaveLength(1)
    expect(db.prepare('SELECT state, document_id IS NOT NULL AS held FROM client_files').all()).toEqual([{ state: 'sealed', held: 1 }])
    expect([filesIn(), filesIn('VAT'), bin]).toEqual([['VAT'], [], ['Scan 1.pdf']])
  })

  it('says when the scan is still in the inbox, having added it', async () => {
    await practice()
    bin = null
    expect((await as('staff').ok('files.fromScanInbox', { clientId: alder, name: 'Scan 1.pdf', title: 'Letter' })).movedToBin).toBe(false)
    expect([filesIn('General'), readdirSync(inbox).sort()]).toEqual([['Letter.pdf'], ['Scan 1.pdf', 'Scan 2.PDF']])
  })

  it('refuses a client that isn’t theirs, a path, a scan that has gone and a scan with no name, and leaves the inbox as it was', async () => {
    await practice()
    const ask = (over: object): Promise<string> => refusal('staff', 'files.fromScanInbox', { clientId: alder, name: 'Scan 1.pdf', title: 'Letter', ...over })
    expect(await ask({ clientId: birch })).toMatch(/^forbidden/)
    expect(await ask({ paths: ['/etc/passwd'] })).toBe('invalid: A scan is named by its file name in the scan inbox: no path can be given.')
    expect(await ask({ name: '../secret.pdf' })).toBe('invalid: Name a scan in the scan inbox by its file name.')
    expect(await ask({ name: 'Gone.pdf' })).toBe('not_found: “Gone.pdf” is no longer in the scan inbox.')
    expect(await ask({ name: 'notes.txt' })).toBe('invalid: Only a PDF or a picture can be filed from the scan inbox.')
    expect(await ask({ title: ' ' })).toMatch(/^invalid/)
    expect(await ask({ subFolder: 'Nowhere' })).toMatch(/^(invalid|not_found|conflict)/)
    expect([bin, readdirSync(inbox).sort(), filesIn('General'), onTheWay()]).toEqual([[], ['Scan 1.pdf', 'Scan 2.PDF'], [], []])
  })
})

describe('files.startDrag', () => {
  const add = async (over: object = {}): Promise<number> => (await as('staff').ok('files.fromScanInbox', { clientId: alder, name: 'Scan 1.pdf', title: 'Letter', ...over })).added[0].id

  it('hands over a copy under the file’s own name, never the client’s own file, and forgets it later', async () => {
    await practice()
    await as('staff').ok('files.startDrag', { id: await add() })
    expect(dragged).toHaveLength(1)
    const [{ from, file }] = dragged
    expect([from, basename(file), readFileSync(file, 'utf8')]).toEqual([ipc.senderId, 'Letter.pdf', 'made-up Scan 1.pdf'])
    expect(file.startsWith(place)).toBe(false)
    rmSync(file)
    expect(filesIn('General')).toEqual(['Letter.pdf'])
    removeOpenedCopies()
    expect(existsSync(dirname(file))).toBe(false)
  })

  it('hands over the copy opening a sealed file makes, and works while the app is read-only', async () => {
    await practice()
    const id = await add({ sealAs: 'identity', title: 'Passport' })
    await as('manager').ok('files.startDrag', { id })
    expect([basename(dragged[0].file), readFileSync(dragged[0].file, 'utf8')]).toEqual(['Passport.pdf', 'made-up Scan 1.pdf'])
  })

  it('is not added again when it is let go over the app itself, and what came with it is', async () => {
    await practice()
    await as('staff').ok('files.startDrag', { id: await add() })
    const own = dragged[0].file
    const answer = { name: 'Letter.pdf', reason: 'It was dragged from AETERNA CRM, so it is here already.' }
    expect(await as('staff').ok('files.addDropped', { clientId: alder, paths: [own] })).toEqual({ added: [], skipped: [answer], cancelled: false })
    const both = await as('staff').ok('files.addDropped', { clientId: alder, paths: [own, join(inbox, 'Scan 2.PDF')] })
    expect([both.added.map((f) => f.fileName), both.skipped, filesIn('General')]).toEqual([['Scan 2.PDF'], [answer], ['Letter.pdf', 'Scan 2.PDF']])
  })

  it('refuses somebody else’s client’s file and one that has gone, and starts no drag', async () => {
    await practice()
    const id = await add()
    db.prepare('UPDATE clients SET assigned_to = ? WHERE id = ?').run(actorFor('partner').id, alder)
    expect(await refusal('staff', 'files.startDrag', { id })).toMatch(/^forbidden/)
    rmSync(join(place, ALDER, 'General', 'Letter.pdf'))
    expect(await refusal('partner', 'files.startDrag', { id })).toMatch(/^not_found: Letter\.pdf is missing/)
    expect(dragged).toEqual([])
  })
})

describe('both', () => {
  it('answer unavailable anywhere but on a Mac, and while client folders are off', async () => {
    await practice({ platform: 'win32' })
    expect(await refusal('partner', 'files.fromScanInbox', { clientId: alder, name: 'Scan 1.pdf', title: 'Letter' })).toBe(`unavailable: ${NOT_ON_THIS_COMPUTER}`)
    expect(await refusal('partner', 'files.startDrag', { id: 999 })).toBe(`unavailable: ${NOT_ON_THIS_COMPUTER}`)
    setFilesSwitches({ clientFolders: false })
    setMacDocumentsShell(null, 'darwin')
    expect(await refusal('partner', 'files.startDrag', { id: 999 })).toMatch(/^unavailable: Client folders aren’t switched on/)
    expect([bin, dragged]).toEqual([[], []])
  })
})
