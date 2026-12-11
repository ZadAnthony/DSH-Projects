import { decodeOperationCollection } from "../communication/records.ts";
import type {
  ExecutionSourceDeletionInput, MainCarrierPreparation, Project, ProjectCarrierMembership,
  ProjectId, ProjectMembership, ProjectPatch, ProjectRecordSnapshot, ProjectSession, ProjectSessionCarrier,
  ProjectSessionPatch, ProjectSessionRosterEntry, ProjectSessionSource, ProjectSessionSourceLifecycle,
  SessionOwnedLifecycle, SessionOwnedSessionHeader,
} from "./records-types.ts";
import {
  DELETED_SOURCE_TITLE, RECORD_VERSION, arrayValue, booleanValue, copyWorkspace,
  objectValue, ownedObject, parseWorkspace, recordVersion, requiredText, revisionValue,
  safeIdentifier, stringValue, type JsonObject, type PersistedProjectRecord, type ProjectRecordRead,
} from "./codecs-primitives.ts";
import {
  copyOwnedLifecycle, copySourceLifecycle, mergeOwnedLifecycle, parseCreationHeader,
  parseOwnedLifecycle, parseProjectSourceLifecycle, parseSourceLifecycle,
  sameOwnedLifecycleHeader, validateOwnedLifecycle, validateOwnedMembers,
} from "./codecs-deletion.ts";

export function parseProjectRecord(value: unknown, expectedProjectId: ProjectId): ProjectRecordRead {
  const raw = objectValue(value, "project record");
  const version = recordVersion(raw.version, expectedProjectId);
  if (raw.terminal === true) return { record: parseTerminalRecord(raw, expectedProjectId) };
  const communications = decodeOperationCollection(raw.communicationOperations);
  if (communications.operations.some(row => row.projectId !== expectedProjectId)) throw new Error("Communication operation belongs to another project");
  const project = parseProject(raw.project, expectedProjectId);
  const sessions = arrayValue(raw.sessions, "project record sessions: " + expectedProjectId).map(
    (session) => parseProjectSession(session, project.id),
  );
  const record: PersistedProjectRecord = {
    version,
    project,
    sessions,
    ...(raw.communicationOperations === undefined ? {} : { communicationOperations: communications }),
  };
  if (record.project.sourceLifecycle === undefined && record.sessions.some(row => row.role !== "execution" && (sessionCarriers(row).some(carrier => carrier.sourceLifecycle.kind !== "available") || (row.mainPreparations ?? []).some(preparation => preparation.sourceLifecycle !== undefined)))) {
    throw new Error("Nonexecution deletion requires project ownership");
  }
  validateCurrentConsistency(record);
  return { record, communications };
}

export function parseProject(value: unknown, expectedProjectId: ProjectId): Project {
  const source = objectValue(value, "project");
  const id = safeIdentifier(stringValue(source.id, "project id"), "project id");
  if (id !== expectedProjectId) {
    throw new Error("Project record id does not match its directory: " + expectedProjectId);
  }
  const project: Project = {
    id,
    name: requiredText(stringValue(source.name, "project name"), "project name"),
    archived: source.archived === undefined ? false : booleanValue(source.archived, "project archived"),
    revision: revisionValue(source.revision, "project revision"),
    createdAt: requiredText(stringValue(source.createdAt, "project createdAt"), "project createdAt"),
    updatedAt: requiredText(stringValue(source.updatedAt, "project updatedAt"), "project updatedAt"),
  };
  if (source.sourceLifecycle !== undefined) project.sourceLifecycle = parseProjectSourceLifecycle(source.sourceLifecycle);
  if (source.workspace !== undefined) project.workspace = parseWorkspace(source.workspace);
  if (source.mainSessionId !== undefined) {
    project.mainSessionId = safeIdentifier(
      stringValue(source.mainSessionId, "main session id"),
      "main session id",
    );
  }
  return project;
}

export function parseProjectSession(value: unknown, projectId: ProjectId): ProjectSession {
  const source = objectValue(value, "project session");
  const storedProjectId = safeIdentifier(
    stringValue(source.projectId, "project session project id"),
    "project session project id",
  );
  if (storedProjectId !== projectId) {
    throw new Error("Project session has a different project id: " + storedProjectId);
  }
  const role = stringValue(source.role, "project session role");
  if (role !== "main" && role !== "execution" && role !== "memory" && role !== "session-manager") {
    throw new Error("Unsupported project session role in local record: " + role);
  }
  if ("hostSessionId" in source || "sourceLifecycle" in source || "ownedLifecycle" in source) {
    throw new Error("Carrier record cannot contain legacy single-host truth");
  }
  const carriers = arrayValue(source.carriers, "project session carriers").map(parseCarrier);
  const first = carriers[0];
  if (first === undefined) throw new Error("Project session must retain at least one carrier");
  const session = projectCurrentCarrier({
    id: safeIdentifier(stringValue(source.id, "project session id"), "project session id"), projectId, role,
    hostSessionId: first.hostSessionId, sourceLifecycle: first.sourceLifecycle, carriers,
    ...(source.mainPreparations === undefined ? {} : { mainPreparations: parseMainPreparations(source.mainPreparations) }),
    title: requiredText(stringValue(source.title, "project session title"), "project session title"),
    archived: source.archived === undefined ? false : booleanValue(source.archived, "project session archived"),
    revision: revisionValue(source.revision, "project session revision"),
    createdAt: requiredText(stringValue(source.createdAt, "project session createdAt"), "project session createdAt"),
    updatedAt: requiredText(stringValue(source.updatedAt, "project session updatedAt"), "project session updatedAt"),
  });
  validateCarriers(session);
  return session;
}

