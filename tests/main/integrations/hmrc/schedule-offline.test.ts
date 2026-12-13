/**
 * The HMRC sync's schedule on a Mac that is offline (split out of
 * tests/main/integrations/hmrc/schedule.test.ts by topic, P9.77i, to keep
 * each file under 800 lines; the set-up below is copied from it): the
 * scheduled looks wait while the Mac is offline (P9.75h, M-068), with
 * mac-conditions.ts's facts a stand-in and Windows pinned as before. The
 * timers, the clock and the look are fakes; nothing here reaches HMRC.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@main/db/connection'
import { holdCount } from '@main/db/gate'
import { noTotals } from '@main/integrations/hmrc/sync/ledger'
import type { LookInput, LookResult } from '@main/integrations/hmrc/sync/service'
import { HMRC_SYNC_JOB, HmrcSyncSchedule, type ScheduleDeps } from '@main/integrations/hmrc/sync/schedule'
import { addClient, createTestDb } from '../../../helpers/db'
import { createMemoryLogger } from '@main/app/logger'
import { configureHmrcHandlers, hmrcSyncSchedule } from '@main/ipc/hmrc'
import { startJobs, stopJobs } from '@main/jobs'
import { holdBackground, setMacFacts, type MacFacts } from '@main/system/mac-conditions'
import { createTestIpc } from '../../../helpers/ipc'

/** Fake timers: each armed timer is kept, and fired by hand. */
function fakeTimers(): { after: ScheduleDeps['after']; every: ScheduleDeps['every']; armed: Array<{ kind: 'after' | 'every'; ms: number; fn: () => void; stopped: boolean }> } {
  const armed: Array<{ kind: 'after' | 'every'; ms: number; fn: () => void; stopped: boolean }> = []
  const make = (kind: 'after' | 'every') => (fn: () => void, ms: number) => {
    const t = { kind, ms, fn, stopped: false }
    armed.push(t)
    return { stop: () => void (t.stopped = true) }
  }
  return { after: make('after'), every: make('every'), armed }
}

describe('the scheduled looks wait while the Mac is offline (P9.75h, M-068)', () => {
  let db: Db
  let clock: number
  let looks: LookInput[]
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  const result = (): LookResult => ({ runId: 1, outcome: 'completed', stopReason: null, message: null, warning: null, totals: noTotals(), applied: [], held: [], putOff: [] })
  const lookFake: ScheduleDeps['look'] = async (_db, _env, input) => {
    looks.push(input)
    return result()
  }
  /** Facts for holdBackground: a Mac offline or online. */
  const facts = (online: boolean): MacFacts => ({ isOnline: () => online })

  beforeEach(() => {
    db = createTestDb().db
    clock = Date.parse('2026-11-09T09:00:00Z')
    looks = []
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    setMacFacts(null)
    configureHmrcHandlers({})
    stopJobs()
  })

  const schedule = (over: Partial<ScheduleDeps> = {}) => {
    const timers = fakeTimers()
    return new HmrcSyncSchedule({ db: () => db, environment: () => 'sandbox', deviceId: () => 'device-7', now: () => new Date(clock), look: lookFake, after: timers.after, every: timers.every, ...over })
  }

  it('holds a scheduled look while mayRunNow says no, with one line in the log and nothing held; the next one tries again', async () => {
    let may = false
    const warnings: string[] = []
    const s = schedule({ mayRunNow: () => may, log: { warn: (m) => void warnings.push(m), error: () => undefined } })
    s.start()
    expect(await s.tick()).toBeNull()
    expect(await s.afterFiling()).toBeNull()
    expect(looks).toEqual([])
    expect(holdCount()).toBe(0)
    expect(warnings).toEqual(['The scheduled look at HMRC is held while offline; the next one tries again.', 'The scheduled look at HMRC is held while offline; the next one tries again.'])
    // The first look after start is still to come, a catch-up as it would have been.
    expect(s.firstLookPending).toBe(true)
    may = true
    expect(await s.tick()).not.toBeNull()
    expect(looks).toEqual([{ trigger: 'startup', firstLook: true, due: [] }])
    expect(s.firstLookPending).toBe(false)
    expect(warnings).toHaveLength(2)
    s.stop()
  })

  it('never holds a look someone asked for', async () => {
    const id = addClient(db)
    const s = schedule({ mayRunNow: () => false })
    expect(await s.syncNow()).not.toBeNull()
    expect(await s.refreshClient(id)).not.toBeNull()
    expect(looks.map((l) => l.trigger)).toEqual(['manual_all', 'manual_client'])
  })

  it('goes ahead when mayRunNow throws', async () => {
    const s = schedule({
      mayRunNow: () => {
        throw new Error('made up: the network state can’t be read')
      }
    })
    expect(await s.tick()).not.toBeNull()
    expect(looks).toHaveLength(1)
  })

  it('on a Mac, holdBackground holds the scheduled look while offline; on Windows (and Linux) it never does', async () => {
    const mac = schedule({ mayRunNow: () => holdBackground(facts(false), 'darwin') === null })
    expect(await mac.tick()).toBeNull()
    expect(looks).toEqual([])
    for (const platform of ['win32', 'linux'] as const) {
      const other = schedule({ mayRunNow: () => holdBackground(facts(false), platform) === null })
      expect(await other.tick()).not.toBeNull()
    }
    expect(looks.map((l) => l.trigger)).toEqual(['startup', 'startup'])
  })

  it('without mayRunNow runs every look exactly as today', async () => {
    const s = schedule()
    s.start()
    expect(await s.tick()).not.toBeNull()
    expect(await s.afterFiling()).toBeNull()
    expect(await s.tick()).not.toBeNull()
    expect(looks).toEqual([
      { trigger: 'startup', firstLook: true, due: [] },
      { trigger: 'daily', due: [] }
    ])
    s.stop()
  })

  it('the running job’s schedule asks holdBackground: held on a Mac while offline, never on Windows', async () => {
    createTestIpc(db)
    configureHmrcHandlers({ syncLook: lookFake })
    const run = async (platform: NodeJS.Platform, online: boolean): Promise<LookResult | null> => {
      Object.defineProperty(process, 'platform', { ...realPlatform, value: platform })
      setMacFacts(facts(online))
      startJobs({ db, log: createMemoryLogger(), now: () => new Date(clock), emit: () => undefined }, [HMRC_SYNC_JOB])
      try {
        const s = hmrcSyncSchedule()
        expect(s).not.toBeNull()
        return await s!.tick()
      } finally {
        stopJobs()
      }
    }
    expect(await run('darwin', false)).toBeNull()
    expect(looks).toEqual([])
    expect(await run('darwin', true)).not.toBeNull()
    expect(await run('win32', false)).not.toBeNull()
    expect(looks.map((l) => l.trigger)).toEqual(['startup', 'startup'])
  })
})
