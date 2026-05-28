import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";

import {
  addBlockedBy,
  addBlocks,
  createWorkItem,
  getDashboard,
  nextWorkItem,
  readManagerState,
  removeBlockedBy,
  removeBlocks,
  setWorkItemStatus,
  updateWorkItem,
} from "../manager/store";

const fixedNow = "2026-05-23T12:00:00.000Z";

test("seeds an empty WorkItem store when the data file is missing", async () => {
  const fixture = await createFixture();
  try {
    const state = await readManagerState({ dataFile: fixture.dataFile, now: () => fixedNow });
    assert.equal(state.version, 1);
    assert.deepEqual(state.caseCounters, {});
    assert.equal(state.workItems.length, 0);

    const dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.metrics.total, 0);
    assert.equal(dashboard.metrics.workable, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("creates a recursive WorkItem tree and flattens it for the dashboard", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(
      seed("WI-root", "Build manager", {
        children: [
          seed("WI-prd", "Write product requirements", { type: "PRD", priority: "high", assignee: "Spec Agent" }),
          seed("WI-dev", "Build implementation", { type: "DEV", priority: "normal" }),
        ],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );

    const dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.metrics.total, 3);
    assert.equal(dashboard.metrics.leafTotal, 2);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-root")?.item.caseNumber, 1);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-root")?.item.expanded, true);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-prd")?.item.caseNumber, 1);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-dev")?.item.caseNumber, 2);
    assert.deepEqual(dashboard.state.caseCounters, { DEV: 2, PRD: 1 });
    assert.equal(dashboard.workableItems.map((entry) => entry.item.id).join(","), "WI-prd,WI-dev");
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-prd")?.item.assignee, "Spec Agent");
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-dev")?.path.map((entry) => entry.id), ["WI-root", "WI-dev"]);
  } finally {
    await fixture.cleanup();
  }
});

test("mirrors blocks and blockedBy relationships when created", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-b", "Second item"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-a", "First item", { blocks: ["WI-b"] }), { dataFile: fixture.dataFile, now: () => fixedNow });

    const dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const first = dashboard.flatItems.find((entry) => entry.item.id === "WI-a")?.item;
    const secondEntry = dashboard.flatItems.find((entry) => entry.item.id === "WI-b");
    const second = secondEntry?.item;
    assert.deepEqual(first?.blocks, ["WI-b"]);
    assert.deepEqual(second?.blockedBy, ["WI-a"]);
    assert.equal(second?.status, "open");
    assert.equal(secondEntry?.effectiveStatus, "blocked");
    assert.equal(secondEntry?.blockersResolved, false);
  } finally {
    await fixture.cleanup();
  }
});

test("mirrors dependency changes from either side", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-a", "First item"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-b", "Second item"), { dataFile: fixture.dataFile, now: () => fixedNow });

    await addBlockedBy({ workItemId: "WI-b", targetId: "WI-a" }, { dataFile: fixture.dataFile, now: () => fixedNow });
    let dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-a")?.item.blocks, ["WI-b"]);
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.item.blockedBy, ["WI-a"]);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.effectiveStatus, "blocked");

    await removeBlockedBy({ workItemId: "WI-b", targetId: "WI-a" }, { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-a")?.item.blocks, []);
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.item.blockedBy, []);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.effectiveStatus, "open");

    await addBlocks({ workItemId: "WI-a", targetId: "WI-b" }, { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-a")?.item.blocks, ["WI-b"]);
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.item.blockedBy, ["WI-a"]);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.effectiveStatus, "blocked");

    await removeBlocks({ workItemId: "WI-a", targetId: "WI-b" }, { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-a")?.item.blocks, []);
    assert.deepEqual(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.item.blockedBy, []);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-b")?.effectiveStatus, "open");
  } finally {
    await fixture.cleanup();
  }
});

