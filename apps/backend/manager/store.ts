import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type {
  CreateWorkItemRequest,
  DependencyRequest,
  FlatWorkItem,
  ManagerDashboardResponse,
  ManagerEvent,
  ManagerMetrics,
  ManagerState,
  UpdateWorkItemRequest,
  WorkItem,
  WorkItemSeed,
  WorkItemStatus,
} from "@manager/contracts";
import { priorityOrder, workItemStatuses } from "@manager/contracts";

export interface StoreOptions {
  dataFile?: string;
  now?: () => string;
}

type ItemLocation = {
  item: WorkItem;
  parent: WorkItem | null;
};

type DependencyEdge = {
  blockerId: string;
  blockedId: string;
};

const statusSet = new Set<string>(workItemStatuses);

export function managerDataFile(): string {
  return process.env.MANAGER_DATA_FILE?.length
    ? process.env.MANAGER_DATA_FILE
    : path.join(resolveRepoRoot(), ".data", "manager.json");
}

export async function readManagerState(options: StoreOptions = {}): Promise<ManagerState> {
  const dataFile = options.dataFile ?? managerDataFile();
  try {
    return parseState(await readFile(dataFile, "utf8"));
  } catch (error) {
    if (isMissingFile(error)) {
      const seeded = seedManagerState(options.now?.() ?? new Date().toISOString());
      await writeManagerState(seeded, { ...options, dataFile });
      return seeded;
    }
    throw error;
  }
}

export async function writeManagerState(state: ManagerState, options: StoreOptions = {}): Promise<void> {
  normalizeCaseNumbers(state);
  normalizeExpandedState(state);
  normalizeDependencyGraph(state);
  validateState(state);
  const dataFile = options.dataFile ?? managerDataFile();
  await mkdir(path.dirname(dataFile), { recursive: true });
  const tempFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempFile, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(tempFile, dataFile);
}

export async function resetManagerState(options: StoreOptions = {}): Promise<ManagerState> {
  const now = options.now?.() ?? new Date().toISOString();
  const state = seedManagerState(now);
  appendEvent(state, "state_reset", null, "manager state reset");
  await writeManagerState(state, options);
  return state;
}

export async function getDashboard(options: StoreOptions = {}): Promise<ManagerDashboardResponse> {
  const state = await readManagerState(options);
  return buildDashboard(state);
}

export async function createWorkItem(
  input: CreateWorkItemRequest,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const knownIds = collectIds(state.workItems);
    const item = makeItem(input, now, knownIds, state.caseCounters);
    if (input.parentId !== undefined) {
      const parent = findItem(state, input.parentId).item;
      parent.children.push(item);
      parent.updatedAt = now;
    } else {
      state.workItems.push(item);
    }
    normalizeDependencyGraph(state);
    validateState(state);
    const event = appendEvent(state, "work_item_created", item.id, `${itemCaseKey(item)} created`);
    return { state, item, event };
  }, now);
}

export async function updateWorkItem(
  input: UpdateWorkItemRequest,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const location = findItem(state, input.workItemId);
    const item = location.item;
    if (input.name !== undefined) {
      item.name = requiredText(input.name, "name");
    }
    if (input.type !== undefined) {
      const nextType = normalizeType(input.type);
      if (nextType !== item.type) {
        item.type = nextType;
        item.caseNumber = nextCaseNumber(state.caseCounters, nextType);
      }
    }
    if (input.assignee !== undefined) {
      item.assignee = cleanNullableText(input.assignee);
    }
    if (input.priority !== undefined) {
      item.priority = requiredText(input.priority, "priority");
    }
    if (input.expanded !== undefined) {
      item.expanded = input.expanded;
    }
    if (input.scope !== undefined) {
      item.scope = requiredText(input.scope, "scope");
    }
    if (input.boundary !== undefined) {
      item.boundary = requiredText(input.boundary, "boundary");
    }
    if (input.goal !== undefined) {
      item.goal = requiredText(input.goal, "goal");
    }
    if (input.definition !== undefined) {
      item.definition = requiredText(input.definition, "definition");
    }
    if (input.closingContext !== undefined) {
      item.closingContext = cleanOptionalText(input.closingContext);
    }
    if (input.children !== undefined) {
      const replacedIds = new Set([item.id, ...flattenChildren(item).map((child) => child.id)]);
      const knownIds = collectIds(state.workItems).filter((id) => !replacedIds.has(id));
      item.children = input.children.map((seed) => makeItem(seed, now, knownIds, state.caseCounters));
    }
    if (input.blocks !== undefined || input.blockedBy !== undefined) {
      replaceDependencies(state, item.id, {
        blocks: input.blocks,
        blockedBy: input.blockedBy,
      });
    }
    if (input.status !== undefined) {
      applyStatus(state, item, input.status);
    }
    touchWithParents(location, now);
    normalizeDependencyGraph(state);
    validateState(state);
    const event = appendEvent(state, "work_item_updated", item.id, `${item.id} updated`);
    return { state, item, event };
  }, now);
}

