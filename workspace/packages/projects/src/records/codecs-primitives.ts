import type { CommunicationOperationCollection } from "../communication/records.ts";
import type {
  Project,
  ProjectSession,
  RevisionOptions,
  WorkspaceReference,
} from "./records-types.ts";

export const RECORD_VERSION = 15;
export const DELETED_SOURCE_TITLE = "来源已删除";
export const RECORD_FILE_NAME = "record.json";

export type RecordVersion = 15;
export type JsonObject = Record<string, unknown>;

export interface PersistedProjectRecord {
  readonly version: RecordVersion;
  readonly terminal?: true;
  readonly project: Project;
  readonly sessions: ProjectSession[];
  readonly communicationOperations?: CommunicationOperationCollection;
}

/** Same-read decoding is consumed before mutation; it is never spread into a persisted record. */
export interface ProjectRecordRead {
  readonly record: PersistedProjectRecord;
  readonly communications?: CommunicationOperationCollection;
}

export function recordVersion(value: unknown, projectId: string): RecordVersion {
  if (value === RECORD_VERSION) return value;
  throw new Error("Unsupported project record version for " + projectId);
}

export function assertAvailableSession(session: ProjectSession): void {
  if (session.sourceLifecycle.kind !== "available") {
    throw new Error("Project session source is unavailable: " + session.projectId + "/" + session.id);
  }
}

export function assertProjectAvailable(project: Project): void {
  if (project.sourceLifecycle !== undefined) throw new Error("Project source is unavailable: " + project.id);
}

export function copyWorkspace(workspace: WorkspaceReference): WorkspaceReference {
  return { path: requiredText(workspace.path, "workspace path") };
}

export function hasRevisionConflict(currentRevision: number, options: RevisionOptions): boolean {
  return options.expectedRevision !== undefined && options.expectedRevision !== currentRevision;
}

export function byCreatedAt<T extends { createdAt: string }>(left: T, right: T): number {
  return left.createdAt.localeCompare(right.createdAt);
}

export function optionalArrayValue(value: unknown, label: string): unknown[] {
  return value === undefined ? [] : arrayValue(value, label);
}

export function arrayValue(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(label + " must be an array");
  return value;
}

export function objectValue(value: unknown, label: string): JsonObject {
  const object = objectOrUndefined(value);
  if (object === undefined) throw new Error(label + " must be an object");
  return object;
}

export function objectOrUndefined(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonObject
    : undefined;
}

export function stringValue(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(label + " must be a string");
  return value;
}

export function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(label + " must be a boolean");
  return value;
}

export function requiredText(value: string, label: string): string {
  if (value.trim().length === 0) throw new Error(label + " must not be empty");
  return value;
}

export function revisionValue(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(label + " must be a positive integer");
  }
  return value;
}

export function safeIdentifier(value: string, label: string): string {
  if (
    value.length === 0
    || value === "."
    || value === ".."
    || value.includes("/")
    || value.includes("\\")
    || value.includes("\0")
  ) {
    throw new Error(label + " must be a single path segment");
  }
  return value;
}

export function assertKnownFields(source: JsonObject, fields: readonly string[], label: string): void {
  if (Object.keys(source).some((key) => !fields.includes(key))) throw new Error("Unknown " + label + " field");
}

export function ownedObject(value: unknown, allowed: readonly string[], label: string): JsonObject {
  const source = objectValue(value, label);
  if (Object.keys(source).some((key) => !allowed.includes(key))) throw new Error("Unknown " + label + " field");
  return source;
}

export function parseWorkspace(value: unknown): WorkspaceReference {
  const source = objectValue(value, "workspace reference");
  return { path: requiredText(stringValue(source.path, "workspace path"), "workspace path") };
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}
