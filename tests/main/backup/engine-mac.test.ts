/**
 * The backup engine on a Mac (split out of tests/main/backup/engine.test.ts
 * by topic, P9.77f, to keep each file under 800 lines; the set-up below is
 * copied from it): the timing lines for the heavy backup steps (P9.75),
 * instant APFS copies of the database (P9.75c) and backups to a card or an
 * external drive (P9.75f), each with Windows pinned as before.
 */
import { copyFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { namedFor } from '@main/backup/store'
import { backupKeys, CHUNK } from '@main/backup/crypto'
import { checkWrittenBackup, documentsTimingLine, EJECT_REMINDER, MAC_DRIVES, makeBackup, onMacDrive, plainBackupError, type BackupSource } from '@main/backup/create'
import { opensWithKey, snapshotDatabase } from '@main/backup/database-copy'
import { headerIsGenuine, readBackupHeader, readIndex } from '@main/backup/file'
import { createMemoryLogger } from '@main/app/logger'
import { actorFor } from '../../helpers/db'
import { KEY, cleanUp, practice, scratch, type Practice } from './helpers'

afterEach(cleanUp)

const partner = actorFor('partner')

function source(p: Practice, at = '2026-10-12T09:00:00Z'): BackupSource & { setNow(iso: string): void } {
  let clock = new Date(at)
  return {
    db: p.db,
    dbPath: p.paths.database,
    docsDir: p.paths.documents,
    workDir: join(p.paths.root, 'backup-work'),
    databaseKey: p.key,
    appVersion: '1.0.0-test',
    fileName: namedFor('Alder & Birch LLP'),
    now: () => clock,
    setNow: (iso) => (clock = new Date(iso))
  }
}

describe('the Mac’s timing lines for the heavy backup steps (P9.75)', () => {
  /** A logged line without its time: 'INFO [scope] message'. */
  const untimed = (lines: string[]): string[] => lines.map((l) => l.slice(l.indexOf(' ') + 1))

  async function backupOn(platform: NodeJS.Platform): Promise<{ lines: string[]; entries: unknown; stored: number }> {
    const p = practice()
    p.addDocument('CL0001/letter.pdf', 'A MADE UP LETTER')
    p.addDocument('CL0002/accounts.pdf', Buffer.alloc(CHUNK + 9, 2))
    p.addDocument('CL0002/notes.txt', 'MADE UP NOTES')
    const log = createMemoryLogger()
    const made = await makeBackup(source(p), join(p.paths.root, 'backups'), { kind: 'manual', actor: partner, note: null, log, platform })
    // The read-back check still runs and passes, and the list of documents is in the documents folder's order.
    const keys = backupKeys(KEY)
    expect(headerIsGenuine(keys, await checkWrittenBackup(made.path, keys))).toBe(true)
    const { header, dataStart } = await readBackupHeader(made.path)
    const index = await readIndex(made.path, keys, header, dataStart)
    return { lines: untimed(log.lines), entries: index.entries.map((e) => ({ rel: e.rel, size: e.size, sha256: e.sha256 })), stored: made.header.documents.stored }
  }

  it('on a Mac, logs how long the quick_check and the documents loop took, and the backup is the same', async () => {
    const mac = await backupOn('darwin')
    expect(mac.lines).toHaveLength(2)
    expect(mac.lines[0]).toMatch(/^INFO timing: quick_check \d+\.\d s$/)
    expect(mac.lines[1]).toMatch(/^INFO timing: backup documents 3 files in \d+\.\d s$/)
    expect(mac.stored).toBe(3)
    // Windows' backup of the same folder lists the same documents in the same order.
    const windows = await backupOn('win32')
    expect(windows.entries).toEqual(mac.entries)
    expect((mac.entries as Array<{ rel: string }>).map((e) => e.rel)).toEqual(['CL0001/letter.pdf', 'CL0002/accounts.pdf', 'CL0002/notes.txt'])
  })

  it('on Windows (and Linux) writes no timing line at all', async () => {
    expect((await backupOn('win32')).lines).toEqual([])
    expect((await backupOn('linux')).lines).toEqual([])
  })

  it('words the documents line with thousands marked, one decimal place, and one file as one', () => {
    expect(documentsTimingLine(1234, '4.2')).toBe('timing: backup documents 1,234 files in 4.2 s')
    expect(documentsTimingLine(1, '0.0')).toBe('timing: backup documents 1 file in 0.0 s')
    expect(documentsTimingLine(0, '0.0')).toBe('timing: backup documents 0 files in 0.0 s')
  })
})

describe('instant APFS copies of the database on a Mac (P9.75c)', () => {
  /** Stand-ins for the program runner and Node's copy that write down each call and copy for real. */
  function tools(platform: NodeJS.Platform, cp: (source: string, target: string) => void = copyFileSync) {
    const calls: string[] = []
    return {
      calls,
      platform,
      run: (file: string, args: string[]) => {
        calls.push(`run ${file} ${args.join(' ')}`)
        cp(args[1], args[2])
      },
      copyFile: (source: string, target: string) => {
        calls.push(`copyFile ${source} ${target}`)
        copyFileSync(source, target)
      }
    }
  }

  it('on a Mac clones with /bin/cp -c and fixed arguments, and the copy opens with the key', () => {
    const p = practice()
    const target = join(scratch(), 'snapshot.db')
    const mac = tools('darwin')
    snapshotDatabase(p.db, p.paths.database, target, mac)
    expect(mac.calls).toEqual([`run /bin/cp -c ${p.paths.database} ${target}`])
    expect(opensWithKey(target, KEY)).toBe(true)
  })

  it('on a Mac copies the file whole when the clone fails, and the copy still opens', () => {
    const p = practice()
    const target = join(scratch(), 'snapshot.db')
    const mac = tools('darwin', () => {
      throw new Error('cp: clonefile failed: Operation not supported')
    })
    snapshotDatabase(p.db, p.paths.database, target, mac)
    expect(mac.calls).toEqual([`run /bin/cp -c ${p.paths.database} ${target}`, `copyFile ${p.paths.database} ${target}`])
    expect(opensWithKey(target, KEY)).toBe(true)
  })

  it('on a Mac still refuses a copy that isn’t encrypted', () => {
    const p = practice()
    const target = join(scratch(), 'snapshot.db')
    const mac = tools('darwin', (_source, to) => writeFileSync(to, Buffer.concat([Buffer.from('SQLite format 3\0', 'ascii'), Buffer.alloc(100)])))
    expect(() => snapshotDatabase(p.db, p.paths.database, target, mac)).toThrow('The database file isn’t encrypted, so it wasn’t copied into a backup.')
  })

  it('on a Mac with no stand-in runs /bin/cp -c itself, with no shell and a five-minute limit (P9.75m)', async () => {
    const p = practice()
    const target = join(scratch(), 'snapshot.db')
    // Node's execFileSync replaced for this case only: it copies the file as cp would, so no Mac program runs here.
    const execFileSync = vi.fn((_file: string, args: string[]) => copyFileSync(args[1], args[2]))
    vi.resetModules()
    vi.doMock('node:child_process', () => ({ execFileSync }))
    try {
      const fresh = await import('@main/backup/database-copy')
      fresh.snapshotDatabase(p.db, p.paths.database, target, { platform: 'darwin' })
    } finally {
      vi.doUnmock('node:child_process')
      vi.resetModules()
    }
    expect(execFileSync).toHaveBeenCalledTimes(1)
    expect(execFileSync).toHaveBeenCalledWith('/bin/cp', ['-c', p.paths.database, target], { stdio: 'ignore', timeout: 300000 })
    expect(opensWithKey(target, KEY)).toBe(true)
  })

  it('on Windows (and Linux) copies with copyFileSync and the same two arguments as today, starting no program', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const p = practice()
      const target = join(scratch(), 'snapshot.db')
      const copy = tools(platform)
      snapshotDatabase(p.db, p.paths.database, target, copy)
      expect(copy.calls).toEqual([`copyFile ${p.paths.database} ${target}`])
      expect(opensWithKey(target, KEY)).toBe(true)
    }
  })
})