export async function setWorkItemStatus(
  workItemId: string,
  status: WorkItemStatus,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const location = findItem(state, workItemId);
    applyStatus(state, location.item, status);
    touchWithParents(location, now);
    const event = appendEvent(
      state,
      status === "closed" ? "work_item_closed" : "work_item_status_changed",
      workItemId,
      `${workItemId} moved to ${status}`,
    );
    return { state, item: location.item, event };
  }, now);
}

export async function addBlocks(
  input: DependencyRequest,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const item = findItem(state, input.workItemId).item;
    findItem(state, input.targetId);
    replaceDependencies(state, item.id, { blocks: [...item.blocks, input.targetId] });
    normalizeDependencyGraph(state);
    validateState(state);
    const event = appendEvent(state, "dependency_changed", item.id, `${item.id} blocks ${input.targetId}`);
    return { state, item, event };
  }, now);
}

export async function removeBlocks(
  input: DependencyRequest,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const item = findItem(state, input.workItemId).item;
    replaceDependencies(state, item.id, { blocks: item.blocks.filter((id) => id !== input.targetId) });
    normalizeDependencyGraph(state);
    validateState(state);
    const event = appendEvent(state, "dependency_changed", item.id, `${item.id} no longer blocks ${input.targetId}`);
    return { state, item, event };
  }, now);
}

export async function addBlockedBy(
  input: DependencyRequest,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const item = findItem(state, input.workItemId).item;
    findItem(state, input.targetId);
    replaceDependencies(state, item.id, { blockedBy: [...item.blockedBy, input.targetId] });
    normalizeDependencyGraph(state);
    validateState(state);
    const event = appendEvent(state, "dependency_changed", item.id, `${item.id} blocked by ${input.targetId}`);
    return { state, item, event };
  }, now);
}

export async function removeBlockedBy(
  input: DependencyRequest,
  options: StoreOptions = {},
): Promise<{ state: ManagerState; item: WorkItem; event: ManagerEvent }> {
  const now = options.now?.() ?? new Date().toISOString();
  return mutateState(options, (state) => {
    const item = findItem(state, input.workItemId).item;
    replaceDependencies(state, item.id, { blockedBy: item.blockedBy.filter((id) => id !== input.targetId) });
    normalizeDependencyGraph(state);
    validateState(state);
    const event = appendEvent(state, "dependency_changed", item.id, `${item.id} no longer blocked by ${input.targetId}`);
    return { state, item, event };
  }, now);
}

export async function nextWorkItem(options: StoreOptions = {}): Promise<FlatWorkItem | null> {
  const state = await readManagerState(options);
  return buildFlatItems(state)
    .filter((entry) => entry.item.status === "open" && entry.childCount === 0 && entry.blockersResolved)
    .sort(compareFlatItems)[0] ?? null;
}

export function buildDashboard(state: ManagerState): ManagerDashboardResponse {
  const flatItems = buildFlatItems(state);
  return {
    state,
    metrics: managerMetrics(flatItems),
    flatItems,
    workableItems: flatItems.filter((entry) => entry.item.status === "open" && entry.childCount === 0 && entry.blockersResolved).sort(compareFlatItems),
    reviewItems: flatItems.filter((entry) => entry.item.status === "review" && entry.blockersResolved).sort(compareFlatItems),
    inReviewItems: flatItems.filter((entry) => entry.item.status === "in_review" && entry.blockersResolved).sort(compareFlatItems),
    blockedItems: flatItems.filter((entry) => !entry.blockersResolved).sort(compareFlatItems),
  };
}

