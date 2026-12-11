import { isAbsolute, resolve } from "node:path";
import type {
  ExecutionSourceDeletionInput, MainPreparationSourceDeletionInput, ProjectSession,
  ProjectSessionSourceLifecycle, ProjectSourceLifecycle, RecordExecutionSourceDeletionInput,
  RecordMainPreparationSourceDeletionInput, SessionCleanupFailure, SessionCleanupProgress,
  SessionFileDeletion, SessionFileDeletionResult, SessionImageDeletion, SessionImageDeletionRef,
  SessionImageDeletionResult, SessionOwnedCleanupProgress, SessionOwnedDeletedSources,
  SessionOwnedDeletion, SessionOwnedDeletionMember, SessionOwnedLifecycle, SessionOwnedSessionHeader,
} from "./records-types.ts";
import {
  arrayValue, assertKnownFields, booleanValue, objectValue,
  ownedObject, requiredText, safeIdentifier, stringValue,
} from "./codecs-primitives.ts";

export function copySourceLifecycle(lifecycle: ProjectSessionSourceLifecycle): ProjectSessionSourceLifecycle {
  switch (lifecycle.kind) {
    case "available": return { kind: "available" };
    case "deleted": return { ...lifecycle,
      ...(lifecycle.ownedDeletion === undefined ? {} : { ownedDeletion: ownedDeletedSources(lifecycle.ownedDeletion) }) };
    case "deleting": return { ...lifecycle, progress: { ...lifecycle.progress },
      ...(lifecycle.fileDeletion === undefined ? {} : { fileDeletion: copyFileDeletion(lifecycle.fileDeletion) }),
      ...(lifecycle.imageDeletion === undefined ? {} : { imageDeletion: copyImageDeletion(lifecycle.imageDeletion) }),
      ...(lifecycle.ownedDeletion === undefined ? {} : { ownedDeletion: copyOwnedDeletion(lifecycle.ownedDeletion) }) };
    case "partial": return { ...lifecycle, progress: { ...lifecycle.progress }, failure: { ...lifecycle.failure },
      ...(lifecycle.fileDeletion === undefined ? {} : { fileDeletion: copyFileDeletion(lifecycle.fileDeletion) }),
      ...(lifecycle.imageDeletion === undefined ? {} : { imageDeletion: copyImageDeletion(lifecycle.imageDeletion) }),
      ...(lifecycle.ownedDeletion === undefined ? {} : { ownedDeletion: copyOwnedDeletion(lifecycle.ownedDeletion) }) };
  }
}

export function requireDeletionInProgress(session: ProjectSession): Extract<
  ProjectSessionSourceLifecycle,
  { kind: "deleting" | "partial" }
> {
  const lifecycle = session.sourceLifecycle;
  if (lifecycle.kind !== "deleting" && lifecycle.kind !== "partial") {
    throw new Error("Project session source deletion is not in progress: " + session.id);
  }
  return lifecycle;
}

export function parseSourceLifecycle(value: unknown): ProjectSessionSourceLifecycle {
  if (value === undefined) return { kind: "available" };
  const source = objectValue(value, "source lifecycle");
  if (source.fileDeletion !== undefined && source.kind !== "deleting" && source.kind !== "partial") {
    throw new Error("File deletion requires an in-progress source lifecycle");
  }
  if (source.imageDeletion !== undefined && source.kind !== "deleting" && source.kind !== "partial") {
    throw new Error("Image deletion requires an in-progress source lifecycle");
  }
  if (source.ownedDeletion !== undefined && source.kind === "available") {
    throw new Error("Owned deletion requires an unavailable source lifecycle");
  }
  if (source.kind === "available") return { kind: "available" };
  const requestedAt = requiredText(stringValue(source.requestedAt, "deletion requestedAt"), "deletion requestedAt");
  if (source.kind === "deleted") {
    return { kind: "deleted", requestedAt,
      deletedAt: requiredText(stringValue(source.deletedAt, "deletion deletedAt"), "deletion deletedAt"),
      ...(source.ownedDeletion === undefined ? {} : { ownedDeletion: parseOwnedDeletedSources(source.ownedDeletion) }) };
  }
  if (source.scheduleDeletion !== undefined && source.scheduleDeletion !== true) {
    throw new Error("Invalid schedule deletion contract");
  }
  const common = { requestedAt,
    ...(source.scheduleDeletion === true ? { scheduleDeletion: true as const } : {}),
    updatedAt: requiredText(stringValue(source.updatedAt, "deletion updatedAt"), "deletion updatedAt"),
    progress: parseCleanupProgress(source.progress),
    ...(source.fileDeletion === undefined ? {} : { fileDeletion: parseFileDeletion(source.fileDeletion) }),
    ...(source.imageDeletion === undefined ? {} : { imageDeletion: parseImageDeletion(source.imageDeletion) }),
    ...(source.ownedDeletion === undefined ? {} : { ownedDeletion: parseOwnedDeletion(source.ownedDeletion) }) };
  assertFileDeletionBeforeLog(common.fileDeletion, common.progress);
  assertImageDeletionBeforeLog(common.imageDeletion, common.progress);
  assertOwnedDeletionBeforeLogs(common.fileDeletion, common.imageDeletion, common.ownedDeletion);
  if (source.kind === "deleting") return { kind: "deleting", ...common };
  if (source.kind === "partial") {
    const failure = parseCleanupFailure(source.failure);
    if (failure.stage === "file-attachments" && common.fileDeletion === undefined) {
      throw new Error("File attachment failure requires the file deletion contract");
    }
    if (failure.stage === "image-attachments" && common.imageDeletion === undefined) {
      throw new Error("Image attachment failure requires the image deletion contract");
    }
    return { kind: "partial", ...common, failure };
  }
  throw new Error("Unsupported project source lifecycle: " + String(source.kind));
}

export function parseProjectSourceLifecycle(value: unknown): ProjectSourceLifecycle {
  const source = objectValue(value, "project source lifecycle");
  const requestedAt = requiredText(stringValue(source.requestedAt, "project deletion time"), "project deletion time");
  if (source.kind === "deleted") {
    return { kind: "deleted", requestedAt, deletedAt: requiredText(stringValue(source.deletedAt, "project deletedAt"), "project deletedAt") };
  }
  if (source.kind !== "deleting" && source.kind !== "partial") throw new Error("Invalid project deletion state");
  const progress = objectValue(source.progress, "project cleanup progress");
  if (progress.projectFiles !== undefined && progress.projectFiles !== "removed" && progress.projectFiles !== "already-absent") {
    throw new Error("Invalid project files result");
  }
  return {
    kind: source.kind,
    requestedAt,
    updatedAt: requiredText(stringValue(source.updatedAt, "project deletion updatedAt"), "project deletion updatedAt"),
    progress: { ...(progress.projectFiles === undefined ? {} : { projectFiles: progress.projectFiles }) },
    ...(source.failure === undefined ? {} : { failure: parseCleanupFailure(source.failure) }),
  };
}

