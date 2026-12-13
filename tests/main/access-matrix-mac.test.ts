/**
 * The access matrix, continued (split out of tests/main/access-matrix.test.ts
 * by topic, P9.77e, to keep each file under 800 lines; the matrix itself, its
 * classes and the proveClientScoping() tables stay there).
 *
 * The scoping check: checkClientScoping() (tests/helpers/access.ts) passes
 * channels that keep a member of staff to their own clients, fails a leaky
 * handler, a fixture that proves nothing and a role the channel doesn't
 * serve getting an answer, and provedInSource() reads which channels a test
 * file proves from its source.
 *
 * A Mac's four channels that carry no client data (P9.73h) are tested at the
 * end, through the registry: the Mac's icon for a kind of file
 * (documents.fileIcons, by extension only) and the scan inbox (its folder,
 * the scanner's own file names, and choosing the folder, a write with one
 * audit entry), for every role that may add documents, with mac-documents.ts's
 * and scan-inbox.ts's seams set to a made-up Mac; with them set to Windows,
 * and off a Mac with the computer's own, each answers unavailable before
 * anything is read.
 *
 * So are a Mac's three system channels (P9.73n): secure typing
 * (system.secureEntry, public, as the sign-in screen uses it), the
 * unsaved-changes dot (system.documentEdited) and Remove AETERNA from this
 * Mac (system.removeThisMac, a write: partners only, the password entered
 * again, a backup from the last hour, one audit entry), with system.ts's
 * Mac seam standing in for Electron, closing the database and quitting; the
 * removal deletes made-up files in a folder of its own. On Windows the first
 * two answer without calling the Mac's side, and the removal refuses before
 * anything is looked at.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { CHANNELS } from '@shared/ipc/contract'
import { ROLES, type Role } from '@shared/domain/roles'
import { writeLease } from '@main/app/lease'
import { dataPathsFor, setDataPaths } from '@main/app/paths'
import { createSession } from '@main/auth/service'
import { clearAllReauth, grantReauth } from '@main/auth/reauth'
import { setBackupPlatform } from '@main/backup/platform'
import { bindSession, clearSessionBindings } from '@main/ipc/context'
import { setSystemMacSeam } from '@main/ipc/system'
import { nodeRemovalFs } from '@main/app/remove-data'
import { clearHandlers, handle } from '@main/ipc/registry'
import { getSetting } from '@main/db/settings'
import { clearJobs } from '@main/jobs'
import { NOT_ON_THIS_COMPUTER, forgetIcons, setMacDocumentsShell } from '@main/records/comms/mac-documents'
import { setCommsPlatform } from '@main/records/comms/platform'
import { SCAN_INBOX_GROUP, setScanInboxSeam } from '@main/records/comms/scan-inbox'
import { checkClientScoping, provedInSource, type ScopeFixture } from '../helpers/access'
import { actorFor, createTestDb } from '../helpers/db'
import { createTestIpc } from '../helpers/ipc'
import { fakePlatform } from './comms/helpers'

const exportsDir = mkdtempSync(join(tmpdir(), 'aeterna-access-matrix-'))

afterEach(() => {
  clearHandlers()
  clearJobs()
  clearSessionBindings()
  setBackupPlatform(null)
})

afterAll(() => {
  rmSync(exportsDir, { recursive: true, force: true })
})

describe('the scoping check', () => {
  const get: ScopeFixture<'clients.get'> = { arrange: (k) => ({ id: k.clientId }), shows: 'refused' }
  const list: ScopeFixture<'clients.list'> = { arrange: () => ({}), shows: (page, k) => page.rows.some((r) => r.id === k.clientId) }
  /** Handlers that serve whoever is signed in, whatever is assigned to them. */
  const leaky = (): void => {
    clearHandlers()
    handle('clients.get', (req, ctx) => {
      ctx.requireActor()
      return ctx.db.prepare('SELECT id, name FROM clients WHERE id = ?').get(req.id) as never
    })
    handle('clients.list', (_req, ctx) => {
      ctx.requireActor()
      return { rows: ctx.db.prepare('SELECT id, name FROM clients').all() } as never
    })
  }

  it('passes channels that keep a member of staff to the clients assigned to them', async () => {
    await checkClientScoping('clients.get', get)
    await checkClientScoping('clients.list', list)
  })

  it('fails a channel that serves the outsider a client that isn’t theirs', async () => {
    await expect(checkClientScoping('clients.get', get, { register: leaky })).rejects.toThrow('clients.get served Olly Outsider')
    await expect(checkClientScoping('clients.list', list, { register: leaky })).rejects.toThrow('clients.list showed Olly Outsider')
  })

  it('fails a fixture that proves nothing, and a role the channel doesn’t serve getting an answer', async () => {
    await expect(checkClientScoping('clients.get', { arrange: () => ({ id: 9999 }), shows: 'refused' })).rejects.toThrow('clients.get refused a staff, who may use it: not_found')
    await expect(checkClientScoping('clients.list', { ...list, shows: () => false })).rejects.toThrow('left the client out of a staff’s answer')
    await expect(checkClientScoping('clients.get', { ...get, minRole: 'manager' })).rejects.toThrow('clients.get serves a manager and above, but a staff got an answer')
  })

  it('reads which channels a test file proves from its source', () => {
    const table = "proveClientScoping({ 'clients.get': { arrange: (k) => ({ id: k.clientId }), shows: 'refused' }, 'clients.list': fixture })"
    expect(provedInSource(table)).toEqual(['clients.get', 'clients.list'])
    expect(provedInSource(`describe('x', () => { ${table} })`, 'nested.test.tsx')).toEqual(['clients.get', 'clients.list'])
    expect(provedInSource("// proveClientScoping({ 'clients.get': … }) in a comment proves nothing")).toEqual([])
    expect(() => provedInSource('proveClientScoping(table)')).toThrow('inline')
    expect(() => provedInSource('proveClientScoping({ ...table })')).toThrow('quoted name')
  })
})

