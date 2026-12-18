import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { LibraryTarget } from '../../library/library-contract.ts'
import {
  Button,
  IconInfoOutlineRegular,
  Input,
  Select,
  StateDot,
  Tooltip,
  type ProjectsTranslate,
} from '../ui/index.ts'
import { absoluteHostPath, hostPathBridge, type HostPathBridge } from './library-helpers.ts'

export interface LibraryAddReferenceSubmission {
  readonly name: string
  readonly target: LibraryTarget
  readonly description?: string
}

export interface LibraryAddReferenceFormProps {
  readonly copy: ProjectsTranslate
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly busy: boolean
  readonly pickWorkspaceDirectory?: (() => Promise<string | null>) | undefined
  /** Invokes onSaved immediately after the write succeeds (before list refresh completes). */
  readonly onSubmit: (input: LibraryAddReferenceSubmission, onSaved: () => void) => Promise<void>
}

interface PickerOperation {
  readonly version: number
  readonly hostPaths?: HostPathBridge
}

export function LibraryAddReferenceForm({
  copy,
  open,
  onOpenChange,
  busy,
  pickWorkspaceDirectory,
  onSubmit,
}: LibraryAddReferenceFormProps): ReactNode {
  const [kind, setKind] = useState<'file' | 'directory' | 'url'>('file')
  const [name, setName] = useState('')
  const [location, setLocation] = useState('')
  const [description, setDescription] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [chooseError, setChooseError] = useState(false)
  const addDraftVersion = useRef(0)
  const locationId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const picker = useRef<PickerOperation | undefined>(undefined)
  const cleanupFocusFallback = useRef<(() => void) | undefined>(undefined)
  const alive = useRef(true)
  const hostPaths = hostPathBridge()

  const clearFocusFallback = (): void => {
    cleanupFocusFallback.current?.()
    cleanupFocusFallback.current = undefined
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearFocusFallback()
    }
  }, [])

  const finishPicking = (operation: PickerOperation, path?: string | null, failed = false): void => {
    if (!alive.current || picker.current !== operation) return
    clearFocusFallback()
    picker.current = undefined
    setChoosing(false)
    // 任一字段的新输入优先；即便文字改回原值，旧选择也不能覆盖新草稿。
    if (addDraftVersion.current !== operation.version) return
    if (failed) {
      setChooseError(true)
      return
    }
    if (path === undefined || path === null) return
    if (!absoluteHostPath(path)) {
      setChooseError(true)
      return
    }
    addDraftVersion.current++
    setLocation(path)
    setName(previous => (previous.trim() === '' ? path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? '' : previous))
  }

  const choose = async (): Promise<void> => {
    if (busy || picker.current !== undefined || kind === 'url') return
    if (kind === 'directory') {
      if (pickWorkspaceDirectory === undefined) return
      const operation: PickerOperation = { version: addDraftVersion.current }
      picker.current = operation
      setChoosing(true)
      setChooseError(false)
      try {
        finishPicking(operation, await pickWorkspaceDirectory())
      } catch {
        finishPicking(operation, undefined, true)
      }
      return
    }
    const input = fileInput.current
    if (hostPaths === undefined || input === null) return
    const operation: PickerOperation = { version: addDraftVersion.current, hostPaths }
    picker.current = operation
    setChoosing(true)
    setChooseError(false)
    // 部分 WebView 在取消原生文件选择器时不派发 input 的 cancel 事件；窗口重获焦点后若未触发 change 则回收选择态。
    const win = input.ownerDocument.defaultView
    if (win !== null) {
      clearFocusFallback()
      let timer: ReturnType<typeof setTimeout> | undefined
      const onFocus = (): void => {
        if (picker.current !== operation) {
          clearFocusFallback()
          return
        }
        if (timer !== undefined) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = undefined
          if (picker.current === operation) finishPicking(operation)
        }, 300)
      }
      win.addEventListener('focus', onFocus)
      cleanupFocusFallback.current = () => {
        win.removeEventListener('focus', onFocus)
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
      }
    }
    try {
      // 浏览器仅发起真实用户选择；原件路径只信宿主桥，不读 File 内容或 input.value。
      input.value = ''
      input.click()
    } catch {
      finishPicking(operation, undefined, true)
    }
  }

  useEffect(() => {
    const input = fileInput.current
    if (input === null) return
    // input 的原生 cancel 不冒泡；React 的 dialog onCancel 不能替代它。
    const cancel = (): void => {
      const operation = picker.current
      if (operation?.hostPaths !== undefined) finishPicking(operation)
    }
    input.addEventListener('cancel', cancel)
    return () => input.removeEventListener('cancel', cancel)
  }, [kind, hostPaths])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy || picker.current !== undefined || !event.currentTarget.checkValidity()) return
    const submittedVersion = addDraftVersion.current
    await onSubmit(
      {
        name,
        target: kind === 'url' ? { kind, url: location } : { kind, path: location },
        ...(description === '' ? {} : { description }),
      },
      () => {
        // 等待期间编辑任一字段，保留整份新草稿，包括引用说明。
        if (alive.current && addDraftVersion.current === submittedVersion) {
          setName('')
          setLocation('')
          setDescription('')
        }
      },
    )
  }

  return (
    <details
      className="projects-library-refadd"
      open={open}
      onToggle={event => onOpenChange(event.currentTarget.open)}
    >
      <summary>{copy('p3.library.addExternal')}</summary>
      <form onSubmit={event => { void handleSubmit(event) }} className="projects-library-add">
        <label className="projects-ui__field">
          {copy('p3.library.name')}
          <Input
            required
            value={name}
            onChange={event => {
              addDraftVersion.current++
              setChooseError(false)
              setName(event.target.value)
            }}
            placeholder={copy('p3.library.namePlaceholder')}
          />
        </label>

        <label className="projects-ui__field">
          {copy('p3.library.kind')}
          <Select
            aria-label={copy('p3.library.referenceKind')}
            value={kind}
            onValueChange={value => {
              addDraftVersion.current++
              clearFocusFallback()
              picker.current = undefined
              setChoosing(false)
              setChooseError(false)
              setKind(value as typeof kind)
            }}
          >
            <option value="file">{copy('p3.library.kind.file')}</option>
            <option value="directory">{copy('p3.library.kind.directory')}</option>
            <option value="url">{copy('p3.library.kind.url')}</option>
          </Select>
        </label>

        <div className="projects-ui__field projects-library-location">
          <label htmlFor={locationId}>{copy('p3.library.location')}</label>
          <div className="projects-library-location-control">
            <Input
              id={locationId}
              className="projects-library-location-input"
              required
              type={kind === 'url' ? 'url' : 'text'}
              value={location}
              aria-describedby={chooseError ? `${locationId}-error` : undefined}
              onChange={event => {
                addDraftVersion.current++
                setChooseError(false)
                setLocation(event.target.value)
              }}
              placeholder={copy(kind === 'url' ? 'p3.library.urlPlaceholder' : 'p3.library.pathPlaceholder')}
            />
            {((kind === 'directory' && pickWorkspaceDirectory !== undefined) ||
              (kind === 'file' && hostPaths !== undefined)) && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                aria-disabled={busy || choosing}
                aria-busy={choosing}
                onClick={() => { void choose() }}
              >
                {copy(kind === 'directory' ? 'p3.library.chooseDirectory' : 'p3.library.chooseFile')}
              </Button>
            )}
          </div>
          {kind === 'file' && hostPaths !== undefined && (
            <input
              ref={fileInput}
              type="file"
              hidden
              onChange={event => {
                const operation = picker.current
                const file = event.currentTarget.files?.[0]
                if (operation?.hostPaths === undefined) return
                if (file === undefined) {
                  finishPicking(operation)
                  return
                }
                try {
                  finishPicking(operation, operation.hostPaths.pathFor(file))
                } catch {
                  finishPicking(operation, undefined, true)
                }
              }}
            />
          )}
          {chooseError && (
            <small id={`${locationId}-error`} role="alert">
              {copy('p3.library.chooseFailed')}
            </small>
          )}
        </div>

        <label className="projects-ui__field projects-library-location">
          {copy('p3.library.description')}
          <Input
            value={description}
            onChange={event => {
              addDraftVersion.current++
              setChooseError(false)
              setDescription(event.target.value)
            }}
            placeholder={copy('p3.library.descriptionPlaceholder')}
          />
        </label>

        <div className="projects-library-add-actions">
          <Tooltip label={copy('p3.library.referenceHelp')}>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              aria-label={copy('p3.library.referenceHelpLabel')}
              icon={<IconInfoOutlineRegular size={16} />}
            />
          </Tooltip>
          <Button
            variant="primary"
            size="sm"
            type="submit"
            disabled={busy}
            aria-disabled={choosing}
            icon={busy ? <StateDot state="ongoing" /> : undefined}
          >
            {copy(busy ? 'p3.library.processing' : 'p3.library.add')}
          </Button>
        </div>
      </form>
    </details>
  )
}