export function copyOwnedDeletion(value: SessionOwnedDeletion): SessionOwnedDeletion {
  return { contract: "owned-v1", members: value.members.map((member) => ({ ...member,
    header: { ...member.header }, progress: { ...member.progress },
    ...(member.failure === undefined ? {} : { failure: { ...member.failure } }) })) };
}

export function copyOwnedLifecycle(value: SessionOwnedLifecycle): SessionOwnedLifecycle {
  return { contract: "archive-v1", rootHeader: { ...value.rootHeader },
    members: value.members.map((member) => ({ ...member, header: { ...member.header } })) };
}

/** 与原 Session owner 一致：未存 depth 与 cold 读取补出的 0 是同一创建身份。 */
export function sameOwnedLifecycleHeader(left: SessionOwnedSessionHeader, right: SessionOwnedSessionHeader): boolean {
  return left.version === right.version && left.id === right.id && left.createdAt === right.createdAt
    && left.cwd === right.cwd && left.parentSession === right.parentSession
    && left.isSeeded === right.isSeeded && left.origin === right.origin
    && (left.delegationDepth ?? 0) === (right.delegationDepth ?? 0) && left.agentPreset === right.agentPreset;
}

export function parseOwnedLifecycle(value: unknown): SessionOwnedLifecycle {
  const source = ownedObject(value, ["contract", "rootHeader", "members"], "owned lifecycle");
  if (source.contract !== "archive-v1") throw new Error("Unsupported owned lifecycle contract");
  const rootHeader = parseCreationHeader(source.rootHeader, false);
  const members = arrayValue(source.members, "owned lifecycle members").map((value): SessionOwnedLifecycle["members"][number] => {
    const member = ownedObject(value, ["header", "parentSessionId", "mode", "provider"], "owned lifecycle member");
    const header = parseOwnedHeader(member.header);
    const parentSessionId = requiredText(stringValue(member.parentSessionId, "owned parentSessionId"), "owned parentSessionId");
    if (header.parentSession !== parentSessionId) throw new Error("Owned lifecycle member header and edge conflict");
    if (member.mode !== "one-shot" && member.mode !== "continuable") throw new Error("Unsupported owned member mode");
    const provider = member.provider === undefined ? undefined
      : requiredText(stringValue(member.provider, "owned provider"), "owned provider");
    if (member.mode === "continuable" && provider === undefined) throw new Error("Continuable owned member requires its provider");
    return { header, parentSessionId, mode: member.mode, ...(provider === undefined ? {} : { provider }) };
  });
  if (new Set(members.map((member) => member.header.id)).size !== members.length) throw new Error("Duplicate owned lifecycle member identity");
  return { contract: "archive-v1", rootHeader, members };
}

export function validateOwnedLifecycle(session: ProjectSession): void {
  const lifecycle = session.ownedLifecycle;
  if (lifecycle === undefined) return;
  if (session.sourceLifecycle.kind === "deleted") throw new Error("Deleted source cannot retain owned lifecycle details");
  if (lifecycle.rootHeader.id !== session.hostSessionId) throw new Error("Owned lifecycle root creation identity conflicts with binding");
  const members = new Map(lifecycle.members.map((member) => [String(member.header.id), member]));
  for (const member of lifecycle.members) {
    if (member.header.id === session.hostSessionId) throw new Error("Owned lifecycle cannot repeat its root");
    let parent = member.parentSessionId;
    const seen = new Set<string>([member.header.id]);
    while (parent !== session.hostSessionId) {
      if (seen.has(parent)) throw new Error("Owned lifecycle member edges contain a cycle");
      seen.add(parent);
      const ancestor = members.get(parent);
      if (ancestor === undefined) throw new Error("Owned lifecycle member edge is outside the frozen root set");
      parent = ancestor.parentSessionId;
    }
  }
  if (session.sourceLifecycle.kind === "deleting" || session.sourceLifecycle.kind === "partial") {
    for (const member of session.sourceLifecycle.ownedDeletion?.members ?? []) {
      const retained = members.get(String(member.header.id));
      if (retained !== undefined && (!sameOwnedLifecycleHeader(retained.header, member.header)
        || retained.parentSessionId !== member.parentSessionId
        || retained.mode !== member.mode
        || retained.provider !== member.provider)) {
        throw new Error("Owned lifecycle and deletion creation identity conflict");
      }
    }
  }
}

export function mergeOwnedLifecycle(session: ProjectSession, supplied: SessionOwnedLifecycle): SessionOwnedLifecycle {
  const added = parseOwnedLifecycle(supplied);
  validateOwnedLifecycle({ ...session, ownedLifecycle: added });
  const current = session.ownedLifecycle;
  if (current === undefined) return added;
  if (!sameOwnedLifecycleHeader(current.rootHeader, added.rootHeader)) {
    throw new Error("Owned lifecycle root creation identity cannot change");
  }
  const members = new Map(current.members.map((member) => [member.header.id, member]));
  for (const member of added.members) {
    const prior = members.get(member.header.id);
    if (prior !== undefined && (!sameOwnedLifecycleHeader(prior.header, member.header)
      || prior.parentSessionId !== member.parentSessionId || prior.mode !== member.mode || prior.provider !== member.provider)) {
      throw new Error("Owned lifecycle member creation identity and edge cannot change");
    }
    members.set(member.header.id, member);
  }
  return copyOwnedLifecycle({ contract: "archive-v1", rootHeader: current.rootHeader, members: [...members.values()] });
}

export function ownedDeletedSources(value: SessionOwnedDeletion | SessionOwnedDeletedSources): SessionOwnedDeletedSources {
  return { contract: "owned-v1", members: value.members.map(({ header }) => ({
    header: { id: header.id, createdAt: header.createdAt },
  })) };
}

export function ownedCreatedAt(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Owned member createdAt must be a nonnegative safe integer");
  }
  return value;
}

