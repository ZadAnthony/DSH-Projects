import type {
  LibraryEntry,
  LibraryFileLocation,
  LibraryOpenResult,
  LibraryTarget,
} from '../../library/library-contract.ts'
import { isMarkdownFile } from '../TextReading.tsx'
import type { ProjectsTranslate } from '../ui/index.ts'

export interface LibrarySelection {
  readonly location: LibraryFileLocation
  readonly name: string
  readonly entry?: LibraryEntry
}

/** rc.5 原生 preload 的既有原件路径合同；Web 不模拟宿主路径。 */
export interface HostPathBridge {
  pathFor(file: File): string
}

export function hostPathBridge(): HostPathBridge | undefined {
  const bridge = (globalThis as { __DSH_HOST_PATHS__?: HostPathBridge }).__DSH_HOST_PATHS__
  return typeof bridge?.pathFor === 'function' ? bridge : undefined
}

export function absoluteHostPath(path: string): boolean {
  return typeof path === 'string' && (path.startsWith('/') || /^[a-z]:[\\/]/i.test(path) || /^\\\\[^\\]+\\[^\\]+/.test(path))
}

export function previewText(base64: string, mediaType: string, path: string): string | undefined {
  if (!mediaType.startsWith('text/') && mediaType !== 'application/json' && mediaType !== 'image/svg+xml' && !isMarkdownFile(path, mediaType)) {
    return undefined
  }
  try {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
    if (bytes.includes(0)) return undefined
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

export function sameLocation(left: LibraryFileLocation, right: LibraryFileLocation): boolean {
  return left.kind === 'project-file'
    ? right.kind === 'project-file' && left.relativePath === right.relativePath
    : right.kind === 'reference' && left.entryId === right.entryId && (left.relativePath ?? '') === (right.relativePath ?? '')
}

export function selectionKey(selection: LibrarySelection): string {
  const location = selection.location
  return JSON.stringify(
    location.kind === 'project-file'
      ? [location.kind, location.relativePath]
      : [location.kind, location.entryId, location.relativePath ?? ''],
  )
}

export function childSelection(selection: LibrarySelection, name: string): LibrarySelection {
  const location = selection.location
  const relativePath = [location.relativePath ?? '', name].filter(Boolean).join('/')
  return {
    ...selection,
    name,
    location:
      location.kind === 'project-file'
        ? { kind: 'project-file', relativePath }
        : { kind: 'reference', entryId: location.entryId, relativePath },
  }
}

export function parentSelection(selection: LibrarySelection, copy: ProjectsTranslate): LibrarySelection | undefined {
  const location = selection.location
  if (!location.relativePath) return undefined
  const relativePath = location.relativePath.split('/').slice(0, -1).join('/')
  return {
    ...selection,
    name:
      relativePath.split('/').filter(Boolean).at(-1) ??
      selection.entry?.name ??
      copy(location.kind === 'project-file' ? 'p3.library.projectDirectory' : 'p3.library.explicitReference'),
    location:
      location.kind === 'project-file'
        ? { kind: 'project-file', relativePath }
        : { kind: 'reference', entryId: location.entryId, ...(relativePath === '' ? {} : { relativePath }) },
  }
}

export function ownershipLabel(entry: LibraryEntry, copy: ProjectsTranslate): string {
  return copy(`p3.library.ownership.${entry.ownership}`)
}

export function targetLocation(target: LibraryTarget): string {
  return target.kind === 'url' ? target.url : target.path
}

export function libraryErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function failureLabel(
  reason: Extract<LibraryOpenResult, { status: 'unavailable' }>['reason'],
  copy: ProjectsTranslate,
): string {
  return copy(`p3.library.failure.${reason}`)
}
