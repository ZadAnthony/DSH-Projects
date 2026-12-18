import type { ReactNode } from 'react'
import type { LibraryOpenResult } from '../../library/library-contract.ts'
import type { TextReadingView } from '../workflow-reading.ts'
import { TextReadingContent } from '../TextReading.tsx'
import { formatUiDate } from '../ui/date-format.ts'
import {
  ErrorState,
  FileTypeIcon,
  IconChevronRightOutlineRegular,
  ListRow,
  projectCopy,
  StateDot,
  type ProjectsTranslate,
} from '../ui/index.ts'
import { failureLabel, previewText, targetLocation } from './library-helpers.ts'

export function ReadTimestamp({ value, copy }: { readonly value: string; readonly copy: ProjectsTranslate }): ReactNode {
  return (
    <time dateTime={value} title={value}>
      {formatUiDate(value, copy, { time: true })}
    </time>
  )
}

/** 兼容仅需正文的既有消费者；完整工作面使用 LibraryReader。 */
export function LibraryPreview({ value, translate }: { readonly value: LibraryOpenResult; readonly translate?: ProjectsTranslate }): ReactNode {
  const copy = projectCopy(translate)
  return (
    <section className="projects-library-reading">
      <LibraryPreviewContent value={value} copy={copy} view="raw" />
      <code>{value.status === 'file' ? value.absolutePath : targetLocation(value.target)}</code>
      {(value.status === 'file' || value.status === 'directory') && (
        <p className="projects-library-note">
          <ReadTimestamp value={value.readAt} copy={copy} />
          {value.status === 'file' ? ` · ${copy('p3.library.bytes', { bytes: value.byteLength })}` : ''}
        </p>
      )}
    </section>
  )
}

export function LibraryPreviewContent({
  value,
  copy,
  onRead,
  view,
}: {
  readonly value: LibraryOpenResult
  readonly copy: ProjectsTranslate
  readonly view: TextReadingView
  readonly onRead?: (name: string, opener: HTMLElement) => void
}): ReactNode {
  if (value.status === 'unavailable') {
    return (
      <ErrorState
        title={copy('p3.library.readFailed')}
        description={failureLabel(value.reason, copy)}
        diagnostic={{ label: copy('p5.panel.errorDetails'), content: value.message }}
        inline
      >
        <small>{copy('p3.library.failedReadHelp')}</small>
      </ErrorState>
    )
  }

  if (value.status === 'url') {
    return (
      <div className="projects-library-readreference">
        <h3>{copy('p3.library.webReference')}</h3>
        <p>
          <a className="projects-ui__source-link" href={value.url} target="_blank" rel="noopener noreferrer">
            {copy('p3.library.openWeb')}
          </a>
        </p>
        <p className="projects-library-note">{copy('p3.library.webNotRead')}</p>
      </div>
    )
  }

  if (value.status === 'directory') {
    return (
      <>
        <ul className="projects-library-directory-preview">
          {value.entries.map(entry => {
            const icon = (
              <FileTypeIcon
                {...(entry.type === 'directory' ? { kind: 'folder' as const } : { path: entry.name })}
                size={20}
              />
            )
            const label = `${entry.name}${entry.type === 'directory' ? '/' : ''}`
            return (
              <li key={entry.name}>
                {onRead === undefined ? (
                  <>
                    {icon}
                    <span>{label}</span>
                  </>
                ) : (
                  <ListRow
                    className="projects-library-entry"
                    icon={icon}
                    trailing={<IconChevronRightOutlineRegular size={16} className="projects-library-chevron" />}
                    onClick={event => onRead(entry.name, event.currentTarget)}
                  >
                    {label}
                  </ListRow>
                )}
              </li>
            )
          })}
        </ul>
        {value.entries.length === 0 && <p className="projects-library-note">{copy('p3.library.emptyDirectoryRead')}</p>}
        {value.truncated && (
          <p className="projects-library-note" role="status">
            <StateDot state="warning" />
            {copy('p3.library.directoryTruncated')}
          </p>
        )}
      </>
    )
  }

  const body = previewText(value.base64, value.mediaType, value.absolutePath)
  return body === undefined ? (
    <div className="projects-library-download">
      <h3>{copy('p3.library.noPreview')}</h3>
      <p>{copy('p3.library.downloadHelp')}</p>
      <a className="projects-ui__source-link" href={`data:${value.mediaType};base64,${value.base64}`} download={value.name}>
        {copy('p3.library.download')}
      </a>
    </div>
  ) : (
    <TextReadingContent text={body} view={view} copy={copy} />
  )
}
