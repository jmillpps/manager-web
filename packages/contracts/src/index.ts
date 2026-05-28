export type IsoTimestamp = string;

export type WorkItemStatus = "open" | "active" | "review" | "in_review" | "closed";

export type EffectiveWorkItemStatus = WorkItemStatus | "blocked";

export const workItemStatuses: WorkItemStatus[] = [
  "open",
  "active",
  "review",
  "in_review",
  "closed",
];

export const priorityOrder = [
  "critical",
  "urgent",
  "high",
  "normal",
  "medium",
  "low",
  "none",
] as const;

export interface WorkItem {
  id: string;
  name: string;
  type: string;
  caseNumber: number;
  expanded: boolean;
  assignee: string | null;
  priority: string;
  status: WorkItemStatus;
  scope: string;
  boundary: string;
  goal: string;
  definition: string;
  closingContext: string;
  blocks: string[];
  blockedBy: string[];
  children: WorkItem[];
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface WorkItemSeed {
  id?: string;
  name: string;
  type: string;
  assignee?: string | null;
  priority: string;
  status?: WorkItemStatus;
  expanded?: boolean;
  scope: string;
  boundary: string;
  goal: string;
  definition: string;
  closingContext?: string;
  blocks?: string[];
  blockedBy?: string[];
  children?: WorkItemSeed[];
}

export interface ManagerEvent {
  id: string;
  kind:
    | "work_item_created"
    | "work_item_updated"
    | "work_item_status_changed"
    | "work_item_closed"
    | "dependency_changed"
    | "state_reset";
  workItemId: string | null;
  summary: string;
  createdAt: IsoTimestamp;
}

export interface ManagerState {
  version: 1;
  updatedAt: IsoTimestamp;
  caseCounters: Record<string, number>;
  workItems: WorkItem[];
  events: ManagerEvent[];
}

export interface WorkItemPathEntry {
  id: string;
  name: string;
}

export interface FlatWorkItem {
  item: WorkItem;
  parentId: string | null;
  depth: number;
  path: WorkItemPathEntry[];
  childCount: number;
  openChildCount: number;
  closedChildCount: number;
  blockersResolved: boolean;
  activeBlockers: WorkItem[];
  unblockImpact: number;
  effectiveStatus: EffectiveWorkItemStatus;
}

export interface ManagerMetrics {
  total: number;
  open: number;
  active: number;
  review: number;
  inReview: number;
  blocked: number;
  closed: number;
  leafTotal: number;
  leafClosed: number;
  workable: number;
}

export interface ManagerDashboardResponse {
  state: ManagerState;
  metrics: ManagerMetrics;
  flatItems: FlatWorkItem[];
  workableItems: FlatWorkItem[];
  reviewItems: FlatWorkItem[];
  inReviewItems: FlatWorkItem[];
  blockedItems: FlatWorkItem[];
}

export interface NextWorkItemResponse {
  item: FlatWorkItem | null;
}

export interface CreateWorkItemRequest extends WorkItemSeed {
  parentId?: string;
}

export interface UpdateWorkItemRequest {
  workItemId: string;
  name?: string;
  type?: string;
  assignee?: string | null;
  priority?: string;
  status?: WorkItemStatus;
  expanded?: boolean;
  scope?: string;
  boundary?: string;
  goal?: string;
  definition?: string;
  closingContext?: string;
  blocks?: string[];
  blockedBy?: string[];
  children?: WorkItemSeed[];
}

export interface WorkItemStatusRequest {
  workItemId: string;
  status: WorkItemStatus;
}

export interface DependencyRequest {
  workItemId: string;
  targetId: string;
}
