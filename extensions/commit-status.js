import { spawn } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import {
  validWorkflowInput,
  validReference,
  workflowResult,
  inspectFields,
  workflowOperations,
} from "./commit-workflow-validation.js";

const states = {
  M: ["Modified", "warning"],
  "?": ["Untracked", "mdLink"],
  A: ["Added", "success"],
  D: ["Deleted", "error"],
  R: ["Renamed", "accent"],
  C: ["Copied", "accent"],
  T: ["Type changed", "warning"],
  U: ["Unmerged", "error"],
  "!": ["Ignored", "muted"],
};
const conflicts = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function parseStatus(json) {
  let status;
  try {
    status = JSON.parse(json);
  } catch {
    throw new Error("Invalid Git status metadata");
  }
  if (
    !status ||
    (status.branch !== null && typeof status.branch !== "string") ||
    !Array.isArray(status.changes) ||
    status.changes.some(
      (change) =>
        !change ||
        typeof change.path !== "string" ||
        typeof change.index !== "string" ||
        typeof change.worktree !== "string" ||
        !/^[ MADRCUT?!]$/.test(change.index) ||
        !/^[ MADRCUT?!]$/.test(change.worktree) ||
        change.index + change.worktree === "  " ||
        (/[?!]/.test(change.index + change.worktree) &&
          !["??", "!!"].includes(change.index + change.worktree)) ||
        (change.originalPath !== undefined &&
          typeof change.originalPath !== "string"),
    )
  ) {
    throw new Error("Invalid Git status metadata");
  }
  return status;
}

function quoted(value) {
  return JSON.stringify(value).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => `\\u{${character.codePointAt(0).toString(16)}}`,
  );
}

function statusText(status, fg) {
  const badge = (code, scope = "") => {
    const [label, color] = states[code];
    return `${fg(color, "●")} ${label}${scope}`;
  };
  const lines = [
    `Branch: ${status.branch === null ? "(detached HEAD)" : quoted(status.branch)} — ${status.changes.length} files`,
  ];
  for (const change of status.changes) {
    const pair = change.index + change.worktree;
    let label;
    if (pair === "??" || pair === "!!") {
      label = badge(change.index);
    } else if (conflicts.has(pair)) {
      label = badge("U");
    } else {
      label = [
        change.index !== " " && badge(change.index, " [Staged]"),
        change.worktree !== " " && badge(change.worktree, " [Unstaged]"),
      ]
        .filter(Boolean)
        .join(" / ");
    }
    const path =
      change.originalPath === undefined
        ? quoted(change.path)
        : `${quoted(change.originalPath)} → ${quoted(change.path)}`;
    lines.push(`${label}  ${path}`);
  }
  if (status.changes.length === 0) lines.push("No changes.");
  return lines.join("\n");
}

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const nullableString = (value) => value === null || typeof value === "string";
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const decimal = (value) => typeof value === "string" && /^\d+$/.test(value);