export function parseCarrier(value: unknown): ProjectSessionCarrier {
  const source = objectValue(value, "session carrier");
  const hostSessionId = requiredText(stringValue(source.hostSessionId, "carrier host session id"), "carrier host session id");
  const sequence = revisionValue(source.sequence, "carrier sequence");
  const sourceLifecycle = parseSourceLifecycle(source.sourceLifecycle);
  return { sequence, hostSessionId, isCurrent: booleanValue(source.isCurrent, "carrier isCurrent"), sourceLifecycle,
    ...(source.boundAt === undefined ? {} : { boundAt: requiredText(stringValue(source.boundAt, "carrier boundAt"), "carrier boundAt") }),
    ...(source.header === undefined ? {} : { header: carrierHeader(source.header, hostSessionId) }),
    ...(source.closed === undefined ? {} : { closed: parseCarrierClosed(source.closed) }),
    ...(source.ownedLifecycle === undefined ? {} : { ownedLifecycle: parseOwnedLifecycle(source.ownedLifecycle) }) };
}

export function parseCarrierClosed(value: unknown): NonNullable<ProjectSessionCarrier["closed"]> {
  const source = ownedObject(value, ["confirmedAt", "reason"], "carrier closed");
  if (source.reason !== "ended" && source.reason !== "retired") throw new Error("Unsupported carrier ending reason");
  return { confirmedAt: requiredText(stringValue(source.confirmedAt, "carrier confirmedAt"), "carrier confirmedAt"), reason: source.reason };
}

export function carrierHeader(value: unknown, hostSessionId: string): SessionOwnedSessionHeader {
  const header = parseCreationHeader(value, false);
  if (header.id !== hostSessionId || header.parentSession !== undefined || header.origin === "subagent") {
    throw new Error("Carrier requires its exact native root creation identity");
  }
  return header;
}

export function sessionCarriers(session: ProjectSession): readonly ProjectSessionCarrier[] {
  return session.carriers ?? [{ sequence: 1, hostSessionId: session.hostSessionId, isCurrent: true,
    sourceLifecycle: session.sourceLifecycle,
    ...(session.ownedLifecycle === undefined ? {} : { ownedLifecycle: session.ownedLifecycle, header: session.ownedLifecycle.rootHeader }) }];
}

export function currentCarrier(session: ProjectSession): ProjectSessionCarrier {
  const carriers = sessionCarriers(session), current = carriers.filter(carrier => carrier.isCurrent);
  if (current.length !== 1) throw new Error("Project session must have exactly one current carrier");
  return current[0]!;
}

export function projectCurrentCarrier(session: ProjectSession): ProjectSession {
  const carrier = currentCarrier(session), next = { ...session, carriers: sessionCarriers(session),
    hostSessionId: carrier.hostSessionId, sourceLifecycle: carrier.sourceLifecycle };
  if (carrier.ownedLifecycle === undefined) delete next.ownedLifecycle;
  else next.ownedLifecycle = carrier.ownedLifecycle;
  return next;
}

export function requireSession(record: PersistedProjectRecord, sessionId: string): ProjectSession {
  const session = record.sessions.find(row => row.id === sessionId);
  if (session === undefined) throw new Error("Project session not found: " + record.project.id + "/" + sessionId);
  return session;
}

export function requireCarrier(session: ProjectSession, hostSessionId: string): ProjectSessionCarrier {
  const carrier = sessionCarriers(session).find(row => row.hostSessionId === hostSessionId);
  if (carrier === undefined) throw new Error("Host is not a carrier of this Project session: " + hostSessionId);
  return carrier;
}

/** 内部 owner 算法临时使用原段投影；它绝不作为当前入口 DTO 发布。 */
export function sessionAtCarrier(session: ProjectSession, carrier: ProjectSessionCarrier): ProjectSession {
  const next = { ...session, hostSessionId: carrier.hostSessionId, sourceLifecycle: carrier.sourceLifecycle };
  if (carrier.ownedLifecycle === undefined) delete next.ownedLifecycle;
  else next.ownedLifecycle = carrier.ownedLifecycle;
  return next;
}

export function copyCarrier(carrier: ProjectSessionCarrier): ProjectSessionCarrier {
  return { ...carrier, sourceLifecycle: copySourceLifecycle(carrier.sourceLifecycle),
    ...(carrier.header === undefined ? {} : { header: { ...carrier.header } }),
    ...(carrier.closed === undefined ? {} : { closed: { ...carrier.closed } }),
    ...(carrier.ownedLifecycle === undefined ? {} : { ownedLifecycle: copyOwnedLifecycle(carrier.ownedLifecycle) }) };
}

export function carrierMembership(project: Project, session: ProjectSession, carrier: ProjectSessionCarrier): ProjectCarrierMembership {
  return { project: copyProject(project), session: copySession(session), projectSessionId: session.id, carrier: copyCarrier(carrier) };
}

export function validateCarriers(session: ProjectSession): void {
  const carriers = sessionCarriers(session); currentCarrier(session);
  for (const [index, carrier] of carriers.entries()) {
    if (carrier.sequence !== index + 1) throw new Error("Carrier sequence must retain original contiguous order");
    if (carrier.header !== undefined) carrierHeader(carrier.header, carrier.hostSessionId);
    const root = sessionAtCarrier(session, carrier);
    validateOwnedMembers(root); validateOwnedLifecycle(root);
    if (carrier.header !== undefined && carrier.ownedLifecycle !== undefined
      && !sameOwnedLifecycleHeader(carrier.header, carrier.ownedLifecycle.rootHeader)) throw new Error("Carrier and owned creation identities conflict");
  }
}

