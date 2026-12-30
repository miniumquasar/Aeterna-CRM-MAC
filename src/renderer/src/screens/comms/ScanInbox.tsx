/**
 * A Mac's scan inbox, drawn (P9.73l): the button, the list of scans that
 * wait, and the name one is filed under. Used by a client's Documents tab
 * and by the Files tab. Visual only (CLAUDE.md, State Separation; 03_UI_Spec
 * §7.1): everything it shows and does comes from useScanInbox(). Owned by the
 * comms domain.
 */
import { FolderOpen, ScanLine } from 'lucide-react'
import { SCAN_INBOX_FOLDER_QUESTION } from '@shared/domain/comms'
import { WriteButton } from '@renderer/components/licence/WriteButton'
import { formatBytes } from '@renderer/components/system/format'
import { Field, GlassButton, GlassModal, TextInput, Tooltip } from '@renderer/components/ui'
import { formatDate, plural } from '@renderer/lib/format'
import { CommsFormDialog } from './kit'
import type { ScanInboxView } from './useScanInbox'

/** On a Mac (P9.73l): the button that opens the scan inbox, with how many scans wait and, on hover, the oldest one's age. */
export function ScanInboxButton({ inbox }: { inbox: ScanInboxView }): JSX.Element {
  const label = inbox.folder === null ? 'File from scan inbox' : `File from scan inbox (${inbox.scans.length})`
  return (
    <Tooltip content={inbox.oldestAge ? `Oldest scan saved ${inbox.oldestAge}` : inbox.folder === null ? SCAN_INBOX_FOLDER_QUESTION : 'No scans waiting'} describe={false}>
      <GlassButton size="sm" variant="ghost" icon={ScanLine} onClick={inbox.show} data-testid="scan-inbox-open">
        {label}
      </GlassButton>
    </Tooltip>
  )
}

/** On a Mac (P9.73l): the scans waiting in the scan inbox, each with File, and the folder, chosen in the Mac's own panel. */
function ScanInboxDialog({ inbox }: { inbox: ScanInboxView }): JSX.Element {
  return (
    <GlassModal
      open={inbox.open}
      onClose={inbox.hide}
      title="File from scan inbox"
      description={inbox.folder === null ? 'Choose the folder your scanner or Image Capture saves into.' : inbox.oldestAge ? `${plural(inbox.scans.length, 'scan')} waiting; the oldest was saved ${inbox.oldestAge}.` : 'No scans are waiting.'}
      footer={
        <>
          <GlassButton variant="ghost" icon={FolderOpen} loading={inbox.choosing} onClick={inbox.chooseFolder} className="mr-auto" data-testid="scan-inbox-choose">
            {inbox.folder === null ? 'Choose folder…' : 'Change folder…'}
          </GlassButton>
          <GlassButton variant="ghost" onClick={inbox.hide}>
            Close
          </GlassButton>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        {inbox.folder !== null && <p className="truncate text-xs text-fg-muted">Folder: {inbox.folder}</p>}
        {inbox.warning && <p className="text-xs text-warning">{inbox.warning}</p>}
        {inbox.problem && <p className="text-xs text-danger">{inbox.problem}</p>}
        {inbox.scans.length > 0 && (
          <ul className="flex flex-col" aria-label="Scans waiting">
            {inbox.scans.map((scan) => (
              <li key={scan.name} className="flex items-center gap-3 border-b hairline py-2 last:border-b-0">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-fg">{scan.name}</span>
                  <span className="tabular block text-xs text-fg-muted">
                    {formatBytes(scan.sizeBytes)} · {formatDate(scan.modifiedAt.slice(0, 10))}
                  </span>
                </span>
                <WriteButton size="sm" variant="ghost" onClick={() => inbox.startFiling(scan)} aria-label={`File ${scan.name}`}>
                  File
                </WriteButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </GlassModal>
  )
}

/** The list while it is open, and the name dialog while a scan is being filed; `where` says where it goes, when the tab offers a choice. */
export function ScanInboxDialogs({ inbox, where }: { inbox: ScanInboxView; where?: string }): JSX.Element {
  const { filing } = inbox
  return (
    <>
      <ScanInboxDialog inbox={inbox} />
      {filing && (
        <CommsFormDialog
          open
          onClose={filing.cancel}
          title="File a scan"
          description={where ? `${filing.scan.name}, to ${where}` : filing.scan.name}
          saveLabel="File it"
          saving={filing.saving}
          onSave={filing.save}
          problem={filing.problem}
          what="add documents"
          testId="scan-file-save"
        >
          <Field label="Name" required hint="The scan’s ending (.pdf, .jpg…) is added for you. The scan goes to the Bin once it is filed." error={filing.error}>
            <TextInput value={filing.title} onChange={(e) => filing.setTitle(e.target.value)} data-autofocus data-testid="scan-file-name" />
          </Field>
        </CommsFormDialog>
      )}
    </>
  )
}