export function parseOwnedHeader(value: unknown): SessionOwnedSessionHeader {
  return parseCreationHeader(value, true);
}

export function parseCreationHeader(value: unknown, child: boolean): SessionOwnedSessionHeader {
  const source = ownedObject(value, ["version", "id", "createdAt", "cwd", "parentSession", "isSeeded",
    "origin", "delegationDepth", "agentPreset"], "owned member header");
  if (source.version !== 4 || (source.origin !== undefined && source.origin !== "subagent")
    || (child && source.origin !== "subagent")) throw new Error("Unsupported owned member header identity");
  const optional: { cwd?: string; delegationDepth?: number; agentPreset?: string } = {};
  if (source.cwd !== undefined) optional.cwd = requiredText(stringValue(source.cwd, "owned cwd"), "owned cwd");
  if (source.agentPreset !== undefined) optional.agentPreset = requiredText(stringValue(source.agentPreset, "owned agentPreset"), "owned agentPreset");
  if (source.delegationDepth !== undefined) {
    if (typeof source.delegationDepth !== "number" || !Number.isSafeInteger(source.delegationDepth) || source.delegationDepth < 0) {
      throw new Error("Invalid owned member delegation depth");
    }
    optional.delegationDepth = source.delegationDepth;
  }
  return { version: 4,
    id: requiredText(stringValue(source.id, "owned member id"), "owned member id") as SessionOwnedSessionHeader["id"],
    createdAt: ownedCreatedAt(source.createdAt),
    ...(source.parentSession === undefined && !child ? {} : { parentSession:
      requiredText(stringValue(source.parentSession, "owned parent session"), "owned parent session") as SessionOwnedSessionHeader["id"] }),
    isSeeded: booleanValue(source.isSeeded, "owned isSeeded"),
    ...(source.origin === undefined ? {} : { origin: "subagent" as const }), ...optional };
}

export function parseOwnedProgress(value: unknown): SessionOwnedCleanupProgress {
  const source = objectValue(value, "owned cleanup progress");
  const notApplicable = source.sessionInstructions === "not-applicable";
  const progress = parseCleanupProgress(notApplicable ? { ...source, sessionInstructions: undefined } : source);
  return { ...progress, ...(notApplicable ? { sessionInstructions: "not-applicable" as const } : {}) };
}

export function parseOwnedDeletion(value: unknown): SessionOwnedDeletion {
  const source = ownedObject(value, ["contract", "members"], "owned deletion");
  if (source.contract !== "owned-v1") throw new Error("Unsupported owned deletion contract");
  const members = arrayValue(source.members, "owned deletion members").map((value): SessionOwnedDeletionMember => {
    const member = ownedObject(value, ["header", "parentSessionId", "mode", "provider", "progress", "failure"], "owned deletion member");
    if (member.mode !== "one-shot" && member.mode !== "continuable") throw new Error("Unsupported owned member mode");
    const provider = member.provider === undefined ? undefined : requiredText(stringValue(member.provider, "owned provider"), "owned provider");
    if (member.mode === "continuable" && provider === undefined) throw new Error("Continuable owned member requires its provider");
    const header = parseOwnedHeader(member.header);
    const parentSessionId = requiredText(stringValue(member.parentSessionId, "owned parentSessionId"), "owned parentSessionId");
    if (header.parentSession !== parentSessionId) throw new Error("Owned member header and edge conflict");
    return { header, parentSessionId, mode: member.mode, ...(provider === undefined ? {} : { provider }),
      progress: parseOwnedProgress(member.progress),
      ...(member.failure === undefined ? {} : { failure: parseCleanupFailure(member.failure) }) };
  });
  if (new Set(members.map((member) => member.header.id)).size !== members.length) throw new Error("Duplicate owned member identity");
  return { contract: "owned-v1", members };
}

export function parseOwnedDeletedSources(value: unknown): SessionOwnedDeletedSources {
  const source = ownedObject(value, ["contract", "members"], "owned deleted sources");
  if (source.contract !== "owned-v1") throw new Error("Unsupported owned deletion contract");
  const members = arrayValue(source.members, "owned deleted members").map((value) => {
    const member = ownedObject(value, ["header"], "owned deleted member");
    const header = ownedObject(member.header, ["id", "createdAt"], "owned deleted header");
    return { header: {
      id: requiredText(stringValue(header.id, "owned deleted id"), "owned deleted id") as SessionOwnedSessionHeader["id"],
      createdAt: ownedCreatedAt(header.createdAt),
    } };
  });
  if (new Set(members.map((member) => member.header.id)).size !== members.length) throw new Error("Duplicate owned deleted member identity");
  return { contract: "owned-v1", members };
}

export function validateOwnedMembers(session: Pick<ProjectSession, "hostSessionId" | "sourceLifecycle">): void {
  const lifecycle = session.sourceLifecycle;
  if (lifecycle.kind === "available" || lifecycle.ownedDeletion === undefined) return;

  const members = lifecycle.ownedDeletion.members;
  if (members.some((member) => member.header.id === session.hostSessionId)) throw new Error("Owned deletion cannot repeat its root");
  if (lifecycle.kind === "deleted") return;
  const byId = new Map(lifecycle.ownedDeletion.members.map((member) => [String(member.header.id), member]));
  for (const member of lifecycle.ownedDeletion.members) {
    let parent = member.parentSessionId;
    const seen = new Set<string>([member.header.id]);
    while (parent !== session.hostSessionId) {
      if (seen.has(parent)) throw new Error("Owned member edges contain a cycle");
      seen.add(parent);
      const ancestor = byId.get(parent);
      if (ancestor === undefined) throw new Error("Owned member edge is outside the frozen root set");
      parent = ancestor.parentSessionId;
    }
  }
}

export function ownedDeletionForBegin(session: ProjectSession, supplied: SessionOwnedDeletion | undefined): SessionOwnedDeletion | undefined {
  const lifecycle = session.sourceLifecycle;
  if (lifecycle.kind === "available") {
    if (supplied === undefined) return undefined;
    const added = parseOwnedDeletion(supplied);
    for (const member of added.members) {
      if (Object.entries(member.progress).some(([key, value]) => key !== "sessionInstructions" || value !== "not-applicable")
        || member.failure !== undefined) {
        throw new Error("Owned deletion must begin with unconfirmed member cleanup");
      }
    }
    return added;
  }
  if (lifecycle.kind === "deleted") throw new Error("Owned deletion source is already deleted");
  if (supplied !== undefined) mergeOwnedDeletion(lifecycle.ownedDeletion, supplied);
  return lifecycle.ownedDeletion === undefined ? undefined : copyOwnedDeletion(lifecycle.ownedDeletion);
}