export function managerMetrics(flatItems: FlatWorkItem[]): ManagerMetrics {
  const countStatus = (status: WorkItemStatus) => flatItems.filter((entry) => entry.effectiveStatus === status).length;
  const leaves = flatItems.filter((entry) => entry.childCount === 0);
  return {
    total: flatItems.length,
    open: countStatus("open"),
    active: countStatus("active"),
    review: countStatus("review"),
    inReview: countStatus("in_review"),
    blocked: flatItems.filter((entry) => !entry.blockersResolved).length,
    closed: countStatus("closed"),
    leafTotal: leaves.length,
    leafClosed: leaves.filter((entry) => entry.effectiveStatus === "closed").length,
    workable: flatItems.filter((entry) => entry.item.status === "open" && entry.childCount === 0 && entry.blockersResolved).length,
  };
}

export function seedManagerState(now: string): ManagerState {
  return {
    version: 1,
    updatedAt: now,
    caseCounters: {},
    workItems: [],
    events: [],
  };
}

function buildFlatItems(state: ManagerState): FlatWorkItem[] {
  const out: FlatWorkItem[] = [];
  const visit = (items: WorkItem[], parent: WorkItem | null, pathEntries: Array<{ id: string; name: string }>, depth: number) => {
    for (const item of items) {
      const path = [...pathEntries, { id: item.id, name: item.name }];
      const childFlat = flattenChildren(item);
      const closedChildCount = childFlat.filter((child) => child.status === "closed" && activeBlockers(state, child).length === 0).length;
      const active = activeBlockers(state, item);
      out.push({
        item,
        parentId: parent?.id ?? null,
        depth,
        path,
        childCount: childFlat.length,
        openChildCount: childFlat.length - closedChildCount,
        closedChildCount,
        blockersResolved: active.length === 0,
        activeBlockers: active,
        unblockImpact: 0,
        effectiveStatus: active.length > 0 ? "blocked" : item.status,
      });
      visit(item.children, item, path, depth + 1);
    }
  };
  visit(state.workItems, null, [], 0);
  for (const entry of out) {
    entry.unblockImpact = activeUnblockImpact(out, entry.item.id);
  }
  return out;
}

function flattenChildren(item: WorkItem): WorkItem[] {
  return item.children.flatMap((child) => [child, ...flattenChildren(child)]);
}

function compareFlatItems(left: FlatWorkItem, right: FlatWorkItem): number {
  return queueClassRank(right.item.type) - queueClassRank(left.item.type)
    || right.unblockImpact - left.unblockImpact
    || priorityRank(right.item.priority) - priorityRank(left.item.priority)
    || left.depth - right.depth
    || left.item.createdAt.localeCompare(right.item.createdAt)
    || left.item.caseNumber - right.item.caseNumber
    || left.item.name.localeCompare(right.item.name);
}

function activeUnblockImpact(entries: FlatWorkItem[], workItemId: string): number {
  const impacted = new Set<string>();
  const pending = activeBlockedDependents(entries, workItemId);
  while (pending.length > 0) {
    const nextId = pending.shift();
    if (nextId === undefined || nextId === workItemId || impacted.has(nextId)) {
      continue;
    }
    impacted.add(nextId);
    pending.push(...activeBlockedDependents(entries, nextId));
  }
  return impacted.size;
}

function activeBlockedDependents(entries: FlatWorkItem[], blockerId: string): string[] {
  return entries
    .filter((entry) => entry.activeBlockers.some((blocker) => blocker.id === blockerId))
    .map((entry) => entry.item.id);
}

function queueClassRank(type: string): number {
  const normalized = type.trim().toUpperCase();
  return normalized === "FIND" || normalized === "SEC" ? 1 : 0;
}

function priorityRank(priority: string): number {
  const normalized = priority.trim().toLowerCase();
  const index = priorityOrder.indexOf(normalized as typeof priorityOrder[number]);
  return index === -1 ? -1 : priorityOrder.length - index;
}

