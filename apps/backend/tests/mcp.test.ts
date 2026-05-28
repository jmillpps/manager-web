import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

test("MCP server initializes, lists tools, calls dashboard, and reads resources", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "manager-mcp-"));
  const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "manager/mcp.ts"], {
    cwd: backendRoot,
    env: { ...process.env, MANAGER_DATA_FILE: path.join(dir, "manager.json") },
  });
  const client = new McpClient(child);
  try {
    const initialized = await client.call("initialize", { clientInfo: { name: "test", version: "0" } });
    assert.equal(initialized.serverInfo.name, "manager");

    const tools = await client.call("tools/list", {});
    assert.equal(tools.tools.some((tool: { name: string }) => tool.name === "workitem.next"), true);

    const dashboard = await client.call("tools/call", { name: "manager.dashboard", arguments: {} });
    assert.equal(dashboard.structuredContent.metrics.total, 0);

    const resources = await client.call("resources/list", {});
    assert.equal(resources.resources.some((resource: { uri: string }) => resource.uri === "manager://work-items"), true);

    const read = await client.call("resources/read", { uri: "manager://dashboard" });
    assert.match(read.contents[0].text, /"total": 0/);
  } finally {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

class McpClient {
  private nextId = 1;
  private pending = new Map<number, (value: unknown) => void>();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const message = JSON.parse(line) as { id: number; result?: unknown; error?: { message: string } };
      const resolve = this.pending.get(message.id);
      if (resolve === undefined) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error !== undefined) {
        throw new Error(message.error.message);
      }
      resolve(message.result);
    });
  }

  call(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }
}
