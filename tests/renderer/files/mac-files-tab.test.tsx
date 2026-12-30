// @vitest-environment jsdom
/** The Files tab on a Mac: the Mac's icons, a file dragged out to Finder or Mail, and a scan from the scan inbox filed into the client's folder; and none of it on Windows. Everyone is made up. */
import { cleanup, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ClientFilesTab from '@renderer/screens/files/ClientFilesTab'
import { toast } from '@renderer/stores/toast'
import { callsTo, clientFiles, file, installBridge, ok, refuse, renderWithApp, type Answer, type FakeBridge } from './kit'

const told: string[] = []
beforeEach(() => {
  told.length = 0
  for (const tone of ['success', 'warning', 'error'] as const) vi.spyOn(toast, tone).mockImplementation((words, options) => told.push([words, options?.description].filter(Boolean).join(': ')))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.platform
  delete window.aeterna
})

const SCAN = { name: 'Scan 1.pdf', sizeBytes: 1024, modifiedAt: '2026-12-29T10:00:00.000Z', ageMs: 60_000 }
const FILES = [file({ id: 1 }), file({ id: 2, fileName: 'Gone.docx', extension: 'docx', state: 'missing', missingSince: '2026-12-20T08:00:00.000Z' })]
function tab(platform: 'darwin' | 'win32', over: Record<string, Answer> = {}): FakeBridge {
  document.documentElement.dataset.platform = platform
  const bridge = installBridge({
    'files.list': () => ok(clientFiles({ files: FILES })), 'fileTags.list': () => ok([]), 'licence.status': () => ok({ readOnly: false }),
    'documents.fileIcons': () => ok({ pdf: 'data:image/png;base64,made-up' }), 'files.startDrag': () => ok(undefined),
    'scanInbox.get': () => ok({ folder: '/Users/made-up/Scans', syncedBy: null, warning: null }), 'scanInbox.list': () => ok([SCAN]), ...over
  })
  bridge.info = { ...bridge.info, platform }
  renderWithApp(<ClientFilesTab clientId={7} />)
  return bridge
}
const row = async (name: string): Promise<HTMLElement> => (await screen.findByRole('row', { name: new RegExp(`^Open ${name}`) }))

describe('the Files tab on a Mac', () => {
  it('draws the Mac’s icon for each kind it has one for, and drags out a file that is there', async () => {
    const bridge = tab('darwin', { 'files.startDrag': () => refuse('not_found', 'It has gone.') })
    const there = await row('Accounts 2026.pdf')
    await waitFor(() => expect(there.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,made-up'))
    expect(callsTo(bridge, 'documents.fileIcons').at(-1)).toEqual({ exts: ['docx', 'pdf'] })
    const gone = await row('Gone.docx')
    expect([gone.querySelector('img'), within(gone).queryByTestId('file-drag')]).toEqual([null, null])
    const handle = within(there).getByTestId('file-drag')
    const start = createEvent.dragStart(handle)
    fireEvent(handle, start)
    expect(start.defaultPrevented).toBe(true)
    await waitFor(() => expect(told).toEqual(['Accounts 2026.pdf couldn’t be dragged out: It has gone.']))
    expect(callsTo(bridge, 'files.startDrag')).toEqual([{ id: 1 }])
    await userEvent.click(handle)
    expect(callsTo(bridge, 'files.open')).toEqual([])
  })

  it('files a scan to where new files go, under the name given', async () => {
    let bin = false
    const bridge = tab('darwin', { 'files.fromScanInbox': (req) => ok({ added: [{ id: 9, fileName: `${(req as { title: string }).title}.pdf`, already: null }], skipped: [], cancelled: false, movedToBin: bin }) })
    await userEvent.selectOptions(await screen.findByLabelText('Where new files go'), 'Tax')
    const fileIt = async (name: string): Promise<void> => {
      await userEvent.click(await screen.findByRole('button', { name: 'File Scan 1.pdf' }))
      const dialog = await screen.findByRole('dialog', { name: 'File a scan' })
      expect(dialog.textContent).toContain('Scan 1.pdf, to Tax')
      const box = within(dialog).getByTestId<HTMLInputElement>('scan-file-name')
      expect(box.value).toBe('Scan 1')
      await userEvent.clear(box)
      await userEvent.click(within(dialog).getByRole('button', { name: 'File it' }))
      expect(within(dialog).getByText('Give the file a name.')).toBeTruthy()
      await userEvent.type(box, name)
      await userEvent.click(within(dialog).getByRole('button', { name: 'File it' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'File a scan' })).toBeNull())
    }
    await userEvent.click(await screen.findByText('File from scan inbox (1)'))
    await fileIt(' Bank statement ')
    bin = true
    await fileIt('Letter')
    expect(callsTo(bridge, 'files.fromScanInbox')).toEqual(['Bank statement', 'Letter'].map((title) => ({ clientId: 7, subFolder: 'Tax', name: 'Scan 1.pdf', title })))
    expect(told).toEqual(['Scan filed, but it is still in the scan inbox: Bank statement.pdf was added; move the scan to the Bin yourself.', 'Scan filed: Letter.pdf. The scan went to the Bin.'])
    expect(callsTo(bridge, 'scanInbox.file')).toEqual([])
  })

  it('is as it was on Windows, and asks for none of it', async () => {
    const bridge = tab('win32')
    const there = await row('Accounts 2026.pdf')
    expect([there.querySelector('img'), within(there).queryByTestId('file-drag'), screen.queryByTestId('scan-inbox-open')]).toEqual([null, null, null])
    for (const channel of ['documents.fileIcons', 'files.startDrag', 'scanInbox.get', 'scanInbox.list']) expect(callsTo(bridge, channel), channel).toEqual([])
  })
})