async function mutateState<TResult>(
  options: StoreOptions,
  mutator: (state: ManagerState) => TResult,
  now: string,
): Promise<TResult> {
  const state = await readManagerState(options);
  const result = mutator(state);
  reconcileParentReviewState(state);
  state.updatedAt = now;
  await writeManagerState(state, options);
  return result;
}

function parseState(raw: string): ManagerState {
  const value = JSON.parse(raw) as Partial<ManagerState>;
  if (value.version !== 1 || !Array.isArray(value.workItems) || !Array.isArray(value.events)) {
    throw new Error("manager state file must contain WorkItem schema version 1");
  }
  normalizeCaseNumbers(value as ManagerState);
  normalizeExpandedState(value as ManagerState);
  normalizeDependencyGraph(value as ManagerState);
  validateState(value as ManagerState);
  return value as ManagerState;
}

function validateState(state: ManagerState): void {
  if (state.version !== 1) {
    throw new Error("manager state version must be 1");
  }
  if (!isRecord(state.caseCounters)) {
    throw new Error("manager state caseCounters must be an object");
  }
  const ids = collectIds(state.workItems);
  if (ids.length !== new Set(ids).size) {
    throw new Error("work item ids must be unique");
  }
  const idSet = new Set(ids);
  const caseKeys = new Set<string>();
  for (const item of flattenRoots(state.workItems)) {
    validateItemShape(item);
    const caseKey = itemCaseKey(item);
    if (caseKeys.has(caseKey)) {
      throw new Error(`work item case key ${caseKey} must be unique`);
    }
    caseKeys.add(caseKey);
    if ((state.caseCounters[item.type] ?? 0) < item.caseNumber) {
      throw new Error(`case counter for ${item.type} is behind ${caseKey}`);
    }
    for (const targetId of item.blocks) {
      if (!idSet.has(targetId)) {
        throw new Error(`${item.id} blocks missing work item ${targetId}`);
      }
      if (targetId === item.id) {
        throw new Error(`${item.id} cannot block itself`);
      }
      const target = findItem(state, targetId).item;
      if (!target.blockedBy.includes(item.id)) {
        throw new Error(`${item.id} blocks ${targetId}, but ${targetId} is missing blockedBy ${item.id}`);
      }
    }
    for (const blockerId of item.blockedBy) {
      if (!idSet.has(blockerId)) {
        throw new Error(`${item.id} blockedBy missing work item ${blockerId}`);
      }
      if (blockerId === item.id) {
        throw new Error(`${item.id} cannot be blocked by itself`);
      }
      const blocker = findItem(state, blockerId).item;
      if (!blocker.blocks.includes(item.id)) {
        throw new Error(`${item.id} blockedBy ${blockerId}, but ${blockerId} is missing blocks ${item.id}`);
      }
    }
  }
}

function validateItemShape(item: WorkItem): void {
  requiredText(item.id, "id");
  requiredText(item.name, "name");
  normalizeType(item.type);
  if (!Number.isSafeInteger(item.caseNumber) || item.caseNumber < 1) {
    throw new Error(`${item.id} caseNumber must be a positive integer`);
  }
  if (typeof item.expanded !== "boolean") {
    throw new Error(`${item.id} expanded must be a boolean`);
  }
  if (item.assignee !== null && typeof item.assignee !== "string") {
    throw new Error(`${item.id} assignee must be a string or null`);
  }
  requiredText(item.priority, "priority");
  assertStatus(item.status);
  requiredText(item.scope, "scope");
  requiredText(item.boundary, "boundary");
  requiredText(item.goal, "goal");
  requiredText(item.definition, "definition");
  if (typeof item.closingContext !== "string") {
    throw new Error(`${item.id} closingContext must be a string`);
  }
  if (!Array.isArray(item.blocks)) {
    throw new Error(`${item.id} blocks must be an array`);
  }
  if (!Array.isArray(item.blockedBy)) {
    throw new Error(`${item.id} blockedBy must be an array`);
  }
  if (!Array.isArray(item.children)) {
    throw new Error(`${item.id} children must be an array`);
  }
}

