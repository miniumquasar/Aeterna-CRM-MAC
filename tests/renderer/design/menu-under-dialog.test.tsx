// @vitest-environment jsdom
/**
 * The application menu's screens while a dialog is open (P9.71o): on a Mac,
 * whose menu bar is always there, the screen stays as it is until the dialog
 * has closed; on Windows it opens at once, as before. The menu's other events
 * and the rest of the shell are shell.test.tsx's.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AeternaBridge } from '@shared/ipc/bridge'
import { DEFAULT_APPEARANCE, normaliseAppearance } from '@shared/theme/appearance'
import { AppShell } from '@renderer/components/layout/AppShell'
import { useRouter } from '@renderer/stores/router'
import { ThemeProvider } from '@renderer/theme'

window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false
})) as unknown as typeof window.matchMedia

/** A bridge that serves the theme and refuses everything else. */
function bridge(): AeternaBridge {
  return {
    invoke: (async (channel: string) =>
      channel === 'appearance.get'
        ? { ok: true, data: normaliseAppearance({ ...DEFAULT_APPEARANCE }) }
        : { ok: false, error: { code: 'unavailable', message: 'Not in this test.' } }) as AeternaBridge['invoke'],
    on: (() => () => undefined) as AeternaBridge['on'],
    info: { platform: 'win32', versions: { app: '1.4.2', electron: '41' } }
  }
}

function withTheme(ui: JSX.Element): JSX.Element {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>{ui}</ThemeProvider>
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  delete window.aeterna
  window.localStorage.clear()
  const root = document.documentElement
  for (const key of Object.keys(root.dataset)) delete root.dataset[key]
  root.removeAttribute('style')
  document.getElementById('aeterna-print-theme')?.remove()
})

describe('the menu’s screens under a dialog (P9.71o)', () => {
  const actor = { id: 7, username: 'pat', name: 'Pat Partner', role: 'partner' as const }
  const GO_TO = 'Go to a client or a screen'

  /** The shell on a platform at Settings, with the menu's events fired as the main process sends them. */
  async function shellOn(platform: 'darwin' | 'win32'): Promise<(route: string) => void> {
    document.documentElement.dataset.platform = platform
    const fake = bridge()
    const listeners = new Map<string, Set<(payload: unknown) => void>>()
    fake.on = ((event: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    }) as AeternaBridge['on']
    window.aeterna = fake
    act(() => {
      useRouter.getState().reset()
      useRouter.getState().navigate('settings')
    })
    render(withTheme(<AppShell actor={actor} firmName="Test Practice" />))
    await waitFor(() => expect(listeners.get('menu.goTo')?.size).toBe(1))
    return (route) =>
      act(() => {
        for (const l of listeners.get('menu.goTo') ?? []) l({ route })
      })
  }

  it('on a Mac leaves the screen as it is while a dialog is open, and opens it once the dialog has closed', async () => {
    const goTo = await shellOn('darwin')
    fireEvent.click(within(screen.getByTestId('title-bar')).getByRole('button', { name: GO_TO }))
    await screen.findByRole('dialog', { name: GO_TO })
    goTo('clients')
    expect(useRouter.getState().location.id).toBe('settings')
    expect(screen.getByRole('dialog', { name: GO_TO })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog', { name: GO_TO }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: GO_TO })).toBeNull())
    goTo('clients')
    expect(useRouter.getState().location.id).toBe('clients')
  })

  it('on Windows still opens the screen with a dialog open, as before', async () => {
    const goTo = await shellOn('win32')
    fireEvent.click(within(screen.getByTestId('title-bar')).getByRole('button', { name: GO_TO }))
    await screen.findByRole('dialog', { name: GO_TO })
    goTo('about')
    expect(useRouter.getState().location.id).toBe('about')
  })
})
