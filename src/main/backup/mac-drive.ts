/**
 * A backup folder on a card, drive or network share a Mac mounted (P9.75f,
 * P9.75o): how it is told from the Mac's own disk, the words for one that
 * failed, and the reminder to eject it. Nothing here applies on any other
 * system.
 */
import { statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** Where a Mac mounts cards, external drives, disk images and network shares, and keeps an alias of its own disk (P9.75f, P9.75o). */
export const MAC_DRIVES = '/Volumes'

/** What a finished backup on a Mac's card, drive or network folder adds (P9.75f, P9.75o). */
export const EJECT_REMINDER = 'Before you unplug a card or drive, eject it in Finder.'

/** The device a folder is on, or null when it can't be read (P9.75o). */
export type DeviceOf = (path: string) => number | null

/** The folder's device number, through any alias; null when it can't be read. */
function deviceOf(path: string): number | null {
  try {
    return statSync(path).dev
  } catch {
    return null
  }
}

/** True when `path` is `folder` or inside it. */
export function isWithin(path: string, folder: string): boolean {
  const rel = relative(folder, resolve(path))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * Whether a backup folder is on a card, drive or network share a Mac mounted:
 * on darwin, a folder under /Volumes/ (P9.75f, M-105) that isn't on the Mac's
 * own disk (P9.75o); never on any other system. /Volumes/ also holds an alias
 * of the Mac's own disk, so the folder's mount point (its first folder there),
 * or the nearest folder of it that exists, on the same device as `/` is left
 * out. One whose device can't be read (a drive already pulled out) still
 * counts. `drives` is where the Mac mounts them and `device` reads a folder's
 * device (tests give their own).
 */
export function onMacDrive(store: string, platform: NodeJS.Platform, drives = MAC_DRIVES, device: DeviceOf = deviceOf): boolean {
  if (platform !== 'darwin' || resolve(store) === resolve(drives) || !isWithin(store, drives)) return false
  const own = device('/')
  if (own === null) return true
  const mount = join(resolve(drives), relative(resolve(drives), resolve(store)).split(sep)[0])
  for (let at = resolve(store); ; at = dirname(at)) {
    const here = device(at)
    if (here !== null) return here !== own
    if (at === mount) return true
  }
}

/** The Mac's words for a card, drive or network folder that failed (P9.75f, P9.75o), by the error's code; null keeps today's words. */
export function driveProblem(code: string | undefined): string | null {
  if (code === 'ENOSPC') return 'The drive is full, so no backup was made. Free some space on it, or choose another folder.'
  if (code === 'ENOENT' || code === 'EIO') return 'The drive or network folder was removed or stopped answering, so no backup was made. Reconnect it and try again, or choose another folder.'
  if (code === 'EROFS') return 'The drive is read-only, so no backup was made. Choose a folder on a drive the Mac can write to.'
  return null
}