function inspectResult(json, repository, mode) {
  const result = parseStatus(json);
  const ref = result.reference;
  const policy = result.branchPolicy;
  const classification = result.default;
  const evidence = result.evidence;
  const questions = result.questions;
  const base64 = (value) =>
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.from(value, "base64").toString("base64") === value;
  if (
    !object(result) ||
    Object.hasOwn(result, "error") ||
    !object(ref) ||
    !isAbsolute(ref.directory ?? "") ||
    ref.repository !== repository ||
    typeof ref.run !== "string" ||
    !ref.run ||
    !decimal(ref.dev) ||
    !decimal(ref.ino) ||
    !object(ref.files) ||
    Object.keys(ref.files).length === 0 ||
    Object.entries(ref.files).some(
      ([name, identity]) =>
        !/^state-[\da-f-]+\.json$/.test(name) ||
        !object(identity) ||
        !decimal(identity.dev) ||
        !decimal(identity.ino) ||
        !integer(identity.bytes) ||
        typeof identity.digest !== "string" ||
        !/^[\da-f]{64}$/.test(identity.digest),
    ) ||
    !object(policy) ||
    policy.mode !== mode ||
    !nullableString(policy.requestedBranch) ||
    (policy.push !== null &&
      (!object(policy.push) ||
        typeof policy.push.remote !== "string" ||
        !nullableString(policy.push.target) ||
        typeof policy.push.initialMain !== "boolean" ||
        (policy.push.setUpstream !== null &&
          typeof policy.push.setUpstream !== "boolean"))) ||
    (policy.pr !== null &&
      (!object(policy.pr) ||
        typeof policy.pr.repository !== "string" ||
        typeof policy.pr.host !== "string" ||
        typeof policy.pr.slug !== "string" ||
        !nullableString(policy.pr.base) ||
        typeof policy.pr.draft !== "boolean")) ||
    (policy.context !== null &&
      (!object(policy.context) ||
        typeof policy.context.url !== "string" ||
        typeof policy.context.configDigest !== "string" ||
        !strings(policy.context.fetch) ||
        !nullableString(policy.context.ssh))) ||
    !nullableString(result.head) ||
    !object(classification) ||
    !["unique", "absent", "ambiguous"].includes(classification.kind) ||
    !strings(classification.candidates) ||
    !strings(classification.reasons) ||
    typeof classification.currentIsDefault !== "boolean" ||
    !object(evidence) ||
    typeof evidence.observationFailed !== "boolean" ||
    !Array.isArray(evidence.remotes) ||
    evidence.remotes.some(
      (remote) =>
        !object(remote) ||
        typeof remote.name !== "string" ||
        !strings(remote.fetch),
    ) ||
    !Array.isArray(evidence.heads) ||
    evidence.heads.some(
      (head) =>
        !object(head) ||
        typeof head.ref !== "string" ||
        !nullableString(head.target) ||
        !nullableString(head.oid),
    ) ||
    !object(questions) ||
    typeof questions.default !== "boolean" ||
    !strings(questions.outsideStaged) ||
    !strings(questions.suspicious) ||
    result.localInformationMayBeStale !== true ||
    result.changes.some(
      (change) =>
        !base64(change.pathBytes) ||
        (change.originalPath !== undefined && !base64(change.originalBytes)),
    )
  )
    throw new Error("Invalid inspect result");
  if (!inspectFields(result)) throw new Error("Invalid inspect result");
  return result;
}

function inspectBun(ctx, reference) {
  const matches = [];
  for (const entry of ctx.sessionManager.getBranch()) {
    const message = entry.type === "message" ? entry.message : undefined;
    if (
      message?.role !== "toolResult" ||
      message.toolName !== "commit_inspect" ||
      message.isError !== false ||
      message.details?.result?.reference?.run !== reference.run
    )
      continue;
    const details = message.details;
    const mode = details.result.branchPolicy?.mode;
    if (
      !Object.keys(details).every((key) => ["bun", "result"].includes(key)) ||
      !["commit", "commit-main", "push", "pr"].includes(mode)
    )
      throw new Error("Invalid inspect evidence");
    const result = inspectResult(
      JSON.stringify(details.result),
      reference.repository,
      mode,
    );
    if (
      !validReference(result.reference) ||
      !["run", "repository", "directory", "dev", "ino"].every(
        (key) => result.reference[key] === reference[key],
      )
    )
      throw new Error("Conflicting inspect evidence");
    matches.push(details.bun);
  }
  if (matches.length !== 1)
    throw new Error("Unique final inspect evidence required");
  const bun = matches[0];
  if (typeof bun !== "string" || !isAbsolute(bun) || realpathSync(bun) !== bun)
    throw new Error("Bun executable required");
  accessSync(bun, constants.X_OK);
  if (!statSync(bun).isFile()) throw new Error("Bun executable required");
  nativeBun(bun);
  return bun;
}

