#!/usr/bin/env node
import { createInterface } from "node:readline";

import type {
  CreateWorkItemRequest,
  DependencyRequest,
  UpdateWorkItemRequest,
  WorkItemStatus,
} from "@manager/contracts";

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
} from "./store";

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

const serverInfo = {
  name: "manager",
  version: "0.0.0",
};

const workItemFields = {
  parentId: { type: "string" },
  id: { type: "string" },
  name: { type: "string" },
  type: { type: "string" },
  assignee: { type: ["string", "null"] },
  priority: { type: "string" },
  status: { type: "string" },
  expanded: { type: "boolean" },
  scope: { type: "string" },
  boundary: { type: "string" },
  goal: { type: "string" },
  definition: { type: "string" },
  closingContext: { type: "string" },
  blocks: { type: "array" },
  blockedBy: { type: "array" },
  children: { type: "array" },
};

const tools: ToolDefinition[] = [
  {
    name: "manager.dashboard",
    description: "Read the WorkItem tree, flattened queue, metrics, review items, in-review items, and blocked items.",
    inputSchema: objectSchema({}),
    handler: async () => getDashboard(),
  },
  {
    name: "workitem.create",
    description: "Create a root WorkItem or a nested child WorkItem under parentId.",
    inputSchema: objectSchema(workItemFields, ["name", "type", "priority", "scope", "boundary", "goal", "definition"]),
    handler: async (args) => createWorkItem(args as unknown as CreateWorkItemRequest),
  },
  {
    name: "workitem.update",
    description: "Update a WorkItem's fields, dependency lists, status, or nested children.",
    inputSchema: objectSchema({
      workItemId: { type: "string" },
      ...workItemFields,
    }, ["workItemId"]),
    handler: async (args) => updateWorkItem(args as unknown as UpdateWorkItemRequest),
  },
  {
    name: "workitem.set_status",
    description: "Move a WorkItem to open, active, review, in_review, or closed. Blocked is computed from unresolved blockedBy relationships.",
    inputSchema: objectSchema({
      workItemId: { type: "string" },
      status: { type: "string" },
    }, ["workItemId", "status"]),
    handler: async (args) => setWorkItemStatus(requiredArg(args, "workItemId"), requiredArg(args, "status") as WorkItemStatus),
  },
  {
    name: "workitem.add_blocks",
    description: "Mark one WorkItem as blocking another. The target's blockedBy field is mirrored automatically.",
    inputSchema: objectSchema({
      workItemId: { type: "string" },
      targetId: { type: "string" },
    }, ["workItemId", "targetId"]),
    handler: async (args) => addBlocks(args as unknown as DependencyRequest),
  },
  {
    name: "workitem.remove_blocks",
    description: "Remove a blocks relationship. The target's blockedBy field is mirrored automatically.",
    inputSchema: objectSchema({
      workItemId: { type: "string" },
      targetId: { type: "string" },
    }, ["workItemId", "targetId"]),
    handler: async (args) => removeBlocks(args as unknown as DependencyRequest),
  },
  {
    name: "workitem.add_blocked_by",
    description: "Mark one WorkItem as blocked by another. The blocker item's blocks field is mirrored automatically.",
    inputSchema: objectSchema({
      workItemId: { type: "string" },
      targetId: { type: "string" },
    }, ["workItemId", "targetId"]),
    handler: async (args) => addBlockedBy(args as unknown as DependencyRequest),
  },
  {
    name: "workitem.remove_blocked_by",
    description: "Remove a blockedBy relationship. The blocker item's blocks field is mirrored automatically.",
    inputSchema: objectSchema({
      workItemId: { type: "string" },
      targetId: { type: "string" },
    }, ["workItemId", "targetId"]),
    handler: async (args) => removeBlockedBy(args as unknown as DependencyRequest),
  },
  {
    name: "workitem.next",
    description: "Return the highest-priority open leaf WorkItem with no active blockers.",
    inputSchema: objectSchema({}),
    handler: async () => ({ item: await nextWorkItem() }),
  },
];

