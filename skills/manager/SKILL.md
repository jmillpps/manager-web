---
name: manager
description: Create, update, query, block, and close nested Manager WorkItems through MCP, CLI, or HTTP.
---

# Manager

Use Manager only to manage nested `WorkItem` data.

The atomic unit is `WorkItem`. A top-level WorkItem represents a change or major effort. Child WorkItems break that effort into smaller units. Leaf WorkItems are the directly actionable items.

Core rules:

- Manager stores WorkItems, nested children, status, priority, assignee, scope, boundary, goal, definition, closing context, and mirrored blocker relationships.
- Use Manager to create WorkItems, update WorkItem fields, set status, add or remove blockers, query the dashboard, query the tree, query queues, and inspect individual WorkItems.
- Keep usage limited to WorkItem data operations. Store only information that belongs in WorkItem fields, blockers, children, or closing context.
- WorkItem fields include generated fields (`id`, `caseNumber`, `createdAt`, `updatedAt`), view state (`expanded`), work fields (`name`, `type`, `assignee`, `priority`, `status`, `scope`, `boundary`, `goal`, `definition`, `closingContext`), dependencies (`blocks`, `blockedBy`), and child WorkItems.
- Stored statuses are only `open`, `active`, `review`, `in_review`, and `closed`.
- `review` means the item is awaiting an acceptance or closure check. `in_review` means that check is currently underway.
- `blocked` is computed from unresolved blockers, even for stored-`closed` items. Do not store it as a status.
- `blocks` and `blockedBy` are mirrored by the service. Use Manager tools instead of editing storage directly.
- Do not manually edit the Manager JSON store during normal work. Use MCP, CLI, or HTTP so validation and mirroring run.
- Use WorkItem `id` values in tools. Case labels such as `DEV-1` are for display and discussion.
- Split broad WorkItems into child WorkItems until each leaf has a clear definition, goal, scope, boundary, and closure standard.
- A parent closes only after all descendants are closed, unresolved blockers are gone, and closing context is recorded.
- A parent with child work can be stored as `review`; unresolved children make it effectively blocked, and it returns to effective `review` when descendants close.
- `reviewItems` means review-ready: stored `review` with no active blockers. Blocked parent review gates stay in `blockedItems`.
- If an item needs more tracked work before closure, create child WorkItems or blocker relationships and keep the parent in `review`.
- A closed item must have explicit closing context.
- Queue order prioritizes actionable item types, active unblock impact, priority, and age.

Prefer MCP tools when available. Use the CLI when MCP is unavailable or a terminal workflow is simpler.

```bash
MANAGERCTL="${CODEX_HOME:-$HOME/.codex}/skills/manager/scripts/managerctl.py"
python3 "$MANAGERCTL" status
python3 "$MANAGERCTL" next
```

## References

- For field rules, status rules, blockers, priorities, splitting, and closure invariants, read [references/model.md](references/model.md).
- For MCP, CLI, and HTTP operations, read [references/operations.md](references/operations.md).

For any state mutation, use [references/model.md](references/model.md) and [references/operations.md](references/operations.md).
