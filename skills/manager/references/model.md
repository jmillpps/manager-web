# Manager Model Reference

Use this reference when creating, updating, querying, blocking, or closing WorkItems.

## Contents

- [WorkItem Shape](#workitem-shape)
- [Field Meanings](#field-meanings)
- [Status Rules](#status-rules)
- [Blocker Rules](#blocker-rules)
- [Closure Rules](#closure-rules)
- [Priority Order](#priority-order)
- [Splitting Rules](#splitting-rules)
- [WorkItem Quality](#workitem-quality)

## WorkItem Shape

```ts
{
  id: string
  name: string
  type: string
  caseNumber: number
  expanded: boolean
  assignee: string | null
  priority: string
  status: "open" | "active" | "review" | "in_review" | "closed"
  scope: string
  boundary: string
  goal: string
  definition: string
  closingContext: string
  blocks: string[]
  blockedBy: string[]
  children: WorkItem[]
  createdAt: string
  updatedAt: string
}
```

Each item receives a type-scoped case label such as `DEV-1`, `PRD-2`, or `SEC-4`. Use the stable `id` for tools and API calls; use the case label for display.

## Field Meanings

- `id`: stable tool/API identifier.
- `name`: short visible label for the work.
- `type`: short work category such as `PRD`, `TDD`, `DEV`, `SEC`, `FIND`, `QA`, `DOC`, or `OPS`.
- `caseNumber`: type-scoped display number.
- `expanded`: persisted tree expansion state for the web UI.
- `assignee`: current owner label, or empty when unassigned.
- `priority`: string label used for queue ordering.
- `status`: stored workflow state. Never set `blocked`.
- `definition`: the actual work and completion standard. This is the most important field.
- `goal`: intended outcome.
- `scope`: what the item includes.
- `boundary`: what the item owns and must not expand into.
- `closingContext`: final closure record. It may be staged immediately before closure, but it is meaningful only for closed items.
- `blocks`: items this item blocks.
- `blockedBy`: items that block this item.
- `children`: nested work required before the parent can close.
- `createdAt`: creation timestamp.
- `updatedAt`: last update timestamp.

`type` is normalized to an uppercase short acronym or word. Keep it meaningful and compact.

## Status Rules

Use only:

```text
open
active
review
in_review
closed
```

- `open`: ready to work when it has no unresolved blockers.
- `active`: work is currently underway.
- `review`: awaiting an acceptance or closure check.
- `in_review`: an acceptance or closure check is currently underway.
- `closed`: stored as accepted complete with closing context, unless an unresolved blocker makes the effective status `blocked`.

`blocked` is an effective status. Any WorkItem is blocked when any `blockedBy` item is not closed, including a WorkItem whose stored status is `closed`. The stored status remains unchanged, so the item returns to that stored status when blockers close or are removed.

Any WorkItem with child work can act as a parent closure gate. Store it as `review` when its children represent the remaining work; unresolved children make it effectively `blocked`. When every child and descendant closes, it returns to effective `review`.

Use `in_review` only while an acceptance or closure check is underway. When the check identifies tracked follow-up work, create child WorkItems or blocker relationships, then set the checked item back to `review`. The child or blocker work provides the effective blocked state while open.

## Blocker Rules

Blockers are real sequencing or closure dependencies. Do not use blockers for vague concern tracking.

- Adding `A blockedBy B` must also create `B blocks A`.
- Adding `B blocks A` must also create `A blockedBy B`.
- Removing either side must remove the mirror side.
- Missing targets and self-dependencies are invalid.
- A WorkItem cannot close while it has unresolved blockers.
- Adding an unresolved blocker to a stored-`closed` item makes it effectively blocked; it must not be counted or treated as truly closed until the blocker closes or is removed.
- When a blocker closes, it no longer blocks effective work.
- Unresolved child WorkItems dynamically block their parent. Do not add manual dependency edges just to represent the parent-child relationship.

## Closure Rules

A WorkItem can close only when:

- All unresolved blockers are gone.
- All child and descendant WorkItems are closed.
- `closingContext` is non-empty.
- The definition, goal, scope, and boundary have been satisfied.
- Closure rationale is recorded in closing context or referenced there.

Parents should normally close after leaf and intermediate children close. Parent closing context summarizes why the full subtree is complete.

Closing context should state:

- What was completed or produced.
- What verification passed or could not be run.
- What tracked follow-up WorkItems were created or closed.
- What residual risk or follow-up exists, if any.

## Priority Order

Queue order is:

1. Actionable issue or risk item types such as `FIND` and `SEC`.
2. Larger active unblock impact before smaller impact. Impact counts WorkItems blocked through explicit dependency blockers and dynamic child-to-parent blockers.
3. Known priorities from highest to lowest.
4. Tree depth, creation time, case number, and name.

Queue views use effective readiness:

- `workableItems`: open, unblocked leaf WorkItems.
- `reviewItems`: stored-`review` WorkItems with no active blockers.
- `inReviewItems`: stored-`in_review` WorkItems with no active blockers.
- `blockedItems`: WorkItems whose effective status is blocked, including parent closure gates with unresolved children.

Known priorities sort from highest to lowest after type and unblock impact:

```text
critical
urgent
high
normal
medium
low
none
```

Unknown labels are below known labels unless a project policy says otherwise.

## Splitting Rules

Split an item when it:

- Spans more than one work type, such as requirements plus implementation.
- Needs different closure criteria for different parts.
- Is too large for one focused work pass.
- Has independent dependencies or blockers.
- Has a boundary that is hard to state clearly.
- Would need a broad or vague closing context.

Leaf WorkItems should be specific, bounded, and small enough for direct closure evaluation.

Before a leaf is actionable, it should have:

- A definition that states the work and the completion standard.
- A goal that names the desired outcome.
- Scope that states what is included.
- Boundary that states what is excluded.
- Known blockers represented with `blockedBy` or `blocks`.
- An assignee only when ownership is intentional.

Before a parent closes, its child tree must cover the whole parent goal. Closed children alone are not enough if the tree missed required work.

## WorkItem Quality

Use `definition` to state both the work and the completion standard.

Use `goal` for the intended outcome, `scope` for what is included, and `boundary` for what must stay outside the item. If the boundary is hard to write, split the item.

Good leaf definition pattern:

```text
Complete X in area Y so that Z outcome is true. Done means A, B, and C are true, and no work outside this boundary is included.
```

Weak definitions to avoid:

```text
Improve the system.
Clean this up.
Handle security.
Finish the API.
```

Split when an item needs:

- Different work types.
- Different closure criteria.
- Independent ordering, such as one part blocking another.
- Multiple unrelated files, subsystems, or trust boundaries.
- A large checklist hidden inside the definition.

Common type labels include:

- `PRD`: product or requirement definition.
- `TDD`: technical design definition.
- `DEV`: development work.
- `QA`: verification work.
- `SEC`: security assessment or risk work.
- `FIND`: specific finding or defect work.
- `DOC`: documentation work.
- `OPS`: operational work.

If one WorkItem needs more than one closure intent, split it.
