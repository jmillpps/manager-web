import test from "node:test";
import assert from "node:assert/strict";

import type { FlatWorkItem, WorkItem } from "@manager/contracts";

import { completionText, flattenWorkItems, selectFirstWorkable, statusLabel } from "./artifacts";

test("formats status labels", () => {
  assert.equal(statusLabel("open"), "Open");
  assert.equal(statusLabel("review"), "Review");
  assert.equal(statusLabel("in_review"), "In Review");
});

test("formats completion text", () => {
  assert.equal(completionText(0, 0), "0/0 closed");
  assert.equal(completionText(5, 3), "3/5 closed");
});

test("flattens nested work items", () => {
  const items: WorkItem[] = [
    workItem("WI-root", [workItem("WI-child")]),
  ];
  assert.deepEqual(flattenWorkItems(items).map((entry) => entry.id), ["WI-root", "WI-child"]);
});

test("selects first workable open leaf", () => {
  const entries: FlatWorkItem[] = [
    flat(workItem("WI-parent"), 1, true),
    flat(workItem("WI-blocked"), 0, false),
    flat(workItem("WI-leaf"), 0, true),
  ];
  assert.equal(selectFirstWorkable(entries)?.item.id, "WI-leaf");
});

function workItem(id: string, children: WorkItem[] = []): WorkItem {
  return {
    id,
    name: id,
    type: "DEV",
    caseNumber: 1,
    expanded: true,
    assignee: null,
    priority: "high",
    status: "open",
    scope: `${id} scope`,
    boundary: `${id} boundary`,
    goal: `${id} goal`,
    definition: `${id} definition`,
    closingContext: "",
    blocks: [],
    blockedBy: [],
    children,
    createdAt: "2026-05-23T12:00:00.000Z",
    updatedAt: "2026-05-23T12:00:00.000Z",
  };
}

function flat(item: WorkItem, childCount: number, blockersResolved: boolean): FlatWorkItem {
  return {
    item,
    parentId: null,
    depth: 0,
    path: [{ id: item.id, name: item.name }],
    childCount,
    openChildCount: childCount,
    closedChildCount: 0,
    blockersResolved,
    activeBlockers: [],
    unblockImpact: 0,
    effectiveStatus: blockersResolved ? item.status : "blocked",
  };
}