function nativeBun(bun) {
  const fd = openSync(bun, "r");
  const header = Buffer.alloc(4);
  try {
    readSync(fd, header, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  // A script shim is not the runtime; do not execute it or skip to another Bun.
  if (
    ![
      "7f454c46",
      "cffaedfe",
      "cefaedfe",
      "feedfacf",
      "feedface",
      "cafebabe",
      "bebafeca",
    ].includes(header.toString("hex")) &&
    header.subarray(0, 2).toString() !== "MZ"
  )
    throw new Error("Bun executable required");
}

function discoverBun() {
  const name = process.platform === "win32" ? "bun.exe" : "bun";
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = resolve(directory || ".", name);
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    const bun = realpathSync(candidate);
    if (!statSync(bun).isFile()) continue;
    nativeBun(bun);
    return bun;
  }
  throw new Error("Bun executable required");
}

function supportedBunVersion(stdout) {
  const version = /^(\d+)\.(\d+)\.(\d+)\r?\n?$/.exec(stdout);
  return (
    version !== null &&
    (Number(version[1]) > 1 ||
      (Number(version[1]) === 1 && Number(version[2]) >= 3))
  );
}

// Windows only: a version manager shim on PATH is a native executable that starts a
// different Bun depending on cwd. Ask the probed Bun for its own executable and use
// only that one. Returns no bun when the executable cannot be confirmed.
async function windowsBunExecutable(bun, scripts, signal) {
  const printed = await runBun(
    bun,
    scripts,
    ["--print", "process.execPath"],
    "",
    signal,
    5000,
    4096,
  );
  const failed = { failure: printed.failure, exited: printed.exited };
  if (printed.failure || printed.code !== 0 || !printed.exited) return failed;
  try {
    const reported = printed.stdout.replace(/\r?\n$/, "");
    if (!isAbsolute(reported)) return failed;
    accessSync(reported, constants.X_OK);
    const executable = realpathSync(reported);
    if (executable === bun) return { bun, exited: true };
    if (!statSync(executable).isFile()) return failed;
    nativeBun(executable);
    const probe = await runBun(
      executable,
      scripts,
      ["--version"],
      "",
      signal,
      5000,
      4096,
    );
    return probe.failure ||
      probe.code !== 0 ||
      !probe.exited ||
      !supportedBunVersion(probe.stdout)
      ? { failure: probe.failure, exited: probe.exited }
      : { bun: executable, exited: true };
  } catch {
    return failed;
  }
}

// The real repository root as the caller wrote it. Windows callers may write "/" or
// another letter case for the same path, so the canonical form is used afterwards;
// a path through a junction or symlink is still not the root.
function canonicalRepository(repository) {
  if (process.platform !== "win32")
    return realpathSync(repository) === repository ? repository : undefined;
  const canonical = realpathSync.native(repository);
  const comparable = (path) => path.replaceAll("/", "\\").toLowerCase();
  return comparable(canonical) === comparable(repository)
    ? canonical
    : undefined;
}

// Fixed Bun invocations only. Never expose raw child output on failures.
function runBun(bun, scripts, args, input, signal, timeout, limit) {
  return new Promise((done) => {
    if (signal?.aborted) {
      done({ failure: "cancelled", exited: true, code: null, stdout: "" });
      return;
    }
    const env = { ...process.env };
    delete env.BUN_OPTIONS;
    delete env.NODE_OPTIONS;
    // Windows has no process group to signal: the child is tracked by its own pid and
    // stopped as a tree. Only the Bun process itself is confirmed to have exited.
    const windows = process.platform === "win32";
    let child;
    try {
      child = spawn(
        bun,
        [
          `--config=${join(scripts, "bunfig.toml")}`,
          "--env-file=/dev/null",
          "--no-install",
          ...args,
        ],
        {
          cwd: scripts,
          env,
          detached: !windows,
          windowsHide: true,
          // --version can exit before an empty stdin write reaches its pipe.
          stdio: [input.length === 0 ? "ignore" : "pipe", "pipe", "pipe"],
        },
      );
    } catch {
      done({ failure: "launch_failed", exited: true, code: null, stdout: "" });
      return;
    }
    let failure;
    let size = 0;
    const chunks = [];
    let settled = false;
    let killTimer;
    let deadline;
    const alive = () => {
      if (!child.pid) return false;
      try {
        process.kill(windows ? child.pid : -child.pid, 0);
        return true;
      } catch (error) {
        return error.code !== "ESRCH";
      }
    };
    const kill = (signal) => {
      if (child.pid) {
        try {
          if (windows) {
            // An exited root's pid can be reused; taskkill would hit an unrelated tree.
            if (child.exitCode !== null || child.signalCode !== null) return;
            spawn(
              join(
                process.env.SystemRoot ?? "C:\\Windows",
                "System32",
                "taskkill.exe",
              ),
              ["/T", "/F", "/PID", String(child.pid)],
              { stdio: "ignore", windowsHide: true },
            ).on("error", () => {});
          } else process.kill(-child.pid, signal);
        } catch {
          /* Confirm below. */
        }
      }
    };
    const finish = (code, exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (!exited) child.unref();
      let stdout = "";
      try {
        stdout = new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(chunks),
        );
      } catch {
        failure ??= "invalid_output_encoding";
      }
      done({ failure, exited, code, stdout });
    };
    const stop = (reason) => {
      if (settled || failure) return;
      failure = reason;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), 500);
      deadline = setTimeout(() => finish(null, false), 2500);
    };
    const abort = () => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), timeout);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.on("error", () => stop("launch_failed"));
    child.stdin?.on("error", () => stop("stdin_failed"));
    for (const [stream, retain] of [
      [child.stdout, true],
      [child.stderr, false],
    ]) {
      stream.on("data", (bytes) => {
        size += bytes.length;
        if (size > limit) stop("output_limit");
        else if (retain) chunks.push(bytes);
      });
      stream.on("error", () => stop("output_failed"));
    }
    child.on("close", (code) => {
      if (settled) return;
      if (!alive()) {
        finish(code, true);
        return;
      }
      stop("child_exit_unconfirmed");
      kill("SIGKILL");
      const until = Date.now() + 2000;
      const confirm = () => {
        if (settled) return;
        if (!alive()) finish(code, true);
        else if (Date.now() >= until) finish(code, false);
        else setTimeout(confirm, 20);
      };
      confirm();
    });
    child.stdin?.end(input);
  });
}