test("returns the highest-priority open unblocked leaf item first", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-low", "Low", { priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-critical", "Critical", { priority: "critical" }), { dataFile: fixture.dataFile, now: () => fixedNow });

    const next = await nextWorkItem({ dataFile: fixture.dataFile });
    assert.equal(next?.item.id, "WI-critical");
  } finally {
    await fixture.cleanup();
  }
});

test("prioritizes findings and security work before regular work", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-target", "Blocked target", { priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-dev", "Critical dev", { priority: "critical", blocks: ["WI-target"] }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-find", "Low finding", { type: "FIND", priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-sec", "Medium security issue", { type: "SEC", priority: "medium" }), { dataFile: fixture.dataFile, now: () => fixedNow });

    const dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.deepEqual(dashboard.workableItems.map((entry) => entry.item.id), ["WI-sec", "WI-find", "WI-dev"]);
    assert.deepEqual(dashboard.workableItems.slice(0, 2).map((entry) => entry.item.type), ["SEC", "FIND"]);
    assert.equal((await nextWorkItem({ dataFile: fixture.dataFile }))?.item.id, "WI-sec");
  } finally {
    await fixture.cleanup();
  }
});

test("prioritizes larger active unblock impact after finding and security type", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-target-a", "Target A", { priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-target-b", "Target B", { priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-high", "High regular", { priority: "critical" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-unblocker", "Normal unblocker", { priority: "normal", blocks: ["WI-target-a", "WI-target-b"] }), { dataFile: fixture.dataFile, now: () => fixedNow });

    const dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-unblocker")?.unblockImpact, 2);
    assert.equal(dashboard.workableItems[0]?.item.id, "WI-unblocker");
    assert.equal((await nextWorkItem({ dataFile: fixture.dataFile }))?.item.id, "WI-unblocker");
  } finally {
    await fixture.cleanup();
  }
});

test("prioritizes active unblock impact through parent review gates", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-target-a", "Target A", { priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-target-b", "Target B", { priority: "low" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(
      seed("WI-parent", "High-impact parent", {
        priority: "low",
        blocks: ["WI-target-a", "WI-target-b"],
        children: [seed("WI-child", "Parent child", { priority: "normal" })],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );
    await createWorkItem(seed("WI-critical", "Critical regular", { priority: "critical" }), { dataFile: fixture.dataFile, now: () => fixedNow });

    const dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-child")?.unblockImpact, 3);
    assert.equal(dashboard.workableItems[0]?.item.id, "WI-child");
    assert.equal((await nextWorkItem({ dataFile: fixture.dataFile }))?.item.id, "WI-child");
  } finally {
    await fixture.cleanup();
  }
});

test("active blockers prevent an item from being workable until the blocker closes", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-blocker", "Blocker"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-target", "Target", { priority: "critical", blockedBy: ["WI-blocker"] }), { dataFile: fixture.dataFile, now: () => fixedNow });

    let dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.blockedItems.some((entry) => entry.item.id === "WI-target"), true);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-target")?.item.status, "open");
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-target")?.effectiveStatus, "blocked");
    assert.equal((await nextWorkItem({ dataFile: fixture.dataFile }))?.item.id, "WI-blocker");

    await setWorkItemStatus("WI-target", "active", { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-target")?.item.status, "active");
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-target")?.effectiveStatus, "blocked");

    await updateWorkItem({ workItemId: "WI-blocker", closingContext: "Blocker completed." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-blocker", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.blockedItems.some((entry) => entry.item.id === "WI-target"), false);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-target")?.item.status, "active");
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-target")?.effectiveStatus, "active");
  } finally {
    await fixture.cleanup();
  }
});