describe('a Mac’s channels with no client data (P9.73h)', () => {
  const MAC_ONLY = ['documents.fileIcons', 'scanInbox.get', 'scanInbox.list', 'scanInbox.chooseFolder'] as const

  afterEach(() => {
    setMacDocumentsShell(null)
    forgetIcons()
    setScanInboxSeam(null)
    setCommsPlatform(null)
  })

  /**
   * A practice on a made-up computer of `platform`, through the registry: a
   * data folder and a scan inbox folder beside it, the Mac's icons (each an
   * extension's made-up data URL) and its folder panel (choosing the scan
   * inbox) as stand-ins that record what they are asked.
   */
  function computer(platform: NodeJS.Platform, options: { readOnly?: boolean } = {}) {
    const { db } = createTestDb()
    const ipc = createTestIpc(db, { readOnly: options.readOnly })
    const root = realpathSync(mkdtempSync(join(exportsDir, 'mac-')))
    setDataPaths(dataPathsFor(join(root, 'data')))
    const scans = join(root, 'Scans')
    mkdirSync(scans)
    const asked: string[] = []
    setMacDocumentsShell(
      {
        fileIcon: async (path) => {
          asked.push(`icon ${path}`)
          return { isEmpty: () => false, toDataURL: () => `data:image/png;base64,${path.slice(2)}` }
        },
        sender: async () => null
      },
      platform
    )
    setScanInboxSeam({ platform, user: 'made-up-mac-user', probe: { platform: 'darwin', home: join(root, 'home'), env: {}, realPath: () => null, readText: () => null, registryRoots: () => [] } })
    const panel = fakePlatform()
    panel.chooseFolder = async (title) => {
      asked.push(`panel ${title}`)
      return scans
    }
    const saved = () => getSetting<{ folder: string }>(db, SCAN_INBOX_GROUP, 'made-up-mac-user') ?? null
    return { db, ipc, scans, asked, saved }
  }

  it('declares the folder choice a write, so the read-only gate and the audit check apply, and the three others reads', () => {
    expect(MAC_ONLY.map((c) => CHANNELS[c].kind)).toEqual(['read', 'read', 'read', 'write'])
  })

  it('serves every role that may add documents on a Mac: icons by extension, the scan inbox folder chosen with one audit entry, and the scanner’s own files', async () => {
    for (const role of ROLES as readonly Role[]) {
      forgetIcons()
      const m = computer('darwin')
      m.ipc.signInAs(role)
      expect(await m.ipc.ok('documents.fileIcons', { exts: ['pdf', '.PNG', 'pdf'] })).toEqual({ pdf: 'data:image/png;base64,pdf', png: 'data:image/png;base64,png' })
      expect(await m.ipc.ok('scanInbox.get', undefined)).toEqual({ folder: null, syncedBy: null, warning: null })
      expect(await m.ipc.ok('scanInbox.list', undefined)).toEqual([])
      const audited = m.ipc.auditCount()
      expect(await m.ipc.ok('scanInbox.chooseFolder', undefined)).toEqual({ folder: m.scans, syncedBy: null, warning: null, cancelled: false })
      expect({ audit: m.ipc.auditCount() - audited, saved: m.saved() }).toEqual({ audit: 1, saved: { folder: m.scans } })
      writeFileSync(join(m.scans, 'Scan 0001.pdf'), 'Made-up scanned pages')
      writeFileSync(join(m.scans, 'notes.txt'), 'Not a scan')
      expect((await m.ipc.ok('scanInbox.list', undefined)).map((s) => ({ name: s.name, sizeBytes: s.sizeBytes }))).toEqual([{ name: 'Scan 0001.pdf', sizeBytes: 21 }])
      // Icons are kept for the run: each kind is asked of the Mac once.
      expect(m.asked).toEqual(['icon x.pdf', 'icon x.png', 'panel Choose the folder your scanner saves into'])
    }
  })

  it('serves up to 50 kinds of file in one icons request and refuses 51, after asking the Mac for the first one only (P9.73y)', async () => {
    const kinds = (n: number): string[] => Array.from({ length: n }, (_, i) => `k${i}`)
    const m = computer('darwin')
    m.ipc.signInAs('staff')
    const r = await m.ipc.call('documents.fileIcons', { exts: kinds(51) })
    expect(r.ok ? 'served' : { code: r.error.code, field: r.error.field }).toEqual({ code: 'invalid', field: 'exts' })
    // The first kind is looked up before the limit, so off a Mac the answer is unavailable before anything is read.
    expect(m.asked).toEqual(['icon x.k0'])
    forgetIcons()
    m.asked.length = 0
    expect(Object.keys(await m.ipc.ok('documents.fileIcons', { exts: kinds(50) }))).toEqual(kinds(50))
    // Icons are kept for the run, so the first kind's early lookup serves it in the loop too.
    expect(m.asked).toEqual(kinds(50).map((k) => `icon x.${k}`))
  })

  it('refuses choosing the folder under a read-only licence, saving nothing, and still answers the reads', async () => {
    const m = computer('darwin', { readOnly: true })
    m.ipc.signInAs('partner')
    const r = await m.ipc.call('scanInbox.chooseFolder', undefined)
    expect(r.ok ? 'served' : r.error.code).toBe('read_only')
    expect({ asked: m.asked, saved: m.saved() }).toEqual({ asked: [], saved: null })
    expect(await m.ipc.ok('scanInbox.get', undefined)).toEqual({ folder: null, syncedBy: null, warning: null })
  })

  it('answers unavailable on Windows before anything is read, and off a Mac with the computer’s own platform', async () => {
    const onWindows = async (m: ReturnType<typeof computer>): Promise<string[]> => {
      const answers: string[] = []
      for (const [channel, req] of [
        ['documents.fileIcons', { exts: ['pdf'] }],
        ['documents.fileIcons', { exts: [] }],
        ['documents.fileIcons', { exts: ['../x'] }],
        ['scanInbox.get', undefined],
        ['scanInbox.list', undefined],
        ['scanInbox.chooseFolder', undefined]
      ] as const) {
        const r = await m.ipc.call(channel, req as never)
        answers.push(r.ok ? 'served' : `${r.error.code}: ${r.error.message}`)
      }
      return answers
    }
    const unavailable = `unavailable: ${NOT_ON_THIS_COMPUTER}`
    const m = computer('win32')
    m.ipc.signInAs('partner')
    // A scan waits in the folder beside the data folder; nothing of it is read, and no folder is saved.
    writeFileSync(join(m.scans, 'Scan 0001.pdf'), 'Made-up scanned pages')
    const audited = m.ipc.auditCount()
    expect(await onWindows(m)).toEqual(Array.from({ length: 6 }, () => unavailable))
    if (process.platform !== 'darwin') {
      setMacDocumentsShell(null)
      setScanInboxSeam(null)
      expect(await onWindows(m)).toEqual(Array.from({ length: 6 }, () => unavailable))
    }
    expect({ asked: m.asked, saved: m.saved(), audit: m.ipc.auditCount() - audited }).toEqual({ asked: [], saved: null, audit: 0 })
  })
})