export function mergeOwnedDeletion(current: SessionOwnedDeletion | undefined, supplied: SessionOwnedDeletion | undefined): SessionOwnedDeletion | undefined {
  if (supplied === undefined) return current === undefined ? undefined : copyOwnedDeletion(current);
  if (current === undefined) throw new Error("Owned deletion contract cannot change after begin");
  const added = parseOwnedDeletion(supplied);
  if (current.members.length !== added.members.length) throw new Error("Owned deletion member set cannot change");
  const byId = new Map(added.members.map((member) => [member.header.id, member]));
  return { contract: "owned-v1", members: current.members.map((member) => {
    const next = byId.get(member.header.id);
    if (next === undefined || JSON.stringify({ header: member.header, parentSessionId: member.parentSessionId,
      mode: member.mode, provider: member.provider }) !== JSON.stringify({ header: next.header,
      parentSessionId: next.parentSessionId, mode: next.mode, provider: next.provider })) {
      throw new Error("Owned member creation identity and edge cannot change");
    }
    for (const key of Object.keys(next.progress) as (keyof SessionOwnedCleanupProgress)[]) {
      if (member.progress[key] !== undefined && member.progress[key] !== next.progress[key]) {
        throw new Error("Confirmed owned member cleanup result cannot be replaced: " + key);
      }
    }
    return { ...next, progress: { ...member.progress, ...next.progress } };
  }) };
}

export function assertOwnedDeletionBeforeLogs(file: SessionFileDeletion | undefined, image: SessionImageDeletion | undefined,
  owned: SessionOwnedDeletion | undefined): void {
  for (const member of owned?.members ?? []) {
    const progress = { ...member.progress,
      sessionInstructions: member.progress.sessionInstructions === "not-applicable" ? undefined : member.progress.sessionInstructions };
    assertFileDeletionBeforeLog(file, progress);
    assertImageDeletionBeforeLog(image, progress);
  }
}

export function cleanupOwnersComplete(progress: SessionOwnedCleanupProgress): boolean {
  return progress.projectionCache !== undefined && progress.sessionLog !== undefined
    && progress.queryIndex !== undefined && progress.sessionInstructions !== undefined;
}

export function copyFileDeletion(value: SessionFileDeletion): SessionFileDeletion {
  return { ...value, ...(value.candidates === undefined ? {} : { candidates: value.candidates.map(ref => ({ ...ref })) }),
    results: value.results.map((result) => ({ ...result, ref: { ...result.ref } })) };
}

export function fileDeletionForBegin(
  lifecycle: Exclude<ProjectSessionSourceLifecycle, { kind: "deleted" }>,
  supplied: SessionFileDeletion | undefined,
): SessionFileDeletion | undefined {
  const added = supplied === undefined ? undefined : parseFileDeletion(supplied);
  if (lifecycle.kind === "available") {
    if (added !== undefined && (added.complete || added.results.length !== 0)) {
      throw new Error("File deletion must begin before recording attachment cleanup results");
    }
    return added;
  }
  const current = lifecycle.fileDeletion;
  if (added !== undefined && (current === undefined || added.root !== current.root || added.contract !== current.contract)) {
    throw new Error("File deletion contract and root cannot change after begin");
  }
  return current === undefined ? undefined : copyFileDeletion(current);
}

export function parseFileDeletion(value: unknown): SessionFileDeletion {
  const source = objectValue(value, "file deletion");
  assertKnownFields(source, ["contract", "root", "complete", "results", "candidates"], "file deletion");
  if (source.contract !== "file-v1") throw new Error("Unsupported file deletion contract");
  const root = stringValue(source.root, "file deletion root");
  if (root.includes("\0") || !isAbsolute(root) || resolve(root) !== root) {
    throw new Error("File deletion root must be an exact normalized local absolute path");
  }
  const complete = booleanValue(source.complete, "file deletion complete");
  const results = arrayValue(source.results, "file deletion results").map(parseFileDeletionResult);
  const identities = new Set<string>();
  const sizes = new Map<string, number>();
  for (const result of results) {
    const key = fileDeletionIdentity(result);
    if (identities.has(key)) throw new Error("Duplicate file deletion result identity");
    identities.add(key);
    const previousSize = sizes.get(result.ref.attachmentId);
    if (previousSize !== undefined && previousSize !== result.ref.bytes) {
      throw new Error("File deletion references disagree on content-addressed byte size");
    }
    sizes.set(result.ref.attachmentId, result.ref.bytes);
  }
  if (complete && (results.length === 0 || results.some((result) => !confirmedFileDeletionResult(result)))) {
    throw new Error("File deletion completion requires confirmed attachment results");
  }
  const candidates = source.candidates === undefined ? undefined
    : arrayValue(source.candidates, "file deletion candidates").map(value => parseFileDeletionResult({ kind: "file-alias", ref: value, outcome: "missing" }).ref);
  if (candidates !== undefined && (candidates.length === 0 || new Set(candidates.map(ref => ref.attachmentId + ":" + ref.name)).size !== candidates.length)) {
    throw new Error("Invalid finite file candidates");
  }
  return { contract: "file-v1", root, complete, results, ...(candidates === undefined ? {} : { candidates }) };
}