export function archiveCarriers(session: ProjectSession, proofs: readonly { readonly hostSessionId: string; readonly ownedLifecycle: SessionOwnedLifecycle }[]): ProjectSession {
  const expected = sessionCarriers(session).filter(carrier => carrier.sourceLifecycle.kind === "available");
  const supplied = new Map(proofs.map(proof => [proof.hostSessionId, proof.ownedLifecycle]));
  if (supplied.size !== proofs.length || supplied.size !== expected.length || expected.some(carrier => !supplied.has(carrier.hostSessionId))) {
    throw new Error("Archive proof must cover the complete exact carrier roster");
  }
  return projectCurrentCarrier({ ...session, carriers: sessionCarriers(session).map(carrier => {
    const proof = supplied.get(carrier.hostSessionId);
    if (proof === undefined) return carrier;
    const ownedLifecycle = mergeOwnedLifecycle(sessionAtCarrier(session, carrier), proof);
    if (carrier.header !== undefined && !sameOwnedLifecycleHeader(carrier.header, ownedLifecycle.rootHeader)) throw new Error("Carrier and archive creation identities conflict");
    return { ...carrier, ownedLifecycle, header: carrier.header ?? ownedLifecycle.rootHeader };
  }) });
}

export function ownedMemberIds(session: ProjectSession): string[] {
  return [...new Set(sessionCarriers(session).flatMap(carrier => {
    const lifecycle = carrier.sourceLifecycle;
    return [...(carrier.ownedLifecycle?.members.map((member) => String(member.header.id)) ?? []),
      ...(lifecycle.kind === "available" ? [] : (lifecycle.ownedDeletion?.members.map((member) => String(member.header.id)) ?? []))];
  }))];
}

export function validateOwnedSourceClaims(sessions: readonly ProjectSession[]): void {
  const ids = new Set<string>();
  for (const session of sessions) for (const carrier of sessionCarriers(session)) {
    if (ids.has(carrier.hostSessionId)) throw new Error("Duplicate Project source: " + carrier.hostSessionId);
    ids.add(carrier.hostSessionId);
  }
  for (const session of sessions) for (const preparation of session.mainPreparations ?? []) {
    if (session.role !== "main") throw new Error("Only a main session can own preparations");
    const predecessor = sessionCarriers(session).find(carrier => carrier.hostSessionId === preparation.fromHeader.id);
    if (predecessor?.header === undefined || !sameOwnedLifecycleHeader(predecessor.header, preparation.fromHeader)) throw new Error("Prepared predecessor identity is not an exact retained carrier");
    if (preparation.state === "committed") {
      const carrier = sessionCarriers(session).find(carrier => carrier.hostSessionId === preparation.toHostSessionId);
      if (preparation.toHeader === undefined || carrier?.header === undefined || !sameOwnedLifecycleHeader(carrier.header, preparation.toHeader) || preparation.sourceLifecycle !== undefined) throw new Error("Committed preparation requires its exact carrier");
      continue;
    }
    if (ids.has(preparation.toHostSessionId)) throw new Error("Prepared native host is already claimed: " + preparation.toHostSessionId);
    ids.add(preparation.toHostSessionId);
    if (preparation.sourceLifecycle !== undefined) {
      if (preparation.toHeader === undefined) throw new Error("Preparation cleanup requires actual creation identity");
      validateOwnedMembers({ hostSessionId: preparation.toHostSessionId, sourceLifecycle: preparation.sourceLifecycle });
      if (preparation.sourceLifecycle.kind !== "available") for (const member of preparation.sourceLifecycle.ownedDeletion?.members ?? []) {
        if (ids.has(member.header.id)) throw new Error("Prepared owned member conflicts with another source: " + member.header.id);
        ids.add(member.header.id);
      }
    }
  }
  for (const session of sessions) {
    const local = new Set<string>();
    for (const carrier of sessionCarriers(session)) for (const id of ownedMemberIds(sessionAtCarrier({ ...session, carriers: [carrier] }, carrier))) {
      if (local.has(id)) throw new Error("Owned member belongs to more than one carrier: " + id);
      if (ids.has(id)) throw new Error("Owned member conflicts with another Project source: " + id);
      ids.add(id); local.add(id);
    }
  }
}

export function validateCurrentConsistency(record: PersistedProjectRecord): void {
  validateSessionConsistency(record.project, record.sessions);
  for (const session of record.sessions) {
    validateCarriers(session);
  }
  validateOwnedSourceClaims(record.sessions);
}