const toolMap = new Map(tools.map((tool) => [tool.name, tool]));

async function handle(request: JsonRpcRequest): Promise<unknown> {
  switch (request.method) {
    case "initialize":
      return {
        protocolVersion: "2025-11-25",
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo,
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      };
    case "tools/call": {
      const params = asObject(request.params);
      const name = requiredArg(params, "name");
      const tool = toolMap.get(name);
      if (tool === undefined) {
        throw new McpError(-32602, `unknown tool ${name}`);
      }
      const result = await tool.handler(asObject(params.arguments ?? {}));
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      };
    }
    case "resources/list":
      return {
        resources: [
          {
            uri: "manager://dashboard",
            name: "Manager Dashboard",
            description: "WorkItem dashboard with queue and metrics.",
            mimeType: "application/json",
          },
          {
            uri: "manager://work-items",
            name: "Manager WorkItems",
            description: "Root WorkItems with nested child trees.",
            mimeType: "application/json",
          },
          {
            uri: "manager://work-items/queue",
            name: "Manager WorkItem Queue",
            description: "Current workable, review, in-review, and blocked WorkItems.",
            mimeType: "application/json",
          },
        ],
      };
    case "resources/read": {
      const uri = requiredArg(asObject(request.params), "uri");
      const text = await readResource(uri);
      return {
        contents: [{ uri, mimeType: "application/json", text }],
      };
    }
    case "prompts/list":
      return { prompts: [] };
    case "notifications/initialized":
      return undefined;
    default:
      throw new McpError(-32601, `method ${request.method} not found`);
  }
}

async function readResource(uri: string): Promise<string> {
  const dashboard = await getDashboard();
  if (uri === "manager://dashboard") {
    return JSON.stringify(dashboard, null, 2);
  }
  if (uri === "manager://work-items") {
    const state = await readManagerState();
    return JSON.stringify(state.workItems, null, 2);
  }
  if (uri === "manager://work-items/queue") {
    return JSON.stringify({
      workableItems: dashboard.workableItems,
      reviewItems: dashboard.reviewItems,
      inReviewItems: dashboard.inReviewItems,
      blockedItems: dashboard.blockedItems,
    }, null, 2);
  }
  const itemPrefix = "manager://work-item/";
  if (uri.startsWith(itemPrefix)) {
    const workItemId = uri.slice(itemPrefix.length);
    const item = dashboard.flatItems.find((entry) => entry.item.id === workItemId);
    if (item === undefined) {
      throw new McpError(-32602, `work item ${workItemId} was not found`);
    }
    return JSON.stringify(item, null, 2);
  }
  throw new McpError(-32602, `unknown resource ${uri}`);
}

function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
}

function asObject(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new McpError(-32602, "params must be an object");
  }
  return value as Record<string, unknown>;
}

function requiredArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new McpError(-32602, `${name} is required`);
  }
  return value.trim();
}

class McpError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  void handleLine(line);
});

async function handleLine(line: string): Promise<void> {
  if (line.trim().length === 0) {
    return;
  }
  let request: JsonRpcRequest;
  try {
    request = JSON.parse(line) as JsonRpcRequest;
  } catch (error) {
    writeResponse(null, undefined, toError(-32700, error));
    return;
  }
  if (request.id === undefined && request.method.startsWith("notifications/")) {
    try {
      await handle(request);
    } catch {
      // Notifications do not receive responses.
    }
    return;
  }
  try {
    const result = await handle(request);
    if (request.id !== undefined) {
      writeResponse(request.id, result);
    }
  } catch (error) {
    const code = error instanceof McpError ? error.code : -32603;
    writeResponse(request.id ?? null, undefined, toError(code, error));
  }
}

function writeResponse(id: JsonRpcId, result?: unknown, error?: { code: number; message: string }): void {
  const payload = error === undefined
    ? { jsonrpc: "2.0", id, result }
    : { jsonrpc: "2.0", id, error };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function toError(code: number, error: unknown): { code: number; message: string } {
  return {
    code,
    message: error instanceof Error ? error.message : String(error),
  };
}
