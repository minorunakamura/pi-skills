import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Windows-only guarantees. Other platforms report every test as skipped.
const windows = process.platform === "win32";
const skip = windows ? false : "Windows only";

const scripts = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../skills/commit/scripts",
);
const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");

type Reference = {
  directory: string;
  repository: string;
  files: Record<string, unknown>;
};

let base = "";
let bun = "";
if (windows) {
  // Private preparations and Git configuration stay inside this owned directory.
  base = realpathSync.native(
    mkdtempSync(join(tmpdir(), "commit-windows-test-")),
  );
  // A root after() hook runs while later top-level tests still need the directory.
  process.on("exit", () => rmSync(base, { recursive: true, force: true }));
  writeFileSync(join(base, "gitconfig"), "");
  process.env.TEMP = base;
  process.env.TMP = base;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = join(base, "gitconfig");
  const path = (process.env.PATH ?? "").split(delimiter);
  bun =
    process.env.VERIFY_BUN ??
    path
      .map((directory) => join(directory, "bun.exe"))
      .find((candidate) => existsSync(candidate)) ??
    "";
  assert.notEqual(bun, "", "bun.exe is required on PATH or in VERIFY_BUN");
  process.env.PATH = [dirname(bun), ...path].join(delimiter);
}

function childEnv() {
  const env = { ...process.env };
  delete env.BUN_OPTIONS;
  delete env.NODE_OPTIONS;
  return env;
}

function fixture() {
  const owned = mkdtempSync(join(base, "case-"));
  const repo = join(owned, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: repo, env: childEnv() });
    assert.equal(result.status, 0, `fixture git ${args[0]} failed`);
    return result.stdout.toString().trim();
  };
  git("init", "-b", "main");
  git("config", "user.name", "Test User");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(repo, "example.txt"), "base\n");
  git("add", "example.txt");
  git("commit", "-m", "docs: add example");
  const cli = (command: string, input: unknown = {}) => {
    const result = spawnSync(
      bun,
      [
        `--config=${join(scripts, "bunfig.toml")}`,
        "--env-file=/dev/null",
        "--no-install",
        join(scripts, "commit-workflow.ts"),
        command,
        "--repository",
        repo,
      ],
      { cwd: scripts, env: childEnv(), input: JSON.stringify(input) },
    );
    assert.equal(result.stderr.toString(), "");
    return {
      exit: result.status,
      value: JSON.parse(result.stdout.toString()) as Record<string, unknown>,
    };
  };
  return { owned, repo, git, cli };
}

function readdirPrivate() {
  return readdirSync(base).filter((name) => name.startsWith("pi-commit-"));
}

