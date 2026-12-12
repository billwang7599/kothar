// Kothar's Git extension (MIT). Source: https://github.com/billwang7599/kothar-git

// src/index.ts
import { existsSync as existsSync4, readFileSync as readFileSync4, statSync as statSync5 } from "node:fs";
import { basename as basename5, join as join5, resolve as resolve2 } from "node:path";

// src/checks.ts
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
var CHECKS_FILE = "review-checks.json";
var MAX_PROBLEMS = 500;
var TOOL_TIMEOUT_MS = 12e4;
var SLOW_TOOL_TIMEOUT_MS = 3e5;
var MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
var OUTPUT_KEPT = 4e3;
var severityOf = (text) => {
  const s = String(text ?? "").toLowerCase();
  if (s === "2" || s === "error" || s === "fatal") return "error";
  if (s === "1" || s.startsWith("warn")) return "warning";
  return "info";
};
function relativePath(root, file) {
  const clean = file.replace(/^\.\//, "");
  if (!isAbsolute(clean)) return clean;
  let real = root;
  try {
    real = realpathSync(root);
  } catch {
  }
  for (const base of [root, real]) if (clean.startsWith(`${base.replace(/\/$/, "")}/`)) return clean.slice(base.replace(/\/$/, "").length + 1);
  return clean;
}
var num = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : void 0;
var problem = (p) => ({
  file: p.file,
  line: p.line,
  ...p.column !== void 0 && { column: p.column },
  severity: p.severity,
  message: p.message.trim(),
  source: p.source,
  ...p.rule && { rule: p.rule }
});
var parseEslint = (out, root) => {
  const files = JSON.parse(out);
  if (!Array.isArray(files)) throw new Error("not ESLint JSON");
  return files.flatMap(
    (f) => f.messages.map(
      (m) => problem({ file: relativePath(root, f.filePath), line: num(m.line) ?? 1, column: num(m.column), severity: severityOf(m.severity), message: m.message, source: "ESLint", rule: m.ruleId })
    )
  );
};
var parseBiome = (out, root) => {
  const report = JSON.parse(out);
  if (!Array.isArray(report.diagnostics)) throw new Error("not Biome JSON");
  return report.diagnostics.flatMap((d) => {
    const path = typeof d.location?.path === "string" ? d.location.path : d.location?.path?.file;
    const line = num(d.location?.start?.line);
    if (!path || !line) return [];
    const rule = d.category?.replace(/^lint\//, "");
    return [problem({ file: relativePath(root, path), line, column: num(d.location?.start?.column), severity: severityOf(d.severity), message: d.message ?? d.description ?? "", source: "Biome", rule })];
  });
};
var TSC_PAREN = /^(.+?)\((\d+),(\d+)\): (error|warning|message) (TS\d+): (.*)$/;
var TSC_PRETTY = /^(.+?):(\d+):(\d+) - (error|warning|message) (TS\d+): (.*)$/;
var parseTsc = (out, root) => out.split("\n").flatMap((line) => {
  const m = line.match(TSC_PAREN) ?? line.match(TSC_PRETTY);
  if (!m) return [];
  const [, file = "", row, col, level, code, message = ""] = m;
  return [problem({ file: relativePath(root, file), line: Number(row), column: Number(col), severity: severityOf(level), message, source: "tsc", rule: code })];
});
var parseRuff = (out, root) => {
  const found = JSON.parse(out);
  if (!Array.isArray(found)) throw new Error("not Ruff JSON");
  return found.map(
    (d) => problem({ file: relativePath(root, d.filename), line: num(d.location?.row) ?? 1, column: num(d.location?.column), severity: d.severity ? severityOf(d.severity) : "warning", message: d.message, source: "Ruff", rule: d.code })
  );
};
var MYPY = /^(.+?):(\d+):(?:(\d+):)? (error|warning|note): (.*?)(?:\s+\[([\w-]+)\])?$/;
var parseMypy = (out, root) => out.split("\n").flatMap((line) => {
  const m = line.match(MYPY);
  if (!m) return [];
  const [, file = "", row, col, level, message = "", rule] = m;
  return [problem({ file: relativePath(root, file), line: Number(row), column: col ? Number(col) : void 0, severity: severityOf(level), message, source: "mypy", rule })];
});
var parsePyright = (out, root) => {
  const report = JSON.parse(out);
  if (!Array.isArray(report.generalDiagnostics)) throw new Error("not Pyright JSON");
  return report.generalDiagnostics.map(
    (d) => problem({
      file: relativePath(root, d.file),
      line: (d.range?.start?.line ?? 0) + 1,
      column: (d.range?.start?.character ?? 0) + 1,
      severity: severityOf(d.severity),
      message: d.message.split("\n")[0] ?? "",
      source: "Pyright",
      rule: d.rule
    })
  );
};
var parseClippy = (out, root) => {
  let read = false;
  const found = out.split("\n").flatMap((line) => {
    if (!line.startsWith("{")) return [];
    const entry = JSON.parse(line);
    read = true;
    const m = entry.message;
    if (entry.reason !== "compiler-message" || !m) return [];
    const span = m.spans?.find((s) => s.is_primary);
    if (!span) return [];
    return [problem({ file: relativePath(root, span.file_name), line: span.line_start, column: span.column_start, severity: severityOf(m.level), message: m.message ?? "", source: "clippy", rule: m.code?.code })];
  });
  if (!read && out.trim()) throw new Error("not cargo JSON");
  return found;
};
var PATH_LINE = /(?:^|[\s(])((?:\.{0,2}\/)?[\w@+.-]+(?:\/[\w@+.-]+)*\.[A-Za-z0-9]+)(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))[:\s)]+(.*)$/;
function pathLineProblems(out, root, source, fallback = "warning") {
  return out.split("\n").flatMap((line) => {
    const m = line.match(PATH_LINE);
    if (!m) return [];
    const [, file = "", row, col, prow, pcol, rest = ""] = m;
    const level = rest.match(/^(error|warning|warn|info|note)\b[:\s]*/i);
    const message = (level ? rest.slice(level[0].length) : rest).trim() || line.trim();
    return [
      problem({
        file: relativePath(root, file),
        line: Number(row ?? prow),
        column: col || pcol ? Number(col ?? pcol) : void 0,
        severity: level ? severityOf(level[1]) : fallback,
        message,
        source
      })
    ];
  });
}
var realLook = {
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return void 0;
    }
  },
  which: (name, root) => {
    const local = ["node_modules/.bin", ".venv/bin", "venv/bin"].map((d) => join(root, d));
    const path = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
    for (const dir of [...local, ...path]) {
      const at = join(dir, name);
      try {
        if (statSync(at).isFile()) return at;
      } catch {
      }
    }
    return void 0;
  }
};
function planTools(root, custom, look = realLook) {
  const has = (...names) => names.some((n) => look.read(join(root, n)) !== void 0);
  let pkg = {};
  try {
    pkg = JSON.parse(look.read(join(root, "package.json")) ?? "{}");
  } catch {
  }
  const deps = new Set(["dependencies", "devDependencies", "peerDependencies"].flatMap((k) => Object.keys(pkg[k] ?? {})));
  const pyproject = look.read(join(root, "pyproject.toml")) ?? "";
  const setupCfg = look.read(join(root, "setup.cfg")) ?? "";
  const eslintConfigs = ["js", "mjs", "cjs", "ts", "mts", "cts"].map((e) => `eslint.config.${e}`);
  const wanted = [
    {
      name: "ESLint",
      bin: "eslint",
      uses: has(...eslintConfigs, ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml") || "eslintConfig" in pkg || deps.has("eslint"),
      args: ["--format", "json", "."],
      parse: parseEslint
    },
    { name: "Biome", bin: "biome", uses: has("biome.json", "biome.jsonc") || deps.has("@biomejs/biome"), args: ["lint", "--reporter=json", "."], parse: parseBiome },
    { name: "tsc", bin: "tsc", uses: has("tsconfig.json"), args: ["--noEmit", "--pretty", "false", "-p", "."], parse: parseTsc },
    { name: "Ruff", bin: "ruff", uses: has("ruff.toml", ".ruff.toml") || /^\[tool\.ruff/m.test(pyproject), args: ["check", "--output-format", "json", "."], parse: parseRuff },
    {
      name: "mypy",
      bin: "mypy",
      uses: has("mypy.ini", ".mypy.ini") || /^\[tool\.mypy/m.test(pyproject) || /^\[mypy/m.test(setupCfg),
      args: ["--show-column-numbers", "--no-error-summary", "--no-pretty", "--no-color-output", "."],
      parse: parseMypy
    },
    { name: "Pyright", bin: "pyright", uses: has("pyrightconfig.json") || /^\[tool\.pyright/m.test(pyproject), args: ["--outputjson"], parse: parsePyright },
    { name: "clippy", bin: "cargo", uses: has("Cargo.toml"), args: ["clippy", "--message-format=json", "-q"], parse: parseClippy, slow: true },
    { name: "go vet", bin: "go", uses: has("go.mod"), args: ["vet", "./..."], parse: (out, r) => pathLineProblems(out, r, "go vet"), slow: true, shell: true }
  ];
  const tools = [];
  const skipped = [];
  for (const w of wanted) {
    if (!w.uses) continue;
    const command = look.which(w.bin, root);
    if (!command) {
      skipped.push({ name: w.name, state: "skipped", error: `${w.name} isn\u2019t installed` });
      continue;
    }
    const timeoutMs = w.slow ? SLOW_TOOL_TIMEOUT_MS : TOOL_TIMEOUT_MS;
    if (w.shell) tools.push({ name: w.name, command: "sh", args: ["-c", 'exec 2>&1; exec "$0" "$@"', command, ...w.args], parse: w.parse, timeoutMs });
    else tools.push({ name: w.name, command, args: w.args, parse: w.parse, timeoutMs });
  }
  for (const line of custom.map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))) {
    tools.push({ name: line, command: "sh", args: ["-c", `exec 2>&1
${line}`], parse: (out, r) => pathLineProblems(out, r, line.split(/\s+/)[0] ?? line), timeoutMs: SLOW_TOOL_TIMEOUT_MS });
  }
  return { tools, skipped };
}
var customCommands = (value) => typeof value === "string" ? value.split("\n") : [];
var tail = (text) => text.length > OUTPUT_KEPT ? `\u2026
${text.slice(-OUTPUT_KEPT)}` : text;
var seconds = (ms) => `${Math.round(ms / 1e3)} s`;
function runChecks(options) {
  const { spawn, root, tools, chat, maxBytes = MAX_OUTPUT_BYTES } = options;
  let stopped = false;
  let current;
  const outcomes = tools.map(() => void 0);
  const problems = [];
  const one = async (tool) => {
    let out = "";
    let over = false;
    let late = false;
    let proc;
    try {
      proc = await spawn(tool.command, tool.args, { cwd: root, env: { NO_COLOR: "1", FORCE_COLOR: "0" }, ...chat && { chat } });
    } catch (error) {
      return { name: tool.name, state: "failed", error: `Couldn\u2019t start ${tool.name}`, output: error instanceof Error ? error.message : String(error) };
    }
    if (stopped) {
      proc.stop();
      return { name: tool.name, state: "stopped" };
    }
    current = proc;
    const exit = await new Promise((resolve3) => {
      const timer = setTimeout(() => {
        late = true;
        proc.stop();
      }, tool.timeoutMs);
      proc.onOutput((chunk) => {
        if (over) return;
        out += chunk;
        if (out.length > maxBytes) {
          over = true;
          proc.stop();
        }
      });
      proc.onExit((code, stderr) => {
        clearTimeout(timer);
        resolve3({ code, stderr });
      });
    });
    current = void 0;
    const output = tail([out, exit.stderr].filter((s) => s.trim()).join("\n"));
    if (stopped) return { name: tool.name, state: "stopped" };
    if (late) return { name: tool.name, state: "failed", error: `${tool.name} took longer than ${seconds(tool.timeoutMs)}, so it was stopped`, output };
    if (over) return { name: tool.name, state: "failed", error: `${tool.name} printed more than ${Math.round(maxBytes / 1024 / 1024)} MB, so it was stopped`, output };
    let found;
    try {
      found = tool.parse(out, root);
    } catch {
      return { name: tool.name, state: "failed", error: `${tool.name} printed nothing Kothar could read`, output };
    }
    if (!found.length && exit.code !== 0) {
      return { name: tool.name, state: "failed", error: `${tool.name} failed (exit code ${exit.code ?? "none"}) without reporting problems`, output };
    }
    problems.push(...found);
    return { name: tool.name, state: "done", count: found.length };
  };
  const done = (async () => {
    for (let i = 0; i < tools.length; i++) {
      if (stopped) {
        outcomes[i] = { name: tools[i].name, state: "stopped" };
        continue;
      }
      outcomes[i] = { name: tools[i].name, state: "running" };
      options.onProgress?.(outcomes);
      outcomes[i] = await one(tools[i]);
      options.onProgress?.(outcomes);
    }
    return {
      at: options.now().toISOString(),
      tools: [...outcomes, ...options.skipped ?? []],
      problems: problems.slice(0, MAX_PROBLEMS),
      more: Math.max(0, problems.length - MAX_PROBLEMS)
    };
  })();
  return {
    done,
    stop: () => {
      stopped = true;
      current?.stop();
    }
  };
}
async function treeFingerprint(run, root) {
  if (!existsSync(root)) return void 0;
  const git6 = async (args) => {
    const r = await run("git", ["-C", root, ...args], { cwd: root, timeoutMs: 3e4 });
    return r.code === 0 ? r.stdout : "";
  };
  const [head, diff, untracked] = await Promise.all([git6(["rev-parse", "HEAD"]), git6(["diff", "HEAD", "--no-ext-diff"]), git6(["ls-files", "--others", "--exclude-standard", "-z"])]);
  const hash = createHash("sha1").update(head).update("\0").update(diff).update("\0");
  for (const file of untracked.split("\0").filter(Boolean)) {
    try {
      const s = statSync(join(root, file));
      hash.update(`${file}\0${s.size}\0${s.mtimeMs}\0`);
    } catch {
      hash.update(`${file}\0gone\0`);
    }
  }
  return hash.digest("hex");
}
function loadChecks(storage) {
  try {
    const saved = JSON.parse(storage.read(CHECKS_FILE) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}
function saveChecks(storage, checks) {
  if (Object.keys(checks).length) storage.write(CHECKS_FILE, `${JSON.stringify(checks)}
`);
  else storage.remove(CHECKS_FILE);
}
var plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
function countText(problems) {
  const by = (s) => problems.filter((p) => p.severity === s).length;
  const parts = [plural(by("error"), "error"), plural(by("warning"), "warning"), `${by("info")} info`];
  return parts.filter((p) => !p.startsWith("0 ")).join(", ");
}
function namesText(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// src/cleanup.ts
import { existsSync as existsSync2, realpathSync as realpathSync2 } from "node:fs";
var GIT_TIMEOUT_MS = 3e4;
var FETCH_TIMEOUT_MS = 6e4;
var GH_TIMEOUT_MS = 15e3;
async function git(run, cwd, args, timeoutMs = GIT_TIMEOUT_MS) {
  const result = await run("git", ["-C", cwd, ...args], { cwd, timeoutMs });
  if (result.code !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  return result.stdout.trim();
}
var tryGit = (run, cwd, args, timeoutMs) => git(run, cwd, args, timeoutMs).then(
  (out) => out,
  () => void 0
);
var isAncestor = async (run, cwd, commit, of) => (await run("git", ["-C", cwd, "merge-base", "--is-ancestor", commit, of], { cwd, timeoutMs: GIT_TIMEOUT_MS })).code === 0;
var within = (inner, outer) => inner.startsWith(outer.replace(/\/?$/, "/"));
async function mergedPr(run, cwd, branch) {
  try {
    const result = await run("gh", ["pr", "view", branch, "--json", "number,state"], { cwd, timeoutMs: GH_TIMEOUT_MS });
    if (result.code !== 0) return void 0;
    const pr = JSON.parse(result.stdout);
    return pr?.state === "MERGED" && typeof pr.number === "number" ? pr.number : void 0;
  } catch {
    return void 0;
  }
}
async function mergedReason(run, cwd, branch) {
  const pr = await mergedPr(run, cwd, branch);
  if (pr !== void 0) return `its pull request #${pr} was merged`;
  await tryGit(run, cwd, ["fetch", "--prune", "--quiet"], FETCH_TIMEOUT_MS);
  const track = await tryGit(run, cwd, ["for-each-ref", "--format=%(upstream:track)", `refs/heads/${branch}`]);
  if (track !== "[gone]") return void 0;
  const base = await tryGit(run, cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (!base || !await isAncestor(run, cwd, branch, base)) return void 0;
  return `it was merged into ${base}`;
}
async function cleanupCheckout(run, checkout, workDir, stillIdle = () => true) {
  const { folder, path } = checkout;
  if (path === folder || !workDir || !within(path, workDir)) {
    return { removed: false, why: "not a checkout of the space" };
  }
  const branch = await tryGit(run, path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!branch) return { removed: false, why: "no branch checked out" };
  const status = await tryGit(run, path, ["status", "--porcelain"]);
  if (status === void 0) return { removed: false, why: "git status failed" };
  if (status) return { removed: false, why: "uncommitted changes" };
  const reason = await mergedReason(run, path, branch);
  if (!reason) return { removed: false, why: "not merged" };
  const made = checkout.branch !== branch && await isAncestor(run, path, checkout.branch, branch);
  if (!stillIdle()) return { removed: false, why: "in use by a running chat" };
  try {
    await git(run, folder, ["worktree", "remove", path]);
  } catch (error) {
    return { removed: false, why: `git kept it: ${error instanceof Error ? error.message : String(error)}` };
  }
  const deleted = await tryGit(run, folder, ["branch", "-D", branch]) !== void 0;
  if (made) await tryGit(run, folder, ["branch", "-D", checkout.branch]);
  return { removed: true, branch, reason, ...!deleted && { branchKept: true } };
}
var realOr = (path) => {
  try {
    return realpathSync2(path);
  } catch {
    return path;
  }
};
async function cleanupStrayWorktrees(run, space, stillIdle = () => true) {
  const { workDir } = space;
  if (!workDir || !stillIdle()) return [];
  const own = space.checkouts.map((c) => realOr(c.path));
  const removed = [];
  for (const folder of new Set(space.checkouts.map((c) => c.folder))) {
    await tryGit(run, folder, ["fetch", "--prune", "--quiet"], FETCH_TIMEOUT_MS);
    const listed = await tryGit(run, folder, ["worktree", "list", "--porcelain"]);
    for (const entry of (listed ?? "").split("\n\n")) {
      const path = entry.match(/^worktree (.+)$/m)?.[1];
      const branch = entry.match(/^branch refs\/heads\/(.+)$/m)?.[1];
      if (!path || !branch || !existsSync2(path)) continue;
      if (own.includes(realOr(path)) || !within(realOr(path), realOr(workDir))) continue;
      const ref = `refs/heads/${branch}`;
      if (await tryGit(run, folder, ["for-each-ref", "--format=%(upstream:track)", ref]) !== "[gone]") continue;
      if (!await tryGit(run, folder, ["for-each-ref", "--contains", ref, "--format=%(refname)", "refs/remotes/"])) continue;
      if (await tryGit(run, path, ["status", "--porcelain"]) !== "") continue;
      if (!stillIdle()) return removed;
      if (await tryGit(run, folder, ["worktree", "remove", path]) === void 0) continue;
      await tryGit(run, folder, ["branch", "-D", branch]);
      removed.push(path);
    }
  }
  return removed;
}
async function cleanupSubagentCopies(run, space, stillIdle = () => true) {
  const removed = [];
  for (const copy of space.workerCheckouts ?? []) {
    if (copy.state === "working" || copy.path === copy.folder || !existsSync2(copy.path)) continue;
    const branch = await tryGit(run, copy.path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (!branch) continue;
    if (await tryGit(run, copy.path, ["status", "--porcelain"]) !== "") continue;
    const reason = await mergedReason(run, copy.path, branch);
    if (!reason) continue;
    if (!stillIdle()) return removed;
    if (await tryGit(run, copy.folder, ["worktree", "remove", copy.path]) === void 0) continue;
    const deleted = await tryGit(run, copy.folder, ["branch", "-d", branch]) !== void 0;
    removed.push({ path: copy.path, worker: copy.worker, name: copy.name, branch, reason, ...!deleted && { branchKept: true } });
  }
  return removed;
}

// src/file-links.ts
import { closeSync, openSync, readFileSync as readFileSync2, readSync, realpathSync as realpathSync3, statSync as statSync2 } from "node:fs";
import { basename, extname, isAbsolute as isAbsolute2, relative, sep } from "node:path";
var MAX_FILE_BYTES = 1024 * 1024;
var MAX_FILE_LINES = 5e3;
var realOr2 = (path) => {
  try {
    return realpathSync3(path);
  } catch {
    return path;
  }
};
function repoFileOf(path, targetPaths) {
  const real = realOr2(path);
  const found = targetPaths.map((target) => ({ target, file: relative(realOr2(target), real) })).filter(({ file }) => file !== "" && !file.startsWith(`..${sep}`) && file !== ".." && !isAbsolute2(file)).sort((a, b) => a.file.length - b.file.length)[0];
  return found && { path: found.target, file: found.file.split(sep).join("/") };
}
var isBinary = (path) => {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(8e3);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes(0);
  } finally {
    closeSync(fd);
  }
};
function unchangedFileView(linked, label) {
  const full = `${linked.path}/${linked.file}`;
  const header = (badge) => ({
    type: "row",
    justify: "between",
    children: [
      { type: "text", text: linked.file, mono: true, hint: `${label} \xB7 no changes` },
      {
        type: "row",
        justify: "end",
        children: [
          { type: "badge", text: badge, hint: "No changes: as it is on disk" },
          {
            type: "button",
            label: "Open in editor",
            variant: "ghost",
            action: { name: "edit", value: { path: linked.path, group: "uncommitted", file: linked.file, ...linked.line && { line: linked.line } } },
            hint: "At the line the link named"
          }
        ]
      }
    ]
  });
  let size;
  try {
    const stat = statSync2(full);
    if (!stat.isFile()) return { type: "stack", gap: "tight", children: [header("No changes"), { type: "empty", text: "That isn\u2019t a file." }] };
    size = stat.size;
  } catch {
    return { type: "stack", gap: "tight", children: [header("No changes"), { type: "empty", text: "That file isn\u2019t there any more." }] };
  }
  if (size > MAX_FILE_BYTES) {
    return { type: "stack", gap: "tight", children: [header("No changes"), { type: "empty", text: "Too large to show here. Open it in your editor." }] };
  }
  if (isBinary(full)) {
    return { type: "stack", gap: "tight", children: [header("No changes"), { type: "empty", text: "A binary file. Open it in your editor." }] };
  }
  const text = readFileSync2(full, "utf8").replace(/\n$/, "");
  const language = extname(linked.file).slice(1).toLowerCase() || basename(linked.file).toLowerCase();
  return {
    type: "stack",
    gap: "tight",
    children: [
      header("No changes"),
      {
        type: "code",
        text,
        language,
        lineNumbers: true,
        fill: true,
        maxLines: MAX_FILE_LINES,
        ...linked.line && { goTo: { key: linked.key, line: linked.line } }
      }
    ]
  };
}

// src/problems.ts
import { createHash as createHash2 } from "node:crypto";

// src/review.ts
var COMMENTS_FILE = "review-comments.json";
var SENT_FILE = "review-sent.jsonl";
var HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
function diffRows(text) {
  let old = 0;
  let now = 0;
  let inHunk = false;
  return text.replace(/\n$/, "").split("\n").map((line) => {
    const hunk = line.match(HUNK);
    if (hunk) {
      old = Number(hunk[1]);
      now = Number(hunk[2]);
      inHunk = true;
      return { text: line, commentable: false };
    }
    if (!inHunk || line.startsWith("\\")) return { text: line, commentable: false };
    if (line.startsWith("diff --git")) {
      inHunk = false;
      return { text: line, commentable: false };
    }
    if (line.startsWith("+")) return { text: line, new: now++, commentable: true };
    if (line.startsWith("-")) return { text: line, old: old++, commentable: true };
    return { text: line, old: old++, new: now++, commentable: true };
  });
}
function anchorOf(rows, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= rows.length) return void 0;
  const picked = rows.slice(start, end + 1).filter((r) => r.commentable);
  if (!picked.length) return void 0;
  const newLines = picked.filter((r) => r.new !== void 0).map((r) => r.new);
  const side = newLines.length ? "new" : "old";
  const numbers = side === "new" ? newLines : picked.map((r) => r.old);
  const id = (r) => ({ ...r.old !== void 0 && { old: r.old }, ...r.new !== void 0 && { new: r.new } });
  return {
    side,
    from: id(picked[0]),
    to: id(picked.at(-1)),
    start: Math.min(...numbers),
    end: Math.max(...numbers),
    quote: rows.slice(start, end + 1).map((r) => r.text).join("\n")
  };
}
function rowsOf(rows, comment) {
  const at = (id) => rows.findIndex((r) => r.commentable && r.old === id.old && r.new === id.new);
  const first = at(comment.from);
  const last = at(comment.to);
  if (first < 0 || last < first) return void 0;
  return { start: first, end: last };
}
var lineLabel = (c) => {
  const lines = c.start === c.end ? `line ${c.start}` : `lines ${c.start}\u2013${c.end}`;
  return `${c.file}, ${lines}${c.side === "old" ? " (removed)" : ""}`;
};
function viewComments(rows, comments) {
  return comments.map((c) => {
    const at = rowsOf(rows, c);
    return at ? { id: c.id, text: c.text, ...at } : { id: c.id, text: c.text, label: lineLabel(c) };
  });
}
function loadComments(storage) {
  try {
    const saved = JSON.parse(storage.read(COMMENTS_FILE) ?? "[]");
    return Array.isArray(saved) ? saved.filter((c) => typeof c?.id === "string" && typeof c.text === "string") : [];
  } catch {
    return [];
  }
}
function saveComments(storage, comments) {
  if (comments.length) storage.write(COMMENTS_FILE, `${JSON.stringify(comments, null, 2)}
`);
  else storage.remove(COMMENTS_FILE);
}
var quoteBlock = (text) => ["```diff", ...text.split("\n"), "```"];
function reviewMessage(comments, targets) {
  const total = comments.length;
  const lines = [
    `Please apply ${total === 1 ? "this review comment" : `all ${total} of these review comments`} on the changes, then say briefly what you changed. Each one quotes the diff lines it's about.`
  ];
  const byPath = /* @__PURE__ */ new Map();
  for (const c of comments) byPath.set(c.path, [...byPath.get(c.path) ?? [], c]);
  let n = 0;
  for (const [path, list] of byPath) {
    const target = targets.find((t) => t.path === path);
    const branch = target?.branch ? ` on branch ${target.branch}` : "";
    const where = target?.worker ? `Subagent "${target.worker}"'s ${target.repo} worktree${branch}, at ${path}. Make these changes there, on that branch, not in the space's own checkout.` : `${target?.repo ?? path}${branch}, at ${path}.`;
    lines.push("", `## ${where}`);
    const ordered = [...list].sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
    for (const c of ordered) {
      n++;
      const group = c.group === "uncommitted" ? "uncommitted change" : "committed change";
      lines.push("", `${n}. ${lineLabel(c)} (${group}):`, ...quoteBlock(c.quote), c.text);
    }
  }
  return lines.join("\n");
}

// src/problems.ts
var SETTINGS_LINK = "kothar:settings/extension:git#setting-extension-git-checkCommands";
var ELSEWHERE_MAX = 100;
var WORD = { error: "Error", warning: "Warning", info: "Info" };
var toneOf = (problems) => problems.some((p) => p.severity === "error") ? "error" : problems.some((p) => p.severity === "warning") ? "warning" : "muted";
function splitProblems(results, changed) {
  const byFile = /* @__PURE__ */ new Map();
  const elsewhere = [];
  results?.problems.forEach((problem2, index) => {
    if (changed.has(problem2.file)) byFile.set(problem2.file, [...byFile.get(problem2.file) ?? [], { problem: problem2, index }]);
    else elsewhere.push({ problem: problem2, index });
  });
  return { byFile, elsewhere };
}
var outcomeText = (o) => {
  if (!o) return "waiting";
  if (o.state === "running") return "running\u2026";
  if (o.state === "done") return o.count ? `${o.count} ${o.count === 1 ? "problem" : "problems"}` : "no problems";
  return o.state;
};
function checksView(path, checks, toComment) {
  const { results, progress } = checks;
  if (progress) {
    return [
      { type: "text", text: "Running checks\u2026", tone: "muted", small: true },
      {
        type: "list",
        label: "Checks",
        items: progress.map((o, i) => ({
          key: `${i}`,
          label: o?.name ?? checks.names?.[i] ?? `Check ${i + 1}`,
          detail: outcomeText(o),
          dot: !o ? "faint" : o.state === "running" ? "accent" : o.state === "failed" ? "error" : "success"
        }))
      }
    ];
  }
  if (!results) return [];
  const ran = results.tools.filter((t) => t.state !== "skipped");
  const skipped = results.tools.filter((t) => t.state === "skipped");
  if (!ran.length && !skipped.length) {
    return [
      { type: "empty", title: "Nothing to run", text: "This repo has no ESLint, Biome, tsc, Ruff, mypy, Pyright, clippy or go vet set up, and there are no custom commands." },
      { type: "link", text: "Add a custom command in Settings", url: SETTINGS_LINK }
    ];
  }
  const views = [];
  if (checks.stale) {
    views.push({
      type: "row",
      justify: "between",
      children: [
        { type: "text", text: "From before the latest change, so lines may have moved", tone: "warning", small: true },
        { type: "button", label: "Run again", variant: "ghost", action: { name: "checks", value: { path } } }
      ]
    });
  }
  const done = ran.filter((t) => t.state === "done").map((t) => t.name);
  const total = results.problems.length + results.more;
  if (done.length) {
    const from = `from ${namesText(done)}`;
    if (!total) views.push({ type: "text", text: `No problems ${from}`, tone: "success", small: true });
    else {
      const counts = countText(results.problems);
      views.push({ type: "text", text: `${counts} ${from}${results.more ? `, and ${results.more} more not shown` : ""}`, tone: toneOf(results.problems), small: true });
    }
  }
  for (const t of ran) {
    if (t.state === "failed") {
      views.push({ type: "text", text: t.error ?? `${t.name} failed`, tone: "error", small: true });
      if (t.output?.trim()) views.push({ type: "card", title: "Details", open: false, children: [{ type: "code", text: t.output, maxLines: 40 }] });
    } else if (t.state === "stopped") {
      views.push({ type: "text", text: `${t.name}: stopped`, tone: "muted", small: true });
    }
  }
  if (skipped.length) {
    views.push({ type: "text", text: `Not run: ${namesText(skipped.map((t) => t.name))} ${skipped.length === 1 ? "isn\u2019t" : "aren\u2019t"} installed`, tone: "muted", small: true });
  }
  if (toComment && !checks.stale) {
    views.push({
      type: "row",
      children: [
        {
          type: "button",
          label: toComment === 1 ? "Add the problem as a comment" : `Add all ${toComment} as comments`,
          variant: "ghost",
          action: { name: "problems-comment", value: { path } }
        }
      ]
    });
  }
  return views;
}
function elsewhereView(path, elsewhere, stale = false) {
  if (!elsewhere.length) return [];
  const shown = elsewhere.slice(0, ELSEWHERE_MAX);
  const items = shown.map(({ problem: p, index }) => ({
    key: `p${index}`,
    label: `${p.file}:${p.line}`,
    path: true,
    description: `${WORD[p.severity]}: ${p.message}`,
    detail: p.rule ? `${p.source} \xB7 ${p.rule}` : p.source,
    dot: p.severity === "error" ? "error" : p.severity === "warning" ? "warning" : "muted",
    action: { name: "open-problem", value: { path, file: p.file, line: p.line } }
  }));
  return [
    {
      type: "text",
      text: `In files this change didn\u2019t touch, so maybe not from it \xB7 ${countText(elsewhere.map((e) => e.problem))}${stale ? " \xB7 from before the latest change" : ""}`,
      tone: "muted",
      small: true
    },
    { type: "list", label: "Problems in files this change didn\u2019t touch", items },
    ...elsewhere.length > shown.length ? [{ type: "text", text: `and ${elsewhere.length - shown.length} more`, tone: "muted", small: true }] : []
  ];
}
var problemText = (p) => `${p.source}${p.rule ? ` ${p.rule}` : ""} ${p.severity}: ${p.message}`;
var problemCommentId = (path, p) => `p${createHash2("sha1").update(`${path}\0${p.file}\0${p.line}\0${p.source}\0${p.message}`).digest("hex").slice(0, 12)}`;
function problemComment(target, p, rows, fileLines, at) {
  const row = rows.findIndex((r) => r.commentable && r.new === p.line);
  const anchor = row >= 0 ? anchorOf(rows, row, row) : void 0;
  const base = { id: problemCommentId(target.path, p), path: target.path, group: target.group, file: p.file, text: problemText(p), at };
  if (anchor) return { ...base, ...anchor };
  return { ...base, side: "new", start: p.line, end: p.line, from: { new: p.line }, to: { new: p.line }, quote: ` ${fileLines[p.line - 1] ?? ""}` };
}

// src/numstat.ts
var counted = (path, added, removed) => added === "-" ? { path, binary: true } : { path, added: Number(added), removed: Number(removed) };
function parseNumstat(out) {
  if (!out.includes("\0")) {
    return out.split("\n").filter(Boolean).map((line) => {
      const [added = "", removed = "", ...rest] = line.split("	");
      return counted(rest.join("	"), added, removed);
    });
  }
  const parts = out.split("\0");
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const head = parts[i].match(/^\n?([-\d]+)\t([-\d]+)\t([\s\S]*)$/);
    if (!head) continue;
    const [, added = "", removed = "", path = ""] = head;
    if (path) files.push(counted(path, added, removed));
    else {
      const from = parts[++i] ?? "";
      const to = parts[++i] ?? "";
      files.push({ ...counted(to, added, removed), from });
    }
  }
  return files;
}

// src/rare-reads.ts
import { readFileSync as readFileSync3, statSync as statSync3 } from "node:fs";
import { join as join2, resolve } from "node:path";
function gitDirsOf(path) {
  const dotGit = join2(path, ".git");
  try {
    if (statSync3(dotGit).isDirectory()) return { own: dotGit, common: dotGit };
    const own = readFileSync3(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
    if (!own) return void 0;
    const ownDir = resolve(path, own);
    let common = ownDir;
    try {
      common = resolve(ownDir, readFileSync3(join2(ownDir, "commondir"), "utf8").trim());
    } catch {
    }
    return { own: ownDir, common };
  } catch {
    return void 0;
  }
}
var statOf = (file) => {
  try {
    const s = statSync3(file);
    return `${s.mtimeMs}:${s.size}:${s.ino}`;
  } catch {
    return "-";
  }
};
function refsSignature(path, branch) {
  const dirs = gitDirsOf(path);
  if (!dirs) return void 0;
  const { own, common } = dirs;
  const files = [
    join2(own, "HEAD"),
    join2(common, "config"),
    join2(common, "packed-refs"),
    join2(common, "refs/remotes/origin/HEAD"),
    join2(common, "refs/heads/main"),
    join2(common, "refs/heads/master"),
    ...branch && branch !== "HEAD" ? [join2(common, "refs/heads", branch), join2(common, "refs/remotes/origin", branch)] : []
  ];
  return files.map(statOf).join("|");
}
var rareKeyOf = (path, branch) => `${path}
${branch ?? ""}`;
var mayChangeRefs = (command) => /(^|[^\w-])(git|gh)(\s|$)/.test(command);

// src/branch-actions.ts
import { basename as basename2 } from "node:path";
var GIT_TIMEOUT_MS2 = 3e4;
async function git2(run, cwd, args) {
  const result = await run("git", ["-C", cwd, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS2 });
  if (result.code !== 0) throw new Error(result.stderr.trim().replace(/^(fatal|error): /, "") || `git ${args[0]} failed`);
  return result.stdout;
}
function tryItBlock(b, busy) {
  if (b.here) return "This folder is on it already";
  if (b.worktree) return `It\u2019s open in ${basename2(b.worktree)}. Git lets a branch be in one folder at a time`;
  if (busy) return "An agent is working in this space. Try it once it\u2019s done, so its files don\u2019t change under it";
  return void 0;
}
async function tryIt(run, folder, b, busy) {
  const blocked = tryItBlock(b, busy);
  if (blocked) throw new Error(blocked);
  const changed = (await git2(run, folder, ["status", "--porcelain", "--untracked-files=no"])).trim();
  if (changed) {
    throw new Error(`${basename2(folder)} has changes not committed yet. Commit them (or ask the agent to), then try again. Nothing was changed`);
  }
  await git2(run, folder, b.local ? ["switch", b.name] : ["switch", "--track", `origin/${b.name}`]);
}
async function backToMain(run, folder, baseName2, busy) {
  if (busy) throw new Error("An agent is working in this space. Switch back once it\u2019s done");
  const changed = (await git2(run, folder, ["status", "--porcelain", "--untracked-files=no"])).trim();
  if (changed) throw new Error(`${basename2(folder)} has changes not committed yet. Commit them first. Nothing was changed`);
  await git2(run, folder, ["switch", baseName2]);
}
function deleteBlock(b) {
  if (!b.local) return "It\u2019s only on origin. Delete it there, such as on GitHub";
  if (b.here) return "This folder is on it. Switch to another branch first";
  if (b.worktree) return `It\u2019s open in ${basename2(b.worktree)}`;
  return void 0;
}
async function deleteBranch(run, folder, b, baseName2 = "main") {
  const blocked = deleteBlock(b);
  if (blocked) throw new Error(blocked);
  try {
    await git2(run, folder, ["branch", "-d", b.name]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not fully merged/i.test(message)) {
      throw new Error(`Git kept ${b.name}: its work isn\u2019t in ${baseName2} or pushed yet, so deleting it would lose it`);
    }
    throw error;
  }
}
function branchActions(b, stacks, folder, busy) {
  const name = basename2(folder);
  const base = stacks.baseName ?? "main";
  const tryBlock = tryItBlock(b, busy);
  const tryButton = {
    type: "button",
    label: b.here ? "You\u2019re here" : "Try it",
    variant: "primary",
    action: { name: "stack-try", value: b.name },
    ...tryBlock ? { disabled: true, hint: tryBlock } : {
      confirm: {
        text: `Switch ${name} to ${b.name}?`,
        body: `Its files change to this branch\u2019s, and agents in this space work on it from their next message. To go back, use \u22EF \u2192 Switch back to ${base}.`,
        ok: "Switch"
      }
    }
  };
  const onBranch = [...stacks.byName.values()].some((x) => x.here);
  const delBlock = deleteBlock(b);
  const items = [
    { label: "Open in Terminal", action: { name: "stack-terminal", value: b.name } },
    ...onBranch ? [
      {
        label: `Switch back to ${base}`,
        action: { name: "stack-main" },
        ...busy && { disabled: true, hint: "An agent is working in this space" }
      }
    ] : [],
    { type: "divider" },
    {
      label: "Delete branch",
      danger: true,
      action: { name: "stack-delete", value: b.name },
      ...delBlock ? { disabled: true, hint: delBlock } : {
        confirm: {
          text: `Delete the branch ${b.name}?`,
          body: `Only this Mac\u2019s copy goes; the one on origin stays. Git refuses if its work isn\u2019t in ${base} or pushed, so nothing is lost.`,
          ok: "Delete",
          danger: true
        }
      }
    }
  ];
  return [tryButton, { type: "menu", label: `More for ${b.name}`, items }];
}

// src/branch-reads.ts
var GIT_TIMEOUT_MS3 = 3e4;
var COMMITS_MAX = 50;
var CONTEXT = 25;
var KEPT = 64;
async function git3(run, cwd, args) {
  const result = await run("git", ["-C", cwd, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS3 });
  if (result.code !== 0) throw new Error(result.stderr.trim().replace(/^fatal: /, "") || `git ${args[0]} failed`);
  return result.stdout;
}
function belowOf(stacks, branch) {
  const parent = branch.parent ? stacks.byName.get(branch.parent) : void 0;
  return parent?.tip ?? stacks.base;
}
var LOG_FORMAT = "%h%x00%s%x00%b%x1e";
function parseCommits(out) {
  const records = out.includes("") ? out.split("") : out.split("\n");
  return records.map((r) => r.replace(/^\n+/, "")).filter(Boolean).map((record) => {
    const [sha = "", subject = "", ...body] = record.split("\0");
    const text = body.join("\0").trim();
    return { sha, subject, ...out.includes("") && { body: text } };
  });
}
var SUMMARY_MAX = 600;
function summaryOf(commits) {
  const paragraphs = [...new Set(commits.map((c) => (c.body ?? "").split(/\n\s*\n/)[0].replace(/\s*\n\s*/g, " ").trim()).filter(Boolean))];
  const text = paragraphs.join("\n\n");
  return text.length > SUMMARY_MAX ? `${text.slice(0, text.lastIndexOf(" ", SUMMARY_MAX)).trimEnd()}\u2026` : text;
}
var unquote = (path) => {
  if (!path.startsWith('"')) return path;
  try {
    return JSON.parse(path);
  } catch {
    return path.slice(1, -1);
  }
};
function pathOfPart(part) {
  const lines = part.split("\n", 12);
  const field = (prefix) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length).replace(/\t$/, "");
  const renamed = field("rename to ");
  if (renamed) return unquote(renamed);
  const now = field("+++ ");
  if (now && now !== "/dev/null") return unquote(now).replace(/^b\//, "");
  const was = field("--- ");
  if (was && was !== "/dev/null") return unquote(was).replace(/^a\//, "");
  const head = lines[0].match(/^diff --git a\/(.+) b\/(.+)$/);
  return head?.[2];
}
function splitDiff(text) {
  const parts = /* @__PURE__ */ new Map();
  const starts = [...text.matchAll(/^diff --git /gm)].map((m) => m.index);
  starts.forEach((start, i) => {
    const part = text.slice(start, starts[i + 1] ?? text.length);
    const path = pathOfPart(part);
    if (path !== void 0) parts.set(path, part);
  });
  return parts;
}
function createBranchReads() {
  const kept = /* @__PURE__ */ new Map();
  const diffs = /* @__PURE__ */ new Map();
  const wholes = /* @__PURE__ */ new Map();
  const clashes = /* @__PURE__ */ new Map();
  const keep = (map, key, value) => {
    map.set(key, value);
    if (map.size > KEPT) map.delete(map.keys().next().value);
    return value;
  };
  const unkeepOnError = (map, key, value, below) => {
    if (!below || !/^[0-9a-f]{40}$/.test(below)) return value;
    value.catch(() => map.get(key) === value && map.delete(key));
    return keep(map, key, value);
  };
  const reads = (run, repo, below, tip) => {
    const key = `${repo}
${below ?? ""}
${tip}`;
    const found = kept.get(key);
    if (found) return found;
    const range = below ? [`${below}..${tip}`] : [tip];
    const read = Promise.all([
      git3(run, repo, ["log", `--format=${LOG_FORMAT}`, ...range, "--"]),
      below ? git3(run, repo, ["diff", "--numstat", "-z", "--find-renames", `${below}...${tip}`, "--"]) : Promise.resolve("")
    ]).then(([log, numstat]) => {
      const all = parseCommits(log);
      return { commits: all.slice(0, COMMITS_MAX), more: Math.max(0, all.length - COMMITS_MAX), files: parseNumstat(numstat) };
    });
    return unkeepOnError(kept, key, read, below);
  };
  const diff = (run, repo, below, tip, file, from) => {
    const key = `${repo}
${below}
${tip}
${file}`;
    const found = diffs.get(key);
    if (found) return found;
    const paths = from ? [from, file] : [file];
    return unkeepOnError(diffs, key, git3(run, repo, ["diff", `-U${CONTEXT}`, "--find-renames", `${below}...${tip}`, "--", ...paths]), below);
  };
  const diffs_ = (run, repo, below, tip) => {
    const key = `${repo}
${below}
${tip}`;
    const found = wholes.get(key);
    if (found) return found;
    const read = git3(run, repo, ["-c", "core.quotePath=false", "diff", `-U${CONTEXT}`, "--find-renames", `${below}...${tip}`, "--"]).then(splitDiff);
    return unkeepOnError(wholes, key, read, below);
  };
  const commit = (run, repo, sha) => {
    const key = `${repo}
${sha}`;
    const found = diffs.get(key);
    if (found) return found;
    const read = git3(run, repo, ["show", "--format=", `-U${CONTEXT}`, "--find-renames", sha, "--"]);
    read.catch(() => diffs.get(key) === read && diffs.delete(key));
    return keep(diffs, key, read);
  };
  const clash = (run, repo, below, tip) => {
    const key = `${repo}
${below}
${tip}`;
    const found = clashes.get(key);
    if (found) return found;
    const read = run("git", ["-C", repo, "merge-tree", "--write-tree", "--no-messages", "--name-only", below, tip], { cwd: repo, timeoutMs: GIT_TIMEOUT_MS3 }).then(
      (r) => r.code === 0 ? false : r.code === 1 ? true : void 0,
      () => void 0
    );
    if (!/^[0-9a-f]{40}$/.test(below)) return read;
    return keep(clashes, key, read);
  };
  return { reads, diff, diffs: diffs_, commit, clash };
}

// src/branch-review.ts
import { createHash as createHash3 } from "node:crypto";

// src/less-noise.ts
import { existsSync as existsSync3 } from "node:fs";
import { basename as basename3, join as join3 } from "node:path";
var DIFF_CONTEXT = 25;
var VIEWED_FILE = "review-viewed.json";
var LOCK_FILES = /* @__PURE__ */ new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "Pipfile.lock",
  "uv.lock",
  "pdm.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
  "mix.lock",
  "Podfile.lock",
  "pubspec.lock",
  "packages.lock.json",
  "gradle.lockfile"
]);
function generatedKind(path) {
  const name = basename3(path);
  if (LOCK_FILES.has(name)) return "lock file";
  if (/\.min\.(js|mjs|cjs|css)$/i.test(name)) return "minified";
  if (/\.(js|mjs|cjs|css)\.map$/i.test(name)) return "source map";
  return void 0;
}
function generatedByAttributes(out) {
  const parts = out.split("\0");
  const marked = /* @__PURE__ */ new Set();
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path = "", attr, value] = [parts[i], parts[i + 1], parts[i + 2]];
    if (attr === "linguist-generated" && (value === "set" || value === "true")) marked.add(path);
    if (attr === "diff" && value === "unset") marked.add(path);
  }
  return marked;
}
async function attributeKinds(run, cwd, files) {
  if (!files.length || !existsSync3(join3(cwd, ".gitattributes"))) return /* @__PURE__ */ new Set();
  const result = await run("git", ["-C", cwd, "check-attr", "-z", "linguist-generated", "diff", "--", ...files], { cwd, timeoutMs: 3e4 });
  return result.code === 0 ? generatedByAttributes(result.stdout) : /* @__PURE__ */ new Set();
}
var viewKey = (path, group, file) => `${path}
${group}
${file}`;
function loadViewed(storage) {
  try {
    const saved = JSON.parse(storage.read(VIEWED_FILE) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}
function staleTicks(viewed, repos, listed) {
  return Object.keys(viewed).filter((id) => repos.has(id.slice(0, id.indexOf("\n"))) && !listed.has(id));
}
function saveViewed(storage, viewed) {
  if (Object.keys(viewed).length) storage.write(VIEWED_FILE, `${JSON.stringify(viewed, null, 2)}
`);
  else storage.remove(VIEWED_FILE);
}
async function fingerprints(run, cwd, group, files) {
  const found = /* @__PURE__ */ new Map();
  if (!files.length) return found;
  const git6 = (args) => run("git", ["-C", cwd, ...args], { cwd, timeoutMs: 3e4 });
  if (group === "uncommitted") {
    const present = files.filter((f) => existsSync3(join3(cwd, f)));
    if (present.length) {
      const result = await git6(["hash-object", "--", ...present]);
      const ids = result.code === 0 ? result.stdout.trim().split("\n") : [];
      present.forEach((f, i) => ids[i] && found.set(f, ids[i]));
    }
  } else {
    const result = await git6(["ls-tree", "-z", "HEAD", "--", ...files]);
    for (const entry of result.code === 0 ? result.stdout.split("\0") : []) {
      const match = entry.match(/^\S+ \S+ (\S+)\t([\s\S]+)$/);
      if (match) found.set(match[2], match[1]);
    }
  }
  for (const f of files) if (!found.has(f)) found.set(f, "gone");
  return found;
}

// src/stack-view.ts
import { basename as basename4 } from "node:path";
var SINGLES_SHOWN = 3;
var plural2 = (n, one) => `${n} ${one}${n === 1 ? "" : /(s|sh|ch|x)$/.test(one) ? "es" : "s"}`;
var unpushed = (b) => b.local && (!b.pushed || !!b.ahead);
function groupsOf(stacks, hidden = /* @__PURE__ */ new Set()) {
  const shown = (b) => !b.worktree || !hidden.has(b.worktree);
  const cards = [
    ...stacks.stacks.map((s) => ({ key: `stack:${s.key}`, kind: "stack", branches: s.branches, newest: s.newest })),
    ...stacks.singles.filter(shown).map((b) => ({ key: `branch:${b.name}`, kind: "single", branches: [b], newest: b.date }))
  ].sort((a, b) => b.newest - a.newest || a.key.localeCompare(b.key));
  const singles = cards.filter((c) => c.kind === "single");
  const folded = singles.length > SINGLES_SHOWN ? new Set(singles.slice(SINGLES_SHOWN)) : /* @__PURE__ */ new Set();
  const groups = cards.filter((c) => !folded.has(c));
  const quiet = (key, branches) => {
    if (branches.length) groups.push({ key, kind: key, branches, newest: Math.max(...branches.map((b) => b.date)) });
  };
  quiet("others", [...folded].map((c) => c.branches[0]));
  quiet("local", stacks.localOnly.filter(shown));
  quiet("merged", stacks.merged.filter((b) => b.local && !b.worktree));
  return groups;
}
function groupTitle(group, title = (b) => b.subject || b.name) {
  if (group.kind === "others") return "Other branches";
  if (group.kind === "local") return "Only on this Mac";
  if (group.kind === "merged") return "Already in main";
  return title(group.branches[0]);
}
function groupStatus(group, baseName2 = "main") {
  const { branches } = group;
  const notPushed = branches.filter(unpushed).length;
  if (group.kind === "local") return `${plural2(branches.length, "branch")} never pushed`;
  if (group.kind === "merged") return `${plural2(branches.length, "branch")}, safe to delete`;
  if (group.kind === "others") return plural2(branches.length, "branch");
  if (group.kind === "single") {
    const b = branches[0];
    return [`${plural2(b.adds, "commit")} ahead of ${baseName2}`, ...notPushed ? ["not pushed"] : []].join(" \xB7 ");
  }
  return [plural2(branches.length, "branch"), ...notPushed ? [`${notPushed} not pushed`] : []].join(" \xB7 ");
}
var HINT_BRANCHES = 6;
function groupHint(group, opens) {
  const names = group.branches.slice(0, HINT_BRANCHES).map((b) => b.name);
  const more = group.branches.length - names.length;
  const what = group.kind === "stack" ? "Branches that build on each other, newest on top" : group.kind === "local" ? "Branches on this Mac that were never pushed" : group.kind === "merged" ? "Branches whose work is already in the main branch" : group.kind === "others" ? "Older branches of their own, newest on top" : void 0;
  return [what, ...names, ...more > 0 ? [`and ${plural2(more, "more branch")}`] : [], opens].filter(Boolean).join("\n");
}
var HERE_BADGE = { text: "you\u2019re here", tone: "accent", hint: "This space\u2019s folder is on it" };
function groupCard(group, options = {}) {
  const here = group.branches.some((b) => b.here);
  const badges = [...here ? [HERE_BADGE] : [], ...options.badges?.(group) ?? []];
  const open = options.open?.(group);
  const opens = open ? group.kind === "stack" ? "Click to open the stack" : "Click to open" : void 0;
  return {
    type: "section",
    title: groupTitle(group, options.title),
    hint: groupHint(group, opens),
    ...badges.length && { badges },
    ...open ?? { key: group.key },
    children: [{ type: "text", text: groupStatus(group, options.baseName), tone: "muted", small: true }]
  };
}
function branchesView(stacks, options = {}) {
  const groups = groupsOf(stacks, options.hidden);
  if (!groups.length) return [];
  const cardOptions = { ...options, ...stacks.baseName && { baseName: stacks.baseName } };
  return [{ type: "stack", group: options.repo ? `Branches in ${options.repo}` : "Branches", children: groups.map((g) => groupCard(g, cardOptions)) }];
}
var STACKS = "changes-stack";
var FOLD_OVER = 6;
var TOP_SHOWN = 3;
function sideHeading(group, title) {
  const n = plural2(group.branches.length, "branch");
  if (group.kind === "stack") return `Stack \xB7 ${n}`;
  if (group.kind === "single") return groupTitle(group, title);
  return `${groupTitle(group)} \xB7 ${group.branches.length}`;
}
function branchRow(b, chosen, options = {}) {
  const badges = [
    ...b.here ? [HERE_BADGE] : [],
    ...unpushed(b) ? [{ text: "not pushed", tone: "muted", hint: "Has commits origin hasn\u2019t got" }] : [],
    ...options.badges?.(b) ?? []
  ];
  return {
    key: b.name,
    label: options.title?.(b) ?? (b.subject || b.name),
    wrap: true,
    description: b.name,
    ...badges.length && { badges },
    selected: chosen,
    action: { name: "stack-branch", value: b.name },
    hint: `${b.name}
Click to see its commits, files and diff`
  };
}
function branchSide(group, chosen, opened, options = {}) {
  const { branches } = group;
  const at = branches.findIndex((b) => b.name === chosen);
  const folds = !opened && branches.length > FOLD_OVER && (at < TOP_SHOWN || at === branches.length - 1);
  const row = (b) => branchRow(b, b.name === chosen, options);
  const hidden = branches.length - TOP_SHOWN - 1;
  const items = folds ? [
    ...branches.slice(0, TOP_SHOWN).map(row),
    { key: "more", label: `${plural2(hidden, "more branch")}`, action: { name: "stack-more" }, hint: "Show every branch of the stack" },
    row(branches.at(-1))
  ] : branches.map(row);
  if (options.lead) items.unshift(options.lead);
  return {
    type: "stack",
    gap: "normal",
    children: [
      { type: "heading", text: sideHeading(group, options.title), hint: groupHint(group) },
      { type: "list", label: "Branches", items }
    ]
  };
}
function standsText(b, stacks) {
  const on = b.parent ?? stacks.baseName ?? "main";
  const words = [b.merged ? `Already in ${stacks.baseName ?? "main"}` : `${plural2(b.adds, "commit")} ahead of ${on}`];
  if (!b.local) words.push("not on this Mac yet");
  else if (!b.pushed) words.push("not pushed");
  else {
    if (b.ahead) words.push(`${plural2(b.ahead, "commit")} not pushed`);
    if (b.behind) words.push(`${plural2(b.behind, "commit")} on origin not here yet`);
    if (!b.ahead && !b.behind) words.push("pushed, same as origin");
  }
  if (b.here) words.push("checked out here");
  else if (b.worktree) words.push(`open in ${basename4(b.worktree)}`);
  return words.join(" \xB7 ");
}

// src/branch-review.ts
var plural3 = (n, one) => `${n} ${one}${n === 1 ? "" : /(s|sh|ch|x)$/.test(one) ? "es" : "s"}`;
var REVIEW_TABS = ["overview", "files", "commits"];
function branchStatus(b, options) {
  const base = options.baseName ?? "main";
  if (b.merged) return { text: `Already in ${base}`, tone: "muted" };
  if (options.clash) return { text: "Clashes", tone: "error", hint: `Its changes clash with ${options.below ?? base}\u2019s, so it needs updating first` };
  if (options.pr?.checks === "failing") return { text: "Checks failing", tone: "error" };
  if (!b.local) return { text: "Not on this Mac", tone: "muted" };
  if (unpushed(b)) return { text: "Not pushed", tone: "warning" };
  if (options.pr?.checks === "running") return { text: "Checks running", tone: "muted" };
  return { text: "Ready", tone: "success" };
}
var linesOf = (files) => {
  const added = files.reduce((n, f) => n + (f.added ?? 0), 0);
  const removed = files.reduce((n, f) => n + (f.removed ?? 0), 0);
  return `+${added} \u2212${removed}`;
};
function sizeText(reads) {
  const commits = reads.commits.length + reads.more;
  return [plural3(reads.files.length, "file"), linesOf(reads.files), plural3(commits, "commit")].join(" \xB7 ");
}
function tabsView(tab, reads) {
  const files = reads?.files.length;
  const commits = reads ? reads.commits.length + reads.more : void 0;
  return {
    type: "segmented",
    label: "Show",
    value: tab,
    action: "stack-tab",
    options: [
      { value: "overview", label: "Overview" },
      { value: "files", label: files === void 0 ? "Files" : `Files ${files}` },
      { value: "commits", label: commits === void 0 ? "Commits" : `Commits ${commits}` }
    ]
  };
}
var countsOf = (f) => f.binary ? "binary" : `+${f.added ?? 0} \u2212${f.removed ?? 0}`;
var fileLabel = (f) => f.from ? `${f.from} \u2192 ${f.path}` : f.path;
var BRANCH_VIEWED_FILE = "branch-viewed.json";
var branchViewKey = (repo, branch, file) => `${repo}
${branch}
${file}`;
var fingerprintOf = (diff) => createHash3("sha1").update(diff).digest("hex").slice(0, 16);
function loadBranchViewed(storage) {
  try {
    const saved = JSON.parse(storage.read(BRANCH_VIEWED_FILE) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}
function saveBranchViewed(storage, viewed) {
  if (Object.keys(viewed).length) storage.write(BRANCH_VIEWED_FILE, `${JSON.stringify(viewed, null, 2)}
`);
  else storage.remove(BRANCH_VIEWED_FILE);
}
function viewedFiles(viewed, repo, branch, diffs) {
  const read = /* @__PURE__ */ new Set();
  if (!diffs) return read;
  for (const [path, diff] of diffs) if (viewed[branchViewKey(repo, branch, path)] === fingerprintOf(diff)) read.add(path);
  return read;
}
var readCount = (files, read) => `${files.filter((f) => read.has(f.path)).length} of ${files.length} read`;
function statusRow(status, reads) {
  return {
    type: "row",
    children: [{ type: "badge", text: status.text, tone: status.tone }, ...reads ? [{ type: "text", text: sizeText(reads), tone: "muted", small: true }] : []]
  };
}
function overviewView(reads, options) {
  const files = reads.files.length ? [
    { type: "row", justify: "between", children: [{ type: "heading", text: "Files changed" }, { type: "text", text: readCount(reads.files, options.read), tone: "muted", small: true }] },
    {
      type: "list",
      label: "Files changed",
      items: reads.files.map((f) => ({
        key: f.path,
        label: fileLabel(f),
        path: true,
        detail: countsOf(f),
        ...options.read.has(f.path) && { badges: [{ text: "read", tone: "faint" }] },
        action: { name: "stack-goto", value: f.path }
      }))
    }
  ] : [{ type: "empty", text: "It changes no files." }];
  return [
    ...options.summary ? [{ type: "text", text: options.summary }] : [],
    ...options.status.hint ? [{ type: "text", text: options.status.hint, tone: options.status.tone, small: true }] : [],
    { type: "text", text: options.stands, tone: "muted", small: true },
    ...files
  ];
}
var FILES_LINE_BUDGET = 6e3;
var openByDefault = (f, read) => !read.has(f.path) && !generatedKind(f.path);
var isOpen = (f, options) => options.folds.get(f.path) ?? openByDefault(f, options.read);
var foldAll = (anyOpen) => ({
  type: "button",
  label: anyOpen ? "Collapse all" : "Expand all",
  icon: anyOpen ? "collapse" : "expand",
  variant: "ghost",
  action: { name: "stack-fold-all", value: anyOpen }
});
function filesView(reads, options) {
  const { diffs } = options;
  if (!reads.files.length) return [{ type: "empty", text: "No files changed." }];
  if (diffs && "error" in diffs) return [{ type: "text", text: `Couldn\u2019t read the changes: ${diffs.error}`, tone: "error", small: true }];
  const anyOpen = reads.files.some((f) => isOpen(f, options));
  let budget = FILES_LINE_BUDGET;
  const sections = reads.files.map((f) => {
    const read = options.read.has(f.path);
    const open = isOpen(f, options);
    const text = diffs?.get(f.path);
    const lines = text ? text.split("\n").length : 0;
    const shown = text !== void 0 && (budget > 0 || options.folds.get(f.path) === true || options.goTo?.file === f.path);
    if (shown) budget -= lines;
    const kind = generatedKind(f.path);
    const children = diffs === void 0 ? [{ type: "text", text: "Reading\u2026", tone: "faint", small: true }] : text === void 0 ? [{ type: "empty", text: f.binary ? "A binary file: no lines to show." : "No changes to show." }] : shown && text.includes("\n@@") ? [{ type: "diff", key: `${options.branch.tip}
${f.path}`, text, maxLines: 800 }] : shown ? [{ type: "empty", text: f.binary ? "A binary file: no lines to show." : "Only its name or mode changed." }] : [{ type: "text", text: "Reading\u2026", tone: "faint", small: true }];
    return {
      type: "section",
      title: fileLabel(f),
      key: f.path,
      open: open && (shown || options.folds.get(f.path) === true),
      fold: "stack-fold",
      ...options.goTo?.file === f.path && { goTo: options.goTo.key },
      badges: [{ text: countsOf(f), tone: "faint" }, ...kind ? [{ text: kind, tone: "faint" }] : []],
      buttons: [
        {
          type: "button",
          label: read ? "Mark as unread" : "Mark as read",
          icon: "check",
          pressed: read,
          action: { name: "stack-viewed", value: f.path }
        }
      ],
      children
    };
  });
  return [
    {
      type: "row",
      justify: "between",
      children: [{ type: "text", text: readCount(reads.files, options.read), tone: "muted", small: true }, foldAll(anyOpen)]
    },
    ...sections
  ];
}
function commitFiles(sha, diff) {
  return [...splitDiff(diff)].map(([path, text]) => ({
    type: "section",
    title: path,
    key: `${sha}
${path}`,
    children: [
      text.includes("\n@@") ? { type: "diff", key: `commit
${sha}
${path}`, text, maxLines: 800 } : { type: "empty", text: "Only its name, mode or binary content changed." }
    ]
  }));
}
function commitsView(reads, picked, diff) {
  if (!reads.commits.length) return [{ type: "empty", text: "No commits of its own." }];
  const shown = diff === void 0 ? [] : typeof diff === "object" ? [{ type: "text", text: `Couldn\u2019t read the commit: ${diff.error}`, tone: "error", small: true }] : diff.trim() ? commitFiles(picked ?? "", diff) : [{ type: "empty", text: "This commit changes no lines." }];
  return [
    {
      type: "list",
      label: "Commits",
      items: reads.commits.map((c) => ({
        key: c.sha,
        label: c.subject || c.sha,
        wrap: true,
        detail: c.sha,
        selected: c.sha === picked,
        action: { name: "stack-commit", value: c.sha }
      }))
    },
    ...reads.more ? [{ type: "text", text: `and ${plural3(reads.more, "more commit")}`, tone: "muted", small: true }] : [],
    ...shown
  ];
}
var STACK_READ_MAX = 40;
var WHOLE_STACK = "stack-overview";
function stackOverview(group, rows, options) {
  const n = group.branches.length;
  const counts = /* @__PURE__ */ new Map();
  for (const r of rows) if (r.status) counts.set(r.status.text, (counts.get(r.status.text) ?? 0) + 1);
  const tally = [...counts].sort((a, b) => b[1] - a[1]).map(([text, count]) => `${count} ${text.charAt(0).toLowerCase()}${text.slice(1)}`);
  const line = [`Builds on ${options.baseName ?? "main"}, bottom first`, ...tally].join(" \xB7 ");
  const items = rows.map(({ branch: b, reads, status }, i) => {
    const pr = options.pr(b);
    return {
      key: b.name,
      label: options.title(b),
      wrap: true,
      description: [`${n - i} of ${n}`, ...reads ? [sizeText(reads)] : [b.name]].join(" \xB7 "),
      badges: [
        ...status ? [{ text: status.text, tone: status.tone, ...status.hint && { hint: status.hint } }] : [],
        ...b.here ? [HERE_BADGE] : [],
        ...pr ? [{ text: `#${pr.number}`, tone: "faint" }] : []
      ],
      action: { name: "stack-branch", value: b.name }
    };
  });
  return {
    type: "stack",
    gap: "normal",
    children: [
      { type: "heading", text: "Whole stack" },
      { type: "text", text: line, tone: "muted", small: true },
      { type: "list", label: "Branches of the stack", items }
    ]
  };
}
function wholeStackRow(group, chosen) {
  return { key: WHOLE_STACK, label: "Whole stack", description: plural3(group.branches.length, "branch"), selected: chosen, action: { name: WHOLE_STACK } };
}

// src/checkout-review.ts
var plural4 = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
var sectionKeyOf = (group, path) => `${group}:${path}`;
function sectionOf(key) {
  const at = key.indexOf(":");
  const group = key.slice(0, at);
  if (group !== "uncommitted" && group !== "committed") return void 0;
  return { group, file: key.slice(at + 1) };
}
var fileAction = (name, key) => `${name}@${key}`;
function splitAction(name) {
  const at = name.indexOf("@");
  return at < 0 ? { name } : { name: name.slice(0, at), key: name.slice(at + 1) };
}
var countsOf2 = (f) => f.binary ? "binary" : f.untracked ? "new" : f.whitespace ? "whitespace only" : `+${f.added ?? 0} \u2212${f.removed ?? 0}`;
var labelOf = (f) => f.from ? `${f.from} \u2192 ${f.path}` : f.path;
var STAGED = { all: "staged", part: "partly staged" };
var NOT_COMMITTED = "not committed";
function checkoutTabs(tab, files, commits) {
  return {
    type: "segmented",
    label: "Show",
    value: tab,
    action: "stack-tab",
    options: [
      { value: "overview", label: "Overview" },
      { value: "files", label: `Files ${files}` },
      ...commits ? [{ value: "commits", label: `Commits ${commits}` }] : []
    ]
  };
}
var readCount2 = (rows) => `${rows.filter((r) => r.file.viewed).length} of ${rows.length} read`;
function marksOf(r, review, read = false) {
  const marks = [];
  if (r.group === "uncommitted") marks.push({ text: NOT_COMMITTED, tone: "muted" });
  if (r.file.staged) marks.push({ text: STAGED[r.file.staged], tone: "faint" });
  if (r.file.generated) marks.push({ text: r.file.generated, tone: "faint" });
  const problems = r.group === "uncommitted" || !r.twice ? review.problems.get(r.file.path) ?? [] : [];
  if (problems.length) {
    const found = problems.map((p) => p.problem);
    marks.push({ text: countText(found), tone: found.some((p) => p.severity === "error") ? "error" : found.some((p) => p.severity === "warning") ? "warning" : "muted" });
  }
  const comments = review.comments.filter((c) => c.group === r.group && c.file === r.file.path).length;
  if (comments) marks.push({ text: `${comments}`, tone: "accent", hint: plural4(comments, "comment") });
  if (read) marks.push({ text: "read", tone: "faint" });
  return marks;
}
function checkoutOverview(review) {
  const { rows } = review;
  const files = rows.length ? [
    { type: "row", justify: "between", children: [{ type: "heading", text: "Files changed" }, { type: "text", text: readCount2(rows), tone: "muted", small: true }] },
    {
      type: "list",
      label: "Files changed",
      items: rows.map((r) => ({
        key: sectionKeyOf(r.group, r.file.path),
        label: labelOf(r.file),
        path: true,
        detail: countsOf2(r.file),
        badges: marksOf(r, review, !!r.file.viewed),
        action: { name: "stack-goto", value: sectionKeyOf(r.group, r.file.path) }
      }))
    },
    ...review.more ? [{ type: "text", text: `and ${plural4(review.more, "more file")}`, tone: "muted", small: true }] : []
  ] : [review.empty];
  return [
    ...review.summary ? [{ type: "text", text: review.summary }] : [],
    ...review.decide ? [{ type: "text", text: review.decide, tone: "muted", small: true }] : [],
    ...review.checks,
    ...files
  ];
}
var CHECKOUT_LINE_BUDGET = 6e3;
var DIFF_MAX_LINES = 800;
var isOpen2 = (r, folds) => folds.get(sectionKeyOf(r.group, r.file.path)) ?? (!r.file.viewed && !r.file.generated);
function fileDiff(review, r, key, text) {
  const comments = review.comments.filter((c) => c.group === r.group && c.file === r.file.path);
  const problems = review.stale ? [] : review.problems.get(r.file.path) ?? [];
  const annotations = problems.map(({ problem: p, index }) => ({
    line: p.line,
    ...p.column !== void 0 && { column: p.column },
    severity: p.severity,
    message: p.message,
    source: p.source,
    ...p.rule && { rule: p.rule },
    id: String(index)
  }));
  const line = review.line?.file === key ? review.line : void 0;
  return {
    type: "diff",
    key: `${review.path}
${r.group}
${r.file.path}`,
    text,
    comments: viewComments(diffRows(text), comments),
    comment: fileAction("comment", key),
    remove: "uncomment",
    maxLines: DIFF_MAX_LINES,
    ...review.onDisk(r.file.path) && { open: fileAction("edit", key) },
    ...annotations.length && {
      annotations,
      annotationButton: { label: "Comment", action: fileAction("problem-comment", key), hint: "Add to your review comments" },
      jump: "jump"
    },
    viewed: fileAction("viewed", key),
    ...line && { goTo: { key: line.key, line: line.line } }
  };
}
function checkoutFiles(review) {
  const { rows, diffs, folds, goTo } = review;
  if (!rows.length) return [review.empty];
  if (diffs && "error" in diffs) return [{ type: "text", text: `Couldn\u2019t read the changes: ${diffs.error}`, tone: "error", small: true }];
  const anyOpen = rows.some((r) => isOpen2(r, folds));
  let budget = CHECKOUT_LINE_BUDGET;
  const sections = rows.map((r) => {
    const key = sectionKeyOf(r.group, r.file.path);
    const open = isOpen2(r, folds);
    const text = diffs?.get(key);
    const lines = text ? text.split("\n").length : 0;
    const shown = text !== void 0 && (budget > 0 || folds.get(key) === true || goTo?.file === key);
    if (shown) budget -= lines;
    const children = diffs === void 0 ? [{ type: "text", text: "Reading\u2026", tone: "faint", small: true }] : text === void 0 ? [{ type: "empty", text: r.file.binary ? "A binary file: no lines to show." : r.file.whitespace ? "Only whitespace changed, and whitespace changes are hidden." : "No changes to show." }] : shown && text.includes("\n@@") ? [fileDiff(review, r, key, text), ...review.stale ? staleProblems(review, r) : []] : shown ? [{ type: "empty", text: r.file.binary ? "A binary file: no lines to show." : "Only its name or mode changed." }] : [{ type: "text", text: "Reading\u2026", tone: "faint", small: true }];
    const read = !!r.file.viewed;
    return {
      type: "section",
      title: labelOf(r.file),
      key,
      open: open && (shown || folds.get(key) === true || text === void 0),
      fold: "stack-fold",
      ...goTo?.file === key && { goTo: goTo.key },
      badges: [{ text: countsOf2(r.file), tone: "faint" }, ...marksOf(r, review)],
      buttons: [
        {
          type: "button",
          label: read ? "Mark as unread" : "Mark as read",
          icon: "check",
          pressed: read,
          action: { name: "viewed", value: { path: review.path, group: r.group, file: r.file.path } }
        }
      ],
      children
    };
  });
  return [
    {
      type: "row",
      justify: "between",
      children: [
        { type: "text", text: readCount2(rows), tone: "muted", small: true },
        {
          type: "button",
          label: anyOpen ? "Collapse all" : "Expand all",
          icon: anyOpen ? "collapse" : "expand",
          variant: "ghost",
          action: { name: "stack-fold-all", value: anyOpen }
        }
      ]
    },
    ...sections,
    ...review.more ? [{ type: "text", text: `and ${plural4(review.more, "more file")}`, tone: "muted", small: true }] : []
  ];
}
function staleProblems(review, r) {
  const problems = review.problems.get(r.file.path) ?? [];
  if (!problems.length) return [];
  return [
    { type: "text", text: "Problems in this file \xB7 from before the latest change", tone: "warning", small: true },
    {
      type: "list",
      label: "Problems in this file",
      items: problems.map(({ problem: p, index }) => ({
        key: `p${index}`,
        label: `Line ${p.line}`,
        description: p.message,
        detail: p.rule ? `${p.source} \xB7 ${p.rule}` : p.source,
        action: { name: "open-problem", value: { path: review.path, file: p.file, line: p.line } }
      }))
    }
  ];
}
function checkoutBody(review) {
  if (review.tab === "files") return checkoutFiles(review);
  if (review.tab === "commits" && review.commits.length) {
    return commitsView({ commits: review.commits, more: review.moreCommits, files: [] }, review.commit?.sha, review.commit?.diff);
  }
  return checkoutOverview(review);
}

// src/gh-extras.ts
var GH_TIMEOUT_MS2 = 15e3;
var LIMIT = 300;
function parsePrList(out, checksOf2) {
  let list;
  try {
    list = JSON.parse(out);
  } catch {
    return void 0;
  }
  if (!Array.isArray(list)) return void 0;
  const by = /* @__PURE__ */ new Map();
  for (const pr of list) {
    if (typeof pr?.number !== "number" || typeof pr?.headRefName !== "string") continue;
    const checks = checksOf2(pr.statusCheckRollup);
    by.set(pr.headRefName, { number: pr.number, title: String(pr.title ?? ""), url: String(pr.url ?? ""), ...checks && { checks } });
  }
  return by;
}
async function readPrList(run, repo, checksOf2) {
  try {
    const fields = "number,title,headRefName,url,statusCheckRollup";
    const result = await run("gh", ["pr", "list", "--state", "open", "--limit", String(LIMIT), "--json", fields], { cwd: repo, timeoutMs: GH_TIMEOUT_MS2 });
    return result.code === 0 ? parsePrList(result.stdout, checksOf2) : void 0;
  } catch {
    return void 0;
  }
}
function createPrLists(checksOf2, now, ttl) {
  const kept = /* @__PURE__ */ new Map();
  const sameAs = (a, b) => JSON.stringify(a ? [...a] : null) === JSON.stringify(b ? [...b] : null);
  const prsOf = (run, repo, changed) => {
    const entry = kept.get(repo);
    if (entry && (entry.reading || now() - entry.at < ttl)) return entry.prs;
    const next = { at: now(), reading: true, ...entry?.prs && { prs: entry.prs } };
    kept.set(repo, next);
    void readPrList(run, repo, checksOf2).then((prs) => {
      next.reading = false;
      const before = next.prs;
      if (prs) next.prs = prs;
      else delete next.prs;
      if (!sameAs(before, next.prs)) changed();
    });
    return entry?.prs;
  };
  return { prsOf, forget: (repo) => kept.delete(repo) };
}
var CHECKS_TONE = { passing: "success", failing: "error", running: "muted" };
var prBadge = (pr) => ({
  text: `#${pr.number}`,
  tone: pr.checks ? CHECKS_TONE[pr.checks] : "faint",
  hint: [`Pull request #${pr.number}`, ...pr.checks ? [`checks ${pr.checks}`] : []].join(" \xB7 ")
});
function needALook(group, prs) {
  if (!prs) return [];
  const failing = group.branches.filter((b) => prs.get(b.name)?.checks === "failing").length;
  return failing ? [{ text: `${failing} need${failing === 1 ? "s" : ""} a look`, tone: "error", hint: "Pull requests whose checks are failing" }] : [];
}
function prLine(b, prs) {
  const pr = prs?.get(b.name);
  if (!pr) return [];
  const words = [`Pull request #${pr.number}`, ...pr.checks ? [`checks ${pr.checks}`] : []].join(" \xB7 ");
  return [pr.url ? { type: "link", text: words, url: pr.url } : { type: "text", text: words, tone: "muted", small: true }];
}

// src/stacks.ts
import { readdirSync, statSync as statSync4 } from "node:fs";
import { join as join4 } from "node:path";
var GIT_TIMEOUT_MS4 = 3e4;
var REF_FORMAT = ["%(refname)", "%(objectname)", "%(committerdate:unix)", "%(upstream:short)", "%(upstream:track)", "%(symref)", "%(subject)"].join("%00");
function parseRefs(out) {
  return out.split("\n").filter(Boolean).map((line) => {
    const [ref = "", sha = "", date = "0", upstream = "", track = "", symref = "", ...subject] = line.split("\0");
    return { ref, sha, date: Number(date) || 0, upstream, track, symref, subject: subject.join("\0") };
  });
}
function parseWorktrees(out) {
  const by = /* @__PURE__ */ new Map();
  for (const entry of out.split("\n\n")) {
    const path = entry.match(/^worktree (.+)$/m)?.[1];
    const branch = entry.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    if (path && branch) by.set(branch, path);
  }
  return by;
}
var trackOf = (track) => ({
  ahead: Number(track.match(/ahead (\d+)/)?.[1] ?? 0),
  behind: Number(track.match(/behind (\d+)/)?.[1] ?? 0),
  gone: track === "[gone]"
});
function parseFirstParents(out) {
  const parents = /* @__PURE__ */ new Map();
  for (const line of out.split("\n")) {
    const [sha, first] = line.trim().split(" ");
    if (sha) parents.set(sha, first);
  }
  return parents;
}
function tipsOf(branches) {
  const at = /* @__PURE__ */ new Map();
  for (const b of branches) at.set(b.tip, [...at.get(b.tip) ?? [], b]);
  for (const list of at.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return at;
}
function buildStacks(reads) {
  const { refs, worktrees, firstParents } = reads;
  const originHead = refs.find((r) => r.ref === "refs/remotes/origin/HEAD")?.symref.replace(/^refs\/remotes\//, "");
  const has = (ref) => refs.some((r) => r.ref === ref);
  const baseName2 = originHead?.replace(/^origin\//, "") ?? ["main", "master"].find((n) => has(`refs/heads/${n}`) || has(`refs/remotes/origin/${n}`));
  const base = baseName2 && has(`refs/remotes/origin/${baseName2}`) ? `origin/${baseName2}` : baseName2;
  const byName = /* @__PURE__ */ new Map();
  const origin = /* @__PURE__ */ new Map();
  for (const r of refs) {
    const name = r.ref.match(/^refs\/remotes\/origin\/(.+)$/)?.[1];
    if (name && name !== "HEAD" && !r.symref) origin.set(name, r);
  }
  for (const r of refs) {
    const name = r.ref.match(/^refs\/heads\/(.+)$/)?.[1];
    if (!name || name === baseName2) continue;
    const remote = origin.get(name);
    const { ahead, behind, gone } = trackOf(r.track);
    byName.set(name, {
      name,
      tip: r.sha,
      date: r.date,
      subject: r.subject,
      local: true,
      pushed: !!remote,
      ...r.upstream && { ahead, behind },
      // Without an upstream set, a branch whose origin copy differs is still ahead or behind; say so plainly.
      ...!r.upstream && remote && remote.sha !== r.sha && { ahead: 1 },
      ...gone && { gone },
      adds: 0,
      merged: false
    });
  }
  for (const [name, r] of origin) {
    if (name === baseName2 || byName.has(name)) continue;
    byName.set(name, { name, tip: r.sha, date: r.date, subject: r.subject, local: false, pushed: true, adds: 0, merged: false });
  }
  for (const b of byName.values()) {
    const where = worktrees.get(b.name);
    if (where) b.worktree = where;
    if (reads.here && b.name === reads.here) b.here = true;
  }
  const branches = [...byName.values()];
  const tips = tipsOf(branches);
  for (const b of branches) {
    if (!firstParents.has(b.tip)) {
      b.merged = true;
      continue;
    }
    const same = tips.get(b.tip);
    const index = same.indexOf(b);
    if (index > 0) {
      b.parent = same[index - 1].name;
      continue;
    }
    let at = firstParents.get(b.tip);
    let adds = 1;
    while (at && firstParents.has(at)) {
      const below = tips.get(at);
      if (below) {
        b.parent = below[below.length - 1].name;
        break;
      }
      at = firstParents.get(at);
      adds++;
    }
    b.adds = adds;
  }
  const live = branches.filter((b) => !b.merged);
  const children = /* @__PURE__ */ new Map();
  for (const b of live) if (b.parent) children.set(b.parent, [...children.get(b.parent) ?? [], b]);
  const roots = live.filter((b) => !b.parent || !byName.get(b.parent) || byName.get(b.parent).merged);
  const stacks = [];
  const singles = [];
  const localOnly = [];
  for (const root of roots) {
    const order = [];
    const visit = (b) => {
      order.push(b);
      const kids = [...children.get(b.name) ?? []].sort((x, y) => newestIn(x) - newestIn(y) || x.name.localeCompare(y.name));
      kids.forEach(visit);
    };
    const newestIn = (b) => Math.max(b.date, ...(children.get(b.name) ?? []).map(newestIn));
    visit(root);
    order.reverse();
    if (order.length > 1) stacks.push({ key: root.name, branches: order, newest: newestIn(root) });
    else if (!root.pushed && !root.here && !root.worktree) localOnly.push(root);
    else singles.push(root);
  }
  const newestFirst = (a, b) => b.date - a.date || a.name.localeCompare(b.name);
  stacks.sort((a, b) => b.newest - a.newest || a.key.localeCompare(b.key));
  return {
    ...base && { base, baseName: baseName2 },
    stacks,
    singles: singles.sort(newestFirst),
    localOnly: localOnly.sort(newestFirst),
    merged: branches.filter((b) => b.merged).sort(newestFirst),
    byName
  };
}
async function git4(run, cwd, args) {
  const result = await run("git", ["-C", cwd, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS4 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  return result.stdout;
}
async function readStacks(run, path) {
  const [refsOut, worktreesOut] = await Promise.all([
    git4(run, path, ["for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes/origin"]),
    git4(run, path, ["worktree", "list", "--porcelain"]).catch(() => "")
  ]);
  const refs = parseRefs(refsOut);
  const worktrees = parseWorktrees(worktreesOut);
  const here = [...worktrees].find(([, p]) => samePath(p, path))?.[0];
  const first = buildStacks({ refs, worktrees, firstParents: /* @__PURE__ */ new Map(), ...here && { here } });
  const tips = [...new Set([...first.byName.values()].map((b) => b.tip))];
  if (!tips.length) return first;
  const known = new Set(refs.map((r) => r.ref));
  const name = first.baseName;
  const excluded = name ? [`refs/remotes/origin/${name}`, `refs/heads/${name}`].filter((r) => known.has(r)).map((r) => `^${r}`) : [];
  const log = await git4(run, path, ["log", "--first-parent", "--format=%H %P", ...tips, ...excluded, "--"]).catch(() => "");
  return buildStacks({ refs, worktrees, firstParents: parseFirstParents(log), ...here && { here } });
}
var samePath = (a, b) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
var statOf2 = (file) => {
  try {
    const s = statSync4(file);
    return `${s.mtimeMs}:${s.size}:${s.ino}`;
  } catch {
    return "-";
  }
};
function dirStats(dir, out) {
  out.push(statOf2(dir));
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) if (e.isDirectory()) dirStats(join4(dir, e.name), out);
}
function allRefsSignature(path) {
  const dirs = gitDirsOf(path);
  if (!dirs) return void 0;
  const { own, common } = dirs;
  const out = [statOf2(join4(own, "HEAD")), statOf2(join4(common, "HEAD")), statOf2(join4(common, "packed-refs")), statOf2(join4(common, "config"))];
  dirStats(join4(common, "refs/heads"), out);
  dirStats(join4(common, "refs/remotes/origin"), out);
  const worktrees = join4(common, "worktrees");
  out.push(statOf2(worktrees));
  try {
    for (const name of readdirSync(worktrees)) out.push(statOf2(join4(worktrees, name, "HEAD")));
  } catch {
  }
  return out.join("|");
}
function cachedStacks(run, path, cache) {
  const signature = allRefsSignature(path);
  const kept = cache.get(path);
  if (kept && signature && kept.signature === signature) return kept.stacks;
  const stacks = readStacks(run, path);
  if (signature) {
    cache.set(path, { signature, stacks });
    stacks.catch(() => cache.get(path)?.stacks === stacks && cache.delete(path));
  }
  return stacks;
}

// src/index.ts
var PANEL = "changes";
var REVIEW = "changes-review";
var GIT_TIMEOUT_MS5 = 3e4;
var GH_TIMEOUT_MS3 = 15e3;
var PR_TTL_MS = 6e4;
var FILES_MAX = 200;
var LIVE_REFRESH_MS = 3e3;
async function git5(run, cwd, args, ok = [0]) {
  const result = await run("git", ["-C", cwd, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS5 });
  if (!ok.includes(result.code ?? -1)) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  return result.stdout;
}
var tryGit2 = (run, cwd, args) => git5(run, cwd, args).then((out) => out.trim(), () => void 0);
var namesOf = (out) => new Set(out.split("\0").filter(Boolean));
var NUMSTAT = ["diff", "--numstat", "-z", "--find-renames"];
function checksOf(rollup) {
  if (!Array.isArray(rollup) || !rollup.length) return void 0;
  const states = rollup.map((c) => String(c?.conclusion || c?.state || c?.status || "").toUpperCase());
  if (states.some((s) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(s))) {
    return "failing";
  }
  if (states.some((s) => !["SUCCESS", "NEUTRAL", "SKIPPED", "COMPLETED"].includes(s))) return "running";
  return "passing";
}
function isRepo(path) {
  const dotGit = join5(path, ".git");
  try {
    if (statSync5(dotGit).isDirectory()) return true;
    const gitdir = readFileSync4(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
    return !!gitdir && existsSync4(resolve2(path, gitdir));
  } catch {
    return false;
  }
}
function targetsOf(host, chatId) {
  const space = host.space(chatId);
  if (!space) return [];
  const checkouts = space.checkouts.filter((c) => isRepo(c.path)).map((checkout) => ({ folder: checkout.folder, path: checkout.path, checkout }));
  const all = space.workerCheckouts ?? [];
  const workers = all.filter((c) => isRepo(c.path)).map(({ worker, name, about, state, ...checkout }) => {
    const where = all.filter((c) => c.worker === worker).length > 1 ? ` in ${basename5(checkout.folder)}` : "";
    return {
      folder: checkout.folder,
      path: checkout.path,
      checkout,
      label: `${name}${where}`,
      ...about && { about },
      stands: state,
      worker
    };
  });
  const own = workers.filter((w) => w.worker === chatId);
  if (own.length) return own.map(({ worker: _, ...target }) => target);
  const waiting = space.folders.filter((f) => f.git && (!existsSync4(f.path) || isRepo(f.path)) && !checkouts.some((c) => c.folder === f.path)).map((f) => ({ folder: f.path, path: f.path }));
  return [...checkouts, ...waiting, ...workers.map(({ worker: _, ...target }) => target)];
}
async function defaultBranch(run, cwd) {
  const head = await tryGit2(run, cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head;
  for (const name of ["main", "master"]) {
    if (await tryGit2(run, cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) return name;
  }
  return void 0;
}
async function prOf(run, cwd, branch) {
  try {
    const fields = "number,title,state,url,statusCheckRollup";
    const result = await run("gh", ["pr", "view", branch, "--json", fields], { cwd, timeoutMs: GH_TIMEOUT_MS3 });
    if (result.code !== 0) return void 0;
    const pr = JSON.parse(result.stdout);
    if (typeof pr?.number !== "number") return void 0;
    const checks = checksOf(pr.statusCheckRollup);
    const { number, title = "", state = "", url = "" } = pr;
    return { number, title: String(title), state: String(state), url: String(url), ...checks && { checks } };
  } catch {
    return void 0;
  }
}
function errorText(message, path) {
  if (/not a git repository/i.test(message)) return `Not a git repository: ${path}`;
  return message.replace(/^fatal: /, "");
}
async function branchOf(run, path) {
  const named = await tryGit2(run, path, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (named) return named;
  const unborn = await tryGit2(run, path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (unborn) return unborn;
  return (await git5(run, path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
}
function withoutWhitespace(files, counted2) {
  const by = new Map(counted2.map((f) => [f.path, f]));
  return files.map((f) => {
    if (f.binary || f.untracked) return f;
    const w = by.get(f.path);
    return w ? { ...f, added: w.added, removed: w.removed } : { ...f, added: 0, removed: 0, whitespace: true };
  });
}
async function rareReads(run, path, branch, cache) {
  const signature = cache && refsSignature(path, branch);
  const key = rareKeyOf(path, branch);
  const kept = signature ? cache.get(key) : void 0;
  if (kept && kept.signature === signature) return kept.reads;
  const [upstream, hasHead, defaultBase, remotes] = await Promise.all([
    tryGit2(run, path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
    tryGit2(run, path, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    defaultBranch(run, path),
    tryGit2(run, path, ["remote"])
  ]);
  const reads = { upstream, hasHead, defaultBase, remotes };
  if (cache && signature) cache.set(key, { signature, reads });
  return reads;
}
async function forkPointOf(run, path, base, countFrom) {
  if (countFrom) {
    const own = await tryGit2(run, path, ["merge-base", `${countFrom}^{commit}`, "HEAD"]);
    if (own) return own;
  }
  return tryGit2(run, path, ["merge-base", base, "HEAD"]);
}
async function repoState(run, target, pr, options = {}) {
  const state = { target, committed: [], uncommitted: [] };
  const { path } = target;
  if (!existsSync4(path)) return { ...state, error: `Folder not found: ${path}` };
  try {
    state.branch = await branchOf(run, path);
    const { upstream, hasHead, defaultBase, remotes } = await rareReads(run, path, state.branch, options.rare);
    if (remotes) state.remote = true;
    if (hasHead) state.head = hasHead;
    if (state.branch === "HEAD" && hasHead) state.detached = hasHead.slice(0, 7);
    state.upstream = upstream;
    if (state.upstream) {
      const counts = await tryGit2(run, path, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]);
      const [behind, ahead] = (counts ?? "").split(/\s+/).map(Number);
      if (Number.isFinite(ahead) && Number.isFinite(behind)) Object.assign(state, { ahead, behind });
    }
    const from = target.checkout?.from;
    const base = from && from !== state.branch ? from : defaultBase;
    const forkPoint = hasHead && base && base !== state.branch ? await forkPointOf(run, path, base, target.checkout?.countFrom) : void 0;
    const hide = options.whitespace === true;
    const [committed, tracked, staged, unstaged, untracked, prStatus, committedW, trackedW, aheadOfBase] = await Promise.all([
      base && forkPoint ? git5(run, path, [...NUMSTAT, forkPoint, "HEAD"]) : void 0,
      hasHead ? git5(run, path, [...NUMSTAT, "HEAD"]) : "",
      hasHead ? git5(run, path, ["diff", "--cached", "--name-only", "-z", "--find-renames", "HEAD"]) : "",
      hasHead ? git5(run, path, ["diff", "--name-only", "-z"]) : "",
      git5(run, path, ["ls-files", "--others", "--exclude-standard"]),
      pr && state.branch && state.branch !== "HEAD" ? pr(state.branch) : void 0,
      hide && base && forkPoint ? git5(run, path, [...NUMSTAT, "-w", forkPoint, "HEAD"]) : void 0,
      hide && hasHead ? git5(run, path, [...NUMSTAT, "-w", "HEAD"]) : void 0,
      base && forkPoint ? tryGit2(run, path, ["rev-list", "--count", `${base}..HEAD`]) : void 0
    ]);
    if (base && committed !== void 0) {
      state.base = base;
      state.forkPoint = forkPoint;
      const ahead = Number(aheadOfBase);
      if (aheadOfBase && Number.isFinite(ahead) && ahead > 0) state.aheadOfBase = ahead;
      state.committed = parseNumstat(committed);
      if (committedW !== void 0) state.committed = withoutWhitespace(state.committed, parseNumstat(committedW));
    }
    const added = untracked.split("\n").filter(Boolean).map((file) => ({ path: file, untracked: true }));
    const inIndex = namesOf(staged);
    const changedSince2 = namesOf(unstaged);
    const stagedOf = (f) => {
      if (!inIndex.has(f.path)) return f;
      return { ...f, staged: changedSince2.has(f.path) ? "part" : "all" };
    };
    const trackedFiles = parseNumstat(tracked).map(stagedOf);
    state.uncommitted = [...trackedW === void 0 ? trackedFiles : withoutWhitespace(trackedFiles, parseNumstat(trackedW)), ...added];
    const listed = [...new Set([...state.committed, ...state.uncommitted].map((f) => f.path))];
    const marked = await attributeKinds(run, path, listed).catch(() => /* @__PURE__ */ new Set());
    for (const files of [state.committed, state.uncommitted]) {
      for (const f of files) {
        const kind = generatedKind(f.path) ?? (marked.has(f.path) ? "generated" : void 0);
        if (kind) f.generated = kind;
      }
    }
    if (prStatus) state.pr = prStatus;
  } catch (error) {
    state.error = errorText(error instanceof Error ? error.message : String(error), path);
  }
  return state;
}
async function diffOf(run, state, group, file, whitespace = false) {
  const { path } = state.target;
  const change = state[group].find((f) => f.path === file);
  if (!change) return "";
  const flags = [`-U${DIFF_CONTEXT}`, ...whitespace ? ["-w"] : []];
  if (change.untracked) return git5(run, path, ["diff", ...flags, "--no-index", "--", "/dev/null", file], [0, 1]);
  const paths = change.from ? [change.from, file] : [file];
  if (group === "uncommitted") return git5(run, path, ["diff", ...flags, "--find-renames", "HEAD", "--", ...paths]);
  const forkPoint = state.forkPoint ?? (await git5(run, path, ["merge-base", state.base, "HEAD"])).trim();
  return git5(run, path, ["diff", ...flags, "--find-renames", forkPoint, "HEAD", "--", ...paths]);
}
var plural5 = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
function filesOf(state) {
  const committed = new Set(state.committed.map((f) => f.path));
  const uncommitted = new Set(state.uncommitted.map((f) => f.path));
  const rows = [
    ...state.uncommitted.slice(0, FILES_MAX).map((file) => ({ group: "uncommitted", file, twice: committed.has(file.path) })),
    ...state.committed.slice(0, FILES_MAX).map((file) => ({ group: "committed", file, twice: uncommitted.has(file.path) }))
  ];
  return rows.sort((a, b) => a.file.path.localeCompare(b.file.path) || (a.group === "uncommitted" ? -1 : 1));
}
function noChanges(state) {
  const since = state.base ? `since ${state.base}, committed or not` : "since the last commit";
  return {
    type: "empty",
    title: "No changes yet",
    text: `Nothing has changed ${since}. When an agent edits files here, they show up to read, tick off and comment on.`
  };
}
function totalsOf(state) {
  const all = [...state.uncommitted, ...state.committed];
  return {
    files: new Set(all.map((f) => f.path)).size,
    added: all.reduce((n, f) => n + (f.added ?? 0), 0),
    removed: all.reduce((n, f) => n + (f.removed ?? 0), 0)
  };
}
function standingOf(state) {
  const words = [];
  if (state.detached) words.push("no branch");
  const { upstream, ahead, behind } = state;
  if (upstream) {
    if (ahead) words.push("not pushed");
    if (behind) words.push(`behind by ${plural5(behind, "commit")}`);
  } else if (state.remote && state.branch && state.branch !== "HEAD" && state.committed.length) {
    words.push("not pushed");
  }
  return words;
}
function whereText(state) {
  const words = [];
  if (state.detached) words.push(`No branch, at ${state.detached}`);
  else if (state.branch) words.push(`On ${state.branch}${state.target.checkout ? "" : " in the folder itself"}`);
  if (state.base) words.push(`from ${state.base}`);
  const { upstream, ahead, behind } = state;
  if (upstream && !ahead && !behind) words.push(`up to date with ${upstream}`);
  return words.join(" \xB7 ");
}
var readOf = (state) => {
  const files = [...state.uncommitted.slice(0, FILES_MAX), ...state.committed.slice(0, FILES_MAX)];
  return { read: files.filter((f) => f.viewed).length, of: files.length };
};
var baseName = (base) => base.replace(/^(refs\/)?(remotes\/)?origin\//, "");
function nothingChangedWords(state) {
  if (state.aheadOfBase && state.base) return [`${plural5(state.aheadOfBase, "commit")} ahead of ${baseName(state.base)}`];
  if (shownPr(state.pr)) return [];
  return ["No changes"];
}
function statusLine(state) {
  const { files, added, removed } = totalsOf(state);
  if (!files) return [...nothingChangedWords(state), ...standingOf(state)].join(" \xB7 ");
  const { read, of } = readOf(state);
  return [`${plural5(files, "file")} changed`, `+${added} \u2212${removed}`, ...standingOf(state), ...read ? [`${read} of ${of} read`] : []].join(" \xB7 ");
}
var PR_WORDS = { OPEN: "open", MERGED: "merged", CLOSED: "closed", DRAFT: "draft" };
var shownPr = (pr) => pr && pr.state !== "CLOSED" ? pr : void 0;
function prText(pr) {
  const state = PR_WORDS[pr.state] ?? pr.state.toLowerCase();
  const checks = pr.checks ? [`checks ${pr.checks}`] : [];
  return [`Pull request #${pr.number}`, ...state ? [state] : [], ...checks].join(" \xB7 ");
}
var STANDS = {
  review: { text: "waiting for your review", tone: "accent" },
  working: { text: "still working", tone: "muted" },
  kept: { text: "kept for later", tone: "faint" }
};
var DECIDE = {
  review: "Merge, Squash, Keep or Discard it under its report in the chat.",
  kept: "Merge, Squash or Discard it under its report in the chat."
};
function marksOf2(comments, problems = [], checking = false, stands) {
  const badges = stands ? [STANDS[stands]] : [];
  if (comments) badges.push({ text: plural5(comments, "comment"), tone: "accent", hint: "Not sent yet" });
  if (problems.length) badges.push({ text: countText(problems), tone: toneOf(problems), hint: "Found by the checks" });
  if (checking) badges.push({ text: "checking", tone: "muted" });
  return badges;
}
var titleOf = (target) => ({ title: target.label ?? basename5(target.folder), ...target.about && { hint: target.about } });
function checkoutHead(state, options = {}) {
  const { title } = titleOf(state.target);
  const marks = marksOf2(options.comments ?? 0, options.problems, options.checking, state.target.stands);
  const { files, added, removed } = totalsOf(state);
  const size = files ? [`${plural5(files, "file")} changed`, `+${added} \u2212${removed}`] : nothingChangedWords(state);
  const line = [...size, ...options.commits ? [plural5(options.commits, "commit")] : [], ...standingOf(state)].join(" \xB7 ");
  const where = whereText(state);
  const pr = shownPr(state.pr);
  return [
    { type: "heading", text: title },
    { type: "row", children: [...marks.map((m) => ({ type: "badge", text: m.text, tone: m.tone ?? "muted" })), ...line ? [{ type: "text", text: line, tone: "muted", small: true }] : []] },
    ...where ? [{ type: "text", text: where, tone: "faint", small: true }] : [],
    ...pr ? [{ type: "link", text: prText(pr), url: pr.url }] : []
  ];
}
var decideOf = (target) => target.stands && target.stands !== "working" ? DECIDE[target.stands] : void 0;
function checkoutSection(state, options = {}) {
  const { target } = state;
  const { title, hint } = titleOf(target);
  if (state.error) return { type: "section", title, ...hint && { hint }, children: [{ type: "text", text: state.error, tone: "error", small: true }] };
  const comments = (options.comments ?? []).filter((c) => c.path === target.path);
  const checks = options.checks ?? {};
  const problems = checks.progress ? [] : checks.results?.problems ?? [];
  const badges = marksOf2(comments.length, problems, !!checks.progress, target.stands);
  const pr = shownPr(state.pr);
  const status = statusLine(state);
  return {
    type: "section",
    title,
    ...hint && { hint },
    ...badges.length && { badges },
    action: { name: "popout", value: { path: target.path } },
    popup: REVIEW,
    children: [
      ...status ? [{ type: "text", text: status, tone: "muted", small: true }] : [],
      ...pr ? [{ type: "text", text: prText(pr), tone: "muted", small: true }] : []
    ]
  };
}
async function snapshot(run, path) {
  const head = await tryGit2(run, path, ["rev-parse", "HEAD"]);
  const files = /* @__PURE__ */ new Map();
  const tracked = head ? await git5(run, path, ["diff", "--numstat", "--no-renames", "HEAD"]).catch(() => "") : "";
  for (const f of parseNumstat(tracked)) files.set(f.path, `${f.added}/${f.removed}/${f.binary ?? ""}`);
  const untracked = await git5(run, path, ["ls-files", "--others", "--exclude-standard"]).catch(() => "");
  for (const file of untracked.split("\n").filter(Boolean)) files.set(file, "new");
  return { ...head && { head }, files };
}
async function changedSince(run, path, before, after) {
  const changed = /* @__PURE__ */ new Set();
  if (before.head && after.head && before.head !== after.head) {
    const range = [before.head, after.head];
    const committed = await git5(run, path, ["diff", "--name-only", "--no-renames", ...range]).catch(() => "");
    committed.split("\n").filter(Boolean).forEach((file) => changed.add(file));
  }
  for (const [file, line] of after.files) if (before.files.get(file) !== line) changed.add(file);
  for (const file of before.files.keys()) if (!after.files.has(file)) changed.add(file);
  return changed.size;
}
function noteText(counts) {
  const changed = counts.filter((c) => c.files > 0);
  if (!changed.length) return void 0;
  const [first, ...rest] = changed;
  const others = rest.map((c) => `${c.files} on ${c.branch}`);
  return [`${plural5(first.files, "file")} changed on ${first.branch}`, ...others].join(", ");
}
function createGitExtension(options = {}) {
  const now = options.now ?? Date.now;
  const checkoutOpen = /* @__PURE__ */ new Map();
  const shownDiffs = /* @__PURE__ */ new Map();
  const committedDiffs = /* @__PURE__ */ new Map();
  const prs = /* @__PURE__ */ new Map();
  const before = /* @__PURE__ */ new Map();
  const shownStates = /* @__PURE__ */ new Map();
  const reuse = /* @__PURE__ */ new Set();
  const writing = /* @__PURE__ */ new Map();
  const live = /* @__PURE__ */ new Map();
  const reads = /* @__PURE__ */ new Map();
  const rare = /* @__PURE__ */ new Map();
  const gitting = /* @__PURE__ */ new Map();
  const checkRuns = /* @__PURE__ */ new Map();
  const removed = /* @__PURE__ */ new Map();
  const linked = /* @__PURE__ */ new Map();
  let links = 0;
  const stackCache = /* @__PURE__ */ new Map();
  const prLists = createPrLists(checksOf, now, PR_TTL_MS);
  const prsFor = (host, chatId, repo) => prLists.prsOf(host.run, repo, () => {
    if (!host.chat(chatId)) return;
    reuse.add(keyOf(chatId, PANEL));
    host.refresh(chatId);
  });
  const titleWith = (prs2) => (b) => prs2?.get(b.name)?.title || b.subject || b.name;
  const branchesFor = async (host, chatId, states) => {
    const own = /* @__PURE__ */ new Map();
    for (const s of states) if (!s.target.stands && !s.error && !own.has(s.target.folder)) own.set(s.target.folder, s);
    const hidden = new Set(states.map((s) => s.target.path));
    const several = own.size > 1;
    const parts = await Promise.all(
      [...own.values()].map(
        (s) => cachedStacks(host.run, s.target.path, stackCache).then(
          (stacks) => {
            const prs2 = groupsOf(stacks, hidden).length ? prsFor(host, chatId, s.target.path) : void 0;
            return branchesView(stacks, {
              hidden,
              title: titleWith(prs2),
              badges: (group) => needALook(group, prs2),
              ...several && { repo: basename5(s.target.folder) },
              open: (group) => ({ action: { name: "stack", value: { repo: s.target.path, group: group.key } }, popup: STACKS })
            });
          },
          () => []
        )
      )
    );
    return parts.flat();
  };
  const stackOpen = /* @__PURE__ */ new Map();
  const branchReads = createBranchReads();
  let goTos = 0;
  const groupFor = (host, chatId, open, stacks) => {
    const groups = groupsOf(stacks, new Set(targetsOf(host, chatId).map((t) => t.path)));
    return groups.find((g) => g.key === open.group) ?? (open.branch ? groups.find((g) => g.branches.some((b) => b.name === open.branch)) : void 0);
  };
  const spaceBusy = (host, chatId) => {
    const space = host.space(chatId);
    if (!space) return false;
    return host.chats().some((c) => (c.id === space.id || c.parentId === space.id) && c.status !== "idle");
  };
  const messageOf = (error, repo) => ({ error: errorText(error instanceof Error ? error.message : String(error), repo) });
  const readsOf = (repo, stacks, branch, run) => {
    const below = belowOf(stacks, branch);
    return (below || branch.merged ? branchReads.reads(run, repo, below, branch.tip) : Promise.reject(new Error("no main branch to count from"))).catch(
      (error) => messageOf(error, repo)
    );
  };
  const statusOf = async (run, repo, stacks, branch, prs2) => {
    const below = belowOf(stacks, branch);
    const clash = below && !branch.merged ? await branchReads.clash(run, repo, below, branch.tip) : void 0;
    const pr = prs2?.get(branch.name);
    return branchStatus(branch, { ...clash !== void 0 && { clash }, ...pr && { pr }, below: branch.parent ?? stacks.baseName, ...stacks.baseName && { baseName: stacks.baseName } });
  };
  const stackRows = async (host, repo, stacks, group, prs2) => {
    const rows = group.branches.map((branch) => ({ branch }));
    const todo = rows.slice(0, STACK_READ_MAX);
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const row = todo[next++];
        const reads2 = await readsOf(repo, stacks, row.branch, host.run);
        if (!("error" in reads2)) row.reads = reads2;
        row.status = await statusOf(host.run, repo, stacks, row.branch, prs2);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return rows;
  };
  const stackPanel = async (host, chat) => {
    const open = stackOpen.get(chat.id);
    const gone = { type: "empty", title: "Nothing to show", text: "Open a stack from the Git tab to see its branches here." };
    if (!open) return gone;
    let stacks;
    try {
      stacks = await cachedStacks(host.run, open.repo, stackCache);
    } catch (error) {
      return { type: "empty", title: "Couldn\u2019t read the branches", text: errorText(error instanceof Error ? error.message : String(error), open.repo) };
    }
    const group = groupFor(host, chat.id, open, stacks);
    if (!group) return { type: "empty", title: "These branches are gone", text: "They were merged or deleted since. The Git tab shows what\u2019s left." };
    open.group = group.key;
    const prs2 = prsFor(host, chat.id, open.repo);
    const title = titleWith(prs2);
    const chosen = group.branches.find((b) => b.name === open.branch);
    const whole = group.kind === "stack" && !chosen;
    const branch = chosen ?? group.branches.find((b) => b.here) ?? group.branches[0];
    const side = branchSide(group, whole ? void 0 : branch.name, !!open.opened, {
      title,
      badges: (b) => {
        const pr = prs2?.get(b.name);
        return pr ? [prBadge(pr)] : [];
      },
      ...group.kind === "stack" && { lead: wholeStackRow(group, whole) }
    });
    if (whole) {
      const rows = await stackRows(host, open.repo, stacks, group, prs2);
      const main2 = stackOverview(group, rows, { title, pr: (b) => prs2?.get(b.name), ...stacks.baseName && { baseName: stacks.baseName } });
      return { type: "split", open: !!open.whole, side, main: main2 };
    }
    const picked = !!chosen;
    const below = belowOf(stacks, branch);
    const tab = open.tab ?? "overview";
    const reads2 = await readsOf(open.repo, stacks, branch, host.run);
    const status = await statusOf(host.run, open.repo, stacks, branch, prs2);
    const ok = "error" in reads2 ? void 0 : reads2;
    const diffs = ok && below && tab !== "commits" ? await branchReads.diffs(host.run, open.repo, below, branch.tip).catch((error) => messageOf(error, open.repo)) : void 0;
    const storage = storageOf(host, chat.id);
    const diffMap = diffs && !("error" in diffs) ? diffs : void 0;
    const read = viewedFiles(storage ? loadBranchViewed(storage) : {}, open.repo, branch.name, diffMap);
    let body;
    if (!ok) body = [{ type: "text", text: `Couldn\u2019t read the branch: ${reads2.error}`, tone: "error", small: true }];
    else if (!ok.commits.length && !ok.files.length) body = [{ type: "empty", text: branch.merged ? "Its work is already in the main branch." : "It adds nothing yet." }];
    else if (tab === "files") body = filesView(ok, { repo: open.repo, branch, diffs, read, folds: open.folds ?? /* @__PURE__ */ new Map(), ...open.goTo && { goTo: open.goTo } });
    else if (tab === "commits") {
      const sha = ok.commits.find((c) => c.sha === open.commit)?.sha ?? ok.commits[0]?.sha;
      const diff = sha ? await branchReads.commit(host.run, open.repo, sha).catch((error) => messageOf(error, open.repo)) : void 0;
      body = commitsView(ok, sha, diff);
    } else body = overviewView(ok, { status, summary: summaryOf(ok.commits), stands: standsText(branch, stacks), read });
    const main = {
      type: "stack",
      gap: "normal",
      children: [
        { type: "heading", text: title(branch) },
        statusRow(status, ok),
        { type: "text", text: branch.name, mono: true, small: true, copy: true },
        ...prLine(branch, prs2),
        { type: "row", justify: "between", children: [tabsView(tab, ok), { type: "row", children: branchActions(branch, stacks, open.repo, spaceBusy(host, chat.id)) }] },
        ...body
      ]
    };
    return { type: "split", open: picked, side, main };
  };
  const stackAction = async (action, chat, host) => {
    const redraw = () => {
      reuse.add(keyOf(chat.id, PANEL));
      host.refresh(chat.id);
    };
    const value = action.value;
    if (action.name === "stack") {
      const { repo, group } = value ?? {};
      if (typeof repo !== "string" || typeof group !== "string") return;
      stackOpen.set(chat.id, { repo, group });
      return;
    }
    const open = stackOpen.get(chat.id);
    if (!open) return;
    const shown = async () => {
      const stacks = await cachedStacks(host.run, open.repo, stackCache);
      const group = groupFor(host, chat.id, open, stacks);
      const branch = group?.branches.find((b) => b.name === open.branch) ?? group?.branches.find((b) => b.here) ?? group?.branches[0];
      const below = branch && belowOf(stacks, branch);
      const reads2 = branch ? await readsOf(open.repo, stacks, branch, host.run) : void 0;
      return { branch, below, reads: reads2 && !("error" in reads2) ? reads2 : void 0 };
    };
    if (action.name === "stack-branch" && typeof value === "string") {
      stackOpen.set(chat.id, { repo: open.repo, group: open.group, branch: value, ...open.opened && { opened: true }, ...open.tab && { tab: open.tab } });
      redraw();
    } else if (action.name === WHOLE_STACK) {
      stackOpen.set(chat.id, { repo: open.repo, group: open.group, whole: true, ...open.opened && { opened: true }, ...open.tab && { tab: open.tab } });
      redraw();
    } else if (action.name === "stack-more") {
      open.opened = true;
      redraw();
    } else if (action.name === "stack-tab" && REVIEW_TABS.includes(value)) {
      open.tab = value;
      open.goTo = void 0;
      redraw();
    } else if ((action.name === "stack-goto" || action.name === "stack-file") && typeof value === "string") {
      open.tab = "files";
      open.goTo = { file: value, key: `${value}
${++goTos}` };
      (open.folds ??= /* @__PURE__ */ new Map()).set(value, true);
      redraw();
    } else if (action.name === "stack-fold") {
      const { key, open: unfolded } = value ?? {};
      if (typeof key !== "string" || typeof unfolded !== "boolean") return;
      (open.folds ??= /* @__PURE__ */ new Map()).set(key, unfolded);
      if (unfolded) redraw();
    } else if (action.name === "stack-fold-all" && typeof value === "boolean") {
      const { reads: reads2 } = await shown();
      open.folds = new Map((reads2?.files ?? []).map((f) => [f.path, !value]));
      open.goTo = void 0;
      redraw();
    } else if (action.name === "stack-viewed" && typeof value === "string") {
      const storage = storageOf(host, chat.id);
      const { branch, below } = await shown();
      if (!storage || !branch || !below) return;
      const diff = (await branchReads.diffs(host.run, open.repo, below, branch.tip)).get(value);
      if (diff === void 0) return;
      const viewed = loadBranchViewed(storage);
      const id = branchViewKey(open.repo, branch.name, value);
      if (viewed[id] === fingerprintOf(diff)) delete viewed[id];
      else viewed[id] = fingerprintOf(diff);
      saveBranchViewed(storage, viewed);
      open.folds?.delete(value);
      if (open.goTo?.file === value) open.goTo = void 0;
      redraw();
    } else if (action.name === "stack-commit" && typeof value === "string") {
      open.commit = value;
      redraw();
    } else if (["stack-try", "stack-delete", "stack-terminal", "stack-main"].includes(action.name)) {
      const stacks = await cachedStacks(host.run, open.repo, stackCache);
      const branch = typeof value === "string" ? stacks.byName.get(value) : void 0;
      if (action.name === "stack-terminal") return host.openTerminal(branch?.worktree ?? open.repo);
      if (action.name === "stack-main") await backToMain(host.run, open.repo, stacks.baseName ?? "main", spaceBusy(host, chat.id));
      else if (!branch) throw new Error("That branch is gone. The pop-out shows what\u2019s left");
      else if (action.name === "stack-try") await tryIt(host.run, open.repo, branch, spaceBusy(host, chat.id));
      else {
        await deleteBranch(host.run, open.repo, branch, stacks.baseName);
        open.branch = void 0;
        open.goTo = void 0;
        open.folds = void 0;
      }
      stackCache.delete(open.repo);
      forgetPath(open.repo);
      forgetRare(open.repo);
      host.refresh(chat.id);
    }
  };
  const reviewPanel = async (host, chat) => {
    const key = keyOf(chat.id, REVIEW);
    const { states, whitespace } = await panelState(host, chat, REVIEW);
    const comments = commentsFor(host, chat.id, states);
    const { checks, running } = await checksNow(host, chat.id, states);
    const open = checkoutOpen.get(chat.id) ?? {};
    const state = states.find((s) => s.target.path === open.path) ?? states.find((s) => totalsOf(s).files > 0) ?? states[0];
    if (state) checkoutOpen.set(chat.id, { ...open, path: state.target.path });
    const problemsOf = (s) => {
      const c2 = checks.get(s.target.path);
      return c2?.progress ? [] : c2?.results?.problems ?? [];
    };
    const side = {
      type: "stack",
      gap: "normal",
      children: [
        { type: "row", justify: "between", children: [{ type: "row", children: sendButton(comments.length) }, { type: "row", children: [refreshButton, moreMenu(running, whitespace)] }] },
        {
          type: "list",
          label: "Checkouts",
          items: states.map((s) => {
            const { title, hint } = titleOf(s.target);
            const badges = marksOf2(comments.filter((c2) => c2.path === s.target.path).length, problemsOf(s), !!checks.get(s.target.path)?.progress, s.target.stands);
            return {
              key: s.target.path,
              label: title,
              wrap: true,
              ...hint && { hint },
              description: s.error ?? statusLine(s),
              ...badges.length && { badges },
              selected: s === state,
              action: { name: "checkout", value: s.target.path }
            };
          })
        }
      ]
    };
    const picked = !!open.path;
    if (!state) return { type: "split", side, main: { type: "empty", title: "No changes", text: "Nothing has changed in this space\u2019s git folders." } };
    const { path } = state.target;
    const link = linked.get(chat.id);
    const rows = filesOf(state);
    if (link && link.path === path && !rows.some((r) => r.file.path === link.file)) {
      return { type: "split", side, open: true, main: unchangedFileView(link, state.target.label ?? basename5(state.target.folder)) };
    }
    if (state.error) return { type: "split", side, open: picked, main: { type: "stack", gap: "normal", children: [...checkoutHead(state), { type: "text", text: state.error, tone: "error", small: true }] } };
    const own = state.forkPoint && state.head && state.committed.length ? await branchReads.reads(host.run, path, state.forkPoint, state.head).catch(() => void 0) : void 0;
    const commits = own?.commits ?? [];
    const commitCount = commits.length + (own?.more ?? 0);
    const tab = open.tab === "commits" && !commits.length ? "overview" : open.tab ?? "overview";
    const c = checks.get(path) ?? {};
    const changedFiles = new Set(rows.map((r) => r.file.path));
    const { byFile, elsewhere } = splitProblems(c.progress ? void 0 : c.results, changedFiles);
    const inChanged = [...byFile.values()].reduce((n, list) => n + list.length, 0);
    const diffs = tab === "files" ? await readReviewDiffs(host, state, rows, whitespace) : void 0;
    if (diffs && !("error" in diffs)) shownDiffs.set(key, { path, diffs });
    else if (tab === "files") shownDiffs.delete(key);
    const sha = tab === "commits" ? commits.find((x) => x.sha === open.commit)?.sha ?? commits[0]?.sha : void 0;
    const commitDiff = sha ? await branchReads.commit(host.run, path, sha).catch((error) => messageOf(error, path)) : void 0;
    const line = link && link.path === path && link.line ? rows.find((r) => r.file.path === link.file) : void 0;
    const body = checkoutBody({
      path,
      tab,
      rows,
      more: Math.max(0, state.uncommitted.length - FILES_MAX) + Math.max(0, state.committed.length - FILES_MAX),
      commits,
      moreCommits: own?.more ?? 0,
      summary: summaryOf(commits),
      ...decideOf(state.target) && { decide: decideOf(state.target) },
      checks: [...checksView(path, c, inChanged), ...elsewhereView(path, elsewhere, c.stale)],
      problems: byFile,
      stale: !!c.stale,
      comments: comments.filter((x) => x.path === path),
      diffs,
      folds: open.folds ?? /* @__PURE__ */ new Map(),
      ...open.goTo && { goTo: open.goTo },
      ...line && link?.line && { line: { file: sectionKeyOf(line.group, line.file.path), key: link.key, line: link.line } },
      onDisk: (file) => existsSync4(join5(path, file)),
      ...sha && { commit: { sha, diff: commitDiff } },
      empty: noChanges(state)
    });
    const main = {
      type: "stack",
      gap: "normal",
      children: [
        ...checkoutHead(state, { comments: comments.filter((x) => x.path === path).length, problems: problemsOf(state), checking: !!c.progress, commits: commitCount }),
        ...rows.length || commits.length ? [checkoutTabs(tab, totalsOf(state).files, commitCount)] : [],
        ...body
      ]
    };
    return { type: "split", side, open: picked, main };
  };
  const spaceIdOf = (host, chatId) => host.space(chatId)?.id;
  const redrawChecks = (host, chatId) => redrawSpace(host, chatId);
  const startChecks = (host, chatId, values, only) => {
    const spaceId = spaceIdOf(host, chatId);
    const storage = storageOf(host, chatId);
    if (!spaceId || !storage || checkRuns.has(spaceId)) return;
    const targets = targetsOf(host, chatId).filter((t) => only === void 0 || t.path === only);
    const custom = customCommands(values.checkCommands);
    const plans = targets.map((t) => ({ target: t, ...planTools(t.path, custom) }));
    let current;
    let stopped = false;
    const run = {
      stop: () => {
        stopped = true;
        current?.stop();
      },
      progress: new Map(plans.map((p) => [p.target.path, p.tools.map(() => void 0)])),
      names: new Map(plans.map((p) => [p.target.path, p.tools.map((t) => t.name)]))
    };
    checkRuns.set(spaceId, run);
    redrawChecks(host, chatId);
    void (async () => {
      try {
        for (const plan of plans) {
          const path = plan.target.path;
          const tree = await treeFingerprint(host.run, path).catch(() => void 0);
          let results;
          if (stopped) {
            results = { at: host.now().toISOString(), tools: plan.tools.map((t) => ({ name: t.name, state: "stopped" })), problems: [], more: 0 };
          } else {
            const running = runChecks({
              spawn: host.spawn,
              root: path,
              tools: plan.tools,
              skipped: plan.skipped,
              chat: spaceId,
              now: () => host.now(),
              onProgress: (outcomes) => {
                run.progress.set(path, [...outcomes]);
                redrawChecks(host, chatId);
              }
            });
            current = running;
            results = { ...await running.done, ...tree && { tree } };
            current = void 0;
          }
          const saved = loadChecks(storage);
          saved[path] = results;
          saveChecks(storage, saved);
          run.progress.delete(path);
        }
      } catch (error) {
        host.error(`Checks stopped: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        checkRuns.delete(spaceId);
        if (host.chat(chatId)) redrawChecks(host, chatId);
      }
    })();
  };
  const checksFor = (host, chatId, states) => {
    const spaceId = spaceIdOf(host, chatId);
    const storage = storageOf(host, chatId);
    const saved = storage ? loadChecks(storage) : {};
    const run = spaceId ? checkRuns.get(spaceId) : void 0;
    const checks = /* @__PURE__ */ new Map();
    for (const s of states) {
      const path = s.target.path;
      const progress = run?.progress.get(path);
      const results = saved[path];
      checks.set(path, { ...results && { results }, ...progress && { progress, names: run.names.get(path) ?? [] } });
    }
    const stale = async () => {
      await Promise.all(
        [...checks].map(async ([path, c]) => {
          if (c.progress || c.results?.tree === void 0) return;
          if (await treeFingerprint(host.run, path).catch(() => void 0) !== c.results.tree) c.stale = true;
        })
      );
    };
    const needsGit = [...checks.values()].some((c) => !c.progress && c.results?.tree !== void 0);
    return { checks, running: !!run, stale: needsGit ? stale : void 0 };
  };
  const checksNow = async (host, chatId, states) => {
    const found = checksFor(host, chatId, states);
    if (found.stale) await found.stale();
    return found;
  };
  const refreshButton = { type: "button", label: "Refresh", icon: "refresh", variant: "ghost", action: { name: "refresh" } };
  const checksButton = (running) => running ? { type: "button", label: "Stop checks", variant: "ghost", action: { name: "stop-checks" }, hint: "Keeps what they found so far" } : {
    type: "button",
    label: "Run checks",
    variant: "ghost",
    action: { name: "checks" },
    hint: "The repo\u2019s own linters and type checkers"
  };
  const moreMenu = (running, hidesWhitespace2) => ({
    type: "menu",
    label: "More for Git",
    items: [
      running ? { label: "Stop checks", action: { name: "stop-checks" }, hint: "Keeps what they found so far" } : {
        label: "Run checks",
        action: { name: "checks" },
        hint: "The repo\u2019s own linters and type checkers"
      },
      { type: "divider" },
      {
        label: "Hide whitespace-only changes",
        checked: hidesWhitespace2,
        action: { name: "whitespace", value: !hidesWhitespace2 },
        hint: "Like git diff -w, for this space"
      }
    ]
  });
  const commentProblems = async (host, chatId, key, path, pickProblem) => {
    const storage = storageOf(host, chatId);
    const state = shownStates.get(key)?.find((s) => s.target.path === path);
    const results = storage ? loadChecks(storage)[path] : void 0;
    if (!storage || !state || !results) return;
    const comments = loadComments(storage);
    const have = new Set(comments.map((c) => c.id));
    const diffs = /* @__PURE__ */ new Map();
    for (const [index, p] of results.problems.entries()) {
      if (!pickProblem(p, index)) continue;
      const group = state.uncommitted.some((f) => f.path === p.file) ? "uncommitted" : state.committed.some((f) => f.path === p.file) ? "committed" : void 0;
      if (!group) continue;
      if (!diffs.has(`${group}:${p.file}`)) {
        const text = await diffOf(host.run, state, group, p.file).catch(() => "");
        diffs.set(`${group}:${p.file}`, diffRows(text));
      }
      let lines = [];
      try {
        lines = readFileSync4(join5(path, p.file), "utf8").split("\n");
      } catch {
      }
      const comment = problemComment({ path, group }, p, diffs.get(`${group}:${p.file}`), lines, host.now().toISOString());
      if (have.has(comment.id)) continue;
      have.add(comment.id);
      comments.push(comment);
    }
    saveComments(storage, comments);
    redrawSpace(host, chatId);
  };
  const prFor = (run, path) => async (branch) => {
    const key = `${path}
${branch}`;
    const cached = prs.get(key);
    if (cached && now() - cached.at < PR_TTL_MS) return cached.status;
    const status = await prOf(run, path, branch);
    prs.set(key, { at: now(), ...status && { status } });
    return status;
  };
  const forgetPath = (path) => {
    for (const map of [prs, reads]) for (const key of map.keys()) if (key.startsWith(`${path}
`)) map.delete(key);
  };
  const forget = (host, chatId) => {
    for (const target of targetsOf(host, chatId)) {
      forgetPath(target.path);
      forgetRare(target.path);
      stackCache.delete(target.path);
      prLists.forget(target.path);
    }
  };
  const forgetRare = (path) => {
    for (const key of rare.keys()) if (key.startsWith(rareKeyOf(path, ""))) rare.delete(key);
  };
  const readKeyOf = (target, whitespace) => `${target.path}
${target.checkout?.from ?? ""}
${target.checkout?.countFrom ?? ""}
${whitespace}`;
  const readRepo = (host, target, whitespace) => {
    const key = readKeyOf(target, whitespace);
    let kept = reads.get(key);
    if (!kept || now() - kept.at >= LIVE_REFRESH_MS) {
      kept = { at: now(), state: repoState(host.run, target, prFor(host.run, target.path), { whitespace, rare }) };
      reads.set(key, kept);
    }
    return kept.state.then(({ target: _, ...state }) => ({ ...structuredClone(state), target }));
  };
  const sweeping = /* @__PURE__ */ new Set();
  const repoSweeps = /* @__PURE__ */ new Map();
  const sweep = async (host, chat) => {
    const space = host.space(chat.id) ?? (chat.parentId === void 0 ? void 0 : host.space(chat.parentId));
    if (!space || sweeping.has(space.id)) return;
    const idle = () => host.chats().every((c) => c.id !== space.id && c.parentId !== space.id || c.status === "idle");
    if (!idle()) return;
    sweeping.add(space.id);
    try {
      for (const checkout of space.checkouts) {
        if (!existsSync4(checkout.path)) continue;
        const result = await cleanupCheckout(host.run, checkout, space.workDir, idle).catch(() => void 0);
        if (!result?.removed) continue;
        const where = space.checkouts.length > 1 ? ` in ${basename5(checkout.folder)}` : "";
        const kept = result.branchKept ? `; its branch ${result.branch} stays, since git wouldn\u2019t delete it` : "";
        const text = `Removed the checkout of ${result.branch}${where}: ${result.reason}${kept}`;
        if (host.chat(space.id)) host.note(space.id, text, { panel: PANEL });
        forget(host, space.id);
        host.refresh(space.id);
      }
      for (const copy of await cleanupSubagentCopies(host.run, space, idle).catch(() => [])) {
        const kept = copy.branchKept ? `; its branch ${copy.branch} stays, since git wouldn\u2019t delete it` : "";
        if (host.chat(space.id)) host.note(space.id, `Removed a subagent\u2019s worktree of ${copy.branch}: ${copy.reason}${kept}`, { panel: PANEL });
        forgetPath(copy.path);
        forgetRare(copy.path);
        host.refresh(space.id);
      }
      await Promise.all(
        [...new Set(space.checkouts.map((c) => c.folder))].map((folder) => {
          const one = { ...space, checkouts: space.checkouts.filter((c) => c.folder === folder) };
          const swept = (repoSweeps.get(folder) ?? Promise.resolve()).then(() => cleanupStrayWorktrees(host.run, one, idle)).catch(() => []).finally(() => repoSweeps.get(folder) === swept && repoSweeps.delete(folder));
          repoSweeps.set(folder, swept);
          return swept;
        })
      );
    } finally {
      sweeping.delete(space.id);
    }
  };
  const cleansUp = (values) => values.cleanup === true;
  const liveKeyOf = (host, chat) => host.space(chat.id)?.id ?? chat.parentId ?? chat.id;
  const changed = (host, chat) => {
    const key = liveKeyOf(host, chat);
    const last = live.get(key) ?? { at: -Infinity, chats: /* @__PURE__ */ new Set(), paths: /* @__PURE__ */ new Set() };
    live.set(key, last);
    last.chats.add(chat.id);
    if (chat.parentId) last.chats.add(chat.parentId);
    for (const target of targetsOf(host, chat.id)) last.paths.add(target.path);
    if (last.timer) return;
    const draw = () => {
      delete last.timer;
      last.at = now();
      const { chats, paths } = last;
      last.chats = /* @__PURE__ */ new Set();
      last.paths = /* @__PURE__ */ new Set();
      for (const path of paths) forgetPath(path);
      for (const id of chats) if (host.chat(id)) host.refresh(id);
    };
    const wait = last.at + LIVE_REFRESH_MS - now();
    if (wait <= 0) draw();
    else last.timer = setTimeout(draw, wait);
  };
  const stopLive = () => {
    for (const last of live.values()) clearTimeout(last.timer);
    live.clear();
    writing.clear();
    gitting.clear();
  };
  const keyOf = (chatId, panel) => `${chatId}
${panel}`;
  const hidesWhitespace = (host, chatId) => host.spaceValues(chatId).hideWhitespace === true;
  const panelState = async (host, chat, panel) => {
    const key = keyOf(chat.id, panel);
    const targets = targetsOf(host, chat.id);
    const whitespace = hidesWhitespace(host, chat.id);
    const kept = reuse.delete(key) ? shownStates.get(key) : void 0;
    const same = kept?.length === targets.length && kept.every((s, i) => s.target.path === targets[i].path);
    const states = kept && same ? kept : await Promise.all(targets.map((t) => readRepo(host, t, whitespace)));
    shownStates.set(key, states);
    const storage = storageOf(host, chat.id);
    const viewed = storage ? loadViewed(storage) : {};
    for (const state of states) [...state.uncommitted, ...state.committed].forEach((f) => delete f.viewed);
    if (storage && Object.keys(viewed).length) await markViewed(host, storage, viewed, states);
    return { states, whitespace };
  };
  const readReviewDiffs = async (host, state, rows, whitespace) => {
    const { path } = state.target;
    const flags = ["-c", "core.quotePath=false", "diff", `-U${DIFF_CONTEXT}`, ...whitespace ? ["-w"] : [], "--find-renames"];
    try {
      const diffs = /* @__PURE__ */ new Map();
      const committed = rows.some((r) => r.group === "committed") && state.forkPoint && state.head;
      if (committed) {
        const id = `${path}
${state.forkPoint}
${state.head}
${whitespace}`;
        let read = committedDiffs.get(id);
        if (!read) {
          read = git5(host.run, path, [...flags, state.forkPoint, state.head, "--"]).then(splitDiff);
          read.catch(() => committedDiffs.get(id) === read && committedDiffs.delete(id));
          committedDiffs.set(id, read);
          if (committedDiffs.size > 32) committedDiffs.delete(committedDiffs.keys().next().value);
        }
        for (const [file, text] of await read) diffs.set(sectionKeyOf("committed", file), text);
      }
      const tracked = rows.some((r) => r.group === "uncommitted" && !r.file.untracked) && state.head;
      if (tracked) for (const [file, text] of splitDiff(await git5(host.run, path, [...flags, "HEAD", "--"]))) diffs.set(sectionKeyOf("uncommitted", file), text);
      const untracked = rows.filter((r) => r.file.untracked);
      await Promise.all(
        untracked.map(async (r) => {
          const text = await diffOf(host.run, state, "uncommitted", r.file.path, whitespace).catch(() => void 0);
          if (text) diffs.set(sectionKeyOf("uncommitted", r.file.path), text);
        })
      );
      return diffs;
    } catch (error) {
      return { error: errorText(error instanceof Error ? error.message : String(error), path) };
    }
  };
  const markViewed = async (host, storage, viewed, states) => {
    const listed = new Set(
      states.flatMap((s) => ["uncommitted", "committed"].flatMap((g) => s[g].map((f) => viewKey(s.target.path, g, f.path))))
    );
    const gone = staleTicks(viewed, new Set(states.map((s) => s.target.path)), listed);
    for (const id of gone) delete viewed[id];
    let dropped = gone.length > 0;
    for (const state of states) {
      for (const group of ["uncommitted", "committed"]) {
        const ticked = state[group].filter((f) => viewed[viewKey(state.target.path, group, f.path)] !== void 0);
        if (!ticked.length) continue;
        const now2 = await fingerprints(host.run, state.target.path, group, ticked.map((f) => f.path)).catch(() => /* @__PURE__ */ new Map());
        for (const f of ticked) {
          const id = viewKey(state.target.path, group, f.path);
          if (now2.get(f.path) === viewed[id]) f.viewed = true;
          else {
            delete viewed[id];
            dropped = true;
          }
        }
      }
    }
    if (dropped) saveViewed(storage, viewed);
  };
  const storageOf = (host, chatId) => {
    const space = host.space(chatId);
    return space ? host.chatStorage(space.id) : void 0;
  };
  const commentsFor = (host, chatId, states) => {
    const storage = storageOf(host, chatId);
    if (!storage) return [];
    const paths = new Set(states.map((s) => s.target.path));
    return loadComments(storage).filter((c) => paths.has(c.path));
  };
  const sendButton = (count) => count ? [
    {
      type: "button",
      label: `Send ${plural5(count, "comment")}`,
      variant: "primary",
      action: { name: "send" },
      hint: "In one message to the space\u2019s agent"
    }
  ] : [];
  const reviewTargets = (host, chatId, states) => {
    const workers = host.space(chatId)?.workerCheckouts ?? [];
    return states.map((s) => {
      const worker = workers.find((w) => w.path === s.target.path);
      const branch = s.detached ? void 0 : s.branch;
      return { path: s.target.path, repo: basename5(s.target.folder), ...branch && { branch }, ...worker && { worker: worker.name } };
    });
  };
  const redrawSpace = (host, chatId) => {
    const space = host.space(chatId);
    const ids = /* @__PURE__ */ new Set([chatId, ...space ? [space.id] : [], ...host.chats().filter((c) => space && c.parentId === space.id).map((c) => c.id)]);
    for (const id of ids) {
      for (const panel of [PANEL, REVIEW]) reuse.add(keyOf(id, panel));
      if (host.chat(id)) host.refresh(id);
    }
  };
  const pickOf = (value) => {
    const { path, group, file } = value ?? {};
    if (typeof path !== "string" || typeof file !== "string" || group !== "uncommitted" && group !== "committed") return void 0;
    return { path, group, file };
  };
  const pickIn = (chatId, sectionKey) => {
    const path = checkoutOpen.get(chatId)?.path ?? shownDiffs.get(keyOf(chatId, REVIEW))?.path;
    const section = sectionKey ? sectionOf(sectionKey) : void 0;
    return path && section ? { path, ...section } : void 0;
  };
  const reviewOn = (chatId, path, file) => {
    const was = checkoutOpen.get(chatId);
    const same = was?.path === path;
    const next = { path, ...same && was?.folds && { folds: was.folds }, tab: file ? "files" : same ? was?.tab ?? "overview" : "overview" };
    if (file) {
      const section = sectionKeyOf(file.group, file.file);
      next.goTo = { file: section, key: `${section}
${++goTos}` };
      (next.folds ??= /* @__PURE__ */ new Map()).set(section, true);
    }
    checkoutOpen.set(chatId, next);
  };
  const panelAction = async (action, chat, { host, values }, panel) => {
    const key = keyOf(chat.id, panel);
    const { name, key: section } = splitAction(action.name);
    if (["open", "review", "popout", "jump", "checkout"].includes(name)) linked.delete(chat.id);
    const redraw = () => {
      reuse.add(key);
      host.refresh(chat.id);
    };
    if (name === "checks") {
      const only = action.value?.path;
      startChecks(host, chat.id, values, typeof only === "string" ? only : void 0);
      return;
    }
    if (name === "whitespace") {
      host.setSpaceValue(chat.id, "hideWhitespace", action.value === true);
      host.refresh(chat.id);
      return;
    }
    if (name === "stop-checks") {
      const spaceId = spaceIdOf(host, chat.id);
      if (spaceId) checkRuns.get(spaceId)?.stop();
      return;
    }
    if (name === "open-problem") {
      const { path, file, line } = action.value ?? {};
      if (typeof path !== "string" || typeof file !== "string") return;
      await host.openInEditor(chat.id, join5(path, file), typeof line === "number" && line > 0 ? line : void 0);
      return;
    }
    if (name === "problems-comment") {
      const { path, file } = action.value ?? {};
      if (typeof path !== "string") return;
      await commentProblems(host, chat.id, key, path, (p) => file === void 0 || p.file === file);
      return;
    }
    if (name === "problem-comment") {
      const path = pickIn(chat.id, section)?.path ?? checkoutOpen.get(chat.id)?.path;
      const index = Number(action.value);
      if (!path || !Number.isInteger(index)) return;
      await commentProblems(host, chat.id, key, path, (_, i) => i === index);
      return;
    }
    if (name === "jump") {
      const by = action.value?.by === -1 ? -1 : 1;
      const open2 = checkoutOpen.get(chat.id);
      const state = shownStates.get(key)?.find((s) => s.target.path === open2?.path);
      if (!open2 || !state) return;
      const { checks } = await checksNow(host, chat.id, [state]);
      const c = checks.get(state.target.path);
      if (!c?.results || c.stale) return;
      const withProblems = new Set(c.results.problems.map((p) => p.file));
      const keys = filesOf(state).filter((r) => withProblems.has(r.file.path)).map((r) => sectionKeyOf(r.group, r.file.path));
      const at = keys.indexOf(open2.goTo?.file ?? "");
      const next = keys[at < 0 ? by === 1 ? 0 : keys.length - 1 : at + by];
      if (!next) return;
      const pick = sectionOf(next);
      reviewOn(chat.id, state.target.path, pick);
      redraw();
      return;
    }
    if (name === "edit") {
      const pick = pickIn(chat.id, section) ?? pickOf(action.value);
      if (!pick) return;
      const line = Number(action.value?.line);
      await host.openInEditor(chat.id, join5(pick.path, pick.file), Number.isInteger(line) && line > 0 ? line : void 0);
      return;
    }
    if (name === "viewed") {
      const pick = pickOf(action.value) ?? pickIn(chat.id, section);
      const storage2 = storageOf(host, chat.id);
      if (!pick || !storage2) return;
      const viewed = loadViewed(storage2);
      const id = viewKey(pick.path, pick.group, pick.file);
      if (viewed[id] !== void 0) delete viewed[id];
      else viewed[id] = (await fingerprints(host.run, pick.path, pick.group, [pick.file])).get(pick.file) ?? "gone";
      saveViewed(storage2, viewed);
      const open2 = checkoutOpen.get(chat.id);
      if (open2?.path === pick.path) {
        const at = sectionKeyOf(pick.group, pick.file);
        open2.folds?.delete(at);
        if (open2.goTo?.file === at) open2.goTo = void 0;
      }
      redrawSpace(host, chat.id);
      return;
    }
    if (name === "refresh") {
      forget(host, chat.id);
      if (cleansUp(values)) await sweep(host, chat);
      host.refresh(chat.id);
      return;
    }
    if (name === "popout" || name === "checkout") {
      const path = name === "checkout" ? action.value : action.value?.path;
      if (typeof path !== "string") return;
      reviewOn(chat.id, path);
      redraw();
      return;
    }
    if (name === "review" || name === "open") {
      const pick = pickOf(action.value);
      if (!pick) return;
      reviewOn(chat.id, pick.path, pick);
      redraw();
      return;
    }
    const open = checkoutOpen.get(chat.id);
    if (name === "stack-tab" && open && REVIEW_TABS.includes(action.value)) {
      open.tab = action.value;
      open.goTo = void 0;
      redraw();
      return;
    }
    if (name === "stack-goto" && open && typeof action.value === "string" && sectionOf(action.value)) {
      reviewOn(chat.id, open.path, sectionOf(action.value));
      redraw();
      return;
    }
    if (name === "stack-fold" && open) {
      const { key: at, open: unfolded } = action.value ?? {};
      if (typeof at !== "string" || typeof unfolded !== "boolean") return;
      (open.folds ??= /* @__PURE__ */ new Map()).set(at, unfolded);
      if (unfolded) redraw();
      return;
    }
    if (name === "stack-fold-all" && open && typeof action.value === "boolean") {
      const state = shownStates.get(key)?.find((s) => s.target.path === open.path);
      open.folds = new Map((state ? filesOf(state) : []).map((r) => [sectionKeyOf(r.group, r.file.path), !action.value]));
      open.goTo = void 0;
      redraw();
      return;
    }
    if (name === "stack-commit" && open && typeof action.value === "string") {
      open.commit = action.value;
      redraw();
      return;
    }
    const storage = storageOf(host, chat.id);
    if (!storage) return;
    if (name === "comment") {
      const value = action.value;
      const text = typeof value?.text === "string" ? value.text.trim() : "";
      if (!text) return;
      const comments = loadComments(storage);
      if (typeof value?.id === "string") {
        const found = comments.find((c) => c.id === value.id);
        const gone = removed.get(value.id);
        if (!found && gone) {
          comments.splice(Math.min(gone.index, comments.length), 0, { ...gone.comment, text });
          removed.delete(value.id);
        } else if (!found) return;
        else found.text = text;
      } else {
        const shown = shownDiffs.get(key);
        const pick = shown && section ? sectionOf(section) : void 0;
        const diff = pick && shown.diffs.get(section);
        if (!pick || diff === void 0) throw new Error("That diff isn\u2019t open any more");
        const at = anchorOf(diffRows(diff), Number(value?.start), Number(value?.end));
        if (!at) throw new Error("Those lines can\u2019t take a comment");
        const id = `c${host.now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        comments.push({ id, path: shown.path, ...pick, ...at, text, at: host.now().toISOString() });
      }
      saveComments(storage, comments);
      redrawSpace(host, chat.id);
      return;
    }
    if (action.name === "uncomment") {
      const comments = loadComments(storage);
      const index = comments.findIndex((c) => c.id === action.value);
      if (index < 0) return;
      removed.set(comments[index].id, { comment: comments[index], index });
      if (removed.size > 20) removed.delete(removed.keys().next().value);
      const left = comments.filter((_, i) => i !== index);
      saveComments(storage, left);
      redrawSpace(host, chat.id);
      return;
    }
    if (action.name === "send") {
      const space = host.space(chat.id);
      if (!space) return;
      const states = shownStates.get(key) ?? [];
      const paths = new Set(states.map((s) => s.target.path));
      const all = loadComments(storage);
      const sending = all.filter((c) => paths.has(c.path));
      if (!sending.length) return;
      host.send(space.id, reviewMessage(sending, reviewTargets(host, chat.id, states)));
      storage.append(SENT_FILE, `${JSON.stringify({ at: host.now().toISOString(), comments: sending })}
`);
      saveComments(storage, all.filter((c) => !paths.has(c.path)));
      redrawSpace(host, chat.id);
    }
  };
  return {
    id: "git",
    name: "Git",
    summary: "See what changed in your project\u2019s git folders",
    docs: "https://kothar.sh/docs/extensions/git/",
    description: "A Git tab for spaces with git folders: one row a checkout, with its branch, how far it is from its upstream, how much changed and its pull request if gh is signed in, which opens a review of it like a pull request\u2019s. Under them, the repo\u2019s branches as stacks, each opening in a pop-out where you can try a branch or delete one.",
    enabledByDefault: true,
    settings: [
      {
        key: "cleanup",
        label: "Remove merged checkouts",
        description: "Deletes a space\u2019s checkout and its local branch once merged; never one with uncommitted changes. After a turn, a checkout goes once its branch\u2019s pull request is merged, or the branch is merged into the default branch and deleted on the remote. Never your own checkout or one in use by a running chat. The next message makes a fresh checkout. Other worktrees an agent made in the space\u2019s work folder go too, once their branch is merged and deleted on the remote, and so does a finished subagent\u2019s own worktree once its pull request is merged.",
        type: "boolean",
        default: true
      },
      {
        key: "checkCommands",
        label: "Custom check commands",
        description: "Run checks also runs these, one per line, with sh in the repo\u2019s root. Any path:line:col or path:line in what they print becomes a problem on that line, such as from npm run lint or make check.",
        type: "text",
        default: "",
        rows: 3
      },
      {
        key: "checkAfterTurn",
        label: "Run checks after each turn",
        description: "After a turn that changed files, the Git tab runs the checks by itself, as its Run checks button does.",
        type: "boolean",
        default: false
      }
    ],
    spaceSettings: [
      {
        key: "hideWhitespace",
        label: "Hide whitespace changes",
        description: "Diffs in the Git tab leave out lines whose only change is whitespace, as git diff -w does.",
        type: "boolean",
        default: false
      }
    ],
    panels: [
      {
        id: PANEL,
        title: "Git",
        icon: "diff",
        shown: (chat, { host }) => chat.keepsContext && targetsOf(host, chat.id).length > 0,
        async render(chat, { host }) {
          const { states } = await panelState(host, chat, PANEL);
          const comments = commentsFor(host, chat.id, states);
          const found = checksFor(host, chat.id, states);
          if (found.stale) await found.stale();
          const { checks, running } = found;
          const changed2 = states.some((s) => totalsOf(s).files > 0);
          const foot = sendButton(comments.length);
          const card = (s) => checkoutSection(s, { comments, checks: checks.get(s.target.path) });
          const mine = states.filter((s) => !s.target.stands);
          const theirs = states.filter((s) => s.target.stands);
          const branches = mine.length ? await branchesFor(host, chat.id, states) : [];
          const group = (name, cards) => cards.length ? [{ type: "stack", group: name, children: cards.map(card) }] : [];
          return {
            type: "stack",
            gap: "loose",
            // Run checks (Stop checks while they run) and Refresh are about the whole tab: on its title line.
            header: [...changed2 || running ? [checksButton(running)] : [], refreshButton],
            children: [
              ...group(mine.length > 1 ? "Folders" : "Folder", mine),
              ...branches,
              ...group("Subagent worktrees", theirs),
              ...foot.length ? [{ type: "row", justify: "end", children: foot }] : []
            ]
          };
        },
        async onAction(action, chat, context) {
          if (action.name === "stack") return stackAction(action, chat, context.host);
          await panelAction(action, chat, context, PANEL);
        }
      },
      {
        id: REVIEW,
        title: "Git",
        icon: "diff",
        placement: "popup",
        shown: (chat, { host }) => chat.keepsContext && targetsOf(host, chat.id).length > 0,
        render: (chat, { host }) => reviewPanel(host, chat),
        async onAction(action, chat, context) {
          await panelAction(action, chat, context, REVIEW);
        }
      },
      {
        id: STACKS,
        title: "Branches",
        icon: "diff",
        placement: "popup",
        shown: (chat, { host }) => chat.keepsContext && targetsOf(host, chat.id).length > 0,
        render: (chat, { host }) => stackPanel(host, chat),
        async onAction(action, chat, { host }) {
          await stackAction(action, chat, host);
        }
      }
    ],
    fileOpener: {
      label: "Open in Git",
      panel: REVIEW,
      shown: (chat, { host }) => chat.keepsContext && targetsOf(host, chat.id).length > 0,
      // A file in one of the chat's repos opens there: its checkout's review on Files at its diff if it changed, else
      // the file as it is. Anything else, a folder included, goes to the editor.
      async open(file, chat, { host }) {
        const targets = targetsOf(host, chat.id);
        const at = repoFileOf(file.path, targets.map((t) => t.path));
        const target = at && targets.find((t) => t.path === at.path);
        if (!at || !target || !isRepo(target.path) || statSync5(file.path).isDirectory()) return false;
        const state = await repoState(host.run, target, prFor(host.run, target.path), { whitespace: hidesWhitespace(host, chat.id), rare });
        const group = ["uncommitted", "committed"].find((g) => state[g].some((f) => f.path === at.file));
        reviewOn(chat.id, at.path, group && { group, file: at.file });
        linked.set(chat.id, { ...at, ...file.line && { line: file.line }, key: `link-${++links}` });
        return true;
      }
    },
    async onTurnStarted({ chat }, { host }) {
      if (!chat.keepsContext || chat.worker) return;
      const shots = /* @__PURE__ */ new Map();
      for (const target of targetsOf(host, chat.id)) shots.set(target.path, await snapshot(host.run, target.path));
      before.set(chat.id, shots);
    },
    onEvent(chat, event, { host }) {
      if (!chat.keepsContext) return;
      if (event.type === "tool.started" && (event.kind === "shell" || event.kind === "edit")) {
        const ids = writing.get(chat.id) ?? /* @__PURE__ */ new Set();
        writing.set(chat.id, ids.add(event.toolId));
        if (event.kind === "shell" && mayChangeRefs(`${event.summary}
${JSON.stringify(event.input ?? "")}`)) {
          const git6 = gitting.get(chat.id) ?? /* @__PURE__ */ new Set();
          gitting.set(chat.id, git6.add(event.toolId));
        }
      } else if (event.type === "tool.completed" && writing.get(chat.id)?.delete(event.toolId)) {
        if (gitting.get(chat.id)?.delete(event.toolId)) for (const target of targetsOf(host, chat.id)) forgetRare(target.path);
        changed(host, chat);
      }
    },
    async onTurnCompleted({ chat }, { host, values }) {
      if (!chat.keepsContext) return;
      writing.delete(chat.id);
      gitting.delete(chat.id);
      const shots = before.get(chat.id);
      before.delete(chat.id);
      if (!chat.worker && shots) {
        const counts = [];
        for (const target of targetsOf(host, chat.id)) {
          const after = await snapshot(host.run, target.path);
          const head = shots.get(target.folder)?.head;
          const start = shots.get(target.path) ?? { ...head && { head }, files: /* @__PURE__ */ new Map() };
          const files = await changedSince(host.run, target.path, start, after);
          const current = await tryGit2(host.run, target.path, ["rev-parse", "--abbrev-ref", "HEAD"]);
          counts.push({ branch: current ?? target.checkout?.branch ?? basename5(target.folder), files });
        }
        const text = noteText(counts);
        if (text && host.chat(chat.id)) host.note(chat.id, text, { panel: PANEL });
        if (text && values.checkAfterTurn === true && host.chat(chat.id)) startChecks(host, chat.id, values);
      }
      changed(host, chat);
      if (cleansUp(values)) await sweep(host, chat);
    },
    onChatRemoved(chat) {
      for (const panel of [PANEL, REVIEW]) {
        const key = keyOf(chat.id, panel);
        shownStates.delete(key);
        shownDiffs.delete(key);
        reuse.delete(key);
      }
      linked.delete(chat.id);
      stackOpen.delete(chat.id);
      checkoutOpen.delete(chat.id);
      before.delete(chat.id);
      writing.delete(chat.id);
      gitting.delete(chat.id);
    },
    // The core removes a deleted space's checkouts; what's cached about them goes too.
    onSpaceRemoved(space) {
      checkRuns.get(space.id)?.stop();
      for (const { path } of space.checkouts) {
        forgetPath(path);
        forgetRare(path);
      }
    },
    onStop() {
      stopLive();
      for (const run of checkRuns.values()) run.stop();
    }
  };
}
var index_default = createGitExtension();
export {
  FILES_MAX,
  LIVE_REFRESH_MS,
  PANEL,
  PR_TTL_MS,
  REVIEW,
  checkoutHead,
  checkoutSection,
  checksOf,
  createGitExtension,
  decideOf,
  index_default as default,
  diffOf,
  errorText,
  filesOf,
  isRepo,
  noChanges,
  noteText,
  parseNumstat,
  prOf,
  prText,
  repoState,
  shownPr,
  standingOf,
  statusLine,
  targetsOf,
  totalsOf,
  whereText
};