function inspectFailure(error, extra = {}) {
  const details = {
    error,
    privatePreparation:
      "Unconfirmed; private preparation may remain. Do not search or delete unknown directories.",
    ...extra,
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(details) }],
    details,
  };
}

// The plan is the approval presentation in TUI; show it in full even when collapsed.
function planMarkdown(plan) {
  // Same visible escapes as quoted(), but message/body keep newlines and tabs.
  const visible = (value, keepLines) =>
    value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
      keepLines && (character === "\n" || character === "\t")
        ? character
        : `\\u{${character.codePointAt(0).toString(16)}}`,
    );
  // Fences longer than any backtick run keep values literal under Markdown.
  const longestBackticks = (text) =>
    (text.match(/`+/g) ?? []).reduce(
      (max, run) => Math.max(max, run.length),
      0,
    );
  const code = (text) => {
    const fence = "`".repeat(longestBackticks(text) + 1);
    return `${fence} ${text} ${fence}`;
  };
  const block = (value) => {
    const text = visible(value, true).replace(/\n+$/, "");
    const fence = "`".repeat(Math.max(3, longestBackticks(text) + 1));
    return ["", fence, text, fence, ""];
  };
  const field = (value) =>
    typeof value === "string" ? code(visible(value, false)) : "unavailable";
  const lines = ["**Plan** · separate approval required", ""];
  if (typeof plan.message === "string")
    lines.push("**Commit message**", ...block(plan.message));
  else if (plan.commitNeeded === false)
    lines.push("**Commit** · not needed", "");
  lines.push(
    `- Branch: ${field(plan.branch)} · ${typeof plan.newBranch === "string" ? "new branch" : "existing branch"}`,
    `- Source branch: ${field(plan.sourceBranch)}`,
    `- Parent: ${plan.parent === null ? "none (initial commit)" : field(plan.parent)}`,
    `- Tree: ${field(plan.tree)}`,
  );
  const scope = object(plan.scope) ? plan.scope : {};
  lines.push(
    `- Scope: ${field(scope.kind)}${strings(scope.paths) ? ` ${scope.paths.map(field).join(", ")}` : ""}`,
    `- Scanner: ${field(plan.scanner)}`,
  );
  if (object(plan.push)) {
    const push = plan.push;
    lines.push(
      `- Push: remote ${field(push.remote)} · url ${field(push.url)} · target ${field(push.target)}`,
      `- Upstream: ${object(push.upstream) ? `set ${field(push.upstream.remote)} ${field(push.upstream.merge)}` : field(push.upstream)}`,
    );
  }
  if (object(plan.pr)) {
    const pr = plan.pr;
    lines.push(
      `- PR: repository ${field(pr.repository)} · head ${field(pr.head)} · base ${field(pr.base)} · Draft ${pr.draft === true ? "yes" : pr.draft === false ? "no" : "unavailable"}`,
    );
    for (const existing of Array.isArray(pr.existingPullRequests)
      ? pr.existingPullRequests
      : [])
      lines.push(
        `- Existing PR: #${Number.isSafeInteger(existing?.number) ? existing.number : "?"} ${field(existing?.url)} · ${field(existing?.state)}`,
      );
    lines.push("");
    if (typeof pr.title === "string")
      lines.push("**PR title**", "", field(pr.title), "");
    if (typeof pr.body === "string")
      lines.push("**PR body**", ...block(pr.body));
  } else lines.push("");
  lines.push("**Operations**", "");
  (strings(plan.operations) ? plan.operations : []).forEach(
    (operation, index) =>
      lines.push(`${index + 1}. ${code(visible(operation, false))}`),
  );
  lines.push("", "Expand tool output for details.");
  return lines.join("\n");
}

// Only a successful plan is shown without the tool background; other states match the default shell.
function workflowFramed(context, isPartial) {
  return (
    isPartial === true ||
    context.isError === true ||
    context.args?.operation !== "plan"
  );
}

function workflowBox(theme, context, isPartial, children) {
  const background = isPartial
    ? "toolPendingBg"
    : context.isError
      ? "toolErrorBg"
      : "toolSuccessBg";
  const box = new Box(context.outputPad, 0, (text) =>
    theme.bg(background, text),
  );
  for (const child of children) box.addChild(child);
  return box;
}

