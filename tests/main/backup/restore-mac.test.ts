/**
 * A restore on a Mac (P9.75k; M-074, M-063): the integrity check of a backup
 * test and of a restore each write one timing line to the log, and the whole
 * of a restore runs with the Mac kept from idle sleep, let go when it is
 * prepared and when it fails. On Windows (and Linux) no timing line is
 * written and the blocker is never touched. Electron's powerSaveBlocker is a
 * stand-in that writes down each call; made-up data only.
 */
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryLogger, log as appLog, setAppLogger } from '@main/app/logger'
import { makeBackup, type BackupSource } from '@main/backup/create'
import { readPendingRestore, stageRestore, testBackup } from '@main/backup/restore'
import { namedFor } from '@main/backup/store'
import { setAwakeBlocker, type AwakeBlocker } from '@main/system/keep-awake'
import { actorFor } from '../../helpers/db'
import { KEY, OTHER_KEY, cleanUp, practice, type Practice } from './helpers'

const realLog = appLog()

afterEach(() => {
  setAwakeBlocker(null)
  setAppLogger(realLog)
  cleanUp()
})

const partner = actorFor('partner')

function source(p: Practice): BackupSource {
  const at = new Date('2026-10-12T09:00:00Z')
  return { db: p.db, dbPath: p.paths.database, docsDir: p.paths.documents, workDir: join(p.paths.root, 'backup-work'), databaseKey: p.key, appVersion: '1.0.0-test', fileName: namedFor('Alder & Birch LLP'), now: () => at }
}

/** A stand-in for Electron's powerSaveBlocker that writes down each call, ids from 42. */
function standIn(): AwakeBlocker & { calls: string[] } {
  const calls: string[] = []
  let next = 41
  return {
    calls,
    start(type) {
      calls.push(`start ${type} ${++next}`)
      return next
    },
    stop(id) {
      calls.push(`stop ${id}`)
      return true
    }
  }
}

/** A logged line without its time: 'INFO [scope] message'. */
const untimed = (lines: string[]): string[] => lines.map((l) => l.slice(l.indexOf(' ') + 1))

/** A practice with one document and a backup of it, made as Windows makes it, so the backup itself logs nothing and holds nothing awake. */
async function backedUp(): Promise<{ p: Practice; path: string }> {
  const p = practice()
  p.addDocument('CL0001/letter.pdf', 'A MADE UP LETTER')
  const made = await makeBackup(source(p), join(p.paths.root, 'backups'), { kind: 'manual', actor: partner, note: null, platform: 'win32' })
  return { p, path: made.path }
}

const stage = (p: Practice, path: string, key: string, platform: NodeJS.Platform, log = createMemoryLogger()) =>
  stageRestore(path, key, { dataDir: p.paths.root, docsDir: p.paths.documents, writeKey: false, actor: partner, now: new Date('2026-10-13T07:59:00Z'), log, platform })

describe('a restore on a Mac (P9.75k)', () => {
  it('logs how long the integrity check took and keeps the Mac awake for the whole restore, which is prepared as on Windows', async () => {
    const { p, path } = await backedUp()
    const blocker = standIn()
    setAwakeBlocker(blocker)
    const log = createMemoryLogger()
    const staged = await stage(p, path, KEY, 'darwin', log)
    expect(untimed(log.lines)).toHaveLength(1)
    expect(untimed(log.lines)[0]).toMatch(/^INFO timing: integrity_check \d+\.\d s$/)
    expect(blocker.calls).toEqual(['start prevent-app-suspension 42', 'stop 42'])
    expect(readPendingRestore(p.paths.root)).not.toBeNull()
    // Windows prepares the same restore, with no line and no blocker.
    const other = await backedUp()
    blocker.calls.length = 0
    const quiet = createMemoryLogger()
    const onWindows = await stage(other.p, other.path, KEY, 'win32', quiet)
    expect(quiet.lines).toEqual([])
    expect(blocker.calls).toEqual([])
    expect(onWindows.pending.clients).toBe(staged.pending.clients)
    expect(onWindows.documents).toEqual(staged.documents)
  })

  it('lets the Mac go when the restore fails, and passes the reason on', async () => {
    const { p, path } = await backedUp()
    const blocker = standIn()
    setAwakeBlocker(blocker)
    const log = createMemoryLogger()
    await expect(stage(p, path, OTHER_KEY, 'darwin', log)).rejects.toThrow()
    expect(blocker.calls).toEqual(['start prevent-app-suspension 42', 'stop 42'])
    // It failed before the integrity check, so there is no timing line.
    expect(log.lines).toEqual([])
    expect(readPendingRestore(p.paths.root)).toBeNull()
  })

  it('restores all the same when the blocker can’t be started', async () => {
    const { p, path } = await backedUp()
    setAwakeBlocker({
      start() {
        throw new Error('no blocker')
      },
      stop: () => true
    })
    await stage(p, path, KEY, 'darwin')
    expect(readPendingRestore(p.paths.root)).not.toBeNull()
  })

  it('writes the line to the app’s own log, under backup, when no log is handed in', async () => {
    const { p, path } = await backedUp()
    setAwakeBlocker(standIn())
    const app = createMemoryLogger()
    setAppLogger(app)
    await stageRestore(path, KEY, { dataDir: p.paths.root, docsDir: p.paths.documents, writeKey: false, actor: partner, now: new Date('2026-10-13T07:59:00Z'), platform: 'darwin' })
    expect(untimed(app.lines).filter((l) => l.includes('timing:'))).toEqual([expect.stringMatching(/^INFO \[backup\] timing: integrity_check \d+\.\d s$/)])
  })
})

describe('a backup test on a Mac (P9.75k)', () => {
  it('logs how long the integrity check took, and holds nothing awake', async () => {
    const { p, path } = await backedUp()
    const blocker = standIn()
    setAwakeBlocker(blocker)
    const log = createMemoryLogger()
    const tested = await testBackup(path, KEY, { workDir: join(p.paths.root, 'work'), now: new Date(), log, platform: 'darwin' })
    expect(tested.ok).toBe(true)
    expect(untimed(log.lines)).toEqual([expect.stringMatching(/^INFO timing: integrity_check \d+\.\d s$/)])
    expect(blocker.calls).toEqual([])
  })

  it('on Windows (and Linux) writes no timing line at all, and gives the same result', async () => {
    const { p, path } = await backedUp()
    const blocker = standIn()
    setAwakeBlocker(blocker)
    for (const platform of ['win32', 'linux'] as const) {
      const log = createMemoryLogger()
      const tested = await testBackup(path, KEY, { workDir: join(p.paths.root, 'work'), now: new Date(), log, platform })
      expect(tested.ok).toBe(true)
      expect(tested.documents.checked).toBe(1)
      expect(log.lines).toEqual([])
    }
    expect(blocker.calls).toEqual([])
  })
})
