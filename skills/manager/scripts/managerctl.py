#!/usr/bin/env python3
"""HTTP CLI for the local Manager WorkItem service."""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any


DEFAULT_API_BASE = os.environ.get("MANAGER_API_BASE", "http://localhost:4000")


def main() -> int:
    parser = argparse.ArgumentParser(description="Manage nested WorkItems.")
    parser.add_argument("--api-base", default=DEFAULT_API_BASE, help="Manager backend API base URL.")
    parser.add_argument("--json", action="store_true", help="Print JSON output.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="Show WorkItem metrics.")
    sub.add_parser("next", help="Show the next open unblocked leaf WorkItem.")

    create = sub.add_parser("workitem-create", help="Create a root or nested WorkItem.")
    add_workitem_fields(create)
    create.add_argument("--parent")

    update = sub.add_parser("workitem-update", help="Update a WorkItem.")
    update.add_argument("--item", required=True)
    add_workitem_fields(update, required=False)

    status = sub.add_parser("status-set", help="Set WorkItem status.")
    status.add_argument("--item", required=True)
    status.add_argument("--status", required=True, choices=["open", "active", "review", "in_review", "closed"])

    blocks = sub.add_parser("blocks-add", help="Mark one WorkItem as blocking another.")
    blocks.add_argument("--item", required=True)
    blocks.add_argument("--target", required=True)

    blocks_remove = sub.add_parser("blocks-remove", help="Remove a blocks relationship.")
    blocks_remove.add_argument("--item", required=True)
    blocks_remove.add_argument("--target", required=True)

    blocked_by = sub.add_parser("blocked-by-add", help="Mark one WorkItem as blocked by another.")
    blocked_by.add_argument("--item", required=True)
    blocked_by.add_argument("--target", required=True)

    blocked_by_remove = sub.add_parser("blocked-by-remove", help="Remove a blocked-by relationship.")
    blocked_by_remove.add_argument("--item", required=True)
    blocked_by_remove.add_argument("--target", required=True)

    args = parser.parse_args()
    client = Client(args.api_base)

    if args.command == "status":
        result = client.get("/dashboard")
    elif args.command == "next":
        result = client.get("/work-items/next")
    elif args.command == "workitem-create":
        result = client.post("/work-items", {
            "parentId": args.parent,
            **workitem_payload(args),
        })
    elif args.command == "workitem-update":
        result = client.post(f"/work-items/{args.item}", {
            "workItemId": args.item,
            **workitem_payload(args),
        })
    elif args.command == "status-set":
        result = client.post(f"/work-items/{args.item}/status", {
            "workItemId": args.item,
            "status": args.status,
        })
    elif args.command == "blocks-add":
        result = client.post(f"/work-items/{args.item}/blocks", {
            "workItemId": args.item,
            "targetId": args.target,
        })
    elif args.command == "blocks-remove":
        result = client.post(f"/work-items/{args.item}/blocks/remove", {
            "workItemId": args.item,
            "targetId": args.target,
        })
    elif args.command == "blocked-by-add":
        result = client.post(f"/work-items/{args.item}/blocked-by", {
            "workItemId": args.item,
            "targetId": args.target,
        })
    elif args.command == "blocked-by-remove":
        result = client.post(f"/work-items/{args.item}/blocked-by/remove", {
            "workItemId": args.item,
            "targetId": args.target,
        })
    else:
        parser.error(f"unknown command {args.command}")

    print_result(result, args.json)
    return 0


def add_workitem_fields(parser: argparse.ArgumentParser, required: bool = True) -> None:
    parser.add_argument("--id")
    parser.add_argument("--name", required=required)
    parser.add_argument("--type", required=required)
    parser.add_argument("--assignee")
    parser.add_argument("--priority", required=required)
    parser.add_argument("--status", choices=["open", "active", "review", "in_review", "closed"])
    parser.add_argument("--scope", required=required)
    parser.add_argument("--boundary", required=required)
    parser.add_argument("--goal", required=required)
    parser.add_argument("--definition", required=required)
    parser.add_argument("--closing-context")
    parser.add_argument("--blocks", action="append")
    parser.add_argument("--blocked-by", action="append")
    parser.add_argument("--children-json", help="Nested WorkItem seeds as JSON.")


def workitem_payload(args: argparse.Namespace) -> dict[str, Any]:
    return {
        "id": args.id,
        "name": args.name,
        "type": args.type,
        "assignee": args.assignee,
        "priority": args.priority,
        "status": args.status,
        "scope": args.scope,
        "boundary": args.boundary,
        "goal": args.goal,
        "definition": args.definition,
        "closingContext": args.closing_context,
        "blocks": args.blocks,
        "blockedBy": args.blocked_by,
        "children": json.loads(args.children_json) if args.children_json else None,
    }


class Client:
    def __init__(self, api_base: str):
        self.api_base = api_base.rstrip("/")

    def get(self, path: str) -> Any:
        return self._request("GET", path, None)

    def post(self, path: str, body: dict[str, Any]) -> Any:
        return self._request("POST", path, compact(body))

    def _request(self, method: str, path: str, body: dict[str, Any] | None) -> Any:
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            f"{self.api_base}{path}",
            data=data,
            method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raw = error.read().decode("utf-8")
            raise SystemExit(f"manager service returned {error.code}: {raw}") from error
        except urllib.error.URLError as error:
            raise SystemExit(f"manager service is unavailable at {self.api_base}: {error.reason}") from error
        return json.loads(raw) if raw else {}


def compact(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: compact(item) for key, item in value.items() if item is not None}
    if isinstance(value, list):
        return [compact(item) for item in value]
    return value


def print_result(result: Any, as_json: bool) -> None:
    if as_json:
        print(json.dumps(result, indent=2))
        return
    if isinstance(result, dict) and "metrics" in result:
        metrics = result["metrics"]
        print(
            "WorkItems: "
            f"open {metrics['open']}, active {metrics['active']}, review {metrics['review']}, "
            f"in review {metrics.get('inReview', 0)}, "
            f"blocked {metrics['blocked']}, closed {metrics['closed']}/{metrics['total']}"
        )
        print(
            "Leaves: "
            f"workable {metrics['workable']}, closed {metrics['leafClosed']}/{metrics['leafTotal']}"
        )
        return
    if isinstance(result, dict) and "item" in result:
        item = result["item"]
        if item is None:
            print("No open unblocked leaf WorkItem.")
        else:
            work_item = item["item"]
            print(f"{work_item['id']}: {work_item['name']} ({work_item['status']}, priority {work_item['priority']})")
        return
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    sys.exit(main())