function makeItem(seed: WorkItemSeed, now: string, knownIds: string[], caseCounters: Record<string, number>): WorkItem {
  const id = cleanOptionalText(seed.id ?? "") || uniqueId(knownIds, seed.name);
  if (knownIds.includes(id)) {
    throw new Error(`work item ${id} already exists`);
  }
  knownIds.push(id);
  const type = normalizeType(seed.type);
  const item: WorkItem = {
    id,
    name: requiredText(seed.name, "name"),
    type,
    caseNumber: nextCaseNumber(caseCounters, type),
    expanded: seed.expanded ?? true,
    assignee: cleanNullableText(seed.assignee ?? null),
    priority: requiredText(seed.priority, "priority"),
    status: seed.status ?? "open",
    scope: requiredText(seed.scope, "scope"),
    boundary: requiredText(seed.boundary, "boundary"),
    goal: requiredText(seed.goal, "goal"),
    definition: requiredText(seed.definition, "definition"),
    closingContext: cleanOptionalText(seed.closingContext ?? ""),
    blocks: cleanStringList(seed.blocks ?? []),
    blockedBy: cleanStringList(seed.blockedBy ?? []),
    children: [],
    createdAt: now,
    updatedAt: now,
  };
  assertStatus(item.status);
  item.children = (seed.children ?? []).map((child) => makeItem(child, now, knownIds, caseCounters));
  return item;
}

function applyStatus(state: ManagerState, item: WorkItem, status: WorkItemStatus): void {
  assertStatus(status);
  if (status === "closed") {
    assertCanClose(state, item);
  }
  item.status = status;
}

function assertCanClose(state: ManagerState, item: WorkItem): void {
  const blockers = explicitActiveBlockers(state, item);
  if (blockers.length > 0) {
    throw new Error(`${item.id} cannot close with active blockers: ${blockers.map((blocker) => blocker.id).join(", ")}`);
  }
  const openChildren = flattenChildren(item).filter((child) => child.status !== "closed" || activeBlockers(state, child).length > 0);
  if (openChildren.length > 0) {
    throw new Error(`${item.id} cannot close until child work items close: ${openChildren.map((child) => child.id).join(", ")}`);
  }
  if (cleanOptionalText(item.closingContext).length === 0) {
    throw new Error(`${item.id} cannot close without closing context`);
  }
}

function activeBlockers(state: ManagerState, item: WorkItem): WorkItem[] {
  return uniqueItemsById([
    ...explicitActiveBlockers(state, item),
    ...childBlockers(state, item),
  ]);
}

function explicitActiveBlockers(state: ManagerState, item: WorkItem): WorkItem[] {
  return item.blockedBy
    .map((id) => findItem(state, id).item)
    .filter((blocker) => blocker.status !== "closed");
}

function childBlockers(state: ManagerState, item: WorkItem): WorkItem[] {
  return item.children.filter((child) => child.status !== "closed" || activeBlockers(state, child).length > 0);
}

function uniqueItemsById(items: WorkItem[]): WorkItem[] {
  const seen = new Set<string>();
  const unique: WorkItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    unique.push(item);
  }
  return unique;
}

function reconcileParentReviewState(state: ManagerState): void {
  for (const item of flattenRoots(state.workItems)) {
    if (!shouldStoreAsReviewGate(state, item)) {
      continue;
    }
    item.status = "review";
    appendEvent(state, "work_item_status_changed", item.id, `${item.id} moved to review for review gate tracking`);
  }
}

function shouldStoreAsReviewGate(state: ManagerState, item: WorkItem): boolean {
  if (item.children.length > 0 && (item.status === "open" || item.status === "active")) {
    return true;
  }
  return item.status === "in_review" && activeBlockers(state, item).length > 0;
}

function normalizeCaseNumbers(state: ManagerState): void {
  const rawCounters = (state as ManagerState & { caseCounters?: unknown }).caseCounters;
  const counters = isRecord(rawCounters) ? cleanCaseCounters(rawCounters) : {};
  const used = new Map<string, Set<number>>();
  for (const item of flattenRoots(state.workItems)) {
    item.type = normalizeType(item.type);
    const typedItem = item as WorkItem & { caseNumber?: unknown };
    const numberIsUsable = Number.isSafeInteger(typedItem.caseNumber)
      && Number(typedItem.caseNumber) > 0
      && !hasUsedCaseNumber(used, item.type, Number(typedItem.caseNumber));
    if (numberIsUsable) {
      item.caseNumber = Number(typedItem.caseNumber);
      reserveCaseNumber(counters, used, item.type, item.caseNumber);
    } else {
      item.caseNumber = nextUnusedCaseNumber(counters, used, item.type);
    }
  }
  state.caseCounters = counters;
}