test("unresolved blockers make even stored-closed items effectively blocked", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-blocker", "Blocker"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-target", "Target", { closingContext: "Target was previously closed." }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-target", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    await addBlockedBy({ workItemId: "WI-target", targetId: "WI-blocker" }, { dataFile: fixture.dataFile, now: () => fixedNow });

    let dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const blockedClosed = dashboard.flatItems.find((entry) => entry.item.id === "WI-target");
    assert.equal(blockedClosed?.item.status, "closed");
    assert.equal(blockedClosed?.effectiveStatus, "blocked");
    assert.equal(blockedClosed?.blockersResolved, false);
    assert.deepEqual(blockedClosed?.activeBlockers.map((item) => item.id), ["WI-blocker"]);
    assert.equal(dashboard.blockedItems.some((entry) => entry.item.id === "WI-target"), true);
    assert.equal(dashboard.metrics.closed, 0);
    assert.equal(dashboard.metrics.leafClosed, 0);

    await updateWorkItem({ workItemId: "WI-blocker", closingContext: "Blocker completed." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-blocker", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const unblockedClosed = dashboard.flatItems.find((entry) => entry.item.id === "WI-target");
    assert.equal(unblockedClosed?.item.status, "closed");
    assert.equal(unblockedClosed?.effectiveStatus, "closed");
    assert.equal(unblockedClosed?.blockersResolved, true);
    assert.equal(dashboard.blockedItems.some((entry) => entry.item.id === "WI-target"), false);
    assert.equal(dashboard.metrics.closed, 2);
    assert.equal(dashboard.metrics.leafClosed, 2);
  } finally {
    await fixture.cleanup();
  }
});

test("parents cannot close when a stored-closed descendant has unresolved blockers", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-blocker", "Blocker"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(
      seed("WI-parent", "Parent", {
        children: [seed("WI-child", "Child", { closingContext: "Child was previously closed." })],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );
    await setWorkItemStatus("WI-child", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });
    await addBlockedBy({ workItemId: "WI-child", targetId: "WI-blocker" }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await updateWorkItem({ workItemId: "WI-parent", closingContext: "Parent complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });

    await assert.rejects(
      setWorkItemStatus("WI-parent", "closed", { dataFile: fixture.dataFile, now: () => fixedNow }),
      /cannot close until child work items close: WI-child/,
    );
  } finally {
    await fixture.cleanup();
  }
});

test("blocked is not a settable WorkItem status", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-a", "A"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await assert.rejects(
      setWorkItemStatus("WI-a", "blocked" as never, { dataFile: fixture.dataFile, now: () => fixedNow }),
      /unsupported work item status blocked/,
    );
  } finally {
    await fixture.cleanup();
  }
});

