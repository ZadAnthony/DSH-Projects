/** Browser-safe shared source Schemas; runtime codecs validate full locator structure. */
import type { ParameterPropertySpec } from '@deepseek-ai/dsh-tools';

export function communicationRecordSchema(): ParameterPropertySpec {
  return {
    type: 'object',
    additionalProperties: true,
    description: 'Returned communication record locator (unchanged).',
    properties: {
      kind: { type: 'string', required: true, enum: ['sender-prepared', 'recipient-message'] },
    },
  };
}
export function communicationSavedPartSourceParameter(): ParameterPropertySpec {
  return {
    type: 'object',
    additionalProperties: true,
    description: 'Returned communication-part source object (unchanged).',
    properties: {
      kind: { type: 'string', const: 'communication-part', required: true },
    },
  };
}
export function communicationSourceParameter(allowTool = true, allowHandles = false): ParameterPropertySpec {
  const kinds = allowTool
    ? ['native-event', 'message', 'tool', 'communication-part']
    : ['native-event', 'message', 'communication-part'];
  if (!allowHandles) {
    return {
      type: 'object',
      additionalProperties: true,
      description: 'Returned source object (unchanged).',
      properties: {
        kind: { type: 'string', required: true, enum: kinds },
      },
    };
  }
  return {
    description: 'Session short handle ("H1" or {source_handle}) or full returned source object.',
    oneOf: [
      { type: 'string' },
      {
        type: 'object',
        additionalProperties: true,
        properties: {
          kind: { type: 'string', enum: kinds },
          source_handle: { type: 'string' },
        },
      },
    ],
  };
}
