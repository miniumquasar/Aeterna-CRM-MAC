/**
 * What a Mac adds to a client's files (as the Documents tab has it, P9.73i):
 * the Mac's own icon for each kind of file (`documents.fileIcons`, by its
 * extension alone, kept for the run) and a drag out to Finder or Mail
 * (`files.startDrag`, which hands over a copy). Null on any other system,
 * where neither is asked for. Owned by the files domain.
 */
import { keepPreviousData } from '@tanstack/react-query'
import type { FileIcons } from '@shared/contracts/comms'
import type { ClientFile } from '@shared/contracts/files'
import { useApiMutation, useApiQuery } from '@renderer/lib/api'
import { isMac } from '@renderer/lib/platform'
import { toast } from '@renderer/stores/toast'
import type { MacRows } from './filesKit'

/** At most this many kinds of file are asked for at once (the channel's own limit). */
const MOST_KINDS = 50
const NO_ICONS: FileIcons = {}

export function useMacRows(files: readonly ClientFile[] | undefined): MacRows<Pick<ClientFile, 'id' | 'fileName'>> | null {
  const mac = isMac()
  const kinds = [...new Set((files ?? []).map((file) => file.extension).filter((ext) => /^[a-z0-9]{1,10}$/.test(ext)))].sort().slice(0, MOST_KINDS)
  const icons = useApiQuery('documents.fileIcons', { exts: kinds }, { enabled: mac && kinds.length > 0, staleTime: Infinity, placeholderData: keepPreviousData })
  const drag = useApiMutation('files.startDrag')
  if (!mac) return null
  return {
    icons: icons.data ?? NO_ICONS,
    startDrag: ({ id, fileName }) => drag.mutate({ id }, { onError: (err) => toast.error(`${fileName} couldn’t be dragged out`, { description: err.message }) })
  }
}
