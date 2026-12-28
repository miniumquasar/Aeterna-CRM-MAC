// @vitest-environment jsdom
/**
 * Security → Overview's disk-encryption tile on a Mac (P9.76f), with a fake
 * main process (split out of tests/renderer/analytics/reports-security.test.tsx
 * by topic, P9.77k, to keep each file under 800 lines; the set-up below is
 * copied from it). Made-up data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, screen, within } from '@testing-library/react'
import type { SecurityOverview, SignInHistory as SignInHistoryData } from '@shared/contracts/analytics'
import type { AuditChainReport } from '@shared/contracts/aml'
import OverviewTab from '@renderer/screens/security/OverviewTab'
import { useRouter } from '@renderer/stores/router'
import { installBridge, ok, renderWithApp } from '../clients/kit'

// jsdom has no ResizeObserver; the charts' containers need one.
window.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof window.ResizeObserver

beforeEach(() => {
  useRouter.getState().reset()
})
afterEach(() => {
  cleanup()
})

// ── Security ────────────────────────────────────────────────────────────────

const HEAD = { id: 42, at: '2026-10-27T09:30:00.000Z', fingerprint: 'A1B2 C3D4 E5F6 A7B8' }
const INTACT: AuditChainReport = { ok: true, entries: 42, checkedAt: '2026-10-27T10:00:00.000Z', head: HEAD, problem: null, ms: 3 }

function overview(over: Partial<SecurityOverview> = {}): SecurityOverview {
  return {
    attention: 'One thing needs a look: the backups.',
    worst: 'attention',
    database: { tone: 'ok', text: 'The database is encrypted and has room to grow.', freeBytes: 10_000_000_000 },
    licence: { tone: 'ok', text: 'Licensed to Alder & Birch LLP until 31 October 2027.', state: 'valid', validUntil: '2027-10-31', licensedTo: 'Alder & Birch LLP' },
    backups: { tone: 'attention', text: 'The last backup was 9 days ago.', lastBackupAt: '2026-10-18T18:00:00.000Z', nextDue: null, count: 4 },
    recovery: { tone: 'ok', text: 'The recovery sheet was saved on 1 October 2026.', needed: false, fingerprint: null, canPrint: true },
    vault: { tone: 'off', text: 'The vault isn’t set up on this copy.', setUp: false, unlocked: false, locksAt: null, logins: 0, noUserId: 0, noPassword: 0 },
    audit: { tone: 'ok', text: 'The audit log is intact: 42 entries.', report: INTACT },
    you: { lastSignIn: '2026-10-26T08:00:00.000Z', failed30Days: 1, idleMinutes: 30 },
    signIns: { last30Days: 20, failed30Days: 2, lastFailedAt: '2026-10-25T08:00:00.000Z' },
    people: { total: 3, partners: 1, managers: 1, staff: 1, accessOff: 0, locked: 1, temporaryPasswords: 1, noPassword: 0, invites: 0, signedInNow: 1 },
    checkedAt: '2026-10-27T10:00:00.000Z',
    ...over
  }
}

const SIGN_INS: SignInHistoryData = {
  events: [
    { id: 'event:2', at: '2026-10-27T08:00:00.000Z', kind: 'wrong_password', failed: true, person: { id: 3, name: 'Sam Staff' }, attempted: null, role: 'staff', text: 'Typed a wrong password' },
    { id: 'event:1', at: '2026-10-26T08:00:00.000Z', kind: 'signed_in', failed: false, person: { id: 1, name: 'Pat Partner' }, attempted: null, role: 'partner', text: 'Signed in' },
    { id: 'event:0', at: '2026-10-25T08:00:00.000Z', kind: 'unknown_user', failed: true, person: null, attempted: 'admin', role: null, text: 'Tried a username nobody has' }
  ],
  people: [
    { id: 1, name: 'Pat Partner' },
    { id: 3, name: 'Sam Staff' }
  ],
  truncated: false
}

describe('Security → Overview: the Mac’s disk-encryption tile (P9.76f)', () => {
  /** The tiles in the order drawn: each tile's test id. */
  const tileOrder = (): (string | null)[] => [...screen.getByTestId('security-database').parentElement!.children].map((tile) => tile.getAttribute('data-testid'))

  const FILEVAULT_OFF = {
    tone: 'attention' as const,
    text: 'The Mac’s internal disk is encrypted, but only FileVault locks it with a password. Turn on FileVault in System Settings → Privacy & Security.'
  }

  it('draws the disk tile beside the database tile, with its standing and words, when the overview has one', async () => {
    installBridge({ 'security.overview': () => ok(overview({ attention: 'One thing needs a look: disk encryption.', disk: FILEVAULT_OFF })), 'security.signIns': () => ok(SIGN_INS) })
    renderWithApp(<OverviewTab />)
    expect((await screen.findByTestId('security-attention')).textContent).toBe('One thing needs a look: disk encryption.')
    const disk = screen.getByTestId('security-disk')
    expect(disk.getAttribute('aria-label')).toBe('Disk encryption')
    expect(within(disk).getByText('Disk encryption')).toBeTruthy()
    expect(within(disk).getByText('Needs a look')).toBeTruthy()
    expect(within(disk).getByText(FILEVAULT_OFF.text)).toBeTruthy()
    // Advice only: the tile says where to look and offers no button.
    expect(within(disk).queryAllByRole('button')).toHaveLength(0)
    expect(tileOrder()).toEqual(['security-database', 'security-disk', 'security-licence', 'security-backups', 'security-recovery', 'security-vault', 'security-audit'])
  })

  it('draws FileVault on as in order, and an unread FileVault as couldn’t be read, not as not in use (P9.76p)', async () => {
    installBridge({ 'security.overview': () => ok(overview({ disk: { tone: 'ok', text: 'FileVault is on.' } })), 'security.signIns': () => ok(SIGN_INS) })
    const { unmount } = renderWithApp(<OverviewTab />)
    expect(within(await screen.findByTestId('security-disk')).getByText('In order')).toBeTruthy()
    unmount()

    installBridge({ 'security.overview': () => ok(overview({ disk: { tone: 'off', text: 'FileVault couldn’t be read.' } })), 'security.signIns': () => ok(SIGN_INS) })
    renderWithApp(<OverviewTab />)
    const unread = await screen.findByTestId('security-disk')
    expect(within(unread).getByText('Couldn’t be read')).toBeTruthy()
    expect(within(unread).queryByText('Not in use')).toBeNull()
    // The tone is still 'off': the muted dot, and nothing at the top asks for a look.
    expect(unread.querySelector('.bg-fg-subtle')).not.toBeNull()
    expect(screen.getByTestId('security-attention').textContent).toBe(overview().attention)
    // Every other tile keeps its tone's words: the vault is still 'Not in use'.
    expect(within(screen.getByTestId('security-vault')).getByText('Not in use')).toBeTruthy()
  })

  it('Windows proof: without a disk key the tiles draw exactly as before (snapshot taken before the tile was added)', async () => {
    installBridge({ 'security.overview': () => ok(overview()), 'security.signIns': () => ok(SIGN_INS) })
    renderWithApp(<OverviewTab />)
    await screen.findByTestId('security-attention')
    expect(screen.queryByTestId('security-disk')).toBeNull()
    expect(tileOrder()).toEqual(['security-database', 'security-licence', 'security-backups', 'security-recovery', 'security-vault', 'security-audit'])
    // The icons' drawing is lucide's: each icon is kept by its class, without its paths.
    const tiles = screen.getByTestId('security-database').parentElement!.cloneNode(true) as HTMLElement
    for (const svg of tiles.querySelectorAll('svg')) svg.replaceChildren()
    expect(tiles).toMatchInlineSnapshot(`
      <div
        class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
      >
        <section
          aria-label="Database"
          class="glass p-pad-sm rounded-2xl flex min-h-[9rem] flex-col"
          data-testid="security-database"
        >
          <div
            class="flex items-center gap-2 text-[13px] font-medium text-fg-muted"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-database"
              fill="none"
              height="15"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="15"
              xmlns="http://www.w3.org/2000/svg"
            />
            Database
            <span
              class="ml-auto flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                class="h-2 w-2 rounded-full bg-success"
              />
              <span
                class="text-[11px] font-medium text-success"
              >
                In order
              </span>
            </span>
          </div>
          <p
            class="mt-2 flex-1 text-sm leading-5 text-fg"
          >
            The database is encrypted and has room to grow.
          </p>
          <div
            class="mt-3 flex flex-wrap items-center gap-2"
            data-print="hide"
          >
            <button
              class="inline-flex select-none items-center justify-center whitespace-nowrap font-medium tracking-[-0.005em] [&>svg]:shrink-0 disabled:cursor-not-allowed disabled:opacity-50 btn btn-secondary h-8 gap-1.5 rounded-[10px] px-3 text-[13px]"
              type="button"
            >
              Backups in Settings
            </button>
          </div>
        </section>
        <section
          aria-label="Licence"
          class="glass p-pad-sm rounded-2xl flex min-h-[9rem] flex-col"
          data-testid="security-licence"
        >
          <div
            class="flex items-center gap-2 text-[13px] font-medium text-fg-muted"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-key-round"
              fill="none"
              height="15"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="15"
              xmlns="http://www.w3.org/2000/svg"
            />
            Licence
            <span
              class="ml-auto flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                class="h-2 w-2 rounded-full bg-success"
              />
              <span
                class="text-[11px] font-medium text-success"
              >
                In order
              </span>
            </span>
          </div>
          <p
            class="mt-2 flex-1 text-sm leading-5 text-fg"
          >
            Licensed to Alder & Birch LLP until 31 October 2027.
          </p>
          <div
            class="mt-3 flex flex-wrap items-center gap-2"
            data-print="hide"
          >
            <button
              class="inline-flex select-none items-center justify-center whitespace-nowrap font-medium tracking-[-0.005em] [&>svg]:shrink-0 disabled:cursor-not-allowed disabled:opacity-50 btn btn-secondary h-8 gap-1.5 rounded-[10px] px-3 text-[13px]"
              type="button"
            >
              Open Licence
            </button>
          </div>
        </section>
        <section
          aria-label="Backups"
          class="glass p-pad-sm rounded-2xl flex min-h-[9rem] flex-col"
          data-testid="security-backups"
        >
          <div
            class="flex items-center gap-2 text-[13px] font-medium text-fg-muted"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-hard-drive"
              fill="none"
              height="15"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="15"
              xmlns="http://www.w3.org/2000/svg"
            />
            Backups
            <span
              class="ml-auto flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                class="h-2 w-2 rounded-full bg-warning"
              />
              <span
                class="text-[11px] font-medium text-warning"
              >
                Needs a look
              </span>
            </span>
          </div>
          <p
            class="mt-2 flex-1 text-sm leading-5 text-fg"
          >
            The last backup was 9 days ago.
          </p>
          <div
            class="mt-3 flex flex-wrap items-center gap-2"
            data-print="hide"
          >
            <button
              class="inline-flex select-none items-center justify-center whitespace-nowrap font-medium tracking-[-0.005em] [&>svg]:shrink-0 disabled:cursor-not-allowed disabled:opacity-50 btn btn-secondary h-8 gap-1.5 rounded-[10px] px-3 text-[13px]"
              type="button"
            >
              Backups in Settings
            </button>
          </div>
        </section>
        <section
          aria-label="Recovery sheet"
          class="glass p-pad-sm rounded-2xl flex min-h-[9rem] flex-col"
          data-testid="security-recovery"
        >
          <div
            class="flex items-center gap-2 text-[13px] font-medium text-fg-muted"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-file-key lucide-file-key-2"
              fill="none"
              height="15"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="15"
              xmlns="http://www.w3.org/2000/svg"
            />
            Recovery sheet
            <span
              class="ml-auto flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                class="h-2 w-2 rounded-full bg-success"
              />
              <span
                class="text-[11px] font-medium text-success"
              >
                In order
              </span>
            </span>
          </div>
          <p
            class="mt-2 flex-1 text-sm leading-5 text-fg"
          >
            The recovery sheet was saved on 1 October 2026.
          </p>
        </section>
        <section
          aria-label="Vault"
          class="glass p-pad-sm rounded-2xl flex min-h-[9rem] flex-col"
          data-testid="security-vault"
        >
          <div
            class="flex items-center gap-2 text-[13px] font-medium text-fg-muted"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-lock-keyhole"
              fill="none"
              height="15"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="15"
              xmlns="http://www.w3.org/2000/svg"
            />
            Vault
            <span
              class="ml-auto flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                class="h-2 w-2 rounded-full bg-fg-subtle"
              />
              <span
                class="text-[11px] font-medium text-fg-muted"
              >
                Not in use
              </span>
            </span>
          </div>
          <p
            class="mt-2 flex-1 text-sm leading-5 text-fg"
          >
            The vault isn’t set up on this copy.
          </p>
          <div
            class="mt-3 flex flex-wrap items-center gap-2"
            data-print="hide"
          >
            <button
              class="inline-flex select-none items-center justify-center whitespace-nowrap font-medium tracking-[-0.005em] [&>svg]:shrink-0 disabled:cursor-not-allowed disabled:opacity-50 btn btn-secondary h-8 gap-1.5 rounded-[10px] px-3 text-[13px]"
              type="button"
            >
              Vault in Settings
            </button>
          </div>
        </section>
        <section
          aria-label="Audit log"
          class="glass p-pad-sm rounded-2xl flex min-h-[9rem] flex-col"
          data-testid="security-audit"
        >
          <div
            class="flex items-center gap-2 text-[13px] font-medium text-fg-muted"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-scroll-text"
              fill="none"
              height="15"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="15"
              xmlns="http://www.w3.org/2000/svg"
            />
            Audit log
            <span
              class="ml-auto flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                class="h-2 w-2 rounded-full bg-success"
              />
              <span
                class="text-[11px] font-medium text-success"
              >
                In order
              </span>
            </span>
          </div>
          <p
            class="mt-2 flex-1 text-sm leading-5 text-fg"
          >
            The audit log is intact: 42 entries.
          </p>
          <div
            class="mt-3 flex flex-wrap items-center gap-2"
            data-print="hide"
          >
            <button
              class="inline-flex select-none items-center justify-center whitespace-nowrap font-medium tracking-[-0.005em] [&>svg]:shrink-0 disabled:cursor-not-allowed disabled:opacity-50 btn btn-secondary h-8 gap-1.5 rounded-[10px] px-3 text-[13px]"
              type="button"
            >
              Open the audit log
            </button>
          </div>
        </section>
      </div>
    `)
  })
})
