/**
 * The stored-document types of the comms contract (block 9I's lane B, P9.73
 * to P9.73ab, with the Documents tab's own): a client's documents, adding,
 * changing and opening them, and a Mac's paste, file icons, scan inbox and
 * copies opened to edit. Split out of comms.ts to keep it under 800 lines
 * (P9.77d); comms.ts re-exports every name here, so importers take them from
 * there as before. Types only: no channel or value lives here.
 */
import type { DocumentCategory } from '../domain/comms'
import type { PersonRef } from './clients'
import type { CommsClient } from './comms'

export interface ClientDocument {
  id: number
  client: CommsClient
  fileName: string
  extension: string
  category: DocumentCategory
  categoryLabel: string
  sizeBytes: number
  note: string | null
  /** The file opens in its own app (a PDF, an Office file, a picture…); otherwise it is shown in its folder. */
  opensDirectly: boolean
  /** The file is where the record says (false once it has been moved or deleted outside the app). */
  present: boolean
  addedBy: PersonRef | null
  addedAt: string
  updatedAt: string
  can: { change: boolean; delete: boolean }
}

export interface ClientDocuments {
  client: CommsClient
  /** Newest first. */
  documents: ClientDocument[]
  /** The client's folder inside the documents folder, for display. */
  folder: string
  totalBytes: number
  canDelete: boolean
}

/**
 * The files themselves always come from the file dialog the main process
 * shows, never from a path sent with the request (04_TRD §5.8): a request
 * carrying `paths` is refused as invalid before anything is read.
 */
export interface AddDocumentsInput {
  clientId: number
  category?: DocumentCategory
}

export interface AddDocumentsResult {
  added: ClientDocument[]
  skipped: Array<{ name: string; reason: string }>
  /** The dialog was closed without choosing. */
  cancelled: boolean
}

export interface DocumentInput {
  fileName?: string
  category?: DocumentCategory
  note?: string | null
}

export interface OpenDocumentResult {
  /** The file is shown in its folder instead of opened (not a document type). */
  shownInFolder: boolean
}

/**
 * What a Mac's paste files (P9.73e, M-114): the name the person gives the
 * document. What is filed is what the clipboard holds, read by the main
 * process itself, never a file or path sent from a screen.
 */
export interface PasteDocumentInput {
  clientId: number
  /** The document's name; the file's own ending (.pdf, .png…) is added. */
  name: string
}

/**
 * The Mac's icon for each kind of file asked for (P9.73h, M-117), keyed by
 * its extension in lower case without the dot ('pdf'), as a PNG data URL, or
 * '' when the Mac gives none. Chosen by the extension alone: no document is
 * read.
 */
export type FileIcons = Record<string, string>

/** A Mac's scan inbox (P9.73h, M-118): the folder the desk scanner saves into, chosen for the person at this Mac. */
export interface ScanInboxState {
  /** The folder, or null before one is chosen. */
  folder: string | null
  /** The sync program that keeps the folder ('iCloud Drive', 'Dropbox'…), if one is recognised. */
  syncedBy: string | null
  /** Why a synced folder is worth moving; null when there's nothing to say. */
  warning: string | null
}

/** The scan inbox after its folder was asked for in the Mac's own panel. */
export interface ScanInboxChoice extends ScanInboxState {
  /** The panel was closed without choosing; nothing was saved. */
  cancelled: boolean
}

/** A scan waiting in the scan inbox: the scanner's own file name, tied to no client. */
export interface InboxScan {
  name: string
  sizeBytes: number
  /** When the scanner saved it (ISO 8601 UTC). */
  modifiedAt: string
  ageMs: number
}

/** A scan to file from a Mac's scan inbox (P9.73g, M-118). */
export interface FileScanInput {
  /** The scan's file name in the scan inbox, as the inbox lists it: a name, never a path. */
  name: string
  clientId: number
  /** The document's name; the scan's own ending (.pdf, .jpg…) is added. */
  title: string
}

/** A scan filed from the scan inbox. */
export interface FiledScan {
  document: ClientDocument
  /** False when the scan was filed but couldn't be moved to the Bin (it is still in the scan inbox). */
  movedToBin: boolean
}

/** A copy of a document opened to edit on a Mac (P9.73b, M-108), as the Documents tab lists it. */
export interface EditedCopyView {
  /** The document it is a copy of. */
  documentId: number
  clientId: number
  fileName: string
  /** Saved since it was opened, so it can be filed back as a new document. */
  edited: boolean
  /** When it was made (ISO 8601 UTC). */
  madeAt: string
}