export function parseFileDeletionResult(value: unknown): SessionFileDeletionResult {
  const source = objectValue(value, "file deletion result");
  assertKnownFields(source, ["kind", "ref", "outcome", "message"], "file deletion result");
  const kind = source.kind;
  if (kind !== "file-alias" && kind !== "file-object") throw new Error("Invalid file deletion result kind");
  const rawRef = objectValue(source.ref, "file deletion reference");
  assertKnownFields(rawRef, ["attachmentId", "name", "bytes"], "file deletion reference");
  const attachmentId = stringValue(rawRef.attachmentId, "file attachment id");
  if (!/^sha256:[a-f0-9]{64}$/.test(attachmentId)) throw new Error("Invalid file attachment id");
  const name = safeIdentifier(stringValue(rawRef.name, "file attachment name"), "file attachment name");
  // 与本地 provider 的已净化 leaf 合同一致；这里拒绝非精确身份，不改写来源。
  const stem = name.split(".")[0]!.replace(/[. ]+$/u, "");
  if (name !== name.trim() || /[\u0000-\u001f\u007f<>:"|?*]/u.test(name)
    || /[. ]$/u.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(stem)
    || Buffer.byteLength(name, "utf8") > 255 || Buffer.from(name).toString("utf8") !== name) {
    throw new Error("File attachment name must be an exact sanitized leaf");
  }
  const bytes = rawRef.bytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error("File attachment bytes must be a nonnegative safe integer");
  }
  const outcome = source.outcome;
  if (outcome !== "deleted" && outcome !== "missing" && outcome !== "retained-shared"
    && outcome !== "retained-aliases" && outcome !== "failed" && outcome !== "unknown") {
    throw new Error("Invalid file deletion result outcome");
  }
  if (outcome === "retained-aliases" && kind !== "file-object") {
    throw new Error("Only a file object can be retained for other aliases");
  }
  const message = source.message === undefined ? undefined
    : requiredText(stringValue(source.message, "file deletion result message"), "file deletion result message");
  return { kind, ref: { attachmentId, name, bytes }, outcome, ...(message === undefined ? {} : { message }) };
}

export function fileDeletionIdentity(result: SessionFileDeletionResult): string {
  return result.kind === "file-object" ? "object:" + result.ref.attachmentId
    : "alias:" + result.ref.attachmentId + ":" + result.ref.name;
}

export function confirmedFileDeletionResult(result: SessionFileDeletionResult): boolean {
  return result.outcome !== "failed" && result.outcome !== "unknown";
}

export function mergeFileDeletion(
  current: SessionFileDeletion | undefined,
  supplied: SessionFileDeletion | undefined,
): SessionFileDeletion | undefined {
  if (supplied === undefined) return current === undefined ? undefined : copyFileDeletion(current);
  const added = parseFileDeletion(supplied);
  if (current === undefined || added.contract !== current.contract || added.root !== current.root) {
    throw new Error("File deletion contract and root cannot change after begin");
  }
  if (JSON.stringify(current.candidates) !== JSON.stringify(added.candidates)) throw new Error("Finite file candidates cannot change");
  if (current.complete && !added.complete) throw new Error("Confirmed file deletion completion cannot be reversed");
  const byIdentity = new Map(added.results.map((result) => [fileDeletionIdentity(result), result]));
  for (const result of current.results) {
    const next = byIdentity.get(fileDeletionIdentity(result));
    if (next === undefined) throw new Error("Stored file deletion result identity cannot be dropped");
    if (next.ref.attachmentId !== result.ref.attachmentId || next.ref.name !== result.ref.name
      || next.ref.bytes !== result.ref.bytes) {
      throw new Error("Stored file deletion reference cannot be replaced");
    }
    if (confirmedFileDeletionResult(result)
      && (next.outcome !== result.outcome || next.message !== result.message)) {
      throw new Error("Confirmed file deletion result cannot be replaced");
    }
  }
  if (current.complete && added.results.length !== current.results.length) {
    throw new Error("Completed file deletion cannot acquire new attachment identities");
  }
  return added;
}

export function assertFileDeletionBeforeLog(
  fileDeletion: SessionFileDeletion | undefined,
  progress: SessionCleanupProgress,
): void {
  if (fileDeletion !== undefined && !fileDeletion.complete
    && (progress.sessionLog !== undefined || progress.queryIndex !== undefined || progress.sessionInstructions !== undefined)) {
    throw new Error("Cannot confirm log or later cleanup before file attachments are confirmed");
  }
}

export function copyImageDeletion(value: SessionImageDeletion): SessionImageDeletion {
  return { ...value, results: value.results.map((result) => ({ ...result, ref: {
    ...result.ref,
    ...(result.ref.originalDimensions === undefined ? {} : {
      originalDimensions: { ...result.ref.originalDimensions },
    }),
  } })) };
}

export function imageDeletionForBegin(
  lifecycle: Exclude<ProjectSessionSourceLifecycle, { kind: "deleted" }>,
  supplied: SessionImageDeletion | undefined,
): SessionImageDeletion | undefined {
  const added = supplied === undefined ? undefined : parseImageDeletion(supplied);
  if (lifecycle.kind === "available") {
    if (added !== undefined && (added.complete || added.results.some((result) => result.outcome !== "pending"))) {
      throw new Error("Image deletion must begin with its complete finite pending plan");
    }
    return added;
  }
  if (added !== undefined) mergeImageDeletion(lifecycle.imageDeletion, added);
  return lifecycle.imageDeletion === undefined ? undefined : copyImageDeletion(lifecycle.imageDeletion);
}

export function parseImageDeletion(value: unknown): SessionImageDeletion {
  const source = objectValue(value, "image deletion");
  assertKnownFields(source, ["contract", "root", "cacheRoot", "coverage", "complete", "results"], "image deletion");
  if (source.contract !== "image-v1") throw new Error("Unsupported image deletion contract");
  if (source.coverage !== "source-grouped-v2-and-positive-legacy") throw new Error("Unsupported image deletion coverage");
  const root = imageDeletionRoot(source.root, "image deletion root");
  const cacheRoot = imageDeletionRoot(source.cacheRoot, "image deletion cache root");
  const complete = booleanValue(source.complete, "image deletion complete");
  const results = arrayValue(source.results, "image deletion results").map(parseImageDeletionResult);
  if (results.length === 0) throw new Error("Image deletion requires a nonempty complete finite plan");
  const identities = new Set<string>();
  const canonical = new Set<string>();
  const sources = new Map<string, SessionImageDeletionRef>();
  for (const result of results) {
    const key = imageDeletionIdentity(result);
    if (identities.has(key)) throw new Error("Duplicate image deletion result physical identity");
    identities.add(key);
    if (result.kind === "image-object") canonical.add(result.ref.attachmentId);
    const previous = sources.get(result.ref.attachmentId);
    if (previous !== undefined && !sameImageSource(previous, result.ref)) {
      throw new Error("Image deletion references disagree on immutable source metadata");
    }
    sources.set(result.ref.attachmentId, result.ref);
  }
  for (const id of sources.keys()) {
    if (!canonical.has(id)) throw new Error("Image deletion requires a canonical item for every source");
  }
  if (complete && results.some((result) => !confirmedImageDeletionResult(result))) {
    throw new Error("Image deletion completion requires confirmed attachment results");
  }
  return { contract: "image-v1", root, cacheRoot, coverage: "source-grouped-v2-and-positive-legacy", complete, results };
}

