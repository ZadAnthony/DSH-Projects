/** Context bridging active Main ChatView with seamless prior-carrier history segments. */
import { createContext, type ReactNode } from 'react'

export interface ProjectContinuityPrefixRenderProps {
  readonly loadOlderLabel: string
  readonly preparePrepend: () => void
  readonly reconcilePrefix: () => void
}

export interface ProjectContinuityPrefix {
  readonly render: (props: ProjectContinuityPrefixRenderProps) => ReactNode
}

export const ProjectContinuityPrefixContext = createContext<ProjectContinuityPrefix | undefined>(undefined)
