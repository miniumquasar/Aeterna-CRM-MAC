/**
 * File from scan inbox, on a Mac (P9.73l): state and actions for what
 * ScanInbox.tsx draws on a client's Documents tab, or on the Files tab while
 * the practice keeps client folders (03_UI_Spec §7.1, OD-2 strict). Owned by
 * the comms domain.
 *
 * It offers 'File from scan inbox (n)' with the oldest scan's age
 * (`scanInbox.get` and `scanInbox.list`, asked again when the window comes
 * back to the front), chooses the folder (`scanInbox.chooseFolder`, the Mac's
 * own panel) and asks for the name a scan is filed under. Filing it is the
 * tab's own call, handed in as `file`: into the documents, or into the
 * client's folder. Off a Mac it is null and nothing is called.
 */
import { useState } from 'react'
import type { InboxScan } from '@shared/contracts/comms'
import { useApiMutation, useApiQuery } from '@renderer/lib/api'
import { formatRelative } from '@renderer/lib/format'
import { isMac } from '@renderer/lib/platform'
import { refusedField } from '@renderer/screens/clients/kit/ui'
import { toast } from '@renderer/stores/toast'

/** A Mac's scan inbox, as a client's Documents or Files tab draws it (P9.73l). */
export interface ScanInboxView {
  /** The folder the scanner saves into, or null before one is chosen. */
  folder: string | null
  /** Why the chosen folder is worth moving (a sync program keeps it); null when there's nothing to say. */
  warning: string | null
  /** The scans waiting, newest first. */
  scans: InboxScan[]
  /** How long ago the oldest scan was saved ('3 days ago'); null when none is waiting. */
  oldestAge: string | null
  /** The list of scans is open. */
  open: boolean
  show: () => void
  hide: () => void
  /** Asks for the folder in the Mac's own panel. */
  chooseFolder: () => void
  choosing: boolean
  /** A refusal of the list or the folder, said in the list. */
  problem: string | null
  /** Asks for the name to file a scan under. */
  startFiling: (scan: InboxScan) => void
  /** The name dialog while a scan is being filed; null otherwise. */
  filing: FilingScanState | null
}

/** Filing one scan (P9.73l): the name it goes under. */
export interface FilingScanState {
  scan: InboxScan
  title: string
  setTitle: (title: string) => void
  /** The dialog's own check, or a refusal about the name. */
  error: string | null
  /** A refusal that isn't about the name. */
  problem: string | null
  /** Checks the name, then files the scan; the dialog closes once it is filed. */
  save: () => void
  saving: boolean
  cancel: () => void
}

/** A scan's own name without its ending, as the name offered for filing it. */
function scanTitle(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** What a tab does with a scan and the name for it; then it says what came of it. */
export interface ScanFiling {
  /** What the tab calls what it holds: 'Give the file a name.' */
  noun: 'document' | 'file'
  file: (scan: InboxScan, title: string, then: { filed: (fileName: string, movedToBin: boolean) => void; refused: (err: unknown) => void }) => void
  /** The call is on its way. */
  filing: boolean
}

export function useScanInbox({ noun, file, filing }: ScanFiling): ScanInboxView | null {
  const mac = isMac()
  // The scans are asked for again when the window comes back from the scanner's app.
  const inbox = useApiQuery('scanInbox.get', undefined, { enabled: mac })
  const folder = inbox.data?.folder ?? null
  const scans = useApiQuery('scanInbox.list', undefined, { enabled: mac && folder !== null, refetchOnWindowFocus: 'always' })
  const choose = useApiMutation('scanInbox.chooseFolder', { invalidates: ['scanInbox.get', 'scanInbox.list'] })
  const [open, setOpen] = useState(false)
  const [scan, setScan] = useState<InboxScan | null>(null)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  if (!mac) return null

  const save = (): void => {
    if (!scan) return
    setProblem(null)
    if (!title.trim()) return setError(`Give the ${noun} a name.`)
    setError(null)
    file(scan, title.trim(), {
      filed: (fileName, movedToBin) => {
        if (movedToBin) toast.success('Scan filed', { description: `${fileName}. The scan went to the Bin.` })
        else toast.warning('Scan filed, but it is still in the scan inbox', { description: `${fileName} was added; move the scan to the Bin yourself.` })
        setScan(null)
      },
      refused: (err) => {
        const f = refusedField(err)
        if (f.field === 'title') setError(f.message)
        else setProblem(f.message)
      }
    })
  }
  const waiting = scans.data ?? []
  const oldest = waiting.reduce<InboxScan | null>((a, x) => (a === null || x.ageMs > a.ageMs ? x : a), null)
  return {
    folder,
    warning: inbox.data?.warning ?? null,
    scans: waiting,
    oldestAge: oldest ? formatRelative(oldest.modifiedAt) : null,
    open: open && scan === null,
    show: () => setOpen(true),
    hide: () => setOpen(false),
    chooseFolder: () =>
      choose.mutate(undefined, {
        onSuccess: (r) => {
          if (r.cancelled) return
          if (r.warning) toast.warning('Scan inbox folder chosen', { description: r.warning })
          else toast.success('Scan inbox folder chosen', { description: r.folder ?? undefined })
        },
        onError: (err) => toast.error('The scan inbox folder wasn’t chosen', { description: err.message })
      }),
    choosing: choose.isPending,
    problem: inbox.error?.message ?? scans.error?.message ?? null,
    startFiling: (next) => {
      setTitle(scanTitle(next.name))
      setError(null)
      setProblem(null)
      setScan(next)
    },
    filing: scan
      ? {
          scan,
          title,
          setTitle: (text) => {
            setTitle(text)
            setError(null)
          },
          error,
          problem,
          save,
          saving: filing,
          cancel: () => setScan(null)
        }
      : null
  }
}