test("parent WorkItems cannot close until children are closed and closing context is recorded", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(
      seed("WI-parent", "Parent", {
        children: [seed("WI-child", "Child")],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );

    await assert.rejects(
      setWorkItemStatus("WI-parent", "closed", { dataFile: fixture.dataFile, now: () => fixedNow }),
      /cannot close until child work items close: WI-child/,
    );

    await updateWorkItem({ workItemId: "WI-child", closingContext: "Child complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-child", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    await assert.rejects(
      setWorkItemStatus("WI-parent", "closed", { dataFile: fixture.dataFile, now: () => fixedNow }),
      /cannot close without closing context/,
    );

    await updateWorkItem({ workItemId: "WI-parent", closingContext: "Parent complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    const closed = await setWorkItemStatus("WI-parent", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });
    assert.equal(closed.item.status, "closed");
  } finally {
    await fixture.cleanup();
  }
});

test("parents store review and are effectively blocked until descendants close", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(
      seed("WI-root", "Root", {
        children: [
          seed("WI-parent", "Parent", {
            children: [
              seed("WI-child-a", "Child A"),
              seed("WI-child-b", "Child B"),
            ],
          }),
        ],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );

    await updateWorkItem({ workItemId: "WI-child-a", closingContext: "Child A complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-child-a", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    let dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const pendingParent = dashboard.flatItems.find((entry) => entry.item.id === "WI-parent");
    const pendingRoot = dashboard.flatItems.find((entry) => entry.item.id === "WI-root");
    assert.equal(pendingParent?.item.status, "review");
    assert.equal(pendingParent?.effectiveStatus, "blocked");
    assert.deepEqual(pendingParent?.activeBlockers.map((item) => item.id), ["WI-child-b"]);
    assert.equal(pendingRoot?.item.status, "review");
    assert.equal(pendingRoot?.effectiveStatus, "blocked");
    assert.deepEqual(pendingRoot?.activeBlockers.map((item) => item.id), ["WI-parent"]);

    await updateWorkItem({ workItemId: "WI-child-b", closingContext: "Child B complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-child-b", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const readyParent = dashboard.flatItems.find((entry) => entry.item.id === "WI-parent");
    const readyRoot = dashboard.flatItems.find((entry) => entry.item.id === "WI-root");
    assert.equal(readyParent?.item.status, "review");
    assert.equal(readyParent?.effectiveStatus, "review");
    assert.equal(readyRoot?.item.status, "review");
    assert.equal(readyRoot?.effectiveStatus, "blocked");
    assert.deepEqual(dashboard.reviewItems.map((entry) => entry.item.id), ["WI-parent"]);
    assert.equal(dashboard.blockedItems.some((entry) => entry.item.id === "WI-root"), true);

    await updateWorkItem({ workItemId: "WI-parent", closingContext: "Parent complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-parent", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-root")?.effectiveStatus, "review");
    assert.deepEqual(dashboard.reviewItems.map((entry) => entry.item.id), ["WI-root"]);
  } finally {
    await fixture.cleanup();
  }
});

test("active review is distinct and returns to review when findings block closure", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(
      seed("WI-parent", "Parent", {
        children: [seed("WI-child", "Child")],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );
    await updateWorkItem({ workItemId: "WI-child", closingContext: "Child complete." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-child", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });

    await setWorkItemStatus("WI-parent", "in_review", { dataFile: fixture.dataFile, now: () => fixedNow });
    let dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.metrics.review, 0);
    assert.equal(dashboard.metrics.inReview, 1);
    assert.deepEqual(dashboard.reviewItems.map((entry) => entry.item.id), []);
    assert.deepEqual(dashboard.inReviewItems.map((entry) => entry.item.id), ["WI-parent"]);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-parent")?.effectiveStatus, "in_review");

    await createWorkItem(
      { ...seed("WI-finding", "Finding", { type: "FIND", priority: "critical" }), parentId: "WI-parent" },
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const blockedParent = dashboard.flatItems.find((entry) => entry.item.id === "WI-parent");
    assert.equal(blockedParent?.item.status, "review");
    assert.equal(blockedParent?.effectiveStatus, "blocked");
    assert.deepEqual(blockedParent?.activeBlockers.map((item) => item.id), ["WI-finding"]);
    assert.equal(dashboard.metrics.review, 0);
    assert.equal(dashboard.metrics.inReview, 0);
    assert.deepEqual(dashboard.inReviewItems.map((entry) => entry.item.id), []);
    assert.equal(dashboard.blockedItems.some((entry) => entry.item.id === "WI-parent"), true);

    await updateWorkItem({ workItemId: "WI-finding", closingContext: "Finding remediated." }, { dataFile: fixture.dataFile, now: () => fixedNow });
    await setWorkItemStatus("WI-finding", "closed", { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-parent")?.item.status, "review");
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-parent")?.effectiveStatus, "review");
    assert.deepEqual(dashboard.reviewItems.map((entry) => entry.item.id), ["WI-parent"]);
  } finally {
    await fixture.cleanup();
  }
});

test("does not duplicate child blockers that also have explicit dependency edges", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(
      seed("WI-parent", "Parent", {
        children: [seed("WI-find", "Finding", { type: "FIND" })],
      }),
      { dataFile: fixture.dataFile, now: () => fixedNow },
    );
    await addBlockedBy({ workItemId: "WI-parent", targetId: "WI-find" }, { dataFile: fixture.dataFile, now: () => fixedNow });

    const parent = (await getDashboard({ dataFile: fixture.dataFile })).flatItems.find((entry) => entry.item.id === "WI-parent");
    assert.deepEqual(parent?.activeBlockers.map((item) => item.id), ["WI-find"]);
    assert.equal(parent?.item.status, "review");
    assert.equal(parent?.effectiveStatus, "blocked");
  } finally {
    await fixture.cleanup();
  }
});

test("updates WorkItem fields", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-a", "A"), { dataFile: fixture.dataFile, now: () => fixedNow });
    await updateWorkItem({
      workItemId: "WI-a",
      name: "A updated",
      type: "SEC",
      assignee: "Reviewer",
      priority: "critical",
      expanded: false,
      scope: "Updated scope.",
      boundary: "Updated boundary.",
      goal: "Updated goal.",
      definition: "Updated definition.",
    }, { dataFile: fixture.dataFile, now: () => fixedNow });

    const item = (await getDashboard({ dataFile: fixture.dataFile })).flatItems[0]?.item;
    assert.equal(item?.name, "A updated");
    assert.equal(item?.type, "SEC");
    assert.equal(item?.assignee, "Reviewer");
    assert.equal(item?.priority, "critical");
    assert.equal(item?.expanded, false);
    assert.equal(item?.scope, "Updated scope.");
    assert.equal(item?.boundary, "Updated boundary.");
    assert.equal(item?.goal, "Updated goal.");
    assert.equal(item?.definition, "Updated definition.");
  } finally {
    await fixture.cleanup();
  }
});

test("assigns stable type-scoped case numbers and renumbers on type change", async () => {
  const fixture = await createFixture();
  try {
    await createWorkItem(seed("WI-dev-a", "A", { type: "DEV" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-dev-b", "B", { type: "DEV" }), { dataFile: fixture.dataFile, now: () => fixedNow });
    await createWorkItem(seed("WI-sec-a", "C", { type: "SEC" }), { dataFile: fixture.dataFile, now: () => fixedNow });

    let dashboard = await getDashboard({ dataFile: fixture.dataFile });
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-dev-a")?.item.caseNumber, 1);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-dev-b")?.item.caseNumber, 2);
    assert.equal(dashboard.flatItems.find((entry) => entry.item.id === "WI-sec-a")?.item.caseNumber, 1);

    await updateWorkItem({ workItemId: "WI-dev-b", type: "SEC" }, { dataFile: fixture.dataFile, now: () => fixedNow });
    dashboard = await getDashboard({ dataFile: fixture.dataFile });
    const updated = dashboard.flatItems.find((entry) => entry.item.id === "WI-dev-b")?.item;
    assert.equal(updated?.type, "SEC");
    assert.equal(updated?.caseNumber, 2);
    assert.deepEqual(dashboard.state.caseCounters, { DEV: 2, SEC: 2 });
  } finally {
    await fixture.cleanup();
  }
});

function seed(id: string, name: string, options: Partial<Parameters<typeof createWorkItem>[0]> = {}): Parameters<typeof createWorkItem>[0] {
  return {
    id,
    name,
    type: options.type ?? "DEV",
    assignee: options.assignee,
    priority: options.priority ?? "high",
    status: options.status,
    expanded: options.expanded,
    scope: options.scope ?? `${name} scope.`,
    boundary: options.boundary ?? `${name} boundary.`,
    goal: options.goal ?? `${name} goal.`,
    definition: options.definition ?? `${name} definition.`,
    closingContext: options.closingContext,
    blocks: options.blocks,
    blockedBy: options.blockedBy,
    children: options.children,
  };
}

async function createFixture(): Promise<{ dataFile: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), "manager-store-"));
  return {
    dataFile: path.join(dir, "manager.json"),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