function system(executable: string, args: string[], env = childEnv()) {
  const result = spawnSync(join(system32, executable), args, {
    env,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${executable} failed`);
  return result.stdout;
}

// Independent of the product's bun:ffi checks. SIDs never reach assertion messages.
function grantedOnlyToCurrentUser(path: string): boolean {
  const user = /"(S-[\d-]+)"\s*$/.exec(
    system("whoami.exe", ["/user", "/fo", "csv", "/nh"]),
  )?.[1];
  assert.ok(user, "current user SID is unavailable");
  const env: NodeJS.ProcessEnv = { ...childEnv(), ACL_PATH: path };
  delete env.PSModulePath;
  const sddl = system(
    join("WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-Acl -LiteralPath $env:ACL_PATH).Sddl",
    ],
    env,
  ).trim();
  const parsed = /^O:(.+?)G:.+?D:([A-Z]*)((?:\([^)]*\))*)$/.exec(sddl);
  assert.ok(parsed, "unexpected security descriptor form");
  const entries = [...parsed[3].matchAll(/\(([^)]*)\)/g)].map((entry) =>
    entry[1].split(";"),
  );
  return (
    parsed[1] === user &&
    entries.length > 0 &&
    entries.every((entry) => entry[0] === "A" && entry[5] === user)
  );
}

await test("bundled CLI inspect keeps the private preparation owned by and granted only to the current user", {
  skip,
}, () => {
  const f = fixture();
  writeFileSync(join(f.repo, "example.txt"), "base\npending\n");
  const inspected = f.cli("inspect", { mode: "commit-main" });
  assert.equal(inspected.exit, 0, JSON.stringify(inspected.value));
  const reference = inspected.value.reference as Reference;
  assert.equal(dirname(reference.directory), base);
  assert.match(
    reference.directory,
    /\\pi-commit-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/,
  );
  const names = Object.keys(reference.files);
  assert.equal(names.length, 1);
  assert.equal(
    grantedOnlyToCurrentUser(reference.directory),
    true,
    "private directory is not restricted to the current user",
  );
  assert.equal(
    grantedOnlyToCurrentUser(join(reference.directory, names[0])),
    true,
    "private file is not restricted to the current user",
  );
  // Control for the ACL observation itself: an ordinary directory is not private.
  assert.equal(grantedOnlyToCurrentUser(f.repo), false);
  const cleaned = f.cli("cleanup", { reference });
  assert.equal(cleaned.exit, 0, JSON.stringify(cleaned.value));
  assert.deepEqual(cleaned.value.cleanup, { complete: true, remaining: [] });
  assert.equal(existsSync(reference.directory), false);
});

await test("bundled CLI commits only the selected sub/a.txt path and completes cleanup", {
  skip,
}, () => {
  const f = fixture();
  const parent = f.git("rev-parse", "HEAD");
  mkdirSync(join(f.repo, "sub"));
  writeFileSync(join(f.repo, "sub", "a.txt"), "selected\n");
  writeFileSync(join(f.repo, "example.txt"), "base\nunselected\n");
  const inspected = f.cli("inspect", {
    mode: "commit-main",
    scope: { kind: "paths", paths: ["sub/a.txt"] },
  });
  assert.equal(inspected.exit, 0, JSON.stringify(inspected.value));
  const materials = f.cli("materials", {
    reference: inspected.value.reference,
  });
  assert.equal(materials.exit, 0, JSON.stringify(materials.value));
  assert.equal(materials.value.phase, "materials");
  const message = "docs: add selected file\n";
  const planned = f.cli("plan", {
    reference: materials.value.reference,
    message,
  });
  assert.equal(planned.exit, 0, JSON.stringify(planned.value));
  assert.equal(planned.value.phase, "plan");
  const executed = f.cli("execute", { reference: planned.value.reference });
  assert.equal(executed.exit, 0, JSON.stringify(executed.value));
  assert.equal(executed.value.phase, "committed");
  assert.deepEqual(executed.value.cleanup, { complete: true, remaining: [] });
  assert.equal(f.git("rev-parse", "HEAD^"), parent);
  assert.equal(f.git("rev-parse", "HEAD^{tree}"), planned.value.tree);
  assert.equal(f.git("log", "-1", "--format=%B"), message.trim());
  assert.equal(
    f.git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"),
    "sub/a.txt",
  );
  assert.equal(f.git("show", "HEAD:sub/a.txt"), "selected");
  assert.equal(f.git("status", "--porcelain"), "M example.txt");
  const reference = planned.value.reference as Reference;
  assert.equal(existsSync(reference.directory), false);
});

await test("bundled CLI selects sub/a.txt through sub/ and accepts ./ as a selected path", {
  skip,
}, () => {
  const f = fixture();
  mkdirSync(join(f.repo, "sub"));
  writeFileSync(join(f.repo, "sub", "a.txt"), "selected\n");
  writeFileSync(join(f.repo, "example.txt"), "base\nunselected\n");
  const inspected = f.cli("inspect", {
    mode: "commit-main",
    scope: { kind: "paths", paths: ["sub/"] },
  });
  assert.equal(inspected.exit, 0, JSON.stringify(inspected.value));
  const materials = f.cli("materials", {
    reference: inspected.value.reference,
  });
  assert.equal(materials.exit, 0, JSON.stringify(materials.value));
  assert.equal(materials.value.phase, "materials");
  assert.deepEqual(materials.value.files, [{ path: "sub/a.txt", index: "A" }]);
  const cleaned = f.cli("cleanup", { reference: materials.value.reference });
  assert.equal(cleaned.exit, 0, JSON.stringify(cleaned.value));
  assert.deepEqual(cleaned.value.cleanup, { complete: true, remaining: [] });
  const whole = f.cli("inspect", {
    mode: "commit-main",
    scope: { kind: "paths", paths: ["./"] },
  });
  assert.equal(whole.exit, 0, JSON.stringify(whole.value));
  const wholeCleaned = f.cli("cleanup", { reference: whole.value.reference });
  assert.equal(wholeCleaned.exit, 0, JSON.stringify(wholeCleaned.value));
  assert.deepEqual(wholeCleaned.value.cleanup, {
    complete: true,
    remaining: [],
  });
  assert.deepEqual(readdirPrivate(), []);
});

await test("bundled CLI rejects a selected path outside the repository", {
  skip,
}, () => {
  const f = fixture();
  mkdirSync(join(f.repo, "sub"));
  writeFileSync(join(f.repo, "sub", "a.txt"), "selected\n");
  writeFileSync(join(f.owned, "outside.txt"), "outside\n");
  const head = f.git("rev-parse", "HEAD");
  for (const path of ["../outside.txt", "sub/../../../outside.txt"]) {
    const rejected = f.cli("inspect", {
      mode: "commit-main",
      scope: { kind: "paths", paths: [path] },
    });
    assert.equal(rejected.exit, 1, path);
    assert.equal(rejected.value.error, "path_outside_repository", path);
    assert.equal(rejected.value.reference, undefined);
  }
  assert.equal(f.git("rev-parse", "HEAD"), head);
  assert.equal(
    f.git("status", "--porcelain", "--untracked-files=all"),
    "?? sub/a.txt",
  );
});

function inspectedPreparation() {
  const f = fixture();
  writeFileSync(join(f.repo, "example.txt"), "base\npending\n");
  const inspected = f.cli("inspect", { mode: "commit-main" });
  assert.equal(inspected.exit, 0, JSON.stringify(inspected.value));
  const reference = inspected.value.reference as Reference;
  const [name] = Object.keys(reference.files);
  return { ...f, reference, file: join(reference.directory, name) };
}

// Everyone (S-1-1-0) gains read access; nothing else about the entry changes.
function grantEveryoneRead(path: string, inherit: boolean) {
  system("icacls.exe", [
    path,
    "/grant",
    inherit ? "*S-1-1-0:(OI)(CI)R" : "*S-1-1-0:R",
  ]);
  assert.equal(grantedOnlyToCurrentUser(path), false);
}

for (const [changed, error, tamper] of [
  [
    "directory ACL is loosened",
    "private_directory_changed",
    (p: ReturnType<typeof inspectedPreparation>) =>
      grantEveryoneRead(p.reference.directory, true),
  ],
  [
    "file ACL is loosened",
    "private_file_changed",
    (p: ReturnType<typeof inspectedPreparation>) =>
      grantEveryoneRead(p.file, false),
  ],
  [
    "directory is replaced",
    "private_directory_changed",
    (p: ReturnType<typeof inspectedPreparation>) => {
      const bytes = readFileSync(p.file);
      renameSync(p.reference.directory, join(p.owned, "original"));
      mkdirSync(p.reference.directory);
      // Same name, bytes and private ACL; only the directory identity differs.
      const user = /"(S-[\d-]+)"\s*$/.exec(
        system("whoami.exe", ["/user", "/fo", "csv", "/nh"]),
      )?.[1];
      assert.ok(user, "current user SID is unavailable");
      system("icacls.exe", [
        p.reference.directory,
        "/inheritance:r",
        "/grant:r",
        `*${user}:(OI)(CI)F`,
      ]);
      writeFileSync(p.file, bytes);
      assert.equal(grantedOnlyToCurrentUser(p.reference.directory), true);
      assert.equal(grantedOnlyToCurrentUser(p.file), true);
    },
  ],
  [
    "file is replaced",
    "private_file_changed",
    (p: ReturnType<typeof inspectedPreparation>) => {
      // Same name, bytes and inherited ACL; only the file identity differs.
      const bytes = readFileSync(p.file);
      renameSync(p.file, join(p.reference.directory, "original"));
      writeFileSync(p.file, bytes);
      assert.equal(grantedOnlyToCurrentUser(p.file), true);
    },
  ],
] as const) {
  await test(`bundled CLI refuses to read or delete a private preparation whose ${changed}`, {
    skip,
  }, () => {
    const p = inspectedPreparation();
    tamper(p);
    const bytes = readFileSync(p.file);
    const read = p.cli("materials", { reference: p.reference });
    assert.equal(read.exit, 1);
    assert.equal(read.value.error, error);
    assert.equal(read.value.reference, undefined);
    const cleaned = p.cli("cleanup", { reference: p.reference });
    assert.equal(cleaned.exit, 1);
    assert.equal(cleaned.value.error, error);
    assert.deepEqual(readFileSync(p.file), bytes);
    assert.equal(p.git("status", "--porcelain"), "M example.txt");
  });
}

const hostModules: Record<string, string> = {
  "@earendil-works/pi-ai":
    "export const Type = { Object: properties => ({type: 'object', properties}), String: () => ({type: 'string'}) };",
  "@earendil-works/pi-tui":
    "export class Text {} export class Markdown {} export class Spacer {} export class Box {}",
  "@earendil-works/pi-coding-agent":
    "export function getMarkdownTheme() { return {}; }",
};
type ToolResult = {
  isError?: boolean;
  details: {
    error?: string;
    bun?: string;
    probeFailure?: string;
    processExitConfirmed?: boolean;
    phase?: string;
    cleanup?: unknown;
    result?: { reference: Reference };
  };
};
type Tool = {
  execute(
    id: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResult>;
};
const tools = new Map<string, Tool>();
if (windows) {
  // Pi supplies these modules; only the host boundary is stubbed.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return Object.hasOwn(hostModules, specifier)
        ? {
            url: `data:text/javascript,${encodeURIComponent(hostModules[specifier])}`,
            shortCircuit: true,
          }
        : nextResolve(specifier, context);
    },
  });
  const { default: register } = await import("../extensions/commit-status.js");
  register({
    registerTool(value: Tool & { name: string }) {
      tools.set(value.name, value);
    },
  });
}
function inspectWith(repository: string, signal?: AbortSignal) {
  return tools
    .get("commit_inspect")!
    .execute(
      "inspect",
      { repository, input: JSON.stringify({ mode: "commit-main" }) },
      signal,
      undefined,
      { mode: "rpc" },
    );
}
function workflowWith(
  repository: string,
  operation: string,
  input: unknown,
  inspections: ToolResult[] = [],
) {
  return tools
    .get("commit_workflow")!
    .execute(
      "workflow",
      { repository, operation, input },
      undefined,
      undefined,
      {
        mode: "rpc",
        sessionManager: {
          getBranch: () =>
            inspections.map((inspection) => ({
              type: "message",
              message: {
                role: "toolResult",
                toolName: "commit_inspect",
                isError: false,
                details: inspection.details,
              },
            })),
        },
      },
    );
}

await test("commit_inspect finds bun.exe and accepts C:/ and C:\\ repository forms with a canonical reference", {
  skip,
}, async () => {
  const f = fixture();
  writeFileSync(join(f.repo, "example.txt"), "base\npending\n");
  assert.match(f.repo, /^[A-Z]:\\/);
  for (const repository of [f.repo, f.repo.replaceAll("\\", "/")]) {
    const inspected = await inspectWith(repository);
    assert.equal(inspected.isError, undefined, inspected.details.error);
    const bunPath = inspected.details.bun ?? "";
    assert.match(bunPath, /\\bun\.exe$/i);
    assert.equal(existsSync(bunPath), true);
    const reference = inspected.details.result?.reference;
    assert.ok(reference);
    assert.equal(reference.repository, f.repo);
    // Without inspect evidence a reference operation starts nothing.
    const unproven = await workflowWith(
      repository,
      "cleanup",
      { reference },
      [],
    );
    assert.equal(unproven.isError, true);
    assert.equal(unproven.details.error, "inspect_evidence_unavailable");
    assert.equal(existsSync(reference.directory), true);
    // Reference operations accept the same form and reuse the inspected Bun.
    const cleaned = await workflowWith(repository, "cleanup", { reference }, [
      inspected,
    ]);
    assert.equal(cleaned.isError, false, cleaned.details.error);
    assert.equal(cleaned.details.phase, "cancelled");
    assert.deepEqual(cleaned.details.cleanup, {
      complete: true,
      remaining: [],
    });
    assert.equal(existsSync(reference.directory), false);
  }
});

await test("commit_inspect rejects a repository reached through a junction", {
  skip,
}, async () => {
  const f = fixture();
  writeFileSync(join(f.repo, "example.txt"), "base\npending\n");
  const junction = join(f.owned, "junction");
  symlinkSync(f.repo, junction, "junction");
  assert.equal(realpathSync.native(junction), f.repo);
  const before = new Set(readdirPrivate());
  const rejected = await inspectWith(junction);
  assert.equal(rejected.isError, true);
  assert.equal(rejected.details.error, "invalid_input");
  assert.equal(rejected.details.result, undefined);
  assert.deepEqual(new Set(readdirPrivate()), before);
});

await test("commit_workflow destinations reports Bun discovery failure when PATH has no bun.exe", {
  skip,
}, async () => {
  const f = fixture();
  const empty = join(f.owned, "empty-path");
  mkdirSync(empty);
  const path = process.env.PATH;
  process.env.PATH = empty;
  let result: ToolResult;
  try {
    result = await workflowWith(f.repo, "destinations", { mode: "push" });
  } finally {
    process.env.PATH = path;
  }
  assert.equal(result.isError, true);
  assert.equal(
    result.details.error,
    "Bun 1.3.0+ executable required; discovery or protected probe failed",
  );
});

// A stand-in bun.exe that never answers: it starts one grandchild, records both pids
// and hangs. The grandchild is detached because Bun otherwise ends its own children
// when it exits, which would hide a stop that reaches only the Bun process itself.
// Compiled by the real Bun inside the owned directory, so no script shim is involved.
const hangingSource = `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
if (process.env.COMMIT_WINDOWS_TEST_ROLE !== "grandchild") {
  const grandchild = spawn(process.execPath, [], {
    env: { ...process.env, COMMIT_WINDOWS_TEST_ROLE: "grandchild" },
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  writeFileSync(
    process.env.COMMIT_WINDOWS_TEST_PIDS,
    JSON.stringify([process.pid, grandchild.pid]),
  );
}
setInterval(() => {}, 1000);
`;
let hangingDirectory = "";
function hangingBunDirectory() {
  if (hangingDirectory) return hangingDirectory;
  const owned = mkdtempSync(join(base, "hanging-"));
  writeFileSync(join(owned, "hang.ts"), hangingSource);
  mkdirSync(join(owned, "bin"));
  const built = spawnSync(
    bun,
    [
      "build",
      "--compile",
      join(owned, "hang.ts"),
      "--outfile",
      join(owned, "bin", "bun.exe"),
    ],
    { cwd: owned, env: childEnv() },
  );
  assert.equal(built.status, 0, "hanging bun.exe fixture build failed");
  hangingDirectory = join(owned, "bin");
  return hangingDirectory;
}

// Independent of the product's own liveness check.
function running(pid: number) {
  return system("tasklist.exe", [
    "/FI",
    `PID eq ${pid}`,
    "/FO",
    "CSV",
    "/NH",
  ]).includes(`"${pid}"`);
}

async function until(condition: () => boolean, milliseconds: number) {
  const deadline = Date.now() + milliseconds;
  while (!condition()) {
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, 50));
  }
  return true;
}

// Runs commit_inspect against the hanging bun.exe and reports what was left running
// when the tool returned. Stops only the pids this run recorded.
async function inspectHangingBun(cancelWhenStarted: boolean) {
  const f = fixture();
  const pidsFile = join(f.owned, "pids.json");
  const pids = (): number[] =>
    existsSync(pidsFile)
      ? (JSON.parse(readFileSync(pidsFile, "utf8")) as number[])
      : [];
  const directory = hangingBunDirectory();
  const before = new Set(readdirPrivate());
  const path = process.env.PATH;
  process.env.PATH = directory;
  process.env.COMMIT_WINDOWS_TEST_PIDS = pidsFile;
  try {
    const controller = new AbortController();
    const pending = inspectWith(f.repo, controller.signal);
    if (cancelWhenStarted) {
      assert.equal(
        await until(() => pids().length === 2, 4000),
        true,
        "hanging bun.exe did not start before the probe timeout",
      );
      controller.abort();
    }
    const result = await pending;
    const [body, grandchild] = pids();
    assert.ok(body && grandchild, "hanging bun.exe did not record its pids");
    assert.equal(result.details.bun, join(directory, "bun.exe"));
    const bodyRunning = running(body);
    // The tool confirms only the Bun process itself; its tree is stopped by then.
    const grandchildStopped = await until(() => !running(grandchild), 2000);
    assert.deepEqual(new Set(readdirPrivate()), before);
    return { result, bodyRunning, grandchildStopped };
  } finally {
    process.env.PATH = path;
    delete process.env.COMMIT_WINDOWS_TEST_PIDS;
    for (const pid of pids()) {
      try {
        process.kill(pid);
      } catch {
        /* Already stopped. */
      }
    }
    // The owned directory cannot be removed while its bun.exe is still running.
    await until(() => pids().every((pid) => !running(pid)), 5000);
  }
}

await test("commit_inspect stops a hanging Bun and its grandchild when the version probe times out", {
  skip,
}, async () => {
  const stopped = await inspectHangingBun(false);
  assert.equal(stopped.result.isError, true);
  assert.equal(
    stopped.result.details.error,
    "Bun 1.3.0+ executable required; discovery or protected probe failed",
  );
  assert.equal(stopped.result.details.probeFailure, "timeout");
  assert.equal(stopped.bodyRunning, false, "Bun process is still running");
  assert.equal(stopped.grandchildStopped, true, "grandchild is still running");
  assert.equal(stopped.result.details.processExitConfirmed, true);
});

await test("commit_inspect stops a hanging Bun and its grandchild when cancelled", {
  skip,
}, async () => {
  const stopped = await inspectHangingBun(true);
  assert.equal(stopped.result.isError, true);
  assert.equal(stopped.result.details.error, "cancelled");
  assert.equal(stopped.result.details.probeFailure, "cancelled");
  assert.equal(stopped.bodyRunning, false, "Bun process is still running");
  assert.equal(stopped.grandchildStopped, true, "grandchild is still running");
  assert.equal(stopped.result.details.processExitConfirmed, true);
});

// A stand-in executable compiled by the real Bun: it records its arguments and the
// size of its stdin, then exits with the requested status. Used as gitleaks.exe (the
// real Gitleaks is not involved) and as an ssh.exe that must not be consulted.
const recorderSource = `import { appendFileSync, readFileSync } from "node:fs";
appendFileSync(
  process.env.COMMIT_WINDOWS_TEST_RECORDER,
  JSON.stringify({ args: process.argv.slice(2), bytes: readFileSync(0).length }) + "\\n",
);
process.exit(Number(process.env.COMMIT_WINDOWS_TEST_RECORDER_EXIT));
`;
function recorder(name: string) {
  const owned = mkdtempSync(join(base, "recorder-"));
  writeFileSync(join(owned, "recorder.ts"), recorderSource);
  mkdirSync(join(owned, "bin"));
  const built = spawnSync(
    bun,
    [
      "build",
      "--compile",
      join(owned, "recorder.ts"),
      "--outfile",
      join(owned, "bin", name),
    ],
    { cwd: owned, env: childEnv() },
  );
  assert.equal(built.status, 0, `${name} fixture build failed`);
  return { owned, calls: join(owned, "calls.jsonl") };
}

await test("bundled CLI runs gitleaks.exe from PATH on the staged diff and stops when it reports a finding", {
  skip,
}, () => {
  const { owned, calls } = recorder("gitleaks.exe");
  // Earlier tamper tests deliberately leave preparations the product refuses to delete.
  const before = readdirPrivate();
  const path = process.env.PATH;
  process.env.PATH = [join(owned, "bin"), path].join(delimiter);
  process.env.COMMIT_WINDOWS_TEST_RECORDER = calls;
  try {
    for (const [exit, expected] of [
      ["0", "passed"],
      ["1", "staged_secret_scan_failed"],
    ]) {
      process.env.COMMIT_WINDOWS_TEST_RECORDER_EXIT = exit;
      rmSync(calls, { force: true });
      const f = fixture();
      const head = f.git("rev-parse", "HEAD");
      writeFileSync(join(f.repo, "example.txt"), "base\npending\n");
      const inspected = f.cli("inspect", { mode: "commit-main" });
      assert.equal(inspected.exit, 0, JSON.stringify(inspected.value));
      const materials = f.cli("materials", {
        reference: inspected.value.reference,
      });
      const [call] = readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row) as { args: string[]; bytes: number });
      assert.equal(call.args[0], "stdin");
      assert.ok(call.bytes > 0, "staged diff did not reach the scanner");
      if (exit === "0") {
        assert.equal(materials.exit, 0, JSON.stringify(materials.value));
        assert.equal(materials.value.scanner, expected);
        const cleaned = f.cli("cleanup", {
          reference: materials.value.reference,
        });
        assert.equal(cleaned.exit, 0, JSON.stringify(cleaned.value));
      } else {
        assert.equal(materials.exit, 1);
        assert.equal(materials.value.error, expected);
        assert.equal(f.git("rev-parse", "HEAD"), head);
      }
    }
  } finally {
    process.env.PATH = path;
    delete process.env.COMMIT_WINDOWS_TEST_RECORDER;
    delete process.env.COMMIT_WINDOWS_TEST_RECORDER_EXIT;
  }
  assert.deepEqual(readdirPrivate(), before);
});

await test("bundled CLI pushes a new commit to a local bare at a drive-letter path without consulting ssh", {
  skip,
}, () => {
  // Git for Windows treats C:\\... as a local path, never as scp-like host "C".
  const { owned, calls } = recorder("ssh.exe");
  const f = fixture();
  const bare = join(f.owned, "remote.git");
  assert.match(bare, /^[A-Z]:\\/);
  f.git("init", "--bare", "-b", "main", bare);
  f.git("remote", "add", "origin", bare);
  f.git("push", "origin", "main");
  const parent = f.git("rev-parse", "HEAD");
  writeFileSync(join(f.repo, "example.txt"), "base\npending\n");
  const path = process.env.PATH;
  process.env.PATH = [join(owned, "bin"), path].join(delimiter);
  process.env.COMMIT_WINDOWS_TEST_RECORDER = calls;
  process.env.COMMIT_WINDOWS_TEST_RECORDER_EXIT = "99";
  try {
    const candidates = f.cli("destinations", { mode: "push" });
    assert.equal(candidates.exit, 0, JSON.stringify(candidates.value));
    assert.deepEqual(candidates.value.remotes, [
      { name: "origin", url: bare, repository: null, reasons: [] },
    ]);
    // C:/ is the same local path; a drive-relative C:name stays an scp-like host.
    const slashed = bare.replaceAll("\\", "/");
    f.git("remote", "set-url", "origin", slashed);
    assert.deepEqual(f.cli("destinations", { mode: "push" }).value.remotes, [
      { name: "origin", url: slashed, repository: null, reasons: [] },
    ]);
    // PR mode rejects a drive path as a GitHub repository before any ssh lookup.
    for (const url of [bare, slashed]) {
      f.git("remote", "set-url", "origin", url);
      const pr = f.cli("destinations", { mode: "pr" });
      assert.equal(pr.exit, 0, JSON.stringify(pr.value));
      assert.deepEqual(pr.value.remotes, [
        {
          name: "origin",
          url,
          repository: null,
          reasons: ["unsupported_pr_repository"],
        },
      ]);
    }
    assert.equal(
      existsSync(calls),
      false,
      "drive path remote consulted ssh in PR mode",
    );
    f.git("remote", "set-url", "origin", "C:remote.git");
    assert.deepEqual(f.cli("destinations", { mode: "push" }).value.remotes, [
      {
        name: "origin",
        url: null,
        repository: null,
        reasons: ["ssh_host_unresolved"],
      },
    ]);
    assert.ok(existsSync(calls), "drive-relative remote did not consult ssh");
    rmSync(calls);
    f.git("remote", "set-url", "origin", bare);
    const inspected = f.cli("inspect", {
      mode: "push",
      push: { remote: "origin" },
    });
    assert.equal(inspected.exit, 0, JSON.stringify(inspected.value));
    const materials = f.cli("materials", {
      reference: inspected.value.reference,
    });
    assert.equal(materials.exit, 0, JSON.stringify(materials.value));
    const message = "docs: add pending line\n";
    const planned = f.cli("plan", {
      reference: materials.value.reference,
      message,
      newBranch: "docs/pending-line",
    });
    assert.equal(planned.exit, 0, JSON.stringify(planned.value));
    const executed = f.cli("execute", { reference: planned.value.reference });
    assert.equal(executed.exit, 0, JSON.stringify(executed.value));
    assert.equal(executed.value.phase, "pushed");
    assert.deepEqual(executed.value.cleanup, { complete: true, remaining: [] });
    const head = f.git("rev-parse", "HEAD");
    assert.equal(f.git("rev-parse", "HEAD^"), parent);
    assert.equal(f.git("log", "-1", "--format=%B"), message.trim());
    assert.equal(
      f.git(
        "--git-dir",
        bare,
        "for-each-ref",
        "--format=%(refname) %(objectname)",
      ),
      `refs/heads/docs/pending-line ${head}\nrefs/heads/main ${parent}`,
    );
    assert.equal(existsSync(calls), false, "ssh.exe was consulted");
  } finally {
    process.env.PATH = path;
    delete process.env.COMMIT_WINDOWS_TEST_RECORDER;
    delete process.env.COMMIT_WINDOWS_TEST_RECORDER_EXIT;
  }
});