describe('a Mac’s system channels (P9.73n)', () => {
  afterEach(() => {
    setSystemMacSeam(null)
    clearAllReauth()
  })

  /**
   * A practice on a made-up computer of `platform`, through the registry: a
   * data folder with its backups folder inside, made-up files where the app
   * keeps them, and the Mac's side as stand-ins that record what they are
   * asked. The removal runs only when `runLater()` is called.
   */
  function computer(platform: NodeJS.Platform, options: { readOnly?: boolean; now?: () => Date } = {}) {
    const { db } = createTestDb()
    const ipc = createTestIpc(db, { readOnly: options.readOnly, now: options.now })
    const root = realpathSync(mkdtempSync(join(exportsDir, 'remove-')))
    const data = join(root, 'data')
    const home = join(root, 'home')
    const userData = join(home, 'Library', 'Application Support', 'AETERNA CRM')
    for (const dir of [join(data, 'backups'), join(data, 'logs'), join(data, 'documents'), userData]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(data, 'aeterna.db'), 'made-up database')
    writeFileSync(join(data, 'backups', 'made-up.aeb'), 'made-up backup')
    writeFileSync(join(data, 'logs', 'app.log'), 'made-up log')
    writeFileSync(join(userData, 'Cookies'), 'made-up profile')
    writeFileSync(join(home, 'Library', 'Application Support', '.uk.co.bitopi.aeternacrm'), 'made-up licence copy')
    setDataPaths(dataPathsFor(data))
    const asked: string[] = []
    let pending: (() => void) | null = null
    const pageGone = new Map<number, () => void>()
    setSystemMacSeam({
      platform,
      setSecureEntry: async (sender, on) => void asked.push(`secure ${sender} ${on}`),
      setDocumentEdited: async (sender, edited) => void asked.push(`edited ${sender} ${edited}`),
      whenPageGoes: async (sender, run) => void pageGone.set(sender, run),
      where: async () => {
        asked.push('where')
        return { home, userData }
      },
      fs: nodeRemovalFs,
      closeDatabase: () => void asked.push('close'),
      quit: () => void asked.push('quit'),
      later: (run) => {
        pending = run
      }
    })
    const backupAt = (at: Date): void => {
      db.prepare("INSERT INTO backups (file_name, file_path, folder, kind, bytes, key_fingerprint, app_version, created_at, updated_at) VALUES ('made-up.aeb', ?, ?, 'manual', 1, 'ABCD-EF01', '5.1.0', ?, ?)")
        .run(join(data, 'backups', `made-up-${at.getTime()}.aeb`), join(data, 'backups'), at.toISOString(), at.toISOString())
    }
    /** Signs in as `role`, having just entered the password again when `reauth` is set. */
    const signIn = (role: Role, reauth: boolean): void => {
      const sessionId = createSession(db, actorFor(role).id)
      bindSession(ipc.senderId, sessionId)
      if (reauth) grantReauth(sessionId)
    }
    const runLater = async (): Promise<void> => {
      const run = pending
      pending = null
      run?.()
      await new Promise((r) => setTimeout(r, 50))
    }
    /** The window's page crashed or loaded again, as Electron would say (P9.73ab). */
    const pageGoes = (): void => pageGone.get(ipc.senderId)?.()
    return { db, ipc, root, data, home, userData, asked, backupAt, signIn, runLater, hasLater: () => pending !== null, pageGoes }
  }

  const refusal = async (m: ReturnType<typeof computer>): Promise<string> => {
    const r = await m.ipc.call('system.removeThisMac', undefined)
    return r.ok ? 'served' : `${r.error.code}${r.error.field ? ` (${r.error.field})` : ''}`
  }

  it('declares the removal a write, so the read-only gate and the audit check apply, and the other two reads', () => {
    expect((['system.secureEntry', 'system.documentEdited', 'system.removeThisMac'] as const).map((c) => [CHANNELS[c].kind, (CHANNELS[c] as { auth?: 'public' }).auth ?? null])).toEqual([
      ['read', 'public'],
      ['read', null],
      ['write', null]
    ])
    expect((CHANNELS['system.removeThisMac'] as { allowWhenReadOnly?: true }).allowWhenReadOnly).toBeUndefined()
  })

  it('turns secure typing on and off for the calling window, signed out too, and sets the unsaved dot for anyone signed in', async () => {
    const m = computer('darwin')
    expect(await m.ipc.ok('system.secureEntry', { on: true })).toEqual({ on: true })
    expect(await m.ipc.ok('system.secureEntry', { on: false })).toEqual({ on: false })
    expect((await m.ipc.call('system.documentEdited', { edited: true })).ok).toBe(false)
    for (const role of ROLES as readonly Role[]) {
      m.ipc.signInAs(role)
      expect(await m.ipc.ok('system.documentEdited', { edited: true })).toEqual({ edited: true })
    }
    const r = await m.ipc.call('system.secureEntry', { on: 'yes' } as never)
    expect(r.ok ? 'served' : r.error.code).toBe('invalid')
    expect(m.asked).toEqual([`secure ${m.ipc.senderId} true`, `secure ${m.ipc.senderId} false`, ...ROLES.map(() => `edited ${m.ipc.senderId} true`)])
  })

  // P9.73ab (pass 358, B4-CB4-2): a signed-out page can't clear the dot (the channel needs a session) and a reloaded
  // page runs no cleanup, so main clears it when the session ends or the page goes.
  it.each([undefined, { reason: 'idle' }])('clears the unsaved dot itself when the window signs out (%o)', async (req) => {
    const m = computer('darwin')
    const s = m.ipc.senderId
    m.ipc.signInAs('staff')
    expect(await m.ipc.ok('system.documentEdited', { edited: true })).toEqual({ edited: true })
    await m.ipc.ok('auth.signOut', req as never)
    await new Promise((r) => setTimeout(r, 10))
    expect(m.asked).toEqual([`edited ${s} true`, `edited ${s} false`])
    expect((await m.ipc.call('system.documentEdited', { edited: false })).ok).toBe(false)
    expect(m.asked).toHaveLength(2)
  })

  it('clears the unsaved dot once when the page goes, and not again once the page has cleared it', async () => {
    const m = computer('darwin')
    const s = m.ipc.senderId
    m.ipc.signInAs('partner')
    await m.ipc.ok('system.documentEdited', { edited: true })
    m.pageGoes()
    await new Promise((r) => setTimeout(r, 10))
    m.pageGoes()
    await new Promise((r) => setTimeout(r, 10))
    expect(m.asked).toEqual([`edited ${s} true`, `edited ${s} false`])
    await m.ipc.ok('system.documentEdited', { edited: true })
    await m.ipc.ok('system.documentEdited', { edited: false })
    m.pageGoes()
    await m.ipc.ok('auth.signOut', undefined)
    await new Promise((r) => setTimeout(r, 10))
    expect(m.asked).toEqual([`edited ${s} true`, `edited ${s} false`, `edited ${s} true`, `edited ${s} false`])
  })

  it('removes the data from a Mac only for a partner who entered the password again, after a backup in the last hour, with one audit entry', async () => {
    const now = new Date()
    const m = computer('darwin', { now: () => now })
    for (const role of ['staff', 'manager'] as const) {
      m.signIn(role, true)
      expect(await refusal(m), role).toBe('forbidden')
    }
    m.signIn('partner', false)
    expect(await refusal(m)).toBe('forbidden (reauth)')
    m.signIn('partner', true)
    expect(await refusal(m)).toBe('conflict')
    m.backupAt(new Date(now.getTime() - 2 * 3_600_000))
    expect(await refusal(m)).toBe('conflict')
    // Another computer has the data folder open.
    m.backupAt(new Date(now.getTime() - 10 * 60_000))
    writeLease(m.data, { version: 1, pc: 'MADE-UP-OTHER-MAC', user: 'someone', since: now.toISOString(), heartbeat: now.toISOString() })
    expect(await refusal(m)).toBe('conflict')
    rmSync(join(m.data, 'data-lease.json'))
    expect(m.asked).not.toContain('close')
    const audited = m.ipc.auditCount()
    const answer = await m.ipc.ok('system.removeThisMac', undefined)
    expect(m.ipc.auditCount() - audited).toBe(1)
    expect(answer.removing).toEqual([join(m.data, 'aeterna.db'), join(m.data, 'documents'), join(m.data, 'logs'), m.userData, join(m.home, 'Library', 'Application Support', '.uk.co.bitopi.aeternacrm')])
    expect(answer.kept).toEqual([join(m.data, 'backups')])
    expect(answer.leftForYou.join(' ')).toContain('Keychain')
    // Nothing goes until after the answer: then the database closes, the files go, and the app quits.
    expect(readFileSync(join(m.data, 'aeterna.db'), 'utf8')).toBe('made-up database')
    await m.runLater()
    expect(m.asked.slice(-2)).toEqual(['close', 'quit'])
    expect(answer.removing.filter((p) => { try { readFileSync(p); return true } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT' } })).toEqual([])
    expect(readFileSync(join(m.data, 'backups', 'made-up.aeb'), 'utf8')).toBe('made-up backup')
  })

  it('refuses the removal under a read-only licence, before anything is looked at', async () => {
    const m = computer('darwin', { readOnly: true })
    m.signIn('partner', true)
    m.backupAt(new Date())
    expect(await refusal(m)).toBe('read_only')
    expect({ asked: m.asked, later: m.hasLater() }).toEqual({ asked: [], later: false })
  })

  it('on Windows answers secure typing and the dot without calling the Mac’s side, and refuses the removal before anything is looked at', async () => {
    const m = computer('win32')
    expect(await m.ipc.ok('system.secureEntry', { on: true })).toEqual({ on: false })
    m.signIn('partner', true)
    m.backupAt(new Date())
    expect(await m.ipc.ok('system.documentEdited', { edited: true })).toEqual({ edited: false })
    m.pageGoes()
    const audited = m.ipc.auditCount()
    const r = await m.ipc.call('system.removeThisMac', undefined)
    expect(r.ok ? 'served' : `${r.error.code}: ${r.error.message}`).toBe('unavailable: That works only in AETERNA CRM on a Mac.')
    expect({ asked: m.asked, later: m.hasLater(), audit: m.ipc.auditCount() - audited }).toEqual({ asked: [], later: false, audit: 0 })
    expect(readFileSync(join(m.data, 'aeterna.db'), 'utf8')).toBe('made-up database')
    // P9.73ab: nothing was marked, so a sign-out asks nothing of the Mac's side either.
    await m.ipc.ok('auth.signOut', undefined)
    await new Promise((r) => setTimeout(r, 10))
    expect(m.asked).toEqual([])
  })
})
