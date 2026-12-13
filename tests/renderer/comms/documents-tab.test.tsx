// @vitest-environment jsdom
/**
 * The client file's Documents tab on a Mac (block 9I), with a fake main
 * process (split out of tests/renderer/comms/screens.test.tsx by topic,
 * P9.77l, to keep each file under 800 lines; the set-up below is copied from
 * it, and the cases keep their describe's name). Made-up data only.
 *
 * Each row's own icon and drag out, and the read-only note (P9.73i); Cmd+V
 * outside a text box asks for a name and files the clipboard, and a paste
 * while the list loads or the Document dialog is open is ignored (P9.73j,
 * P9.73z); Open to edit and the edited copies' banners, filed back or thrown
 * away (P9.73k); File from scan inbox, with the folder chosen in the same
 * dialog and the name asked for (P9.73l). Off a Mac no paste listener is
 * added.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ClientDocuments, EditedCopyView, InboxScan, ScanInboxState } from '@shared/contracts/comms'
import ClientDocumentsTab from '@renderer/screens/comms/ClientDocumentsTab'
import { useCommsState } from '@renderer/screens/comms/commsState'
import { useRouter } from '@renderer/stores/router'
import { Toaster } from '@renderer/components/layout/Toaster'
import { callsTo, installBridge, ok, renderWithApp } from '../clients/kit'

const CLIENT = { id: 1, code: 'CL0001', name: 'Alder Bakeries Ltd', noLonger: null }
const SAM = { id: 3, name: 'Sam Staff' }

const documents: ClientDocuments = {
  client: CLIENT,
  documents: [
    {
      id: 1,
      client: CLIENT,
      fileName: 'Accounts 2026.pdf',
      extension: 'pdf',
      category: 'accounts',
      categoryLabel: 'Accounts',
      sizeBytes: 245_000,
      note: null,
      opensDirectly: true,
      present: true,
      addedBy: SAM,
      addedAt: '2026-10-20T10:00:00.000Z',
      updatedAt: '2026-10-20T10:00:00.000Z',
      can: { change: true, delete: true }
    },
    {
      id: 2,
      client: CLIENT,
      fileName: 'passport.jpg',
      extension: 'jpg',
      category: 'identity',
      categoryLabel: 'Identity (AML)',
      sizeBytes: 1_200_000,
      note: 'Expires 2031',
      opensDirectly: true,
      present: false,
      addedBy: SAM,
      addedAt: '2026-09-01T10:00:00.000Z',
      updatedAt: '2026-09-01T10:00:00.000Z',
      can: { change: true, delete: true }
    }
  ],
  folder: 'C:\\Data\\documents\\CL0001',
  totalBytes: 1_445_000,
  canDelete: true
}

beforeEach(() => {
  useRouter.getState().reset()
  useCommsState.getState().reset()
})

afterEach(() => {
  cleanup()
  delete window.aeterna
  delete document.documentElement.dataset.platform
  vi.restoreAllMocks()
})

describe('the client file’s Documents tab', () => {
  it('on a Mac gives each row in its folder a drag out and the Mac’s icon, and says opened copies are read-only (P9.73i)', async () => {
    document.documentElement.dataset.platform = 'darwin'
    const bridge = installBridge({
      'documents.list': () => ok(documents),
      'documents.fileIcons': () => ok({ jpg: '', pdf: 'data:image/png;base64,cGRm' }),
      'documents.startDrag': () => ok(undefined),
      'documents.open': () => ok({ shownInFolder: false }),
      'licence.status': () => ok({ readOnly: false })
    })
    renderWithApp(<ClientDocumentsTab clientId={1} />)
    const table = within(await screen.findByRole('table', { name: 'Documents' }))
    // Each kind once, by extension only: no file name or path goes to main for an icon.
    await waitFor(() => expect(callsTo(bridge, 'documents.fileIcons')).toEqual([{ exts: ['jpg', 'pdf'] }]))
    expect(screen.getByTestId('documents-read-only-note').textContent).toBe('Opened copies are read-only; use Open to edit to change one.')
    const accounts = table.getByRole('row', { name: 'Open Accounts 2026.pdf' })
    await waitFor(() => expect(accounts.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,cGRm'))
    // Where the Mac gives no icon the row keeps the app's own.
    const passport = table.getByRole('row', { name: 'Open passport.jpg' })
    expect(passport.querySelector('img')).toBeNull()
    expect(passport.querySelector('svg.lucide-image')).not.toBeNull()
    // Only a document that is in its folder can be dragged out.
    const handles = screen.getAllByTestId('document-drag')
    expect(handles.map((h) => h.getAttribute('title'))).toEqual(['Drag Accounts 2026.pdf to Finder or Mail'])
    expect(accounts.contains(handles[0])).toBe(true)
    fireEvent.dragStart(handles[0])
    await waitFor(() => expect(callsTo(bridge, 'documents.startDrag')).toEqual([{ id: 1 }]))
    // Pressing the handle doesn't open the document; nothing offers Preview or Share (OD-143).
    fireEvent.click(handles[0])
    expect(callsTo(bridge, 'documents.open')).toEqual([])
    expect(screen.queryByRole('button', { name: /preview|share/i })).toBeNull()
  })

  it('on a Mac files what Cmd+V pastes on the tab under the name given, and leaves a paste in a text box alone (P9.73j)', async () => {
    document.documentElement.dataset.platform = 'darwin'
    const pasted = { ...documents.documents[0], id: 3, fileName: 'Made-up screenshot.png', extension: 'png', category: 'general' as const, categoryLabel: 'General', sizeBytes: 4_000, note: null }
    let listed = documents
    const bridge = installBridge({
      'documents.list': () => ok(listed),
      'documents.fileIcons': () => ok({}),
      'documents.pasteFromClipboard': () => {
        listed = { ...documents, documents: [pasted, ...documents.documents] }
        return ok(pasted)
      },
      'licence.status': () => ok({ readOnly: false })
    })
    const user = userEvent.setup()
    renderWithApp(
      <>
        <ClientDocumentsTab clientId={1} />
        <Toaster />
      </>
    )
    await screen.findByRole('table', { name: 'Documents' })
    // A paste into a text box is the box's own.
    fireEvent.paste(screen.getByRole('combobox', { name: 'Category for new documents' }))
    const box = document.body.appendChild(document.createElement('input'))
    fireEvent.paste(box)
    box.remove()
    expect(screen.queryByTestId('documents-paste-name')).toBeNull()
    // On the tab itself it asks for a name first.
    fireEvent.paste(document.body)
    const name = await screen.findByTestId('documents-paste-name')
    await user.click(screen.getByTestId('documents-paste-save'))
    expect(await screen.findByText('Give the document a name.')).toBeTruthy()
    expect(callsTo(bridge, 'documents.pasteFromClipboard')).toEqual([])
    // A second paste while the dialog is open is the dialog's.
    fireEvent.paste(name)
    await user.type(name, 'Made-up screenshot')
    await user.click(screen.getByTestId('documents-paste-save'))
    await waitFor(() => expect(callsTo(bridge, 'documents.pasteFromClipboard')).toEqual([{ clientId: 1, name: 'Made-up screenshot' }]))
    expect(await screen.findByText('Document added')).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('documents-paste-name')).toBeNull())
    expect(await within(screen.getByRole('table', { name: 'Documents' })).findByText('Made-up screenshot.png')).toBeTruthy()
  })

  it('on a Mac ignores a paste on the tab while its list is loading, so no paste dialog opens once it arrives (P9.73z)', async () => {
    document.documentElement.dataset.platform = 'darwin'
    let arrive: (answer: unknown) => void = () => undefined
    const bridge = installBridge({
      'documents.list': () => new Promise((resolve) => (arrive = resolve)),
      'documents.fileIcons': () => ok({}),
      'documents.pasteFromClipboard': () => ok(documents.documents[0]),
      'licence.status': () => ok({ readOnly: false })
    })
    renderWithApp(<ClientDocumentsTab clientId={1} />)
    await waitFor(() => expect(callsTo(bridge, 'documents.list')).toHaveLength(1))
    fireEvent.paste(document.body)
    arrive(ok(documents))
    await screen.findByRole('table', { name: 'Documents' })
    // A paste now would ask for a name at once; the one made while loading was dropped, not held.
    await waitFor(() => expect(callsTo(bridge, 'documents.fileIcons')).toHaveLength(1))
    expect(screen.queryByTestId('documents-paste-name')).toBeNull()
    expect(callsTo(bridge, 'documents.pasteFromClipboard')).toEqual([])
  })

  it('on a Mac ignores a paste on the page while the Document dialog is open, so no second dialog opens (P9.73z)', async () => {
    document.documentElement.dataset.platform = 'darwin'
    const bridge = installBridge({
      'documents.list': () => ok(documents),
      'documents.fileIcons': () => ok({}),
      'documents.pasteFromClipboard': () => ok(documents.documents[0]),
      'licence.status': () => ok({ readOnly: false })
    })
    const user = userEvent.setup()
    renderWithApp(<ClientDocumentsTab clientId={1} />)
    const table = within(await screen.findByRole('table', { name: 'Documents' }))
    await user.click(table.getByRole('button', { name: 'Change Accounts 2026.pdf' }))
    await screen.findByRole('dialog', { name: 'Document' })
    // The paste lands on the page body, outside the dialog, so only the tab's busy flag stops it.
    fireEvent.paste(document.body)
    expect(screen.queryByTestId('documents-paste-name')).toBeNull()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(callsTo(bridge, 'documents.pasteFromClipboard')).toEqual([])
  })

  it('on a Mac opens a document to edit, and files its saved copy back as a new version or discards it (P9.73k)', async () => {
    document.documentElement.dataset.platform = 'darwin'
    const filed = { ...documents.documents[0], id: 4, fileName: 'Accounts 2026 (2).pdf' }
    let copies: EditedCopyView[] = []
    const bridge = installBridge({
      'documents.list': () => ok(documents),
      'documents.fileIcons': () => ok({}),
      'documents.openToEdit': () => {
        copies = [{ documentId: 1, clientId: 1, fileName: 'Accounts 2026.pdf', edited: false, madeAt: '2026-10-27T09:00:00.000Z' }]
        return ok(copies[0])
      },
      'documents.editedCopies': () => ok(copies),
      'documents.fileEditedCopy': () => {
        copies = []
        return ok(filed)
      },
      'documents.discardEditedCopy': () => {
        copies = []
        return ok(undefined)
      },
      'licence.status': () => ok({ readOnly: false })
    })
    const user = userEvent.setup()
    renderWithApp(
      <>
        <ClientDocumentsTab clientId={1} />
        <Toaster />
      </>
    )
    const table = within(await screen.findByRole('table', { name: 'Documents' }))
    await waitFor(() => expect(callsTo(bridge, 'documents.editedCopies')).toEqual([{ clientId: 1 }]))
    expect(screen.queryByTestId('edited-copy')).toBeNull()
    // Only a document in its folder can be opened to edit; pressing it doesn't open the read-only copy.
    expect(table.queryByRole('button', { name: 'Open passport.jpg to edit' })).toBeNull()
    await user.click(table.getByRole('button', { name: 'Open Accounts 2026.pdf to edit' }))
    await waitFor(() => expect(callsTo(bridge, 'documents.openToEdit')).toEqual([{ id: 1 }]))
    expect(callsTo(bridge, 'documents.open')).toEqual([])
    // Not saved yet: the banner shows, but there is nothing to file.
    const banner = await screen.findByTestId('edited-copy')
    expect(within(banner).getByText('Edited copy of Accounts 2026.pdf')).toBeTruthy()
    expect((within(banner).getByRole('button', { name: 'File as a new version' }) as HTMLButtonElement).disabled).toBe(true)
    // Saved in Preview, then back to the window: the copies are asked for again and it can be filed.
    copies = [{ ...copies[0], edited: true }]
    window.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect((within(screen.getByTestId('edited-copy')).getByRole('button', { name: 'File as a new version' }) as HTMLButtonElement).disabled).toBe(false))
    await user.click(within(screen.getByTestId('edited-copy')).getByRole('button', { name: 'File as a new version' }))
    await waitFor(() => expect(callsTo(bridge, 'documents.fileEditedCopy')).toEqual([{ id: 1 }]))
    expect(await screen.findByText('Filed as a new version')).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('edited-copy')).toBeNull())
    // A saved copy is thrown away only after asking.
    copies = [{ documentId: 1, clientId: 1, fileName: 'Accounts 2026.pdf', edited: true, madeAt: '2026-10-27T10:00:00.000Z' }]
    window.dispatchEvent(new Event('visibilitychange'))
    await user.click(within(await screen.findByTestId('edited-copy')).getByRole('button', { name: 'Discard' }))
    await user.click(await screen.findByRole('button', { name: 'Discard copy' }))
    await waitFor(() => expect(callsTo(bridge, 'documents.discardEditedCopy')).toEqual([{ id: 1 }]))
    await waitFor(() => expect(screen.queryByTestId('edited-copy')).toBeNull())
  })

  it('on a Mac files a scan from the scan inbox under the name asked for, and chooses the folder from the same dialog (P9.73l)', async () => {
    document.documentElement.dataset.platform = 'darwin'
    const DAY = 86_400_000
    let state: ScanInboxState = { folder: null, syncedBy: null, warning: null }
    let waiting: InboxScan[] = [
      { name: 'Scan 2026-10-27.pdf', sizeBytes: 90_000, modifiedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), ageMs: 2 * 3_600_000 },
      { name: 'Scan 2026-10-24.pdf', sizeBytes: 80_000, modifiedAt: new Date(Date.now() - 3 * DAY).toISOString(), ageMs: 3 * DAY }
    ]
    const filed = { ...documents.documents[0], id: 5, fileName: 'Bank statement.pdf', category: 'general' as const, categoryLabel: 'General' }
    const bridge = installBridge({
      'documents.list': () => ok(documents),
      'documents.fileIcons': () => ok({}),
      'documents.editedCopies': () => ok([]),
      'scanInbox.get': () => ok(state),
      'scanInbox.list': () => ok(waiting),
      'scanInbox.chooseFolder': () => {
        state = { folder: '/Users/made-up/Scans', syncedBy: null, warning: null }
        return ok({ ...state, cancelled: false })
      },
      'scanInbox.file': () => {
        waiting = waiting.filter((x) => x.name !== 'Scan 2026-10-24.pdf')
        return ok({ document: filed, movedToBin: true })
      },
      'licence.status': () => ok({ readOnly: false })
    })
    const user = userEvent.setup()
    renderWithApp(
      <>
        <ClientDocumentsTab clientId={1} />
        <Toaster />
      </>
    )
    await screen.findByRole('table', { name: 'Documents' })
    // Before a folder is chosen nothing is listed; the folder is chosen from the same dialog.
    const open = await screen.findByTestId('scan-inbox-open')
    expect(open.textContent).toBe('File from scan inbox')
    expect(callsTo(bridge, 'scanInbox.list')).toEqual([])
    await user.click(open)
    expect(await screen.findByText('Choose the folder your scanner or Image Capture saves into.')).toBeTruthy()
    await user.click(screen.getByTestId('scan-inbox-choose'))
    await waitFor(() => expect(callsTo(bridge, 'scanInbox.chooseFolder')).toHaveLength(1))
    // Then the count, and the oldest scan's age.
    await waitFor(() => expect(screen.getByTestId('scan-inbox-open').textContent).toBe('File from scan inbox (2)'))
    expect(await screen.findByText('2 scans waiting; the oldest was saved 3 days ago.')).toBeTruthy()
    expect(screen.getByText('Folder: /Users/made-up/Scans')).toBeTruthy()
    // Filing asks for the name, offering the scan's own.
    await user.click(screen.getByRole('button', { name: 'File Scan 2026-10-24.pdf' }))
    const name = (await screen.findByTestId('scan-file-name')) as HTMLInputElement
    expect(name.value).toBe('Scan 2026-10-24')
    await user.clear(name)
    await user.click(screen.getByTestId('scan-file-save'))
    expect(await screen.findByText('Give the document a name.')).toBeTruthy()
    expect(callsTo(bridge, 'scanInbox.file')).toEqual([])
    await user.type(name, 'Bank statement')
    await user.click(screen.getByTestId('scan-file-save'))
    await waitFor(() => expect(callsTo(bridge, 'scanInbox.file')).toEqual([{ name: 'Scan 2026-10-24.pdf', clientId: 1, title: 'Bank statement' }]))
    expect(await screen.findByText('Scan filed')).toBeTruthy()
    // Back to the list, with the filed scan gone.
    await waitFor(() => expect(screen.getByTestId('scan-inbox-open').textContent).toBe('File from scan inbox (1)'))
    expect(screen.queryByTestId('scan-file-name')).toBeNull()
  })

  it('off a Mac adds no paste listener, so Cmd+V on the tab does nothing (P9.73j)', async () => {
    document.documentElement.dataset.platform = 'win32'
    const added = vi.spyOn(document, 'addEventListener')
    const bridge = installBridge({
      'documents.list': () => ok(documents),
      'licence.status': () => ok({ readOnly: false })
    })
    renderWithApp(<ClientDocumentsTab clientId={1} />)
    await screen.findByRole('table', { name: 'Documents' })
    expect(added.mock.calls.filter(([type]) => type === 'paste')).toEqual([])
    fireEvent.paste(document.body)
    expect(screen.queryByTestId('documents-paste-name')).toBeNull()
    expect(callsTo(bridge, 'documents.pasteFromClipboard')).toEqual([])
  })
})