function workflowSummary(details, isError) {
  const data = object(details) ? details : {};
  const value = object(data.result) ? data.result : data;
  const error = data.error ?? value.error;
  const failed = isError || typeof error === "string";
  const label = (text) =>
    typeof text === "string" ? quoted(text).slice(0, 160) : "unavailable";
  const phase =
    value.phase ??
    (value.fixed
      ? "read"
      : Array.isArray(value.remotes)
        ? "destinations"
        : value.payloadRemoved
          ? "release"
          : "result");
  const lines = [
    failed ? `Failed · ${label(error)}` : `Result · ${label(phase)}`,
  ];
  if (failed && typeof value.phase === "string")
    lines.push(`Reported result · ${label(value.phase)}`);
  if (Array.isArray(value.parts))
    lines.push(
      `${value.parts.length} parts · ${value.done === true ? "read complete" : value.done === false ? "more to read" : "fixed ranges"}`,
    );
  if (Array.isArray(value.files))
    lines.push(
      `${value.files.length} files${value.filesOmitted ? ` (+${value.filesOmitted} omitted)` : ""}${value.displayed === false ? " · materials omitted" : ""}`,
    );
  if (Array.isArray(value.remotes))
    lines.push(
      `${value.remotes.length} candidates · ${value.needed ? "destination needed" : "not needed"}${value.reasons?.length ? " · unresolved" : ""}`,
    );
  if (value.phase === "plan")
    lines.push("Plan prepared; separate approval required.");
  if (value.executable === false)
    lines.push("Not executable; additional inputs required.");
  const flags = [
    "branchCreated",
    "branchMayHaveChanged",
    "commitSucceeded",
    "commitVerified",
    "pushAttempted",
    "pushSucceeded",
    "pushVerified",
    "prAttempted",
    "prVerified",
    "upstreamConfigured",
    "remoteMayHaveChanged",
    "operationMayHaveSucceeded",
    "stagedChangesPreserved",
  ].filter((flag) => value[flag] === true);
  if (flags.length) lines.push(flags.join(", "));
  const cleanup = value.cleanup ?? data.cleanup;
  if (cleanup?.complete === true) lines.push("Cleanup complete.");
  else if (cleanup?.complete === false)
    lines.push(
      `Cleanup incomplete · ${cleanup.remaining?.length ?? "unknown"} remaining.`,
    );
  else if (failed) lines.push("Cleanup unconfirmed.");
  if (data.processExitConfirmed === false)
    lines.push("Child exit unconfirmed.");
  lines.push("Expand tool output for details.");
  return lines.join("\n");
}

