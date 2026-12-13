// @vitest-environment jsdom
/**
 * The Import screen with a low battery on a Mac (P9.72m), with a fake main
 * process (split out of tests/renderer/import/screens.test.tsx by topic,
 * P9.77m, to keep each file under 800 lines; the set-up below is copied from
 * it). Made-up data only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { HeldSummary, ImportCommitResult, ImportFileToken, ImportPreview, ImportReport, ImportStatus } from '@shared/contracts/import'
import ImportScreen from '@renderer/screens/import/ImportScreen'
import ImportStep from '@renderer/screens/setup/ImportStep'
import { useRouter } from '@renderer/stores/router'
import { callsTo, installBridge, ok, refuse, renderWithApp } from '../clients/kit'

afterEach(() => {
  cleanup()
  useRouter.getState().reset()
})

function report(over: Partial<ImportReport> = {}): ImportReport {
  return {
    adapter: { id: 'master-workbook-v2', label: 'Master client workbook (v2)', version: '2.1.0' },
    sourceSystem: 'master-workbook',
    file: { name: 'master.xlsx', sha256: 'f'.repeat(64), size: 240_000 },
    generatedAt: '2026-10-20T10:00:00.000Z',
    today: '2026-10-20',
    rulesVersion: '2026.10',
    fingerprint: 'a'.repeat(64),
    totals: { insert: 412, update: 0, unchanged: 0, link: 3, conflicts: 2, issues: 9 },
    tables: [
      { table: 'clients', label: 'Clients', stats: { insert: 120, update: 0, unchanged: 0, link: 3, conflicts: 2 } },
      { table: 'deadlines', label: 'Deadlines', stats: { insert: 292, update: 0, unchanged: 0, link: 0, conflicts: 0 } }
    ],
    clientMatching: { linked: 0, legacyRef: 0, companyNumber: 2, utr: 0, name: 1, new: 120 },
    issues: {
      bySeverity: { error: 2, warning: 4, info: 3 },
      byKind: [{ kind: 'invalid_identifier', label: 'A reference that doesn’t pass its check', severity: 'error', count: 2, examples: ['C0005: The Corporation Tax UTR doesn’t pass its check'] }]
    },
    dueDates: [{ kind: 'accounts', label: 'Annual accounts', rule: 1, sourceMatchesRule: 3, sourceDiffersFromRule: 1, sourceOnly: 0, none: 0 }],
    conflicts: [{ table: 'clients', tableLabel: 'Clients', key: 'C0001', column: 'name', columnLabel: 'Name', crm: 'Acme Limited', source: 'Acme Ltd' }],
    excluded: [{ what: 'Passwords', count: 4, reason: 'Never part of the import.' }],
    insights: [{ title: 'Director identity verification', count: 3, detail: '3 of 10 active companies have no director personal code on file.' }],
    warnings: ['1 name in the workbook’s ASSIGNED_TO column isn’t a person who can sign in here (Nobody Here).'],
    people: { matched: ['Pat Partner'], unknown: ['Nobody Here'] },
    leftOut: { clientKeys: [], sheets: [], cascade: [] },
    ...over
  }
}

function status(over: Partial<ImportStatus> = {}): ImportStatus {
  return { imported: false, latest: null, batches: [], clients: { total: 0, imported: 0 }, can: { preview: true, commit: true }, ...over }
}

const preview = (): ImportPreview => ({
  token: 'tok',
  fingerprint: 'a'.repeat(64),
  report: report(),
  markdown: '# Import preview',
  canLeaveOut: { sheets: ['VAT', 'Email_Directory'], clients: [{ key: 'C0005', name: 'Elm Trading Ltd', needsFixing: 2 }] }
})

/** A recognised workbook behind the given token. */
const workbook = (token = 'tok'): ImportFileToken => ({ token, fileName: 'master.xlsx', size: 240_000, adapter: { id: 'master-workbook-v2', label: 'Master client workbook (v2)' }, sheets: [] })

const committed = (batchId = 1): ImportCommitResult => ({
  batchId,
  totals: { insert: 412, update: 0, unchanged: 0, link: 3, conflicts: 2 },
  clientMatching: report().clientMatching,
  deadlines: { clients: 120, added: 40 },
  omitted: { clientKeys: [], sheets: [], cascade: [] }
})

/** What import.heldSummary says: nothing held but the soonest deletion day given. */
function heldSummary(nextExpiry: HeldSummary['nextExpiry']): HeldSummary {
  const none = { held: 0, attributed: 0, discarded: 0, expired: 0 }
  return { counts: { email: { ...none, held: nextExpiry ? 3 : 0 }, login: { ...none } }, nextExpiry, loginsWaiting: null, historic: { periods: 0, clients: 0 } }
}

/** The setup wizard's import step, signed in as a partner. */
const wizardStep = (): JSX.Element => (
  <ImportStep
    status={{ setupNeeded: false, setupComplete: false, signedIn: true, actor: { id: 1, username: 'pat', name: 'Pat', role: 'partner' }, firmName: 'Test LLP' }}
    draft={{ firmName: 'Test LLP' }}
    updateDraft={() => undefined}
    next={() => undefined}
    back={() => undefined}
    isFirst={false}
  />
)

describe('the Import screen → a low battery on a Mac (P9.72m)', () => {
  const realPlatform = document.documentElement.dataset.platform
  const nav = navigator as Navigator & { getBattery?: unknown }
  afterEach(() => {
    delete nav.getBattery
    if (realPlatform === undefined) delete document.documentElement.dataset.platform
    else document.documentElement.dataset.platform = realPlatform
  })
  const NOTE = 'Your Mac’s battery is low. Connect the charger before a long import.'
  const lowBattery = (platform: string) => {
    document.documentElement.dataset.platform = platform
    const getBattery = vi.fn(() => Promise.resolve({ level: 0.1, charging: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
    nav.getBattery = getBattery
    return getBattery
  }
  const answers = {
    'import.status': () => ok(status()),
    'import.chooseFile': () => ok(workbook()),
    'import.preview': () => ok(preview()),
    'import.commit': () => ok(committed()),
    'import.heldSummary': () => ok(heldSummary(null)),
    'import.previewPasswords': () => refuse('unavailable', 'not in this test')
  }

  it('on a Mac says so before the read starts, blocks nothing, and goes once the import is done', async () => {
    lowBattery('darwin')
    const bridge = installBridge(answers)
    const user = userEvent.setup()
    renderWithApp(<ImportScreen />)
    await screen.findByText('Nothing imported yet')
    expect(await screen.findByText(NOTE)).toBeTruthy()
    await user.click(screen.getByTestId('import-choose'))
    await screen.findByTestId('import-report')
    expect(callsTo(bridge, 'import.preview')).toHaveLength(1)
    expect(screen.getByText(NOTE)).toBeTruthy()
    await user.click(screen.getByTestId('import-commit'))
    await screen.findByTestId('import-done')
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it('shows the note in the setup wizard’s step too, on a Mac', async () => {
    lowBattery('darwin')
    installBridge({ 'import.status': () => ok(status()) })
    renderWithApp(wizardStep())
    await screen.findByTestId('import-choose')
    expect(await screen.findByText(NOTE)).toBeTruthy()
  })

  it('never shows the note off a Mac, nor asks for the battery', async () => {
    const getBattery = lowBattery('win32')
    installBridge(answers)
    const user = userEvent.setup()
    renderWithApp(<ImportScreen />)
    await screen.findByText('Nothing imported yet')
    await user.click(screen.getByTestId('import-choose'))
    await screen.findByTestId('import-report')
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(getBattery).not.toHaveBeenCalled()
  })
})
