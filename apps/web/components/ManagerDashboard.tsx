"use client";

import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Flag,
  GitBranch,
  UserPlus,
  X,
} from "lucide-react";
import type {
  EffectiveWorkItemStatus,
  FlatWorkItem,
  ManagerDashboardResponse,
  WorkItem,
} from "@manager/contracts";

interface ManagerDashboardProps {
  initialDashboard: ManagerDashboardResponse;
  apiBase: string;
}

type SummaryCount = {
  label: string;
  value: number;
  tone: string;
};

type StatusSummaryCount = SummaryCount & {
  status: EffectiveWorkItemStatus;
};

const statusSummaryOrder: Array<{ status: EffectiveWorkItemStatus; label: string; tone: string }> = [
  { status: "open", label: "Open", tone: "open" },
  { status: "active", label: "Active", tone: "active" },
  { status: "review", label: "Review", tone: "review" },
  { status: "in_review", label: "In Review", tone: "in_review" },
  { status: "blocked", label: "Blocked", tone: "blocked" },
  { status: "closed", label: "Closed", tone: "closed" },
];

const prioritySummaryOrder = ["critical", "urgent", "high", "normal", "medium", "low", "none"];

export function ManagerDashboard({ initialDashboard, apiBase }: ManagerDashboardProps) {
  const [dashboard, setDashboard] = useState(initialDashboard);
  const [selectedId, setSelectedId] = useState("");
  const [activeStatuses, setActiveStatuses] = useState<EffectiveWorkItemStatus[]>(
    () => statusSummaryOrder.map((entry) => entry.status),
  );

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      try {
        const response = await fetch(`${apiBase}/dashboard`, { cache: "no-store" });
        if (response.ok && !cancelled) {
          setDashboard(await response.json() as ManagerDashboardResponse);
        }
      } finally {
        inFlight = false;
      }
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [apiBase]);

  const entriesById = useMemo(
    () => new Map(dashboard.flatItems.map((entry) => [entry.item.id, entry])),
    [dashboard.flatItems],
  );
  const activeStatusSet = useMemo(
    () => new Set(activeStatuses),
    [activeStatuses],
  );
  const visibleItems = useMemo(
    () => dashboard.flatItems.filter((entry) => (
      activeStatusSet.has(entry.effectiveStatus)
      && entry.path.slice(0, -1).every((parent) => entriesById.get(parent.id)?.item.expanded ?? true)
    )),
    [activeStatusSet, dashboard.flatItems, entriesById],
  );
  const selectedEntry = useMemo(
    () => entriesById.get(selectedId) ?? null,
    [entriesById, selectedId],
  );
  const statusCounts = useMemo(() => countStatuses(dashboard.flatItems), [dashboard.flatItems]);
  const priorityCounts = useMemo(() => countPriorities(dashboard.flatItems), [dashboard.flatItems]);

  useEffect(() => {
    if (selectedEntry !== null && !activeStatusSet.has(selectedEntry.effectiveStatus)) {
      setSelectedId("");
    }
  }, [activeStatusSet, selectedEntry]);

  useEffect(() => {
    if (selectedEntry === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedId("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedEntry]);

  async function toggleExpanded(entry: FlatWorkItem): Promise<void> {
    const nextExpanded = !entry.item.expanded;
    setDashboard((current) => patchDashboardExpanded(current, entry.item.id, nextExpanded));
    try {
      const response = await fetch(`${apiBase}/work-items/${encodeURIComponent(entry.item.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workItemId: entry.item.id, expanded: nextExpanded }),
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      setDashboard(await response.json() as ManagerDashboardResponse);
    } catch (error) {
      console.error("Failed to persist WorkItem expansion", error);
      setDashboard((current) => patchDashboardExpanded(current, entry.item.id, !nextExpanded));
    }
  }

  function toggleStatusFilter(status: EffectiveWorkItemStatus): void {
    setActiveStatuses((current) => (
      current.includes(status)
        ? current.filter((entry) => entry !== status)
        : statusSummaryOrder
          .map((entry) => entry.status)
          .filter((entry) => entry === status || current.includes(entry))
    ));
  }

  return (
    <main className="work-page">
      <DashboardSummary
        total={dashboard.metrics.total}
        closed={dashboard.metrics.closed}
        statusCounts={statusCounts}
        activeStatuses={activeStatusSet}
        onToggleStatus={toggleStatusFilter}
        priorityCounts={priorityCounts}
      />
      <section className="work-table" aria-label="Nested work items">
        <div className="work-row work-header">
          <div>Name</div>
          <div>Assignee</div>
          <div>Priority</div>
          <div>Status</div>
        </div>

        {visibleItems.length === 0 ? (
          <div className="work-empty">
            <strong>{dashboard.flatItems.length === 0 ? "No work items yet" : "No matching work items"}</strong>
            <span>
              {dashboard.flatItems.length === 0
                ? "Create a root WorkItem through the CLI, API, or MCP service."
                : "Adjust the status filters to show more rows."}
            </span>
          </div>
        ) : (
          visibleItems.map((entry) => (
            <WorkItemRow
              entry={entry}
              entriesById={entriesById}
              expanded={entry.item.expanded}
              selected={selectedId === entry.item.id}
              onSelect={setSelectedId}
              onToggle={toggleExpanded}
              key={entry.item.id}
            />
          ))
        )}
      </section>
      {selectedEntry !== null ? (
        <WorkItemModal
          entry={selectedEntry}
          entriesById={entriesById}
          onClose={() => setSelectedId("")}
        />
      ) : null}
    </main>
  );
}

function DashboardSummary({
  total,
  closed,
  statusCounts,
  activeStatuses,
  onToggleStatus,
  priorityCounts,
}: {
  total: number;
  closed: number;
  statusCounts: StatusSummaryCount[];
  activeStatuses: Set<EffectiveWorkItemStatus>;
  onToggleStatus: (status: EffectiveWorkItemStatus) => void;
  priorityCounts: SummaryCount[];
}) {
  return (
    <section className="dashboard-summary" aria-label="WorkItem summary">
      <div className="summary-total">
        <span>Total / Closed</span>
        <strong>{total} / {closed}</strong>
      </div>
      <div className="summary-group">
        <span className="summary-label">Status</span>
        <div className="summary-pills">
          {statusCounts.map((item) => (
            <button
              aria-pressed={activeStatuses.has(item.status)}
              className={`summary-pill status-filter summary-${item.tone}${activeStatuses.has(item.status) ? " is-active" : ""}`}
              key={item.label}
              onClick={() => onToggleStatus(item.status)}
              type="button"
            >
              <em>{item.label}</em>
              <strong>{item.value}</strong>
            </button>
          ))}
        </div>
      </div>
      <div className="summary-group">
        <span className="summary-label">Priority</span>
        <div className="summary-pills">
          {priorityCounts.map((item) => (
            <span className={`summary-pill priority-${item.tone}`} key={item.label}>
              <em>{item.label}</em>
              <strong>{item.value}</strong>
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function WorkItemRow({
  entry,
  entriesById,
  expanded,
  selected,
  onSelect,
  onToggle,
}: {
  entry: FlatWorkItem;
  entriesById: Map<string, FlatWorkItem>;
  expanded: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onToggle: (entry: FlatWorkItem) => void;
}) {
  const childCount = entry.item.children.length;
  const blocksCount = entry.effectiveStatus === "closed" ? 0 : entry.item.blocks.length;
  const blockerCount = entry.activeBlockers.length;
  const blockedEntries = blocksCount === 0 ? [] : entry.item.blocks.map((id) => entriesById.get(id) ?? id);
  const blockerEntries = entry.activeBlockers.map((item) => entriesById.get(item.id) ?? item.id);
  return (
    <div
      className={`work-row work-item-row${selected ? " selected" : ""}`}
      onClick={() => onSelect(entry.item.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(entry.item.id);
        }
      }}
      role="button"
      tabIndex={0}
    >
      <div className="work-name-cell" style={{ paddingLeft: `${12 + entry.depth * 28}px` }}>
        {childCount > 0 ? (
          <button
            className="tree-toggle"
            aria-label={expanded ? "Collapse item" : "Expand item"}
            onClick={(event) => {
              event.stopPropagation();
              onToggle(entry);
            }}
            type="button"
          >
            {expanded ? <ChevronDown size={14} strokeWidth={2.4} /> : <ChevronRight size={14} strokeWidth={2.4} />}
          </button>
        ) : (
          <span className="tree-toggle-spacer" />
        )}
        <StatusMark status={entry.effectiveStatus} />
        <span className="case-chip">{caseLabel(entry.item)}</span>
        <span className="work-title">{entry.item.name}</span>
        {childCount > 0 ? (
          <span className="nested-count" title={`${childCount} child work item${childCount === 1 ? "" : "s"}`}>
            <GitBranch size={16} />
            {childCount}
          </span>
        ) : null}
        {blocksCount > 0 ? (
          <RelationshipCount label="Blocking" tone="blocks" entries={blockedEntries} />
        ) : null}
        {blockerCount > 0 ? (
          <RelationshipCount label="Blocked by" tone="blockers" entries={blockerEntries} />
        ) : null}
      </div>
      <div className="work-assignee-cell">
        {entry.item.assignee === null ? (
          <span className="assignee-empty"><UserPlus size={24} strokeWidth={1.8} /></span>
        ) : (
          <span className="assignee-pill"><strong>{initials(entry.item.assignee)}</strong><em>{entry.item.assignee}</em></span>
        )}
      </div>
      <div>
        <span className={`priority-value priority-${priorityTone(entry.item.priority)}`}>
          <Flag size={22} fill="currentColor" />
          {formatPriority(entry.item.priority)}
        </span>
      </div>
      <div>
        <span className={`status-pill status-${entry.effectiveStatus}`}>
          {entry.effectiveStatus === "closed" ? <Check size={18} strokeWidth={3} /> : <CircleDashed size={18} strokeWidth={2.6} />}
          {statusLabel(entry.effectiveStatus)}
        </span>
      </div>
    </div>
  );
}

function RelationshipCount({
  label,
  tone,
  entries,
}: {
  label: string;
  tone: "blocks" | "blockers";
  entries: Array<FlatWorkItem | string>;
}) {
  const summary = entries.map((entry) => typeof entry === "string" ? entry : `${caseLabel(entry.item)} ${entry.item.name}`).join(", ");
  return (
    <span
      aria-label={`${label}: ${summary}`}
      className={`relationship-count ${tone === "blocks" ? "blocks-count" : "blocker-count"}`}
      tabIndex={0}
    >
      {entries.length}
      <span className="relationship-tooltip" role="tooltip">
        <strong>{label}</strong>
        {entries.map((entry) => (
          typeof entry === "string" ? (
            <span className="relationship-tooltip-item" key={entry}>
              <em>{entry}</em>
              <span>Missing WorkItem</span>
            </span>
          ) : (
            <span className="relationship-tooltip-item" key={entry.item.id}>
              <em>{caseLabel(entry.item)}</em>
              <span>{entry.item.name}</span>
            </span>
          )
        ))}
      </span>
    </span>
  );
}

function WorkItemModal({
  entry,
  entriesById,
  onClose,
}: {
  entry: FlatWorkItem;
  entriesById: Map<string, FlatWorkItem>;
  onClose: () => void;
}) {
  const item = entry.item;
  const pathEntries = entry.path
    .map((pathEntry) => entriesById.get(pathEntry.id)?.item)
    .filter((pathItem): pathItem is FlatWorkItem["item"] => pathItem !== undefined);
  const childEntries = item.children
    .map((child) => entriesById.get(child.id))
    .filter((childEntry): childEntry is FlatWorkItem => childEntry !== undefined);
  return (
    <div className="case-modal-backdrop" onClick={onClose}>
      <section
        aria-label={`${caseLabel(item)} case details`}
        className="case-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="case-modal-header">
          <div className="case-heading">
            <span className="case-chip case-chip-large">{caseLabel(item)}</span>
            <h2>{item.name}</h2>
          </div>
          <button className="modal-close" onClick={onClose} type="button" aria-label="Close case details">
            <X size={16} />
          </button>
        </div>

        <div className="case-meta-grid">
          <MetaItem label="Status">
            <span className={`status-pill status-${entry.effectiveStatus}`}>
              {entry.effectiveStatus === "closed" ? <Check size={18} strokeWidth={3} /> : <CircleDashed size={18} strokeWidth={2.6} />}
              {statusLabel(entry.effectiveStatus)}
            </span>
          </MetaItem>
          <MetaItem label="Type">{item.type}</MetaItem>
          <MetaItem label="Priority">
            <span className={`priority-value priority-${priorityTone(item.priority)}`}>
              <Flag size={22} fill="currentColor" />
              {formatPriority(item.priority)}
            </span>
          </MetaItem>
          <MetaItem label="Assignee">{item.assignee ?? "Unassigned"}</MetaItem>
          <MetaItem label="Children">{entry.closedChildCount}/{entry.childCount} closed</MetaItem>
        </div>

        <div className="case-section">
          <span className="case-section-label">Path</span>
          <div className="case-path">
            {pathEntries.map((pathItem) => (
              <span className="case-path-item" key={pathItem.id}>
                {caseLabel(pathItem)}
              </span>
            ))}
          </div>
        </div>

        <div className="case-detail-grid">
          <DetailBlock title="Definition" value={item.definition} />
          <DetailBlock title="Goal" value={item.goal} />
          <DetailBlock title="Scope" value={item.scope} />
          <DetailBlock title="Boundary" value={item.boundary} />
          {entry.effectiveStatus === "closed" ? (
            <DetailBlock title="Closing Context" value={item.closingContext || "No closing context recorded."} wide />
          ) : null}
        </div>

        <div className="case-relation-grid">
          <RelationBlock title="Blocked By" ids={item.blockedBy} entriesById={entriesById} />
          <RelationBlock title="Blocks" ids={item.blocks} entriesById={entriesById} />
          <RelationBlock title="Child WorkItems" entries={childEntries} entriesById={entriesById} />
        </div>

        <div className="case-timestamps">
          <span>Created {formatTimestamp(item.createdAt)}</span>
          <span>Updated {formatTimestamp(item.updatedAt)}</span>
        </div>
      </section>
    </div>
  );
}

function MetaItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="case-meta-item">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

function DetailBlock({ title, value, wide = false }: { title: string; value: string; wide?: boolean }) {
  return (
    <section className={`case-detail-block${wide ? " wide" : ""}`}>
      <h3>{title}</h3>
      <p>{value}</p>
    </section>
  );
}

function RelationBlock({
  title,
  ids,
  entries,
  entriesById,
}: {
  title: string;
  ids?: string[];
  entries?: FlatWorkItem[];
  entriesById: Map<string, FlatWorkItem>;
}) {
  const resolvedEntries = entries ?? (ids ?? []).map((id) => entriesById.get(id)).filter((entry): entry is FlatWorkItem => entry !== undefined);
  const missingIds = (ids ?? []).filter((id) => !entriesById.has(id));
  return (
    <section className="case-relation-block">
      <h3>{title}</h3>
      {resolvedEntries.length === 0 && missingIds.length === 0 ? (
        <p>No items.</p>
      ) : (
        <div className="relation-list">
          {resolvedEntries.map((relation) => (
            <div className="relation-item" key={relation.item.id}>
              <span className="case-chip">{caseLabel(relation.item)}</span>
              <strong>{relation.item.name}</strong>
              <em>{statusLabel(relation.effectiveStatus)}</em>
            </div>
          ))}
          {missingIds.map((id) => (
            <div className="relation-item" key={id}>
              <span className="case-chip">{id}</span>
              <strong>Missing WorkItem</strong>
              <em>Unknown</em>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function StatusMark({ status }: { status: EffectiveWorkItemStatus }) {
  if (status === "closed") {
    return <span className="status-mark mark-closed"><Check size={15} strokeWidth={3.2} /></span>;
  }
  if (status === "active") {
    return <span className="status-mark mark-active"><span /></span>;
  }
  return <span className={`status-mark mark-${status}`} />;
}

function statusLabel(status: EffectiveWorkItemStatus): string {
  switch (status) {
    case "open":
      return "TO DO";
    case "active":
      return "IN PROGRESS";
    case "review":
      return "REVIEW";
    case "in_review":
      return "IN REVIEW";
    case "blocked":
      return "BLOCKED";
    case "closed":
      return "COMPLETE";
  }
}

function caseLabel(item: { type: string; caseNumber: number }): string {
  return `${item.type}-${item.caseNumber}`;
}

function formatPriority(priority: string): string {
  return priority
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1).toLowerCase()}`)
    .join(" ") || "None";
}

function priorityTone(priority: string): string {
  const normalized = priority.trim().toLowerCase();
  if (normalized === "critical" || normalized === "urgent") {
    return "critical";
  }
  if (normalized === "high") {
    return "high";
  }
  if (normalized === "low") {
    return "low";
  }
  if (normalized === "none") {
    return "none";
  }
  return "normal";
}

function countStatuses(items: FlatWorkItem[]): StatusSummaryCount[] {
  return statusSummaryOrder.map((entry) => ({
    status: entry.status,
    label: entry.label,
    value: items.filter((item) => item.effectiveStatus === entry.status).length,
    tone: entry.tone,
  }));
}

function countPriorities(items: FlatWorkItem[]): SummaryCount[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = item.item.priority.trim().toLowerCase() || "none";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const knownCounts = prioritySummaryOrder
    .filter((priority) => counts.has(priority))
    .map((priority) => ({
      label: formatPriority(priority),
      value: counts.get(priority) ?? 0,
      tone: priorityTone(priority),
    }));
  const customCounts = [...counts.entries()]
    .filter(([priority]) => !prioritySummaryOrder.includes(priority))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([priority, value]) => ({
      label: formatPriority(priority),
      value,
      tone: priorityTone(priority),
    }));
  return [...knownCounts, ...customCounts];
}

function patchDashboardExpanded(
  dashboard: ManagerDashboardResponse,
  workItemId: string,
  expanded: boolean,
): ManagerDashboardResponse {
  const patchEntry = (entry: FlatWorkItem): FlatWorkItem => (
    entry.item.id === workItemId ? { ...entry, item: { ...entry.item, expanded } } : entry
  );
  return {
    ...dashboard,
    state: {
      ...dashboard.state,
      workItems: patchWorkItemsExpanded(dashboard.state.workItems, workItemId, expanded),
    },
    flatItems: dashboard.flatItems.map(patchEntry),
    workableItems: dashboard.workableItems.map(patchEntry),
    reviewItems: dashboard.reviewItems.map(patchEntry),
    inReviewItems: (dashboard.inReviewItems ?? []).map(patchEntry),
    blockedItems: dashboard.blockedItems.map(patchEntry),
  };
}

function patchWorkItemsExpanded(items: WorkItem[], workItemId: string, expanded: boolean): WorkItem[] {
  return items.map((item) => ({
    ...item,
    expanded: item.id === workItemId ? expanded : item.expanded,
    children: patchWorkItemsExpanded(item.children, workItemId, expanded),
  }));
}

function initials(assignee: string): string {
  return assignee
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