export default function (pi) {
  pi.registerTool({
    name: "commit_workflow",
    label: "Git workflow",
    exposure: "model-only",
    renderShell: "self",
    executionMode: "sequential",
    description:
      "Run reference-free destinations (mode push/pr, optional scope) for local destination evidence without Stage/private preparation/network; SSH -G may run Match exec. Other operations materials/read/release/plan/execute/cleanup require an explicit complete reference. Input is a JSON object; execute accepts reference only. Read starts with materials names and continues with the returned cursor unchanged; never calculate offsets or lengths. For reference operations Bun is obtained only from the matching final successful commit_inspect on this conversation branch. Never retry after a started failure or infer approval from a reference. Model-only: call it directly as a tool, never from codemode scripts (tools.commit_workflow does not exist there).",
    parameters: Type.Object(
      {
        repository: Type.String(),
        operation: Type.String(),
        input: Type.Object({}, { additionalProperties: true }),
      },
      { additionalProperties: false },
    ),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async execute(_id, params, signal, _onUpdate, ctx) {
      if (signal?.aborted)
        return inspectFailure("cancelled", {
          childStarted: false,
          processExitConfirmed: true,
        });
      if (!validWorkflowInput(params))
        return inspectFailure("input_rejected", {
          childStarted: false,
          processExitConfirmed: true,
          inputCorrectionAllowed: true,
          privatePreparation:
            "Unchanged. Correct only the call format for the same preparation and approved plan; changes to text, target or operation need fresh approval.",
        });
      let childStarted = false;
      let processExitConfirmed = true;
      let stage = "inspect_evidence_unavailable";
      try {
        const { operation, input } = params;
        const repository = canonicalRepository(params.repository);
        if (
          repository === undefined ||
          (operation !== "destinations" &&
            input.reference.repository !== repository)
        )
          return inspectFailure("repository_mismatch", {
            childStarted,
            processExitConfirmed,
          });
        if (operation === "destinations")
          stage =
            "Bun 1.3.0+ executable required; discovery or protected probe failed";
        let bun =
          operation === "destinations"
            ? discoverBun()
            : inspectBun(ctx, input.reference);
        stage = "Bun 1.3.0+ executable required; protected probe failed";
        const scripts = realpathSync(
          join(
            dirname(realpathSync(fileURLToPath(import.meta.url))),
            "../skills/commit/scripts",
          ),
        );
        childStarted = !signal?.aborted;
        const probe = await runBun(
          bun,
          scripts,
          ["--version"],
          "",
          signal,
          5000,
          4096,
        );
        processExitConfirmed = probe.exited;
        if (
          probe.failure ||
          probe.code !== 0 ||
          !probe.exited ||
          !supportedBunVersion(probe.stdout)
        )
          return inspectFailure(
            probe.failure === "cancelled" ? "cancelled" : stage,
            { childStarted, processExitConfirmed },
          );
        if (operation === "destinations" && process.platform === "win32") {
          const resolved = await windowsBunExecutable(bun, scripts, signal);
          processExitConfirmed = resolved.exited;
          if (!resolved.bun)
            return inspectFailure(
              resolved.failure === "cancelled" ? "cancelled" : stage,
              { childStarted, processExitConfirmed },
            );
          bun = resolved.bun;
        }
        stage = "workflow_result_unknown";
        const limits = {
          destinations: [600_000, 1024 * 1024],
          materials: [600_000, 64 * 1024],
          read: [120_000, 64 * 1024],
          release: [120_000, 64 * 1024],
          plan: [900_000, 16 * 1024 * 1024],
          execute: [1_800_000, 16 * 1024 * 1024],
          cleanup: [120_000, 64 * 1024],
        };
        const [timeout, limit] = limits[operation];
        const ran = await runBun(
          bun,
          scripts,
          [
            join(scripts, "commit-workflow.ts"),
            operation,
            "--repository",
            repository,
          ],
          JSON.stringify(input),
          signal,
          timeout,
          limit,
        );
        processExitConfirmed = ran.exited;
        stage = ran.failure ?? stage;
        const interrupted =
          ran.failure ||
          signal?.aborted ||
          !ran.exited ||
          (ran.code !== 0 && ran.code !== 1);
        let data;
        if (ran.stdout) {
          const value = JSON.parse(ran.stdout);
          // Interrupted children can report complete success or failure before exit.
          const schemaCode = interrupted
            ? object(value) && Object.hasOwn(value, "error")
              ? 1
              : 0
            : ran.code;
          data = workflowResult(
            value,
            operation,
            input.reference,
            schemaCode,
            input,
          );
        }
        if (interrupted)
          return inspectFailure(
            ran.failure ?? (signal?.aborted ? "cancelled" : stage),
            {
              childStarted,
              processExitConfirmed,
              ...(data
                ? {
                    result: data,
                    ...(data.cleanup
                      ? {
                          privatePreparation: data.cleanup.complete
                            ? "CLI reported owned cleanup complete; do not clean twice."
                            : "CLI reported incomplete cleanup; retain remaining entries.",
                        }
                      : {}),
                  }
                : {}),
            },
          );
        if (!data)
          return inspectFailure(stage, { childStarted, processExitConfirmed });
        return {
          isError: ran.code !== 0,
          content: [
            ...(ctx.mode === "tui" && ran.code === 0 && data.phase === "plan"
              ? [
                  {
                    type: "text",
                    text: "提示内容（文章・操作一式）はtool rendererに表示済みです。再掲せず、補足と質問だけを可視のtextで書いてください。承認は別途必要です。",
                  },
                ]
              : []),
            { type: "text", text: JSON.stringify(data) },
          ],
          details: data,
        };
      } catch {
        return inspectFailure(stage, { childStarted, processExitConfirmed });
      }
    },
    renderCall(args, theme, context) {
      const operation = workflowOperations.includes(args.operation)
        ? ` · ${args.operation}`
        : "";
      const text = `Git workflow${operation}`;
      // The default shell's vertical padding is split: call owns the top line, and the bottom
      // line until the final result (this tool sends no partial updates) renders it instead.
      return workflowFramed(context, context.isPartial)
        ? workflowBox(theme, context, context.isPartial, [
            new Spacer(1),
            new Text(text, 0, 0),
            ...(context.isPartial ? [new Spacer(1)] : []),
          ])
        : new Text(text, context.outputPad, 0);
    },
    renderResult(result, { expanded, isPartial }, theme, context) {
      const framed = workflowFramed(context, isPartial);
      const pad = framed ? 0 : context.outputPad;
      let body;
      if (
        !isPartial &&
        !expanded &&
        !context.isError &&
        result.details?.phase === "plan"
      ) {
        const markdown = planMarkdown(result.details);
        let markdownTheme;
        try {
          markdownTheme = getMarkdownTheme();
        } catch {}
        body = markdownTheme
          ? new Markdown(markdown, pad, 0, markdownTheme)
          : new Text(markdown, pad, 0);
      } else
        body = new Text(
          isPartial
            ? "Running…"
            : expanded
              ? result.content
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .join("\n")
              : workflowSummary(result.details, context.isError),
          pad,
          0,
        );
      return framed
        ? workflowBox(theme, context, isPartial, [
            body,
            ...(isPartial ? [] : [new Spacer(1)]),
          ])
        : body;
    },
  });
  pi.registerTool({
    name: "commit_inspect",
    label: "Git inspect",
    exposure: "model-only",
    renderShell: "self",
    executionMode: "sequential",
    description:
      "Discover and verify Bun 1.3.0+, run the bundled inspect CLI and display Git status. Creates private preparation, but does not Stage or commit. Supply the real absolute repository root and existing inspect JSON with explicit mode (commit, commit-main, push, pr). With HEAD or selected changes, push/pr require push.remote and pr also requires pr.repository ([HOST/]OWNER/REPO). Honor complete explicit destinations; otherwise use commit_workflow destinations before inspect, and ask before Stage if ambiguous, invalid or unsupported. Preserve the complete result/reference for subsequent commit_workflow calls; never construct CLI commands. Model-only: call commit_inspect and commit_workflow directly, never from codemode scripts. Do not repeat the TUI list; approval remains separate. No fallback or automatic install after failure.",
    parameters: Type.Object(
      { repository: Type.String(), input: Type.String() },
      { additionalProperties: false },
    ),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async execute(_id, params, signal, onUpdate, ctx) {
      let bun;
      let result;
      let scripts;
      let processExitConfirmed = true;
      let stage = "invalid_input";
      try {
        const { input } = params;
        const parsed = JSON.parse(input);
        const repository = isAbsolute(params.repository)
          ? canonicalRepository(params.repository)
          : undefined;
        if (
          Object.keys(params).some(
            (key) => !["repository", "input"].includes(key),
          ) ||
          !object(parsed) ||
          !["commit", "commit-main", "push", "pr"].includes(parsed.mode) ||
          Object.keys(parsed).some(
            (key) =>
              !["scope", "mode", "newBranch", "push", "pr"].includes(key),
          ) ||
          repository === undefined
        )
          return inspectFailure("invalid_input", { processExitConfirmed });
        stage =
          "Bun 1.3.0+ executable required; discovery or protected probe failed";
        scripts = realpathSync(
          join(
            dirname(realpathSync(fileURLToPath(import.meta.url))),
            "../skills/commit/scripts",
          ),
        );
        bun = discoverBun();
        const probe = await runBun(
          bun,
          scripts,
          ["--version"],
          "",
          signal,
          5000,
          4096,
        );
        processExitConfirmed = probe.exited;
        if (probe.failure || probe.code !== 0 || !probe.exited)
          return inspectFailure(
            probe.failure === "cancelled" ? "cancelled" : stage,
            {
              bun,
              probeFailure: probe.failure,
              processExitConfirmed,
            },
          );
        if (!supportedBunVersion(probe.stdout))
          return inspectFailure(stage, { bun, processExitConfirmed });
        if (process.platform === "win32") {
          const resolved = await windowsBunExecutable(bun, scripts, signal);
          processExitConfirmed = resolved.exited;
          if (!resolved.bun)
            return inspectFailure(
              resolved.failure === "cancelled" ? "cancelled" : stage,
              { bun, probeFailure: resolved.failure, processExitConfirmed },
            );
          bun = resolved.bun;
        }
        stage = "inspect_failed";
        const inspected = await runBun(
          bun,
          scripts,
          [
            join(scripts, "commit-workflow.ts"),
            "inspect",
            "--repository",
            repository,
          ],
          input,
          signal,
          60_000,
          16 * 1024 * 1024,
        );
        processExitConfirmed = inspected.exited;
        if (inspected.code === 0 && inspected.exited) {
          stage = "invalid_inspect_result";
          result = inspectResult(inspected.stdout, repository, parsed.mode);
        }
        if (!result) {
          let cause;
          if (
            inspected.code === 1 &&
            inspected.exited &&
            !inspected.failure &&
            !signal?.aborted
          ) {
            try {
              const value = JSON.parse(inspected.stdout);
              // Only fixed input error codes may cross the subprocess boundary.
              if (
                object(value) &&
                [
                  "invalid_input",
                  "invalid_push_input",
                  "invalid_pr_input",
                  "invalid_pr_repository",
                  "invalid_pr_base",
                ].includes(value.error)
              )
                cause = value.error;
            } catch {
              /* Invalid output remains unconfirmed. */
            }
          }
          return inspectFailure(inspected.failure ?? stage, {
            bun,
            processExitConfirmed,
            ...(cause ? { cause } : {}),
          });
        }
        const success = {
          content: [
            {
              type: "text",
              text:
                ctx.mode === "tui"
                  ? "Git状態一覧はtool rendererに表示します。同じ一覧を重複表示しないでください。承認は別途必要です。"
                  : statusText(result, (_color, text) => text),
            },
            { type: "text", text: JSON.stringify({ bun, result }) },
          ],
          details: { bun, result },
        };
        stage = "result_update_failed";
        if (!signal?.aborted && !inspected.failure) onUpdate?.(success);
        if (!signal?.aborted && !inspected.failure) return success;
        stage = inspected.failure ?? "cancelled";
      } catch {
        // Do not echo runtime, Git, hook, input or callback errors.
      }
      let cleanup;
      if (result && processExitConfirmed) {
        const cleaned = await runBun(
          bun,
          scripts,
          [
            join(scripts, "commit-workflow.ts"),
            "cleanup",
            "--repository",
            result.reference.repository,
          ],
          JSON.stringify({ reference: result.reference }),
          undefined,
          15_000,
          64 * 1024,
        );
        let value;
        try {
          value = JSON.parse(cleaned.stdout);
        } catch {
          /* Unconfirmed. */
        }
        cleanup = {
          confirmed:
            !cleaned.failure &&
            cleaned.exited &&
            cleaned.code === 0 &&
            object(value) &&
            !Object.hasOwn(value, "error") &&
            value.phase === "cancelled" &&
            object(value.cleanup) &&
            typeof value.cleanup.complete === "boolean" &&
            strings(value.cleanup.remaining),
          processExitConfirmed: cleaned.exited,
        };
        if (cleanup.confirmed) cleanup.result = value;
      }
      return inspectFailure(signal?.aborted ? "cancelled" : stage, {
        bun,
        result,
        processExitConfirmed,
        cleanup,
        ...(cleanup?.confirmed
          ? {
              privatePreparation: cleanup.result.cleanup.complete
                ? "Owned preparation removed by CLI cleanup."
                : "CLI cleanup incomplete; remaining entries retained in cleanup result.",
            }
          : {}),
      });
    },
    renderCall(_args, _theme, context) {
      return new Text("Git inspect", context.outputPad, 0);
    },
    renderResult(result, _options, theme, context) {
      if (context.isError || !result.details?.result)
        return new Text(
          result.content?.[0]?.text ?? "Git inspect unavailable.",
          context.outputPad,
          0,
        );
      let colorFailed = false;
      const text = statusText(result.details.result, (color, dot) => {
        try {
          return theme.fg(color, dot);
        } catch {
          colorFailed = true;
          return dot;
        }
      });
      return new Text(
        colorFailed
          ? statusText(result.details.result, (_color, dot) => dot)
          : text,
        context.outputPad,
        0,
      );
    },
  });
  pi.registerTool({
    name: "commit_status_display",
    label: "Git status",
    exposure: "model-only",
    renderShell: "self",
    description:
      "Display Git status metadata with themed text dots, without running Git or changing files. Pass the inspect branch/changes metadata as a JSON string. Approval and checks remain separate.",
    parameters: Type.Object({ status: Type.String() }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async execute(_id, { status: json }, _signal, _onUpdate, ctx) {
      const status = parseStatus(json);
      return {
        content: [
          {
            type: "text",
            text:
              ctx.mode === "tui"
                ? `Git状態一覧を表示しました（${status.changes.length}件）。同じ一覧のMarkdown表は不要です。承認は別途必要です。`
                : statusText(status, (_color, text) => text),
          },
        ],
        details: status,
      };
    },
    renderCall(_args, _theme, context) {
      return new Text("Git status", context.outputPad, 0);
    },
    renderResult(result, _options, theme, context) {
      if (!result.details) {
        return new Text(
          "Git status could not be displayed.",
          context.outputPad,
          0,
        );
      }
      return new Text(
        statusText(result.details, (color, text) => theme.fg(color, text)),
        context.outputPad,
        0,
      );
    },
  });
}
