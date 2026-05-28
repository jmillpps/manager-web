import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backendDir = path.join(root, "apps", "backend");
const webDir = path.join(root, "apps", "web");
const backendPort = numberFromEnv("MANAGER_BACKEND_PORT", 4000);
const webPort = numberFromEnv("MANAGER_WEB_PORT", 3000);
const checkOnly = process.argv.includes("--check");

const failures = [];

const nodeMajor = Number(process.versions.node.split(".")[0] ?? "0");
if (!Number.isSafeInteger(nodeMajor) || nodeMajor < 18) {
  failures.push(`Node.js 18 or newer is required. Current version: ${process.version}`);
}

const encoreVersion = await readEncoreVersion();
const sdkVersion = await readEncoreSdkVersion();
if (encoreVersion === null) {
  failures.push([
    "Encore CLI was not found on PATH.",
    "Install it with: brew install encoredev/tap/encore",
    "Then confirm with: encore version",
  ].join("\n"));
} else if (compareVersions(encoreVersion, sdkVersion) < 0) {
  failures.push([
    `Encore CLI ${encoreVersion} is older than encore.dev ${sdkVersion}.`,
    "Update it with: encore version update",
    "Then confirm with: encore version",
  ].join("\n"));
}

if (backendPort === webPort) {
  failures.push(`Backend and web ports must be different. Both are set to ${backendPort}.`);
}

if (!(await fileExists(localBin("next")))) {
  failures.push("Dependencies are not installed. Run: npm install");
}

for (const port of [
  { label: "backend", port: backendPort },
  { label: "web", port: webPort },
]) {
  if (!(await portIsOpen(port.port))) {
    failures.push(`Port ${port.port} is already in use for the ${port.label} service.`);
  }
}

if (failures.length > 0) {
  console.error("Manager startup checks failed:\n");
  for (const failure of failures) {
    console.error(`- ${failure.replaceAll("\n", "\n  ")}`);
  }
  console.error("\nOptional port overrides:");
  console.error("  MANAGER_BACKEND_PORT=4100 MANAGER_WEB_PORT=3100 npm run dev");
  process.exit(1);
}

console.log("Manager startup checks passed.");
console.log(`Backend: http://127.0.0.1:${backendPort}`);
console.log(`Web:     http://localhost:${webPort}`);

if (checkOnly) {
  process.exit(0);
}

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    shutdown(signal);
  });
}

const children = [];
const backend = registerChild(spawnProcess("backend", "encore", [
  "run",
  "--browser=never",
  `--listen=127.0.0.1:${backendPort}`,
], {
  cwd: backendDir,
}));

console.log("Waiting for backend readiness...");
try {
  await waitForHttp(`http://127.0.0.1:${backendPort}/dashboard`, 60_000);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  shutdown("SIGTERM");
  process.exit(1);
}

registerChild(spawnProcess("web", localBin("next"), [
  "dev",
  "-p",
  String(webPort),
], {
  cwd: webDir,
  env: {
    ...process.env,
    NEXT_PUBLIC_MANAGER_API_BASE: process.env.NEXT_PUBLIC_MANAGER_API_BASE
      ?? `http://localhost:${backendPort}`,
  },
}));

function spawnProcess(label, command, args, options) {
  const child = spawn(command, args, {
    stdio: "inherit",
    ...options,
  });
  child.managerLabel = label;
  child.on("error", (error) => {
    console.error(`${label} failed to start: ${error.message}`);
    shutdown("SIGTERM");
    process.exit(1);
  });
  return child;
}

function registerChild(child) {
  children.push(child);
  child.on("exit", (code, signal) => {
    if (shuttingDown) {
      return;
    }
    console.error(`${child.managerLabel} exited with ${signal ?? code ?? "unknown status"}`);
    shutdown("SIGTERM");
    process.exitCode = typeof code === "number" ? code : 1;
  });
  return child;
}

function shutdown(signal) {
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal);
    }
  }
}

async function waitForHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    if (backend.exitCode !== null || backend.signalCode !== null) {
      throw new Error("backend exited before becoming ready");
    }
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) {
        console.log("Backend is ready.");
        return;
      }
      lastError = `${response.status} ${response.statusText}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.error(`Backend did not become ready at ${url}: ${lastError}`);
  shutdown("SIGTERM");
  process.exit(1);
}

async function readEncoreVersion() {
  try {
    const output = await execFileText("encore", ["version"]);
    const match = output.match(/v?(\d+\.\d+\.\d+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

async function readEncoreSdkVersion() {
  const raw = await readFile(path.join(root, "apps", "backend", "package.json"), "utf8");
  const version = JSON.parse(raw).dependencies["encore.dev"];
  const match = version.match(/(\d+\.\d+\.\d+)/);
  if (match === null) {
    throw new Error(`Could not parse encore.dev version from apps/backend/package.json: ${version}`);
  }
  return match[1];
}

function execFileText(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd: root }, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(`${stdout}${stderr}`);
    });
  });
}

function portIsOpen(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => {
      resolve(false);
    });
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function localBin(name) {
  return path.join(root, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
}

function numberFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 65535) {
    console.error(`${name} must be a valid TCP port. Received: ${raw}`);
    process.exit(1);
  }
  return value;
}