export function imageDeletionRoot(value: unknown, label: string): string {
  const root = stringValue(value, label);
  if (root.includes("\0") || !isAbsolute(root) || resolve(root) !== root) {
    throw new Error("Image deletion roots must be exact normalized local absolute paths");
  }
  return root;
}

export function parseImageDeletionResult(value: unknown): SessionImageDeletionResult {
  const source = objectValue(value, "image deletion result");
  const kind = source.kind;
  if (kind !== "image-object" && kind !== "image-variant" && kind !== "legacy-image-variant") {
    throw new Error("Invalid image deletion result kind");
  }
  assertKnownFields(source, kind === "image-object" ? ["kind", "ref", "outcome", "message"]
    : ["kind", "ref", "variantId", "outcome", "message"], "image deletion result");
  const ref = parseImageDeletionRef(source.ref);
  const outcome = source.outcome;
  if (outcome !== "pending" && outcome !== "deleted" && outcome !== "missing"
    && outcome !== "retained-shared" && outcome !== "failed" && outcome !== "unknown") {
    throw new Error("Invalid image deletion result outcome");
  }
  const message = source.message === undefined ? undefined
    : requiredText(stringValue(source.message, "image deletion result message"), "image deletion result message");
  const common: Pick<SessionImageDeletionResult, "ref" | "outcome" | "message"> = {
    ref, outcome, ...(message === undefined ? {} : { message }),
  };
  if (kind === "image-object") return { kind, ...common };
  const variantId = stringValue(source.variantId, "image deletion variant id");
  if (!/^sha256:[a-f0-9]{64}$/.test(variantId)) throw new Error("Invalid image deletion variant id");
  if (kind === "image-variant") return { kind, variantId, ...common };
  return { kind, variantId, ...common };
}

export function parseImageDeletionRef(value: unknown): SessionImageDeletionRef {
  const source = objectValue(value, "image deletion reference");
  assertKnownFields(source, ["attachmentId", "mediaType", "bytes", "width", "height", "name", "originalDimensions"], "image deletion reference");
  const attachmentId = stringValue(source.attachmentId, "image attachment id");
  if (!/^sha256:[a-f0-9]{64}$/.test(attachmentId)) throw new Error("Invalid image attachment id");
  const mediaType = source.mediaType;
  if (mediaType !== "image/png" && mediaType !== "image/jpeg" && mediaType !== "image/webp" && mediaType !== "image/gif") {
    throw new Error("Invalid image attachment media type");
  }
  const bytes = source.bytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error("Image attachment bytes must be a nonnegative safe integer");
  }
  const width = imageDimension(source.width);
  const height = imageDimension(source.height);
  const name = source.name === undefined ? undefined : stringValue(source.name, "image attachment name");
  let originalDimensions: SessionImageDeletionRef["originalDimensions"];
  if (source.originalDimensions !== undefined) {
    const dimensions = objectValue(source.originalDimensions, "image original dimensions");
    assertKnownFields(dimensions, ["width", "height"], "image original dimensions");
    originalDimensions = { width: imageDimension(dimensions.width), height: imageDimension(dimensions.height) };
  }
  return { attachmentId, mediaType, bytes, width, height, ...(name === undefined ? {} : { name }),
    ...(originalDimensions === undefined ? {} : { originalDimensions }) };
}

export function imageDimension(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("Image dimensions must be positive safe integers");
  }
  return value;
}

export function sameImageSource(left: SessionImageDeletionRef, right: SessionImageDeletionRef): boolean {
  return left.attachmentId === right.attachmentId && left.mediaType === right.mediaType
    && left.bytes === right.bytes && left.width === right.width && left.height === right.height;
}

export function sameImageDeletionRef(left: SessionImageDeletionRef, right: SessionImageDeletionRef): boolean {
  return sameImageSource(left, right) && left.name === right.name
    && left.originalDimensions?.width === right.originalDimensions?.width
    && left.originalDimensions?.height === right.originalDimensions?.height;
}

export function imageDeletionIdentity(result: SessionImageDeletionResult): string {
  if (result.kind === "image-object") return "object:" + result.ref.attachmentId;
  // legacy 缓存的物理路径只有 variant id；不能因声称另一 source 便获得第二项。
  if (result.kind === "legacy-image-variant") return "legacy:" + result.variantId;
  return "variant:" + result.ref.attachmentId + ":" + result.variantId;
}

export function confirmedImageDeletionResult(result: SessionImageDeletionResult): boolean {
  return result.outcome === "deleted" || result.outcome === "missing" || result.outcome === "retained-shared";
}

export function mergeImageDeletion(
  current: SessionImageDeletion | undefined,
  supplied: SessionImageDeletion | undefined,
): SessionImageDeletion | undefined {
  if (supplied === undefined) return current === undefined ? undefined : copyImageDeletion(current);
  const added = parseImageDeletion(supplied);
  if (current === undefined || added.contract !== current.contract || added.root !== current.root
    || added.cacheRoot !== current.cacheRoot || added.coverage !== current.coverage) {
    throw new Error("Image deletion contract, roots and coverage cannot change after begin");
  }
  if (current.complete && !added.complete) throw new Error("Confirmed image deletion completion cannot be reversed");
  if (added.results.length !== current.results.length) throw new Error("Image deletion finite plan cannot acquire or drop identities");
  const byIdentity = new Map(added.results.map((result) => [imageDeletionIdentity(result), result]));
  for (const result of current.results) {
    const next = byIdentity.get(imageDeletionIdentity(result));
    if (next === undefined || !sameImageDeletionRef(result.ref, next.ref)) {
      throw new Error("Stored image deletion source and finite physical identity cannot be replaced");
    }
    if (confirmedImageDeletionResult(result)
      && (next.outcome !== result.outcome || next.message !== result.message)) {
      throw new Error("Confirmed image deletion result cannot be replaced");
    }
  }
  return added;
}

export function assertImageDeletionBeforeLog(
  imageDeletion: SessionImageDeletion | undefined,
  progress: SessionCleanupProgress,
): void {
  if (imageDeletion !== undefined && !imageDeletion.complete
    && (progress.sessionLog !== undefined || progress.queryIndex !== undefined || progress.sessionInstructions !== undefined)) {
    throw new Error("Cannot confirm log or later cleanup before image attachments are confirmed");
  }
}