describe('backups to a card or external drive on a Mac (P9.75f)', () => {
  /** An error as Node's file calls give one: its code, and the file it names when it names one. */
  const fsError = (code: string, path?: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: made up`), path === undefined ? { code } : { code, path })

  /** Today's words, which every system but a Mac (and a Mac's other folders) keeps. */
  const TODAY = {
    full: 'The backup folder’s drive is full, so no backup was made. Free some space or choose another folder.',
    unwritable: 'The backup folder can’t be written to, so no backup was made. Check files can be saved there, or choose another folder.',
    away: 'The backup folder isn’t available (the drive may have been unplugged), so no backup was made.',
    unexpected: 'No backup was made because something unexpected went wrong. The details are in the app’s log.'
  }
  const MAC = {
    full: 'The drive is full, so no backup was made. Free some space on it, or choose another folder.',
    away: 'The drive or network folder was removed or stopped answering, so no backup was made. Reconnect it and try again, or choose another folder.',
    readOnly: 'The drive is read-only, so no backup was made. Choose a folder on a drive the Mac can write to.'
  }

  it('knows a folder under /Volumes/ on a Mac, and nothing anywhere else', () => {
    expect(MAC_DRIVES).toBe('/Volumes')
    expect(onMacDrive('/Volumes/SD Card/AETERNA backups', 'darwin')).toBe(true)
    expect(onMacDrive('/Volumes/Backup Drive', 'darwin')).toBe(true)
    expect(onMacDrive('/Volumes', 'darwin')).toBe(false)
    expect(onMacDrive('/Volumes/', 'darwin')).toBe(false)
    expect(onMacDrive('/VolumesExtra/Card', 'darwin')).toBe(false)
    expect(onMacDrive('/Volumes/../Users/pat/Backups', 'darwin')).toBe(false)
    expect(onMacDrive('/Users/pat/Documents/AETERNA backups', 'darwin')).toBe(false)
    for (const platform of ['win32', 'linux'] as const) expect(onMacDrive('/Volumes/SD Card/AETERNA backups', platform)).toBe(false)
    expect(onMacDrive('E:\\AETERNA backups', 'win32')).toBe(false)
  })

  it('words a full, removed, silent or read-only drive plainly, and keeps today’s words for the rest', () => {
    const drive = '/Volumes/SD Card/AETERNA backups'
    const inside = `${drive}/documents/ab/cd.partial`
    expect(plainBackupError(fsError('ENOSPC', inside), drive).message).toBe(MAC.full)
    expect(plainBackupError(fsError('ENOENT', inside), drive).message).toBe(MAC.away)
    expect(plainBackupError(fsError('EIO'), drive).message).toBe(MAC.away)
    expect(plainBackupError(fsError('ENOENT', drive), drive).message).toBe(MAC.away)
    expect(plainBackupError(fsError('EROFS', inside), drive).message).toBe(MAC.readOnly)
    // Other codes keep today's words on a drive too.
    expect(plainBackupError(fsError('EACCES', inside), drive).message).toBe(TODAY.unwritable)
    expect(plainBackupError(fsError('EPERM', inside), drive).message).toBe(TODAY.unwritable)
    expect(plainBackupError(fsError('ENOTDIR', inside), drive).message).toBe(TODAY.away)
    expect(plainBackupError(new Error('made up'), drive).message).toBe(TODAY.unexpected)
    // A file the error names off the drive (the working copy on the Mac's own disk) isn't the drive's fault.
    expect(plainBackupError(fsError('ENOSPC', '/Users/pat/Library/Application Support/AETERNA CRM/backup-work/snapshot-1-2.db'), drive).message).toBe(TODAY.full)
    expect(plainBackupError(fsError('ENOENT', '/Volumes/SD Card/elsewhere/x'), drive).message).toBe(TODAY.away)
    const cause = fsError('EIO')
    expect(plainBackupError(cause, drive).cause).toBe(cause)
  })

  it('keeps today’s words for every code when no drive is named, as on Windows', () => {
    const at = 'E:\\AETERNA backups\\x.partial'
    expect(plainBackupError(fsError('ENOSPC', at)).message).toBe(TODAY.full)
    for (const code of ['EACCES', 'EPERM', 'EROFS']) expect(plainBackupError(fsError(code, at)).message).toBe(TODAY.unwritable)
    for (const code of ['ENOENT', 'ENOTDIR', 'EIO']) expect(plainBackupError(fsError(code, at)).message).toBe(TODAY.away)
    expect(plainBackupError(fsError('EBUSY', at)).message).toBe(TODAY.unexpected)
    expect(plainBackupError(fsError('EIO')).message).toBe(TODAY.away)
  })

  /** A practice whose backup folder sits in a stand-in for /Volumes/, a backup there on `platform`, and the drive pulled out as the backup file is written or read back, when `pullAt` is given. */
  function backupToDrive(platform: NodeJS.Platform, pullAt?: 'writing' | 'checking') {
    const p = practice()
    p.addDocument('CL0001/letter.pdf', 'A MADE UP LETTER')
    const drives = scratch('aeterna-volumes-')
    const store = join(drives, 'SD Card', 'AETERNA backups')
    let pulled = false
    const onProgress = (s: { stage: string }) => {
      if (pullAt && s.stage === pullAt && !pulled) {
        pulled = true
        rmSync(join(drives, 'SD Card'), { recursive: true, force: true })
      }
    }
    return { p, store, made: makeBackup(source(p), store, { kind: 'manual', actor: partner, note: null, platform, macDrives: drives, onProgress }) }
  }

  it('on a Mac, a finished backup on a drive carries the reminder to eject it; one in an ordinary folder doesn’t', async () => {
    const { made } = backupToDrive('darwin')
    const done = await made
    expect(done.ejectReminder).toBe(EJECT_REMINDER)
    expect(EJECT_REMINDER).toBe('Before you unplug a card or drive, eject it in Finder.')
    expect(done.header.documents).toMatchObject({ listed: 1, stored: 1, missing: 0 })
    const p = practice()
    const ordinary = await makeBackup(source(p), join(p.paths.root, 'backups'), { kind: 'manual', actor: partner, note: null, platform: 'darwin', macDrives: scratch('aeterna-volumes-') })
    expect('ejectReminder' in ordinary).toBe(false)
  })

  it('on a Mac, a drive pulled out part-way says so, and nothing is recorded', async () => {
    for (const pullAt of ['writing', 'checking'] as const) {
      const { p, made } = backupToDrive('darwin', pullAt)
      await expect(made).rejects.toThrow(MAC.away)
      expect(p.db.prepare('SELECT COUNT(*) AS n FROM backups').get()).toEqual({ n: 0 })
    }
  })

  /** Devices as a Mac sees them (P9.75o): the Mac's own disk is 1, and so is its alias under /Volumes; a share and a card are on others; anything else can't be read. */
  function macDevices(): { device: (path: string) => number | null; asked: string[] } {
    const known: Record<string, number> = {
      '/': 1,
      '/Users/pat': 1,
      '/Volumes': 1,
      '/Volumes/Macintosh HD': 1,
      '/Volumes/Macintosh HD/Users/pat/Backups': 1,
      '/Volumes/OfficeNAS': 7,
      '/Volumes/OfficeNAS/Backups': 7,
      '/Volumes/SD Card': 9
    }
    const asked: string[] = []
    return { asked, device: (path) => (asked.push(path), known[path] ?? null) }
  }

  it('leaves the Mac’s own disk under /Volumes out, and keeps a share, a card and a pulled-out drive in (P9.75o)', () => {
    const { device, asked } = macDevices()
    // The alias of the Mac's own disk, and a folder not made yet on it (its nearest folder that exists is read).
    expect(onMacDrive('/Volumes/Macintosh HD/Users/pat/Backups', 'darwin', MAC_DRIVES, device)).toBe(false)
    expect(onMacDrive('/Volumes/Macintosh HD/Users/pat/Backups/New', 'darwin', MAC_DRIVES, device)).toBe(false)
    // A network share and a card are on devices of their own; a share can't be told from a drive, so both count.
    expect(onMacDrive('/Volumes/OfficeNAS/Backups', 'darwin', MAC_DRIVES, device)).toBe(true)
    expect(onMacDrive('/Volumes/SD Card/AETERNA backups', 'darwin', MAC_DRIVES, device)).toBe(true)
    // A drive already pulled out: nothing of it can be read, and /Volumes itself (the Mac's own disk) is never asked.
    asked.length = 0
    expect(onMacDrive('/Volumes/Gone Drive/AETERNA backups', 'darwin', MAC_DRIVES, device)).toBe(true)
    expect(asked).toEqual(['/', '/Volumes/Gone Drive/AETERNA backups', '/Volumes/Gone Drive'])
    // The Mac's own disk unreadable: P9.75f's rule, a folder under /Volumes/ counts.
    expect(onMacDrive('/Volumes/Macintosh HD/Users/pat/Backups', 'darwin', MAC_DRIVES, () => null)).toBe(true)
    // Off /Volumes/, and on every other system, no device is read.
    asked.length = 0
    expect(onMacDrive('/Users/pat/Backups', 'darwin', MAC_DRIVES, device)).toBe(false)
    expect(onMacDrive('/Volumes', 'darwin', MAC_DRIVES, device)).toBe(false)
    for (const platform of ['win32', 'linux'] as const) {
      expect(onMacDrive('/Volumes/OfficeNAS/Backups', platform, MAC_DRIVES, device)).toBe(false)
      expect(onMacDrive('/Volumes/SD Card/AETERNA backups', platform, MAC_DRIVES, device)).toBe(false)
    }
    expect(asked).toEqual([])
  })

  it('on a Mac, a backup to its own disk through /Volumes carries no reminder; one to a share does (P9.75o)', async () => {
    const p = practice()
    const drives = scratch('aeterna-volumes-')
    const store = join(drives, 'Macintosh HD', 'AETERNA backups')
    const ownDisk = () => 1
    const done = await makeBackup(source(p), store, { kind: 'manual', actor: partner, note: null, platform: 'darwin', macDrives: drives, macDevice: ownDisk })
    expect('ejectReminder' in done).toBe(false)
    // A folder there on another device (a share or a drive) carries it.
    const other = (path: string) => (path === '/' ? 1 : 2)
    const onShare = await makeBackup(source(p), join(drives, 'OfficeNAS', 'AETERNA backups'), { kind: 'manual', actor: partner, note: null, platform: 'darwin', macDrives: drives, macDevice: other })
    expect(onShare.ejectReminder).toBe(EJECT_REMINDER)
  })

  it('on Windows (and Linux), the same backups keep today’s result and today’s words', async () => {
    for (const platform of ['win32', 'linux'] as const) {
      const { made } = backupToDrive(platform)
      const done = await made
      expect(Object.keys(done).sort()).toEqual(['bytes', 'fileName', 'header', 'id', 'newDocuments', 'path', 'store'])
      for (const pullAt of ['writing', 'checking'] as const) {
        const pulled = backupToDrive(platform, pullAt)
        await expect(pulled.made).rejects.toThrow(TODAY.away)
      }
    }
  })
})
