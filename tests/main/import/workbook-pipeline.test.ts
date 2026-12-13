/**
 * The import pipeline on the fabricated master workbook, and Mac workbooks
 * (split out of tests/main/import/workbook.test.ts by topic, P9.77h, to bring
 * that file back to its held length; the imports below are copied from it):
 * the pipeline's preview, commit, re-import and undo, and a Mac's workbooks
 * (1904 dates, Excel's lock files and Numbers files, P9.75b).
 */
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetWorkbook, masterWorkbook } from '@main/import/adapters/master-workbook'
import { commitPreviewed, describeFile, previewImport, undoImport, workbookLogins } from '@main/import/pipeline'
import { readSheet, readWorkbook } from '@main/import/core/xlsx'
import { isoDate } from '@main/import/core/normalise'
import type { SourceFile } from '@main/import/core/canonical'
import { electronImportPlatform, LOCK_FILE_REFUSED, MAC_WORKBOOK_MESSAGE, macWorkbookRefusal, NUMBERS_FILE_REFUSED, workbookDialogOptions } from '@main/import/platform'
import { UserFacingError } from '@main/ipc/errors'
import { SEALED } from '@main/records/clients'
import { openDeadlines } from '@main/records/compliance'
import { recordConsents, setUpVault, setGovernmentSignIn } from '@main/references/vault'
import { loadWorkbookLogins, previewWorkbookLogins } from '@main/references/workbook'
import { decryptField } from '@main/security/field-crypto'
import { UTR_ALDER, VAT_ALDER, fixtureSheets, makeVat, withRows } from '../../fixtures/workbook'
import { changes, clientByLegacy, count, fixtureFile, freshDb, manager, NOW, partner, staff, tempDir, TODAY } from './helpers'