export function parseCleanupProgress(value: unknown): SessionCleanupProgress {
  const source = objectValue(value, "source cleanup progress");
  const allowed = new Set(["projectionCache", "sessionLog", "queryIndex", "sessionInstructions", "projectSchedules", "nativeSchedules"]);
  if (Object.keys(source).some((key) => !allowed.has(key))) throw new Error("Unknown source cleanup progress owner");
  const progress: { -readonly [K in keyof SessionCleanupProgress]: SessionCleanupProgress[K] } = {};
  if (source.projectionCache !== undefined) {
    if (source.projectionCache !== "cleared") throw new Error("Invalid projection cache cleanup result");
    progress.projectionCache = source.projectionCache;
  }
  if (source.sessionLog !== undefined) {
    if (source.sessionLog !== "removed" && source.sessionLog !== "already-absent") throw new Error("Invalid session log cleanup result");
    progress.sessionLog = source.sessionLog;
  }
  if (source.queryIndex !== undefined) {
    if (source.queryIndex !== "cleared" && source.queryIndex !== "not-present") throw new Error("Invalid query index cleanup result");
    progress.queryIndex = source.queryIndex;
  }
  if (source.sessionInstructions !== undefined) {
    if (source.sessionInstructions !== "removed" && source.sessionInstructions !== "already-absent") throw new Error("Invalid session instructions cleanup result");
    progress.sessionInstructions = source.sessionInstructions;
  }
  for (const key of ["projectSchedules", "nativeSchedules"] as const) {
    if (source[key] !== undefined) {
      if (source[key] !== "cleared") throw new Error("Invalid schedule cleanup result");
      progress[key] = "cleared";
    }
  }
  return progress;
}

export function mergeCleanupProgress(current: SessionCleanupProgress, added: SessionCleanupProgress): SessionCleanupProgress {
  for (const key of Object.keys(added) as (keyof SessionCleanupProgress)[]) {
    if (current[key] !== undefined && current[key] !== added[key]) {
      throw new Error("Confirmed source cleanup result cannot be replaced: " + key);
    }
  }
  return { ...current, ...added };
}

export function parseCleanupFailure(value: unknown): SessionCleanupFailure {
  const source = objectValue(value, "source cleanup failure");
  const allowed = new Set(["stage", "certainty", "message", "knownRemovedArtifacts", "knownRemainingArtifacts"]);
  if (Object.keys(source).some((key) => !allowed.has(key))) throw new Error("Unknown source cleanup failure field");
  const stage = source.stage;
  if (stage !== "project-schedules" && stage !== "native-schedules" && stage !== "project-files" && stage !== "projection-cache" && stage !== "file-attachments" && stage !== "image-attachments"
    && stage !== "session-log" && stage !== "query-index"
    && stage !== "session-instructions" && stage !== "final-project-record") {
    throw new Error("Invalid source cleanup failure stage");
  }
  const certainty = source.certainty;
  if (certainty !== "failed" && certainty !== "known-partial" && certainty !== "unknown") {
    throw new Error("Invalid source cleanup failure certainty");
  }
  const failure: { -readonly [K in keyof SessionCleanupFailure]: SessionCleanupFailure[K] } = {
    stage, certainty, message: requiredText(stringValue(source.message, "cleanup failure message"), "cleanup failure message"),
  };
  for (const key of ["knownRemovedArtifacts", "knownRemainingArtifacts"] as const) {
    const count = source[key];
    if (count === undefined) continue;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      throw new Error("Known cleanup artifact count must be a nonnegative integer");
    }
    failure[key] = count;
  }
  return failure;
}

export function buildExecutionBeginDeletionLifecycle(
  current: ProjectSession,
  lifecycle: Exclude<ProjectSessionSourceLifecycle, { kind: "deleted" | "deleting" }>,
  input: ExecutionSourceDeletionInput,
  now: string,
): Extract<ProjectSessionSourceLifecycle, { kind: "deleting" }> {
  const fileDeletion = fileDeletionForBegin(lifecycle, input.fileDeletion);
  const imageDeletion = imageDeletionForBegin(lifecycle, input.imageDeletion);
  const ownedDeletion = ownedDeletionForBegin(current, input.ownedDeletion);
  return {
    kind: "deleting",
    requestedAt: lifecycle.kind === "partial" ? lifecycle.requestedAt : now,
    updatedAt: now,
    ...(input.scheduleDeletion || (lifecycle.kind !== "available" && lifecycle.scheduleDeletion) ? { scheduleDeletion: true as const } : {}),
    progress: lifecycle.kind === "partial" ? { ...lifecycle.progress } : {},
    ...(fileDeletion === undefined ? {} : { fileDeletion }),
    ...(imageDeletion === undefined ? {} : { imageDeletion }),
    ...(ownedDeletion === undefined ? {} : { ownedDeletion }),
  };
}

export function buildExecutionRecordDeletionLifecycle(
  lifecycle: Extract<ProjectSessionSourceLifecycle, { kind: "deleting" | "partial" }>,
  input: RecordExecutionSourceDeletionInput,
  now: string,
): Extract<ProjectSessionSourceLifecycle, { kind: "deleting" | "partial" }> {
  const progress = mergeCleanupProgress(lifecycle.progress, parseCleanupProgress(input.progress));
  // 后续 owner 的事实只能建立在此前已落盘的附件完成之上，不能同次更新跳过边界。
  assertFileDeletionBeforeLog(lifecycle.fileDeletion, progress);
  assertImageDeletionBeforeLog(lifecycle.imageDeletion, progress);
  const fileDeletion = mergeFileDeletion(lifecycle.fileDeletion, input.fileDeletion);
  const imageDeletion = mergeImageDeletion(lifecycle.imageDeletion, input.imageDeletion);
  const ownedDeletion = mergeOwnedDeletion(lifecycle.ownedDeletion, input.ownedDeletion);
  assertOwnedDeletionBeforeLogs(lifecycle.fileDeletion, lifecycle.imageDeletion, ownedDeletion);
  const failure = input.failure === undefined ? undefined : parseCleanupFailure(input.failure);
  if (failure?.stage === "file-attachments" && fileDeletion === undefined) {
    throw new Error("File attachment failure requires the file deletion contract");
  }
  if (failure?.stage === "image-attachments" && imageDeletion === undefined) {
    throw new Error("Image attachment failure requires the image deletion contract");
  }
  const common = {
    requestedAt: lifecycle.requestedAt, updatedAt: now, progress,
    ...(input.scheduleDeletion || lifecycle.scheduleDeletion ? { scheduleDeletion: true as const } : {}),
    ...(fileDeletion === undefined ? {} : { fileDeletion }),
    ...(imageDeletion === undefined ? {} : { imageDeletion }),
    ...(ownedDeletion === undefined ? {} : { ownedDeletion }),
  };
  return failure === undefined ? { kind: "deleting", ...common } : { kind: "partial", ...common, failure };
}