export function validateSessionConsistency(project: Project, sessions: ProjectSession[]): void {
  const sessionIds = new Set<string>();
  const hostSessionIds = new Set<string>();
  const mainSessions = sessions.filter((session) => session.role === "main");
  const memorySessions = sessions.filter((session) => session.role === "memory");
  if (sessions.filter(session => session.role === "session-manager").length > 1) throw new Error("Project has multiple session managers");
  for (const session of sessions) {
    if (sessionIds.has(session.id)) {
      throw new Error("Duplicate project session id in local record: " + session.id);
    }
    sessionIds.add(session.id);
    for (const carrier of sessionCarriers(session)) {
      if (hostSessionIds.has(carrier.hostSessionId)) throw new Error("Duplicate host session id in local record: " + carrier.hostSessionId);
      hostSessionIds.add(carrier.hostSessionId);
    }
  }
  if (mainSessions.length > 1) throw new Error("Project has multiple main sessions: " + project.id);
  if (memorySessions.length > 1) throw new Error("Project has multiple memory sessions: " + project.id);
  if (project.mainSessionId === undefined && mainSessions.length === 0) return;
  if (
    project.mainSessionId === undefined
    || mainSessions.length !== 1
    || mainSessions[0]?.id !== project.mainSessionId
  ) {
    throw new Error("Project main session binding is inconsistent: " + project.id);
  }
}

export function validateOwnedRecordClaims(records: readonly PersistedProjectRecord[], replacement: PersistedProjectRecord): void {
  validateCurrentConsistency(replacement);
  const sessions = records.flatMap(record => record.project.id === replacement.project.id ? replacement.sessions : record.sessions);
  validateOwnedSourceClaims(sessions);
}

export function applyProjectPatch(project: Project, patch: ProjectPatch): Project {
  if (patch.name === undefined && patch.workspace === undefined) {
    throw new Error("Project patch must update at least one field");
  }
  const next = touchProject(project, new Date().toISOString());
  if (patch.name !== undefined) next.name = requiredText(patch.name, "project name");
  if (patch.workspace !== undefined) {
    if (patch.workspace === null) {
      delete next.workspace;
    } else {
      next.workspace = copyWorkspace(patch.workspace);
    }
  }
  return next;
}

export function applySessionPatch(session: ProjectSession, patch: ProjectSessionPatch): ProjectSession {
  if (patch.title === undefined && patch.archived === undefined) {
    throw new Error("Project session patch must update at least one field");
  }
  const next: ProjectSession = {
    ...session,
    revision: session.revision + 1,
    updatedAt: new Date().toISOString(),
  };
  if (patch.title !== undefined) next.title = requiredText(patch.title, "project session title");
  if (patch.archived !== undefined) {
    next.archived = booleanValue(patch.archived, "project session archived");
  }
  return next;
}

export function touchProject(project: Project, now: string): Project {
  return { ...project, revision: project.revision + 1, updatedAt: now };
}

export function withProject(
  record: PersistedProjectRecord,
  project: Project,
): PersistedProjectRecord {
  return { ...record, project };
}

export function appendSession(record: PersistedProjectRecord, session: ProjectSession): PersistedProjectRecord {
  return { ...record, sessions: [...record.sessions, session] };
}

export function withSession(
  record: PersistedProjectRecord,
  session: ProjectSession,
): PersistedProjectRecord {
  const projected = projectCurrentCarrier(session);
  const sessions = record.sessions.map((candidate) => candidate.id === projected.id ? projected : candidate);
  return { ...record, sessions };
}

export function withOwnedLifecycleSession(record: PersistedProjectRecord, session: ProjectSession): PersistedProjectRecord {
  return withSession(record, session);
}

export function withDeletionSession(record: PersistedProjectRecord, session: ProjectSession): PersistedProjectRecord {
  const synced = syncCarrierAtHost(session);
  const next = withSession(record, synced);
  validateOwnedMembers(session);
  validateOwnedLifecycle(session);
  validateOwnedSourceClaims(next.sessions);
  return next;
}

export function removeSession(record: PersistedProjectRecord, sessionId: string): PersistedProjectRecord {
  if (!record.sessions.some((session) => session.id === sessionId)) {
    throw new Error("Project session not found: " + sessionId);
  }
  return {
    ...record,
    sessions: record.sessions.filter((session) => session.id !== sessionId),
  };
}

export function recordToRaw(record: PersistedProjectRecord): JsonObject {
  if (record.terminal) {
    return {
      version: RECORD_VERSION,
      terminal: true,
      project: {
        id: record.project.id,
        revision: record.project.revision,
        sourceLifecycle: structuredClone(record.project.sourceLifecycle),
      },
      sources: record.sessions.map(row => ({
        id: row.id,
        role: row.role,
        revision: row.revision,
        carriers: sessionCarriers(row).map(carrierToRaw),
        ...(row.mainPreparations === undefined ? {} : { mainPreparations: structuredClone(row.mainPreparations) }),
      })),
    };
  }
  return {
    version: RECORD_VERSION,
    project: projectToRaw(record.project),
    sessions: record.sessions.map(sessionToRaw),
    ...(record.communicationOperations === undefined ? {} : { communicationOperations: record.communicationOperations }),
  };
}