describe('the pipeline', () => {
  it('shows the stagger findings in the preview and the data-issues register, and stores the settled stagger', async () => {
    const { db } = freshDb()
    const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`)
    // Rowan Fields (C0006): "Stagger 2" against period ends in June and September; Birch & Willow (C0004): "TBC" and no period ends.
    const sheets = withRows('VAT', (rows) => [
      ...rows.filter((r) => r[1] !== 'C0006'),
      ['VAT-0101', 'C0006', null, 'Flat rate', 'Stagger 2', 'N', day('2026-06-30'), day('2026-08-07'), day('2026-08-01'), 'HMRC', null],
      ['VAT-0102', 'C0006', null, 'Flat rate', 'Stagger 2', 'N', day('2026-09-30'), day('2026-11-07'), null, 'HMRC', null],
      ['VAT-0103', 'C0004', null, 'Standard', 'TBC', 'N', null, null, null, 'HMRC', null]
    ])
    const file = await fixtureFile('stagger-pipeline.xlsx', sheets)
    const preview = await previewImport(db, file, { today: TODAY }, NOW)
    expect(preview.report.issues.byKind).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'vat_stagger_conflict', label: 'A VAT periods text the VAT period ends contradict', severity: 'warning', count: 1, examples: [expect.stringMatching(/^C0006: The VAT periods “Stagger 2” read as stagger 2/)] }),
        expect.objectContaining({ kind: 'vat_stagger_unreadable', label: 'A VAT periods text that gives no stagger', severity: 'warning', count: 1, examples: ['C0004: The VAT periods “TBC” can’t be read as a stagger, so no stagger was set'] })
      ])
    )
    await commitPreviewed(db, partner, file, preview.report.fingerprint, { today: TODAY }, NOW)
    const rowanFields = clientByLegacy(db, 'C0006')
    expect(rowanFields.vat_stagger).toBe('1')
    expect(clientByLegacy(db, 'C0004')).toMatchObject({ vat_stagger: null, notes: expect.stringContaining('VAT periods in the workbook: TBC') })
    const issues = db.prepare("SELECT kind, severity, status, entity, field, client_id FROM data_issues WHERE kind LIKE 'vat_stagger_%' ORDER BY kind").all()
    expect(issues).toEqual([
      { kind: 'vat_stagger_conflict', severity: 'warning', status: 'open', entity: 'client', field: 'STAGGER', client_id: rowanFields.id },
      { kind: 'vat_stagger_unreadable', severity: 'warning', status: 'open', entity: 'client', field: 'STAGGER', client_id: clientByLegacy(db, 'C0004').id }
    ])
  }, 60_000)

  it('shows a service switched on from evidence, and a VAT number for a historic VAT service, in the preview, and stores them', async () => {
    const { db } = freshDb()
    // Hazel & Sons (C0007): SVC_VAT blank and a VAT number on the VAT sheet. Ann Alder (C0002): VAT historic, and a VAT number.
    const sheets = fixtureSheets().map((s) =>
      s.name === 'Clients'
        ? { ...s, rows: s.rows.map((r) => (r[0] === 'C0007' ? r.map((cell, i) => (i === 12 ? null : cell)) : r)) }
        : s.name === 'VAT'
          ? { ...s, rows: [...s.rows, ['VAT-0201', 'C0007', makeVat('7654321'), 'Standard', null, 'N', null, null, null, 'HMRC', null], ['VAT-0202', 'C0002', makeVat('2345678'), 'Standard', null, 'N', null, null, null, 'HMRC', null]] }
          : s
    )
    const file = await fixtureFile('evidence-pipeline.xlsx', sheets)
    const preview = await previewImport(db, file, { today: TODAY }, NOW)
    expect(preview.report.issues.byKind).toEqual(
      expect.arrayContaining([
        // Alder Bakeries' (C0001) P11D and CIS come from the fixture's own evidence (C6.3b).
        expect.objectContaining({
          kind: 'service_from_evidence',
          label: 'A service switched on from the workbook’s evidence',
          severity: 'info',
          count: 3,
          examples: [
            'C0007: The VAT service was switched on from a VAT number on the VAT sheet',
            'C0001: The P11D service was switched on from a P11D row on the calendar',
            'C0001: The CIS service was switched on from PAYE scheme 123/AB45678, running with 2 CIS subcontractors in 2026-27'
          ]
        }),
        expect.objectContaining({
          kind: 'vat_number_historic',
          label: 'A VAT number for a VAT service recorded as no longer running',
          severity: 'warning',
          count: 1,
          examples: ['C0002: The VAT sheet has a VAT number, but HISTORIC_MODULES lists VAT as no longer running, so the VAT service was left off']
        })
      ])
    )
    await commitPreviewed(db, partner, file, preview.report.fingerprint, { today: TODAY }, NOW)
    const vatService = (legacy: string): unknown => db.prepare("SELECT active FROM client_services WHERE client_id = ? AND service = 'vat'").get(clientByLegacy(db, legacy).id)
    expect(vatService('C0007')).toEqual({ active: 1 })
    expect(vatService('C0002')).toEqual({ active: 0 })
    expect(db.prepare("SELECT kind, severity, status, entity, field FROM data_issues WHERE kind IN ('service_from_evidence', 'vat_number_historic') ORDER BY kind, field").all()).toEqual([
      { kind: 'service_from_evidence', severity: 'info', status: 'open', entity: 'client', field: 'CIS_SUBCONTRACTORS' },
      { kind: 'service_from_evidence', severity: 'info', status: 'open', entity: 'client', field: 'OBLIGATION' },
      { kind: 'service_from_evidence', severity: 'info', status: 'open', entity: 'client', field: 'SVC_VAT' },
      { kind: 'vat_number_historic', severity: 'warning', status: 'open', entity: 'client', field: 'HISTORIC_MODULES' }
    ])
  }, 60_000)

  it('previews read-only, commits exactly the preview, works out deadlines, re-imports idempotently and undoes cleanly', async () => {
    const { db } = freshDb()
    const file = await fixtureFile()

    const before = changes(db)
    const preview = await previewImport(db, file, { today: TODAY }, NOW)
    expect(changes(db)).toBe(before)
    const r = preview.report
    expect(r.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(r.tables.find((t) => t.table === 'clients')?.stats.insert).toBe(7)
    expect(r.clientMatching).toEqual({ linked: 0, legacyRef: 0, companyNumber: 0, utr: 0, name: 0, new: 7 })
    expect(r.totals.update + r.totals.conflicts).toBe(0)
    expect(r.issues.bySeverity.error).toBeGreaterThan(0)
    expect(r.excluded.map((e) => e.what)).toEqual(['Passwords', 'Login IDs', 'Unattributed email addresses', 'Historic periods'])
    expect(r.people).toEqual({ matched: ['Morgan Manager', 'Pat Partner', 'Sam Staff'], unknown: ['Nobody Here'] })
    expect(r.warnings.some((w) => w.includes('Nobody Here'))).toBe(true)
    expect(r.dueDates.find((d) => d.kind === 'accounts')).toMatchObject({ sourceMatchesRule: 3, sourceDiffersFromRule: 1 })
    expect(preview.markdown).toContain('# Import preview')
    expect(preview.markdown).not.toContain('made-up-gateway-password')
    // No password reaches a row, by construction.
    expect(preview.projection.intents.every((i) => !Object.keys(i.values).some((k) => /pass/i.test(k)))).toBe(true)
    expect(JSON.stringify(preview.projection.intents)).not.toContain('made-up-')

    const done = await commitPreviewed(db, partner, file, preview.report.fingerprint, { today: TODAY }, NOW)
    expect(done.totals.insert).toBe(r.totals.insert)
    expect(done.deadlines.clients).toBeGreaterThan(0)
    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')

    const alder = clientByLegacy(db, 'C0001')
    expect(alder).toMatchObject({
      code: 'ALD01',
      name: 'Alder Bakeries Ltd',
      type: 'company',
      status: 'active',
      company_number: '01234567',
      year_end_month: 3,
      year_end_day: 31,
      ct_utr: UTR_ALDER,
      vat_number: `GB${VAT_ALDER}`,
      vat_stagger: '1',
      vat_scheme: 'standard',
      mtd_vat: 1,
      paye_ref: '123/AB45678'
    })
    expect(decryptField(alder.ch_auth_code_enc as string, SEALED.clientAuthCode)).toBe('A1B2C3')
    const ann = clientByLegacy(db, 'C0002')
    expect(decryptField(ann.nino_enc as string, SEALED.clientNino)).toBe('AB123456C')
    expect(ann.code).toBe('ANN01')
    expect(clientByLegacy(db, 'C0004').code).toBe('CL0001')
    expect(clientByLegacy(db, 'C0006').code).toBe('CL0002')
    expect(clientByLegacy(db, 'C0005')).toMatchObject({ status: 'former_client', company_status: 'dissolved', relationship_ended_on: null })

    expect(count(db, 'client_contacts', 'client_id = ? AND is_primary = 1', alder.id)).toBe(1)
    expect(count(db, 'client_other_names', 'client_id = ?', alder.id)).toBe(2)
    expect(count(db, 'client_links')).toBe(1)
    expect(count(db, 'payroll_schemes')).toBe(2)
    expect(count(db, 'payroll_scheme_years')).toBe(3)
    expect(count(db, 'pension_schemes')).toBe(2)
    expect(count(db, 'sa_registrations')).toBe(2)
    expect(count(db, 'client_income_sources')).toBe(5)
    expect((db.prepare('SELECT payroll_contact_id FROM payroll_schemes WHERE client_id = ?').get(alder.id) as { payroll_contact_id: number }).payroll_contact_id)
      .toBe((db.prepare("SELECT id FROM client_contacts WHERE email = 'payroll@alderbakeries.example'").get() as { id: number }).id)

    // Deadlines: the workbook's rows, plus those compliance worked out from the registers (no duplicates).
    const imported = db.prepare("SELECT kind, period_end, due_date, status, assignee_id, done_on FROM deadlines WHERE origin = 'imported' AND client_id = ? ORDER BY kind, period_end").all(alder.id) as Array<Record<string, unknown>>
    expect(imported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'confirmation_statement', period_end: '2026-11-05', due_date: '2026-11-19', status: 'open', assignee_id: 1 }),
        expect.objectContaining({ kind: 'accounts', period_end: '2026-03-31', due_date: '2026-12-31', status: 'open', assignee_id: 3 }),
        expect.objectContaining({ kind: 'accounts', period_end: '2025-03-31', status: 'filed', done_on: '2025-11-20' }),
        expect.objectContaining({ kind: 'p11d', period_end: '2026-04-05', status: 'filed', done_on: '2026-07-01' }),
        expect.objectContaining({ kind: 'vat_return', period_end: '2026-09-30', status: 'open', assignee_id: null })
      ])
    )
    // The CT payment for the year to 31 Mar 2026, and for the year in progress, to 31 Mar 2027 (P7.28).
    expect(count(db, 'deadlines', "client_id = ? AND kind = 'ct_payment' AND origin = 'generated'", alder.id)).toBe(2)
    expect(count(db, 'deadlines', "kind = 'vat_return' AND period_end = '2026-09-30' AND client_id = ?", alder.id)).toBe(1)
    const open = openDeadlines(db, partner, { includeOverdue: true, now: NOW })
    expect(open.some((d) => d.client.id === alder.id && d.kind === 'confirmation_statement')).toBe(true)
    expect(open.some((d) => d.client.code === 'OLD01')).toBe(false)

    // Issues: the workbook's own, the findings, and the references that fail their check (flagged the clients domain's way).
    expect(count(db, 'data_issues', "source = 'import'")).toBe(r.totals.issues)
    expect(count(db, 'data_issues', "source = 'reference_check' AND status = 'open'")).toBeGreaterThanOrEqual(2)
    expect(db.prepare("SELECT status, waived_reason FROM data_issues WHERE dedupe_key = 'import:workbook:ISS-0002'").get()).toEqual({ status: 'waived', waived_reason: 'Accepted as a risk in the master workbook' })
    expect(db.prepare("SELECT status, client_id FROM data_issues WHERE dedupe_key = 'import:workbook:ISS-0003'").get()).toEqual({ status: 'resolved', client_id: null })
    expect(count(db, 'data_issues', "dedupe_key = ? AND status = 'open'", `reference:client:${clientByLegacy(db, 'C0005').id}:ct_utr`)).toBe(1)

    // Re-import: nothing to do, and an edit made here is kept.
    db.prepare("UPDATE clients SET notes = 'Edited here', email = 'office@alderbakeries.example' WHERE id = ?").run(alder.id)
    const again = await previewImport(db, file, { today: TODAY }, NOW)
    expect(again.report.totals.insert + again.report.totals.update).toBe(0)
    // The workbook didn't change, so the edit here isn't even a conflict: it is simply kept.
    expect(again.report.totals.conflicts).toBe(0)
    expect(again.report.clientMatching.linked).toBe(7)
    await commitPreviewed(db, partner, file, again.report.fingerprint, { today: TODAY }, NOW)
    expect(clientByLegacy(db, 'C0001').notes).toBe('Edited here')
    expect(count(db, 'import_batches', "status = 'committed'")).toBe(2)

    // Undo: the second import first (it linked only), then the first, which removes everything it added.
    expect(() => undoImport(db, partner, done.batchId, NOW)).toThrow(/most recent/)
    undoImport(db, partner, done.batchId + 1, NOW)
    expect(() => undoImport(db, partner, done.batchId, NOW)).toThrow(/changed after the import \(email, notes\)/)
    db.prepare('UPDATE clients SET notes = ?, email = NULL WHERE id = ?').run(alder.notes, alder.id)
    const undone = undoImport(db, partner, done.batchId, NOW)
    expect(undone.reverted).toBeGreaterThan(50)
    for (const table of [
      'clients',
      'client_contacts',
      'client_services',
      'client_other_names',
      'client_links',
      'deadlines',
      'payroll_schemes',
      'payroll_scheme_years',
      'pension_schemes',
      'sa_registrations',
      'client_income_sources',
      'data_issues',
      'import_links'
    ]) {
      expect(count(db, table), table).toBe(0)
    }
    expect(db.pragma('foreign_key_check')).toEqual([])
  }, 60_000)

  it('a workbook change comes through on re-import; a filed deadline is recorded against a generated one', async () => {
    const { db } = freshDb()
    const file = await fixtureFile()
    const first = await previewImport(db, file, { today: TODAY }, NOW)
    await commitPreviewed(db, partner, file, first.report.fingerprint, { today: TODAY }, NOW)
    const alder = clientByLegacy(db, 'C0001')
    // The workbook now says the VAT return was submitted, and the client's status changed.
    const changed = await fixtureFile('master-2.xlsx', withRows('VAT', (rows) => rows.map((r) => (r[0] === 'VAT-0001' ? [...r.slice(0, 8), new Date('2026-11-01T00:00:00.000Z'), ...r.slice(9)] : r)))
      .map((s) => (s.name === 'Clients' ? { ...s, rows: s.rows.map((r) => (r[0] === 'C0001' && r[2] === 'Alder Bakeries Ltd' ? r.map((c, i) => (i === 8 ? 'Dormant' : c)) : r)) } : s)))
    // Meanwhile the status was changed here too: both changed, so the value here is kept and the clash reported.
    db.prepare("UPDATE clients SET status = 'review_required' WHERE id = ?").run(alder.id)
    const second = await previewImport(db, changed, { today: TODAY }, NOW)
    expect(second.report.totals.update).toBeGreaterThanOrEqual(1)
    expect(second.report.totals.conflicts).toBe(1)
    expect(second.report.conflicts[0]).toMatchObject({ table: 'clients', key: 'C0001', column: 'status', columnLabel: 'Status', crm: 'review_required', source: 'dormant' })
    await commitPreviewed(db, partner, changed, second.report.fingerprint, { today: TODAY }, NOW)
    expect(clientByLegacy(db, 'C0001').status).toBe('review_required')
    expect(db.prepare("SELECT status, done_on FROM deadlines WHERE client_id = ? AND kind = 'vat_return' AND period_end = '2026-09-30'").get(alder.id)).toEqual({ status: 'filed', done_on: '2026-11-01' })
  }, 60_000)

  it('refuses a commit after the workbook changed, and a stale fingerprint', async () => {
    const { db } = freshDb()
    const file = await fixtureFile()
    const preview = await previewImport(db, file, { today: TODAY }, NOW)
    const other = await fixtureFile('master-3.xlsx', withRows('Clients', (rows) => rows.filter((r) => r[0] !== 'C0007')))
    await expect(commitPreviewed(db, partner, { ...other, path: other.path }, preview.report.fingerprint, { today: TODAY }, NOW)).rejects.toThrow(/changed after the preview/)
    expect(count(db, 'clients')).toBe(0)
    expect(count(db, 'import_batches')).toBe(0)
  })

  it('the Credentials sheet reaches the vault only through the references domain, after permission, and never shows a password', async () => {
    const { db } = freshDb()
    const file = await fixtureFile()
    const preview = await previewImport(db, file, { today: TODAY }, NOW)
    await commitPreviewed(db, partner, file, preview.report.fingerprint, { today: TODAY }, NOW)
    const { rows, unmatched } = await workbookLogins(db, file, { today: TODAY }, NOW)
    expect(unmatched).toEqual([])
    expect(rows.map((r) => [r.credId, r.clientId !== null])).toEqual([
      ['CRED-0001', true],
      ['CRED-0002', true],
      ['CRED-0003', true],
      ['CRED-0004', true]
    ])
    // Two set-ups made at once: the first to finish wins and the other is refused, so there is one key row.
    const setUps = await Promise.allSettled([
      setUpVault(db, partner, { passphrase: 'a made-up vault passphrase', confirm: 'a made-up vault passphrase' }, NOW),
      setUpVault(db, partner, { passphrase: 'another made-up passphrase', confirm: 'another made-up passphrase' }, NOW)
    ])
    expect(setUps.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(((setUps.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as Error).message).toBe('The vault was set up while this was being saved. Unlock it with the passphrase chosen then.')
    expect(count(db, 'vault_keys')).toBe(1)
    setGovernmentSignIn(db, partner, { allowed: true }, NOW)
    const before = previewWorkbookLogins(db, manager, { sha256: file.sha256, rows }, NOW)
    expect(before.passwordRows).toBe(3)
    expect(before.counts.needs_permission).toBe(2)
    expect(JSON.stringify(before)).not.toContain('made-up-')
    recordConsents(db, partner, { clientIds: before.clientsNeedingPermission.map((c) => c.id), givenOn: TODAY, method: 'signed_agreement' }, NOW)
    const ready = previewWorkbookLogins(db, manager, { sha256: file.sha256, rows }, NOW)
    expect(ready.counts.load).toBe(4)
    const loaded = loadWorkbookLogins(db, manager, { sha256: file.sha256, rows }, ready.fingerprint, NOW)
    expect(loaded).toMatchObject({ loaded: 4, withPassword: 3 })
    expect(count(db, 'credential_vault')).toBe(4)
    expect(count(db, 'credential_secrets')).toBe(3)
    expect(JSON.stringify(db.prepare('SELECT * FROM credential_secrets').all())).not.toContain('made-up-')
    expect(JSON.stringify(db.prepare('SELECT * FROM audit_log').all())).not.toContain('made-up-')
  }, 60_000)

  it('scopes nothing by role at the pipeline level: that is the handlers’ job', async () => {
    const { db } = freshDb()
    const file = await fixtureFile()
    const preview = await previewImport(db, file, { today: TODAY }, NOW)
    expect(preview.report.totals.insert).toBeGreaterThan(0)
    void staff
  })
})

describe('Mac workbooks: 1904 dates, Excel’s lock files and Numbers files (P9.75b)', () => {
  /** The fabricated workbook saved again in the 1904 date system, as Excel on a Mac can save one. */
  async function savedIn1904(file: SourceFile, name: string): Promise<SourceFile> {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(file.path)
    wb.properties.date1904 = true
    const path = join(tempDir(), name)
    await wb.xlsx.writeFile(path)
    return describeFile(path)
  }

  it('reads the same dates from a 1904 workbook’s date cells as from its 1900 twin, on every system', async () => {
    const twin = await fixtureFile('twin-1900.xlsx')
    const mac = await savedIn1904(twin, 'twin-1904.xlsx')
    expect((await readWorkbook(twin)).properties.date1904).toBeFalsy()
    expect((await readWorkbook(mac)).properties.date1904).toBe(true)
    forgetWorkbook()
    const from1900 = await masterWorkbook.extract(twin, { today: TODAY })
    forgetWorkbook()
    const from1904 = await masterWorkbook.extract(mac, { today: TODAY })
    forgetWorkbook()
    expect(from1900.clients.find((c) => c.key === 'C0001')?.yearEnd).toBe('2026-03-31')
    expect({ ...from1904, file: null }).toEqual({ ...from1900, file: null })
  })

  it('still reads a bare day number in a 1904 workbook in the 1900 system, as today: four years and a day early (OD-143)', async () => {
    const wb = new ExcelJS.Workbook()
    wb.properties.date1904 = true
    const ws = wb.addWorksheet('Dates')
    ws.addRow(['KEY', 'DATE_CELL', 'BARE_NUMBER'])
    // 44650 is 31 March 2026 in the 1904 system, and 30 March 2022 in the 1900 system.
    ws.addRow(['K1', new Date(Date.UTC(2026, 2, 31)), 44650]).getCell(2).numFmt = 'dd/mm/yyyy'
    const path = join(tempDir(), 'bare-day-number-1904.xlsx')
    await wb.xlsx.writeFile(path)
    const values = readSheet(await readWorkbook(await describeFile(path)), 'Dates', 'KEY')!.records[0].values
    expect(isoDate(values.DATE_CELL)).toEqual({ value: '2026-03-31', problem: null })
    expect(values.BARE_NUMBER).toBe(44650)
    expect(isoDate(values.BARE_NUMBER)).toEqual({ value: '2022-03-30', problem: null })
  })

  /** The open window's options before P9.75b, as Windows keeps them. */
  const TODAYS_OPTIONS = {
    title: 'Choose the master workbook to import into AETERNA CRM',
    buttonLabel: 'Choose workbook',
    properties: ['openFile'],
    filters: [
      { name: 'Excel workbooks', extensions: ['xlsx'] },
      { name: 'All files', extensions: ['*'] }
    ]
  }

  it('on a Mac refuses Excel’s lock file and a Numbers file in plain words, and the open window says what to choose', () => {
    expect(macWorkbookRefusal('/Users/made-up/Documents/~$master.xlsx', 'darwin')).toBe('That is Excel’s lock file; choose the workbook itself.')
    expect(macWorkbookRefusal('/Users/made-up/Documents/master.numbers', 'darwin')).toBe(NUMBERS_FILE_REFUSED)
    expect(macWorkbookRefusal('/Users/made-up/Documents/Master.NUMBERS', 'darwin')).toBe(NUMBERS_FILE_REFUSED)
    expect(NUMBERS_FILE_REFUSED).toContain('Export it from Numbers as an Excel workbook first')
    expect(LOCK_FILE_REFUSED).toBe('That is Excel’s lock file; choose the workbook itself.')
    for (const fine of ['/Users/made-up/Documents/master.xlsx', '/Users/made-up/Documents/a~$b.xlsx', '/Users/made-up/numbers/master.xlsx']) expect(macWorkbookRefusal(fine, 'darwin')).toBeNull()
    expect(workbookDialogOptions('darwin')).toEqual({ ...TODAYS_OPTIONS, message: MAC_WORKBOOK_MESSAGE })
  })

  it('on Windows (and Linux) the open window’s options are today’s, and no file is refused', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(workbookDialogOptions(platform)).toEqual(TODAYS_OPTIONS)
      for (const path of ['C:\\Users\\made-up\\~$master.xlsx', '~$master.xlsx', 'C:\\Users\\made-up\\master.numbers', 'master.numbers']) expect(macWorkbookRefusal(path, platform)).toBeNull()
    }
  })

  describe('through Electron’s open window', () => {
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const scripted = process.env.AETERNA_IMPORT_WORKBOOK
    afterEach(() => {
      Object.defineProperty(process, 'platform', realPlatform)
      if (scripted === undefined) delete process.env.AETERNA_IMPORT_WORKBOOK
      else process.env.AETERNA_IMPORT_WORKBOOK = scripted
      vi.doUnmock('electron')
      vi.doUnmock('@main/app/window')
    })

    /** Runs chooseWorkbook on `platform` with the window choosing `path`; gives what it returned or threw, and the options it opened with. */
    async function choose(platform: NodeJS.Platform, path: string): Promise<{ result: string | null | Error; opened: unknown[] }> {
      delete process.env.AETERNA_IMPORT_WORKBOOK
      Object.defineProperty(process, 'platform', { ...realPlatform, value: platform })
      const opened: unknown[] = []
      vi.doMock('electron', () => ({
        app: {},
        dialog: { showOpenDialog: async (...args: unknown[]) => (opened.push(...args), { canceled: false, filePaths: [path] }) }
      }))
      vi.doMock('@main/app/window', () => ({ getMainWindow: () => null }))
      const result = await electronImportPlatform.chooseWorkbook().catch((err: Error) => err)
      return { result, opened }
    }

    it('on a Mac, refuses the lock file and the Numbers file as a person can fix, and passes a workbook through', async () => {
      const lock = await choose('darwin', '/Users/made-up/Documents/~$master.xlsx')
      expect(lock.result).toBeInstanceOf(UserFacingError)
      expect(lock.result).toMatchObject({ code: 'invalid', message: LOCK_FILE_REFUSED })
      expect(lock.opened).toEqual([{ ...TODAYS_OPTIONS, message: MAC_WORKBOOK_MESSAGE }])
      expect((await choose('darwin', '/Users/made-up/Documents/master.numbers')).result).toMatchObject({ code: 'invalid', message: NUMBERS_FILE_REFUSED })
      expect((await choose('darwin', '/Users/made-up/Documents/master.xlsx')).result).toBe('/Users/made-up/Documents/master.xlsx')
    })

    it('on Windows, opens with today’s options and gives back whatever was chosen, as today', async () => {
      const lock = await choose('win32', 'C:\\Users\\made-up\\~$master.xlsx')
      expect(lock).toEqual({ result: 'C:\\Users\\made-up\\~$master.xlsx', opened: [TODAYS_OPTIONS] })
      expect((await choose('win32', 'C:\\Users\\made-up\\master.numbers')).result).toBe('C:\\Users\\made-up\\master.numbers')
    })
  })
})
