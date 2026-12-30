/**
 * The read-only copies a stored document is opened as: their private
 * temporary folders, how long they are kept, and the mark that says they came
 * from the internet. What goes into a copy is documents.ts's (readableCopy).
 * Owned by the comms domain.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withRetry } from '../../system/atomic-write'

/** How long a decrypted copy is kept for the app it was opened in. */
export const OPENED_COPY_LIFETIME_MS = 30 * 60_000
/** What the name of each copy's folder starts with, in the system's temporary folder. */
const OPENED_PREFIX = 'aeterna-opened-'
/** The copies' folders made this run, with when. */
const openedCopies = new Map<string, number>()
let removeOnExit = false

/** Removes one copy's folder; false while its app still has it open. */
export function removeCopyFolder(dir: string): boolean {
  try {
    for (const name of readdirSync(dir)) {
      try {
        chmodSync(join(dir, name), 0o600)
      } catch {
        /* removed below or not at all */
      }
    }
    rmSync(dir, { recursive: true, force: true })
    return !existsSync(dir)
  } catch {
    // Still open in its app (Windows keeps it locked): tried again later.
    return false
  }
}

/** Removes the decrypted copies (all of them, or those older than the lifetime); returns how many folders went. */
export function removeOpenedCopies(olderThanMs = 0, nowMs = Date.now()): number {
  let removed = 0
  for (const [dir, madeAt] of openedCopies) {
    if (nowMs - madeAt < olderThanMs) continue
    if (removeCopyFolder(dir)) {
      openedCopies.delete(dir)
      removed += 1
    }
  }
  // Copies an earlier run left behind (it stopped before tidying them).
  try {
    const root = tmpdir()
    for (const name of readdirSync(root)) {
      if (!name.startsWith(OPENED_PREFIX)) continue
      const dir = join(root, name)
      if (openedCopies.has(dir)) continue
      try {
        if (nowMs - statSync(dir).mtimeMs < Math.max(olderThanMs, OPENED_COPY_LIFETIME_MS)) continue
      } catch {
        continue
      }
      if (removeCopyFolder(dir)) removed += 1
    }
  } catch {
    /* the temporary folder can't be listed */
  }
  return removed
}

/** What Windows keeps in a file's Zone.Identifier stream for a file from the internet (zone 3). */
const INTERNET_ZONE = '[ZoneTransfer]\r\nZoneId=3\r\n'

/** Runs a program with its arguments, throwing when it fails (`/usr/bin/xattr` on a Mac). */
export type MarkRunner = (file: string, args: string[]) => void

const runProgram: MarkRunner = (file, args) => {
  execFileSync(file, args, { stdio: 'ignore', timeout: 15_000 })
}

/**
 * Marks a file as from the internet, as a browser marks a download: on
 * Windows its `Zone.Identifier` stream says zone 3, so Office opens it in
 * Protected View with its macros blocked, SmartScreen checks it if it is run,
 * and files taken out of it (a zip's) are marked too. On a Mac it gets the
 * `com.apple.quarantine` flag through `/usr/bin/xattr` (P9.63b, OD-132), so
 * Gatekeeper checks an app, a script or a disk image in it before it runs.
 * The store doesn't record where a document came from, so every opened copy
 * is marked. Nothing on any other platform. Throws if the mark can't be
 * written.
 */
export function markFromInternet(path: string, platform: NodeJS.Platform = process.platform, run: MarkRunner = runProgram): void {
  if (platform === 'darwin') {
    run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};AETERNA CRM;`, path])
    return
  }
  if (platform !== 'win32') return
  withRetry(() => writeFileSync(`${path}:Zone.Identifier`, INTERNET_ZONE))
}

/** Why an opened copy wasn't opened when its mark couldn't be written: Windows' words, and a Mac's (P9.63b). */
const MARK_FAILED_WINDOWS = (name: string): string =>
  `“${name}” wasn’t opened: Windows couldn’t mark its copy as from the internet, which is what makes Office open it in Protected View. Try again in a moment.`
const MARK_FAILED_MAC = (name: string): string =>
  `“${name}” wasn’t opened: macOS couldn’t mark its copy as downloaded from the internet (its quarantine flag), which is what makes macOS check an app or script in it before it runs. Try again in a moment.`

/** The message for a copy whose mark couldn't be written: the Mac's words on a Mac, Windows' everywhere else (as before P9.63b). */
export function markFailedMessage(fileName: string, platform: NodeJS.Platform): string {
  return platform === 'darwin' ? MARK_FAILED_MAC(fileName) : MARK_FAILED_WINDOWS(fileName)
}

/** A new folder for a copy, private to this account. */
export const newCopyFolder = (): string => mkdtempSync(join(tmpdir(), OPENED_PREFIX))

/** True for a file in one of the copies' folders made this run: a copy the app made itself, never a file to add. */
export const isOwnCopy = (path: string): boolean => openedCopies.has(dirname(path))

/** Keeps count of a copy that was opened, so its folder goes after its time, and at the latest when the app ends. */
export function rememberCopy(dir: string): void {
  openedCopies.set(dir, Date.now())
  setTimeout(() => {
    if (openedCopies.has(dir) && removeCopyFolder(dir)) openedCopies.delete(dir)
  }, OPENED_COPY_LIFETIME_MS).unref()
  if (!removeOnExit) {
    removeOnExit = true
    process.once('exit', () => removeOpenedCopies())
  }
}