export function buildExecutionCompleteDeletionLifecycle(
  lifecycle: Extract<ProjectSessionSourceLifecycle, { kind: "deleting" | "partial" }>,
  input: ExecutionSourceDeletionInput,
  now: string,
): Extract<ProjectSessionSourceLifecycle, { kind: "deleted" }> {
  if (input.fileDeletion !== undefined) mergeFileDeletion(lifecycle.fileDeletion, input.fileDeletion);
  if (input.imageDeletion !== undefined) mergeImageDeletion(lifecycle.imageDeletion, input.imageDeletion);
  if (input.ownedDeletion !== undefined) mergeOwnedDeletion(lifecycle.ownedDeletion, input.ownedDeletion);
  const progress = lifecycle.progress;
  if (lifecycle.fileDeletion !== undefined && !lifecycle.fileDeletion.complete) {
    throw new Error("Cannot complete source deletion before file attachments are confirmed");
  }
  if (lifecycle.imageDeletion !== undefined && !lifecycle.imageDeletion.complete) {
    throw new Error("Cannot complete source deletion before image attachments are confirmed");
  }
  if (lifecycle.scheduleDeletion && (progress.projectSchedules !== "cleared" || progress.nativeSchedules !== "cleared" || lifecycle.ownedDeletion?.members.some(row => row.progress.nativeSchedules !== "cleared"))) {
    throw new Error("Cannot complete deletion before schedules are confirmed");
  }
  if (progress.projectionCache === undefined || progress.sessionLog === undefined
    || progress.queryIndex === undefined || progress.sessionInstructions === undefined) {
    throw new Error("Cannot complete source deletion before all cleanup owners are confirmed");
  }
  if (lifecycle.ownedDeletion?.members.some((member) => !cleanupOwnersComplete(member.progress))) {
    throw new Error("Cannot complete source deletion before all owned member cleanup owners are confirmed");
  }
  return {
    kind: "deleted", requestedAt: lifecycle.requestedAt, deletedAt: now,
    ...(lifecycle.ownedDeletion === undefined ? {} : { ownedDeletion: ownedDeletedSources(lifecycle.ownedDeletion) }),
  };
}

export function buildPreparationBeginDeletionLifecycle(
  life: Exclude<ProjectSessionSourceLifecycle, { kind: "deleted" | "deleting" }>,
  input: MainPreparationSourceDeletionInput,
  now: string,
): Extract<ProjectSessionSourceLifecycle, { kind: "deleting" }> {
  const fileDeletion = fileDeletionForBegin(life, input.fileDeletion);
  const imageDeletion = imageDeletionForBegin(life, input.imageDeletion);
  const ownedDeletion = life.kind === "partial" ? mergeOwnedDeletion(life.ownedDeletion, input.ownedDeletion) : input.ownedDeletion;
  return {
    kind: "deleting", requestedAt: life.kind === "partial" ? life.requestedAt : now, updatedAt: now,
    scheduleDeletion: true, progress: life.kind === "partial" ? life.progress : {},
    ...(fileDeletion === undefined ? {} : { fileDeletion }),
    ...(imageDeletion === undefined ? {} : { imageDeletion }),
    ...(ownedDeletion === undefined ? {} : { ownedDeletion }),
  };
}

export function buildPreparationRecordDeletionLifecycle(
  life: Extract<ProjectSessionSourceLifecycle, { kind: "deleting" | "partial" }>,
  input: RecordMainPreparationSourceDeletionInput,
  now: string,
): Extract<ProjectSessionSourceLifecycle, { kind: "deleting" | "partial" }> {
  const progress = mergeCleanupProgress(life.progress, parseCleanupProgress(input.progress));
  assertFileDeletionBeforeLog(life.fileDeletion, progress);
  assertImageDeletionBeforeLog(life.imageDeletion, progress);
  const fileDeletion = mergeFileDeletion(life.fileDeletion, input.fileDeletion);
  const imageDeletion = mergeImageDeletion(life.imageDeletion, input.imageDeletion);
  const ownedDeletion = mergeOwnedDeletion(life.ownedDeletion, input.ownedDeletion);
  assertOwnedDeletionBeforeLogs(life.fileDeletion, life.imageDeletion, ownedDeletion);
  const failure = input.failure === undefined ? undefined : parseCleanupFailure(input.failure);
  if (failure?.stage === "file-attachments" && fileDeletion === undefined) throw new Error("File attachment failure requires the file deletion contract");
  if (failure?.stage === "image-attachments" && imageDeletion === undefined) throw new Error("Image attachment failure requires the image deletion contract");
  const common = {
    requestedAt: life.requestedAt, updatedAt: now, scheduleDeletion: true as const, progress,
    ...(fileDeletion === undefined ? {} : { fileDeletion }),
    ...(imageDeletion === undefined ? {} : { imageDeletion }),
    ...(ownedDeletion === undefined ? {} : { ownedDeletion }),
  };
  return failure === undefined ? { kind: "deleting", ...common } : { kind: "partial", ...common, failure };
}

export function buildPreparationCompleteDeletionLifecycle(
  life: Extract<ProjectSessionSourceLifecycle, { kind: "deleting" | "partial" }>,
  now: string,
): Extract<ProjectSessionSourceLifecycle, { kind: "deleted" }> {
  if (life.fileDeletion !== undefined && !life.fileDeletion.complete || life.imageDeletion !== undefined && !life.imageDeletion.complete) {
    throw new Error("Preparation attachments are not complete");
  }
  if (!cleanupOwnersComplete(life.progress) || life.progress.projectSchedules !== "cleared" || life.progress.nativeSchedules !== "cleared"
    || life.ownedDeletion?.members.some(member => !cleanupOwnersComplete(member.progress) || member.progress.nativeSchedules !== "cleared")) {
    throw new Error("Preparation cleanup owners are not complete");
  }
  return {
    kind: "deleted", requestedAt: life.requestedAt, deletedAt: now,
    ...(life.ownedDeletion === undefined ? {} : { ownedDeletion: ownedDeletedSources(life.ownedDeletion) }),
  };
}