function normalizeExpandedState(state: ManagerState): void {
  for (const item of flattenRoots(state.workItems)) {
    const value = (item as WorkItem & { expanded?: unknown }).expanded;
    item.expanded = typeof value === "boolean" ? value : true;
  }
}

function cleanCaseCounters(raw: Record<string, unknown>): Record<string, number> {
  const counters: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const type = normalizeType(key);
    if (!Number.isSafeInteger(value) || Number(value) < 0) {
      throw new Error(`case counter for ${type} must be a non-negative integer`);
    }
    counters[type] = Math.max(counters[type] ?? 0, Number(value));
  }
  return counters;
}

function nextCaseNumber(counters: Record<string, number>, type: string): number {
  const next = (counters[type] ?? 0) + 1;
  counters[type] = next;
  return next;
}

function nextUnusedCaseNumber(counters: Record<string, number>, used: Map<string, Set<number>>, type: string): number {
  let next = (counters[type] ?? 0) + 1;
  while (hasUsedCaseNumber(used, type, next)) {
    next += 1;
  }
  reserveCaseNumber(counters, used, type, next);
  return next;
}

function reserveCaseNumber(
  counters: Record<string, number>,
  used: Map<string, Set<number>>,
  type: string,
  caseNumber: number,
): void {
  const numbers = used.get(type) ?? new Set<number>();
  numbers.add(caseNumber);
  used.set(type, numbers);
  counters[type] = Math.max(counters[type] ?? 0, caseNumber);
}

function hasUsedCaseNumber(used: Map<string, Set<number>>, type: string, caseNumber: number): boolean {
  return used.get(type)?.has(caseNumber) ?? false;
}

function replaceDependencies(
  state: ManagerState,
  itemId: string,
  updates: { blocks?: string[]; blockedBy?: string[] },
): void {
  const idSet = new Set(collectIds(state.workItems));
  const edges = collectDependencyEdges(state);
  if (updates.blocks !== undefined) {
    const targets = cleanStringList(updates.blocks);
    for (const targetId of targets) {
      assertDependencyTarget(idSet, itemId, targetId);
    }
    for (const key of [...edges]) {
      if (parseEdgeKey(key).blockerId === itemId) {
        edges.delete(key);
      }
    }
    for (const targetId of targets) {
      edges.add(edgeKey({ blockerId: itemId, blockedId: targetId }));
    }
  }
  if (updates.blockedBy !== undefined) {
    const blockers = cleanStringList(updates.blockedBy);
    for (const blockerId of blockers) {
      assertDependencyTarget(idSet, itemId, blockerId);
    }
    for (const key of [...edges]) {
      if (parseEdgeKey(key).blockedId === itemId) {
        edges.delete(key);
      }
    }
    for (const blockerId of blockers) {
      edges.add(edgeKey({ blockerId, blockedId: itemId }));
    }
  }
  writeDependencyEdges(state, [...edges].map(parseEdgeKey));
}

function normalizeDependencyGraph(state: ManagerState): void {
  const edges = [...collectDependencyEdges(state)].map(parseEdgeKey);
  writeDependencyEdges(state, edges);
}

function collectDependencyEdges(state: ManagerState): Set<string> {
  const idSet = new Set(collectIds(state.workItems));
  const edges = new Set<string>();
  for (const item of flattenRoots(state.workItems)) {
    for (const blockedId of cleanStringList(item.blocks)) {
      assertDependencyTarget(idSet, item.id, blockedId);
      edges.add(edgeKey({ blockerId: item.id, blockedId }));
    }
    for (const blockerId of cleanStringList(item.blockedBy)) {
      assertDependencyTarget(idSet, item.id, blockerId);
      edges.add(edgeKey({ blockerId, blockedId: item.id }));
    }
  }
  return edges;
}