export function projectToRaw(project: Project): JsonObject {
  const raw: JsonObject = {
    id: project.id,
    name: project.name,
    ...(project.sourceLifecycle === undefined ? {} : { sourceLifecycle: structuredClone(project.sourceLifecycle) }),
    archived: project.archived,
    revision: project.revision,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  if (project.workspace !== undefined) raw.workspace = { path: project.workspace.path };
  if (project.mainSessionId !== undefined) raw.mainSessionId = project.mainSessionId;
  return raw;
}

export function sessionToRaw(session: ProjectSession): JsonObject {
  const carriers = sessionCarriers(session);
  const allDeleted = carriers.every(carrier => carrier.sourceLifecycle.kind === "deleted");
  return {
    id: session.id,
    projectId: session.projectId,
    carriers: carriers.map(carrierToRaw),
    role: session.role,
    ...(session.mainPreparations === undefined ? {} : { mainPreparations: structuredClone(session.mainPreparations) }),
    title: session.title,
    ...(allDeleted ? {} : { archived: session.archived }),
    revision: session.revision,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

export function carrierToRaw(carrier: ProjectSessionCarrier): JsonObject {
  return { sequence: carrier.sequence, hostSessionId: carrier.hostSessionId, isCurrent: carrier.isCurrent,
    sourceLifecycle: copySourceLifecycle(carrier.sourceLifecycle),
    ...(carrier.boundAt === undefined ? {} : { boundAt: carrier.boundAt }),
    ...(carrier.header === undefined ? {} : { header: { ...carrier.header } }),
    ...(carrier.closed === undefined ? {} : { closed: { ...carrier.closed } }),
    ...(carrier.ownedLifecycle === undefined ? {} : { ownedLifecycle: copyOwnedLifecycle(carrier.ownedLifecycle) }) };
}

export function syncCarrierAtHost(session: ProjectSession): ProjectSession {
  const carriers = sessionCarriers(session).map(carrier => {
    if (carrier.hostSessionId !== session.hostSessionId) return carrier;
    const next = { ...carrier, sourceLifecycle: session.sourceLifecycle };
    if (session.ownedLifecycle === undefined) delete (next as { ownedLifecycle?: SessionOwnedLifecycle }).ownedLifecycle;
    else (next as { ownedLifecycle?: SessionOwnedLifecycle }).ownedLifecycle = session.ownedLifecycle;
    return next;
  });
  return projectCurrentCarrier({ ...session, carriers });
}

export function isRemovableEmptyProject(record: PersistedProjectRecord): boolean {
  return record.version === RECORD_VERSION
    && !record.terminal
    && record.project.sourceLifecycle === undefined
    && record.sessions.length === 0
    && record.communicationOperations === undefined;
}

export function membershipsFromRecords(records: PersistedProjectRecord[]): ProjectMembership[] {
  return records
    .flatMap((record) =>
      operationalSessions(record).map((session) => ({
        project: copyProject(record.project),
        session: copySession(session),
      })),
    )
    .sort((left, right) => {
      const projectOrder = left.project.createdAt.localeCompare(right.project.createdAt);
      return projectOrder === 0
        ? left.session.createdAt.localeCompare(right.session.createdAt)
        : projectOrder;
    });
}

export function findMembership(
  records: PersistedProjectRecord[],
  hostSessionId: string,
): ProjectMembership | undefined {
  for (const record of records) {
    const session = record.sessions.find((candidate) => candidate.hostSessionId === hostSessionId);
    if (session !== undefined) return { project: record.project, session };
  }
  return undefined;
}

export function findRecord(
  records: PersistedProjectRecord[],
  projectId: ProjectId,
): PersistedProjectRecord | undefined {
  return records.find((record) => record.project.id === projectId);
}

export function sameSessionRoster(
  sessions: readonly ProjectSession[],
  expected: readonly ProjectSessionRosterEntry[],
): boolean {
  if (new Set(expected.map(row => row.id)).size !== expected.length) {
    const roots = sessions.flatMap(session => sessionCarriers(session).map(carrier => ({ session, carrier })));
    const byHost = new Map(expected.map(row => [row.id + ":" + row.hostSessionId, row]));
    return roots.length === expected.length && byHost.size === expected.length && roots.every(({ session, carrier }) => {
      const row = byHost.get(session.id + ":" + carrier.hostSessionId);
      return row !== undefined && row.role === session.role && row.archived === session.archived;
    });
  }
  if (sessions.length !== expected.length) return false;
  const byId = new Map(expected.map((session) => [session.id, session]));
  if (byId.size !== expected.length) return false;
  return sessions.every((session) => {
    const candidate = byId.get(session.id);
    return candidate !== undefined
      && candidate.hostSessionId === session.hostSessionId
      && candidate.role === session.role
      && candidate.archived === session.archived
      && (candidate.carrierHostSessionIds === undefined ? sessionCarriers(session).length === 1
        : JSON.stringify(candidate.carrierHostSessionIds) === JSON.stringify(sessionCarriers(session).map(carrier => carrier.hostSessionId)));
  });
}

export function recordSnapshot(record: PersistedProjectRecord): ProjectRecordSnapshot {
  return {
    project: copyProject(record.project),
    sessions: record.sessions.map(copySession),
  };
}

export function copyProject(project: Project): Project {
  const copy: Project = { ...project, ...(project.sourceLifecycle === undefined ? {} : { sourceLifecycle: structuredClone(project.sourceLifecycle) }) };
  if (project.workspace !== undefined) copy.workspace = copyWorkspace(project.workspace);
  return copy;
}

export function copySession(session: ProjectSession): ProjectSession {
  const current = syncCarrierAtHost(session);
  return projectCurrentCarrier({ ...current, ...(current.mainPreparations === undefined ? {} : { mainPreparations: structuredClone(current.mainPreparations) }), carriers: sessionCarriers(current).map(copyCarrier) });
}

export function copySessionSource(session: ProjectSession, carrier: ProjectSessionCarrier = currentCarrier(session)): ProjectSessionSource {
  const { id, projectId, role, title, revision, createdAt, updatedAt } = session;
  const hostSessionId = carrier.hostSessionId;
  return { id, projectId, hostSessionId, role, title, revision, createdAt, updatedAt,
    projectSessionId: id, carrierSequence: carrier.sequence, isCurrentCarrier: carrier.isCurrent,
    sourceLifecycle: copySourceLifecycle(carrier.sourceLifecycle),
    ...(carrier.header === undefined ? {} : { header: { ...carrier.header } }),
    ...(carrier.ownedLifecycle === undefined ? {} : { ownedLifecycle: copyOwnedLifecycle(carrier.ownedLifecycle) }) };
}

export function copyMembership(membership: ProjectMembership): ProjectMembership {
  return { project: copyProject(membership.project), session: copySession(membership.session) };
}

export function operationalSessions(record: PersistedProjectRecord): ProjectSession[] {
  if (record.project.sourceLifecycle !== undefined) return [];
  return record.sessions.filter((session) => session.sourceLifecycle.kind === "available" && currentCarrier(session).closed === undefined);
}

export function lifecycleSessions(record: PersistedProjectRecord): ProjectSession[] {
  return record.sessions.filter(session => sessionCarriers(session).some(carrier => carrier.sourceLifecycle.kind === "available"));
}

export function retainedSources(record: PersistedProjectRecord): ProjectSessionSource[] {
  return record.sessions.flatMap(session => sessionCarriers(session).map(carrier =>
    ({ ...copySessionSource(session, carrier), ...(record.project.sourceLifecycle === undefined ? {} : { projectDeletion: true as const }) })));
}

export function requireDeletionSession(record: PersistedProjectRecord, input: ExecutionSourceDeletionInput): ProjectSession {
  revisionValue(input.expectedRevision, "source deletion expected revision");
  const session = record.sessions.find((candidate) => candidate.id === input.sessionId);
  if (session === undefined) throw new Error("Project session not found: " + input.projectId + "/" + input.sessionId);
  if (!input.projectDeletion && session.role !== "execution") throw new Error("Source deletion requires an execution session");
  if (input.projectDeletion ? record.project.sourceLifecycle === undefined : record.project.sourceLifecycle !== undefined) throw new Error("Source deletion is owned by a different project action");
  const hostSessionId = carrierHostInput(input) ?? (sessionCarriers(session).length === 1 ? session.hostSessionId : undefined);
  if (hostSessionId === undefined) throw new Error("Multi-carrier deletion requires carrierHostSessionId");
  return sessionAtCarrier(session, requireCarrier(session, hostSessionId));
}

export function carrierHostInput(input: { readonly carrierHostSessionId?: string; readonly hostSessionId?: string }): string | undefined {
  if (input.carrierHostSessionId !== undefined && input.hostSessionId !== undefined && input.carrierHostSessionId !== input.hostSessionId) {
    throw new Error("Conflicting carrier host identities");
  }
  return input.carrierHostSessionId ?? input.hostSessionId;
}

export function groupProjectDeletionSessions(record: PersistedProjectRecord, supplied: readonly ProjectSession[]): readonly ProjectSession[] {
  if (new Set(supplied.map(row => row.id)).size === supplied.length) return supplied;
  const roots = record.sessions.flatMap(session => sessionCarriers(session).map(carrier => ({ session, carrier })));
  const byHost = new Map(supplied.map(row => [row.id + ":" + row.hostSessionId, row]));
  if (roots.length !== supplied.length || byHost.size !== supplied.length
    || roots.some(({ session, carrier }) => {
      const row = byHost.get(session.id + ":" + carrier.hostSessionId);
      return row === undefined || row.revision !== session.revision || row.role !== session.role;
    })) throw new Error("Project deletion requires the complete exact carrier roster");
  return record.sessions.map(session => projectCurrentCarrier({ ...session, carriers: sessionCarriers(session).map(carrier => {
    const row = byHost.get(session.id + ":" + carrier.hostSessionId)!;
    return { ...carrier, sourceLifecycle: row.sourceLifecycle };
  }) }));
}

export function parseTerminalRecord(raw: JsonObject, projectId: string): PersistedProjectRecord {
  const p = objectValue(raw.project, "terminal project"), life = parseProjectSourceLifecycle(p.sourceLifecycle);
  if (p.id !== projectId || life.kind !== "deleted") throw new Error("Invalid terminal project identity");
  const revision = revisionValue(p.revision, "terminal revision"), time = life.deletedAt;
  const project: Project = { id: projectId, name: DELETED_SOURCE_TITLE, revision, archived: false, createdAt: life.requestedAt, updatedAt: time, sourceLifecycle: life };
  const sessions = arrayValue(raw.sources, "terminal sources").map((value): ProjectSession => {
    const row = objectValue(value, "terminal source"), role = row.role;
    if (role !== "main" && role !== "execution" && role !== "memory" && role !== "session-manager") throw new Error("Invalid terminal role");
    if ("hostSessionId" in row || "ownedDeletion" in row) throw new Error("Terminal carrier record cannot contain legacy host truth");
    const carriers = arrayValue(row.carriers, "terminal carriers").map(parseCarrier), first = carriers[0];
    if (first === undefined || carriers.some(carrier => carrier.sourceLifecycle.kind !== "deleted")) throw new Error("Terminal carrier source is not deleted");
    const session = projectCurrentCarrier({ id: safeIdentifier(stringValue(row.id, "terminal binding"), "terminal binding"), projectId,
      hostSessionId: first.hostSessionId, sourceLifecycle: first.sourceLifecycle, carriers, role,
      ...(row.mainPreparations === undefined ? {} : { mainPreparations: parseMainPreparations(row.mainPreparations) }),
      revision: revisionValue(row.revision, "terminal source revision"), title: DELETED_SOURCE_TITLE, archived: false, createdAt: life.requestedAt, updatedAt: time });
    validateCarriers(session); if ((session.mainPreparations ?? []).some(preparation => preparation.state !== "committed" && preparation.sourceLifecycle?.kind !== "deleted")) throw new Error("Terminal preparation source is not deleted"); return session;
  });
  if (new Set(sessions.map(row => row.id)).size !== sessions.length || new Set(sessions.map(row => row.hostSessionId)).size !== sessions.length) throw new Error("Duplicate terminal source");
  validateOwnedSourceClaims(sessions);
  return { version: RECORD_VERSION, terminal: true, project, sessions };
}

export function parseMainPreparations(value: unknown): readonly MainCarrierPreparation[] {
  const ids = new Set<string>();
  return arrayValue(value, "main preparations").map(value => {
    const row = ownedObject(value, ["attemptId", "fromHeader", "toHostSessionId", "toHeader", "state", "createdAt", "updatedAt", "retirement", "sourceLifecycle"], "main preparation");
    const attemptId = requiredText(stringValue(row.attemptId, "attempt id"), "attempt id");
    if (ids.has(attemptId)) throw new Error("Duplicate main preparation attempt"); ids.add(attemptId);
    const state = row.state;
    if (state !== "unpublished" && state !== "committed" && state !== "abandoned") throw new Error("Invalid main preparation state");
    if (row.retirement !== undefined && (row.retirement !== "confirmed" || state !== "abandoned")) throw new Error("Invalid preparation retirement");
    const toHostSessionId = requiredText(stringValue(row.toHostSessionId, "prepared host id"), "prepared host id");
    return { attemptId, fromHeader: parseCreationHeader(row.fromHeader, false), toHostSessionId, state,
      ...(row.toHeader === undefined ? {} : { toHeader: carrierHeader(parseCreationHeader(row.toHeader, false), toHostSessionId) }),
      ...(row.retirement === "confirmed" ? { retirement: "confirmed" as const } : {}),
      ...(row.sourceLifecycle === undefined ? {} : { sourceLifecycle: parseSourceLifecycle(row.sourceLifecycle) }),
      createdAt: requiredText(stringValue(row.createdAt, "preparation createdAt"), "preparation createdAt"),
      updatedAt: requiredText(stringValue(row.updatedAt, "preparation updatedAt"), "preparation updatedAt") };
  });
}

export function hasClaimedHost(records: readonly PersistedProjectRecord[], hostSessionId: string): boolean {
  return records.some(record => record.sessions.some(session => sessionCarriers(session).some(carrier => carrier.hostSessionId === hostSessionId)
    || ownedMemberIds(session).includes(hostSessionId) || (session.mainPreparations ?? []).some(preparation => preparation.toHostSessionId === hostSessionId || (preparation.sourceLifecycle !== undefined && preparation.sourceLifecycle.kind !== "available" && preparation.sourceLifecycle.ownedDeletion?.members.some(member => member.header.id === hostSessionId)))));
}

export function applyProjectArchiveLifecycles(
  record: PersistedProjectRecord,
  archived: boolean,
  ownedLifecycles: readonly import("./records-types.ts").ProjectOwnedLifecycleEntry[],
  now: string,
): PersistedProjectRecord {
  // 恢复项目只释放未被单独归档的 root，不改独立归档位或其已存身份。
  const roots = lifecycleSessions(record).filter((session) => archived || !session.archived);
  const expected = roots.flatMap(session => sessionCarriers(session).filter(carrier => carrier.sourceLifecycle.kind === "available")
    .map(carrier => ({ session, carrier })));
  const supplied = new Map(ownedLifecycles.map(entry => {
    const session = requireSession(record, entry.sessionId);
    const host = carrierHostInput(entry) ?? (sessionCarriers(session).length === 1 ? session.hostSessionId : undefined);
    if (host === undefined) throw new Error("Multi-carrier archive requires exact carrier host identities");
    return [entry.sessionId + ":" + host, entry.ownedLifecycle] as const;
  }));
  if (supplied.size !== ownedLifecycles.length || supplied.size !== expected.length
    || expected.some(({ session, carrier }) => !supplied.has(session.id + ":" + carrier.hostSessionId))) {
    throw new Error("Owned lifecycle must cover the exact project root set");
  }
  let next = record;
  for (const current of roots) {
    const session = archiveCarriers(current, sessionCarriers(current).filter(carrier => carrier.sourceLifecycle.kind === "available")
      .map(carrier => ({ hostSessionId: carrier.hostSessionId, ownedLifecycle: supplied.get(current.id + ":" + carrier.hostSessionId)! })));
    next = withOwnedLifecycleSession(next, { ...session, revision: current.revision + 1, updatedAt: now });
  }
  return next;
}

export function applyProjectBeginDeletion(
  record: PersistedProjectRecord,
  input: { expectedRevision: number; sessions: readonly ProjectSession[]; preparations?: readonly import("./records-types.ts").ProjectPreparationDeletionGroup[] },
  now: string,
): PersistedProjectRecord {
  const proposedSessions = groupProjectDeletionSessions(record, input.sessions);
  if (record.project.revision !== input.expectedRevision || record.sessions.length !== proposedSessions.length
    || record.sessions.some(current => !proposedSessions.some(row => row.id === current.id && row.hostSessionId === current.hostSessionId && row.revision === current.revision))) {
    throw new Error("Project deletion roster revision conflict");
  }
  const prepared = input.preparations ?? [];
  const roots = record.sessions.flatMap(session => (session.mainPreparations ?? []).filter(row => row.state !== "committed").map(preparation => ({ session, preparation })));
  if (prepared.length !== roots.length || new Set(prepared.map(row => row.hostSessionId)).size !== roots.length
    || roots.some(({ session, preparation }) => !prepared.some(row => row.sessionId === session.id && row.attemptId === preparation.attemptId && row.hostSessionId === preparation.toHostSessionId))) {
    throw new Error("Project deletion requires the complete exact preparation roster");
  }
  let next = record;
  for (const supplied of proposedSessions) {
    const current = record.sessions.find(row => row.id === supplied.id)!;
    const carriers = sessionCarriers(current);
    if (carriers.length > 1) {
      if (supplied.carriers === undefined || supplied.carriers.length !== carriers.length
        || carriers.some((carrier, index) => supplied.carriers![index]?.hostSessionId !== carrier.hostSessionId
          || supplied.carriers![index]?.sequence !== carrier.sequence || supplied.carriers![index]?.isCurrent !== carrier.isCurrent)) {
        throw new Error("Project deletion requires the complete exact carrier roster");
      }
      const session = projectCurrentCarrier({ ...current, revision: current.revision + 1, updatedAt: now,
        carriers: carriers.map((carrier, index) => {
          if (carrier.sourceLifecycle.kind === "deleted") return carrier;
          const proposed = supplied.carriers![index]!.sourceLifecycle;
          if (proposed.kind !== "deleting" && proposed.kind !== "partial") throw new Error("Missing exact project carrier deletion group");
          const prior = carrier.sourceLifecycle;
          return { ...carrier, sourceLifecycle: { ...copySourceLifecycle(prior.kind === "available" ? proposed : prior), scheduleDeletion: true } as ProjectSessionSourceLifecycle };
        }) });
      next = withSession(next, session);
      continue;
    }
    if (current.sourceLifecycle.kind === "deleted") continue;
    const prior = current.sourceLifecycle, proposed = supplied.sourceLifecycle;
    if (proposed.kind !== "deleting" && proposed.kind !== "partial") throw new Error("Missing exact project deletion group");
    const session: ProjectSession = { ...current, revision: current.revision + 1, updatedAt: now, sourceLifecycle:
      prior.kind === "available" ? { ...copySourceLifecycle(proposed), scheduleDeletion: true } as ProjectSessionSourceLifecycle
        : { ...copySourceLifecycle(prior), scheduleDeletion: true } as ProjectSessionSourceLifecycle };
    next = withDeletionSession(next, session);
  }
  for (const supplied of prepared) {
    const current = requireSession(next, supplied.sessionId), original = current.mainPreparations!.find(row => row.attemptId === supplied.attemptId)!;
    const prior = original.sourceLifecycle ?? { kind: "available" as const };
    if (prior.kind === "deleted") continue;
    const proposed = supplied.sourceLifecycle;
    if (proposed.kind !== "deleting" && proposed.kind !== "partial") throw new Error("Missing exact preparation deletion group");
    const header = supplied.header === undefined ? original.toHeader : carrierHeader(supplied.header, original.toHostSessionId);
    if (original.toHeader !== undefined && header !== undefined && !sameOwnedLifecycleHeader(original.toHeader, header)) throw new Error("Prepared creation identity changed");
    if (header === undefined) throw new Error("Preparation deletion requires actual creation identity");
    const preparation: MainCarrierPreparation = { ...original, toHeader: header, updatedAt: now, sourceLifecycle: { ...copySourceLifecycle(prior.kind === "available" ? proposed : prior), scheduleDeletion: true } as ProjectSessionSourceLifecycle };
    const session = { ...current, revision: current.revision + 1, updatedAt: now, mainPreparations: current.mainPreparations!.map(row => row.attemptId === preparation.attemptId ? preparation : row) };
    next = withSession(next, session);
  }
  const project: Project = { ...record.project, revision: record.project.revision + 1, updatedAt: now,
    sourceLifecycle: { kind: "deleting", requestedAt: now, updatedAt: now, progress: {} } };
  return withProject(next, project);
}

export function applyProjectCompleteDeletion(
  record: PersistedProjectRecord,
  projectId: string,
  now: string,
): PersistedProjectRecord {
  const prior = record.project.sourceLifecycle;
  if (prior === undefined || prior.kind === "deleted" || prior.progress.projectFiles === undefined
    || record.sessions.some(row => sessionCarriers(row).some(carrier => carrier.sourceLifecycle.kind !== "deleted")
      || (row.mainPreparations ?? []).some(preparation => preparation.state !== "committed" && preparation.sourceLifecycle?.kind !== "deleted"))) {
    throw new Error("Project deletion owners are not complete");
  }
  const revision = record.project.revision + 1;
  const raw: JsonObject = {
    version: RECORD_VERSION,
    terminal: true,
    project: { id: projectId, revision, sourceLifecycle: { kind: "deleted", requestedAt: prior.requestedAt, deletedAt: now } },
    sources: record.sessions.map(row => ({
      id: row.id,
      role: row.role,
      revision: Math.max(revision, row.revision + 1),
      carriers: sessionCarriers(row).map(carrierToRaw),
      ...(row.mainPreparations === undefined ? {} : { mainPreparations: structuredClone(row.mainPreparations) }),
    })),
  };
  return parseTerminalRecord(raw, projectId);
}
