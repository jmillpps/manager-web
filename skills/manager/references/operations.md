# Manager Operations Reference

Use this reference when interacting with the Manager service through MCP, CLI, or HTTP.

## Service Assumptions

- Backend API: `http://localhost:4000` unless `MANAGER_API_BASE` or `--api-base` points elsewhere.
- Web UI: `http://localhost:3000` by default.
- Project path: the local checkout of the Manager repository when starting backend, web, or MCP services.
- CLI path: `${CODEX_HOME:-$HOME/.codex}/skills/manager/scripts/managerctl.py`

Do not manually edit the JSON store for normal WorkItem changes. Use MCP, CLI, or HTTP so validation and blocker mirroring run.

## CLI

```bash
MANAGERCTL="${CODEX_HOME:-$HOME/.codex}/skills/manager/scripts/managerctl.py"
python3 "$MANAGERCTL" status
python3 "$MANAGERCTL" next
```

Start the backend from the Manager project when the HTTP API is unavailable:

```bash
cd /path/to/manager-web
npm run dev:backend
```

Start the web UI when visual inspection is useful:

```bash
cd /path/to/manager-web
npm run dev:web
```

Add `--json` for structured output:

```bash
python3 "$MANAGERCTL" --json status
python3 "$MANAGERCTL" --json next
```

Create a root WorkItem:

```bash
python3 "$MANAGERCTL" workitem-create \
  --id WI-change \
  --name "Implement change" \
  --type DEV \
  --priority high \
  --scope "Work included in this change." \
  --boundary "Ownership limit for this item." \
  --goal "Outcome this item must achieve." \
  --definition "Specific work and completion standard."
```

Create a child WorkItem:

```bash
python3 "$MANAGERCTL" workitem-create \
  --parent WI-change \
  --id WI-change-child \
  --name "Complete bounded slice" \
  --type DEV \
  --priority high \
  --scope "Included work." \
  --boundary "Work outside this slice." \
  --goal "Outcome for this slice." \
  --definition "Complete the slice according to the stated boundary and closure standard."
```

Update a WorkItem:

```bash
python3 "$MANAGERCTL" workitem-update \
  --item WI-change-child \
  --definition "Updated work definition and completion standard."
```

Use `workitem-update` carefully:

- Passing `--blocks` or `--blocked-by` replaces that item's full dependency side. Prefer `blocks-add`, `blocks-remove`, `blocked-by-add`, and `blocked-by-remove` for single dependency changes.
- Passing `--children-json` replaces the WorkItem's child list. Prefer `workitem-create --parent ...` for normal child creation.
- Passing `--status` through `workitem-update` is supported, but `status-set` is clearer for workflow transitions.
- Use WorkItem `id` values, not case labels, for `--item`, `--parent`, `--target`, and dependency fields.

Set status:

```bash
python3 "$MANAGERCTL" status-set --item WI-change-child --status open
python3 "$MANAGERCTL" status-set --item WI-change-child --status active
python3 "$MANAGERCTL" status-set --item WI-change-child --status review
python3 "$MANAGERCTL" status-set --item WI-change-child --status in_review
python3 "$MANAGERCTL" workitem-update --item WI-change-child --closing-context "Closure rationale."
python3 "$MANAGERCTL" status-set --item WI-change-child --status closed
```

Manage blockers:

```bash
python3 "$MANAGERCTL" blocks-add --item WI-design --target WI-dev
python3 "$MANAGERCTL" blocked-by-add --item WI-dev --target WI-design
python3 "$MANAGERCTL" blocks-remove --item WI-design --target WI-dev
python3 "$MANAGERCTL" blocked-by-remove --item WI-dev --target WI-design
```

## MCP

Start the MCP server from the project:

```bash
cd /path/to/manager-web
npm --workspace @manager/backend run mcp
```

Primary tools:

- `manager.dashboard`
- `workitem.create`
- `workitem.update`
- `workitem.set_status`
- `workitem.add_blocks`
- `workitem.remove_blocks`
- `workitem.add_blocked_by`
- `workitem.remove_blocked_by`
- `workitem.next`

Primary resources:

- `manager://dashboard`
- `manager://work-items`
- `manager://work-items/queue`
- `manager://work-item/{workItemId}`

`manager://work-items/queue` returns effective queues: `workableItems`, `reviewItems`, `inReviewItems`, and `blockedItems`.

The individual WorkItem resource is dynamic and may not appear in `resources/list`; read it directly when the id is known.

## HTTP API

Core endpoints:

```text
GET  /dashboard
POST /work-items
POST /work-items/:workItemId
POST /work-items/:workItemId/status
POST /work-items/:workItemId/blocks
POST /work-items/:workItemId/blocks/remove
POST /work-items/:workItemId/blocked-by
POST /work-items/:workItemId/blocked-by/remove
GET  /work-items/next
```

## Operational Discipline

Before changing status or blockers, inspect the current item through the dashboard, queue, or individual WorkItem resource. Before closing, inspect children and blockers. After any blocker mutation, verify the relationship is mirrored.