function writeDependencyEdges(state: ManagerState, edges: DependencyEdge[]): void {
  const allItems = flattenRoots(state.workItems);
  for (const item of allItems) {
    item.blocks = [];
    item.blockedBy = [];
  }
  for (const edge of edges) {
    const blocker = findItem(state, edge.blockerId).item;
    const blocked = findItem(state, edge.blockedId).item;
    blocker.blocks.push(blocked.id);
    blocked.blockedBy.push(blocker.id);
  }
  for (const item of allItems) {
    item.blocks = cleanStringList(item.blocks).sort();
    item.blockedBy = cleanStringList(item.blockedBy).sort();
  }
}

function edgeKey(edge: DependencyEdge): string {
  return `${edge.blockerId}\u0000${edge.blockedId}`;
}

function parseEdgeKey(key: string): DependencyEdge {
  const [blockerId, blockedId] = key.split("\u0000");
  if (blockerId === undefined || blockedId === undefined) {
    throw new Error("invalid dependency edge");
  }
  return { blockerId, blockedId };
}

function assertDependencyTarget(idSet: Set<string>, sourceId: string, targetId: string): void {
  if (!idSet.has(targetId)) {
    throw new Error(`${sourceId} dependency target ${targetId} was not found`);
  }
  if (sourceId === targetId) {
    throw new Error(`${sourceId} cannot depend on itself`);
  }
}

function findItem(state: ManagerState, workItemId: string): ItemLocation {
  const visit = (items: WorkItem[], parent: WorkItem | null): ItemLocation | null => {
    for (const item of items) {
      if (item.id === workItemId) {
        return { item, parent };
      }
      const found = visit(item.children, item);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };
  const found = visit(state.workItems, null);
  if (found === null) {
    throw new Error(`work item ${workItemId} was not found`);
  }
  return found;
}

function touchWithParents(location: ItemLocation, now: string): void {
  location.item.updatedAt = now;
  if (location.parent !== null) {
    location.parent.updatedAt = now;
  }
}

function flattenRoots(items: WorkItem[]): WorkItem[] {
  return items.flatMap((item) => [item, ...flattenChildren(item)]);
}

function collectIds(items: WorkItem[]): string[] {
  return flattenRoots(items).map((item) => item.id);
}

function appendEvent(
  state: ManagerState,
  kind: ManagerEvent["kind"],
  workItemId: string | null,
  summary: string,
): ManagerEvent {
  const event: ManagerEvent = {
    id: `EVT-${randomUUID().slice(0, 8)}`,
    kind,
    workItemId,
    summary,
    createdAt: state.updatedAt,
  };
  state.events.unshift(event);
  state.events = state.events.slice(0, 200);
  return event;
}

function itemCaseKey(item: WorkItem): string {
  return `${item.type}-${item.caseNumber}`;
}

function uniqueId(existingIds: string[], name: string): string {
  const slug = requiredText(name, "name")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 36) || "work-item";
  let candidate = `WI-${slug}`;
  let suffix = 2;
  while (existingIds.includes(candidate)) {
    candidate = `WI-${slug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function assertStatus(status: string): asserts status is WorkItemStatus {
  if (!statusSet.has(status)) {
    throw new Error(`unsupported work item status ${status}`);
  }
}

function requiredText(value: string | undefined, name: string): string {
  const cleaned = cleanOptionalText(value ?? "");
  if (cleaned.length === 0) {
    throw new Error(`${name} is required`);
  }
  return cleaned;
}

function cleanOptionalText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function cleanNullableText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const cleaned = cleanOptionalText(value);
  return cleaned.length === 0 ? null : cleaned;
}

function cleanStringList(values: string[]): string[] {
  return [...new Set(values.map((value) => cleanOptionalText(value)).filter((value) => value.length > 0))];
}

function normalizeType(value: string): string {
  const cleaned = requiredText(value, "type").toUpperCase();
  if (!/^[A-Z0-9]{2,8}$/.test(cleaned)) {
    throw new Error("type must be a short acronym or word");
  }
  return cleaned;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT";
}

function resolveRepoRoot(): string {
  return path.resolve(import.meta.dirname, "..", "..", "..");
}
