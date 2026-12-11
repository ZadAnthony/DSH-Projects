/** Browser-safe shared source Schemas; runtime codecs validate full locator structure. */
import type { ParameterPropertySpec } from '@deepseek-ai/dsh-tools';

export function communicationRecordSchema(): ParameterPropertySpec {
  return {
    type: 'object',
    additionalProperties: true,
    description: 'Copy the complete communication record locator returned by project_history or this turn input unchanged; do not fabricate or edit fields.',
    properties: {
      kind: { type: 'string', required: true, enum: ['sender-prepared', 'recipient-message'] },
    },
  };
}
export function communicationSavedPartSourceParameter(): ParameterPropertySpec {
  return {
    type: 'object',
    additionalProperties: true,
    description: 'Copy the complete communication-part source object returned by project_history or this turn input unchanged; do not fabricate or edit fields.',
    properties: {
      kind: { type: 'string', const: 'communication-part', required: true },
    },
  };
}
export function communicationSourceParameter(allowTool = true): ParameterPropertySpec {
  const kinds = allowTool
    ? ['native-event', 'message', 'tool', 'communication-part']
    : ['native-event', 'message', 'communication-part'];
  return {
    type: 'object',
    additionalProperties: true,
    description: 'Copy the complete source object returned by project_history, project_read, or this turn input unchanged; do not fabricate or edit fields.',
    properties: {
      kind: { type: 'string', required: true, enum: kinds },
    },
  };
}
