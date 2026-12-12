// Kothar's Notes extension (MIT). Source: https://github.com/billwang7599/kothar-notes

// src/index.ts
import { mkdirSync as mkdirSync2, readFileSync as readFileSync2, realpathSync as realpathSync2, statSync as statSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname2, join as join2 } from "node:path";

// src/store.ts
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
var NOTES_DIR = "notes";
var MAX_NAME = 80;
var MAX_DESCRIPTION = 200;
var MAX_DEPTH = 6;
var MAX_FILES = 5e3;
var SKIPPED_DIRS = /* @__PURE__ */ new Set([".obsidian", ".trash", "node_modules"]);
var ATTACHMENT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|pdf)$/i;
var slugOf = (name) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
var oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
var baseOf = (file) => file.split("/").at(-1).replace(/\.md$/i, "");
var folderOf = (file) => file.split("/").slice(0, -1).join("/");
function nameFromFile(file, body) {
  const base = baseOf(file);
  if (!/^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/.test(base)) return base;
  const heading = oneLine(headingsIn(body)[0]?.text);
  return heading && heading.length <= MAX_NAME && slugOf(heading) && !heading.includes("{{") ? heading : base;
}
function parseNote(text, file) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { name: nameFromFile(file, text), description: "", body: text, frontMatter: false };
  const fields = {};
  const extra = [];
  const listed = [];
  let keep = true;
  let key = "";
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (/^\s|^-\s/.test(line) || colon <= 0) {
      if (keep) extra.push(line);
      else if (key === "spaces" && /^\s*-\s+\S/.test(line)) listed.push(line.replace(/^\s*-\s+/, ""));
      continue;
    }
    key = line.slice(0, colon).trim().toLowerCase();
    keep = !["name", "description", "pinned", "spaces"].includes(key);
    if (keep) extra.push(line);
    else fields[key] = line.slice(colon + 1).trim();
  }
  const spaces = fields.spaces === void 0 ? void 0 : spacesOf(fields.spaces, listed);
  const rest = text.slice(match[0].length);
  const gap = /^\r?\n/.exec(rest);
  const body = gap ? rest.slice(gap[0].length) : rest;
  return {
    name: fields.name || nameFromFile(file, body),
    description: fields.description ?? "",
    body,
    ...extra.length && { extra },
    ...fields.pinned === "true" && { pinned: true },
    ...spaces && { spaces },
    ...fields.name === void 0 && { noName: true },
    ...fields.description === void 0 && { noDescription: true },
    ...!gap && rest && { tight: true }
  };
}
function spacesOf(value, listed) {
  const clean = (id) => id.trim().replace(/^["']|["']$/g, "").trim();
  if (clean(value).toLowerCase() === "all") return void 0;
  const ids = [...value.replace(/^\[|\]$/g, "").split(","), ...listed].map(clean).filter(Boolean);
  return [...new Set(ids)];
}
function noteText(name, description, body, exact = false, shape = {}) {
  const text = exact ? body : body.replace(/^\n+/, "").replace(/\s*$/, "\n");
  const lines = [
    ...shape.noName ? [] : [`name: ${oneLine(name)}`],
    ...shape.noDescription && !oneLine(description) ? [] : [`description: ${oneLine(description)}`],
    ...shape.pinned ? ["pinned: true"] : [],
    ...shape.spaces && shape.spaces !== "all" ? [`spaces: [${shape.spaces.join(", ")}]`] : [],
    ...shape.extra ?? []
  ];
  if (!lines.length) return text;
  return `---
${lines.join("\n")}
---
${shape.tight ? "" : "\n"}${text}`;
}
function chainOf(host, chatId) {
  const chain = [];
  for (let chat = host.chat(chatId); chat; chat = chat.parentId === void 0 ? void 0 : host.chat(chat.parentId)) {
    chain.unshift(chat);
    if (chain.length > 32) break;
  }
  return chain;
}
var hasSpaceNotes = (space) => !!space?.keepsContext;
var showsIn = (note, spaceId) => spaceId === void 0 || note.spaces === "all" || note.spaces.includes(spaceId);
var scopeOf = (spaces) => spaces === "all" ? "global" : "space";
function filesIn(dir) {
  const found = [];
  const walk = (at, prefix, depth) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return;
      if (!entry.name.startsWith(".") && entry.isFile() && /\.md$/i.test(entry.name)) found.push(prefix + entry.name);
    }
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return;
      if (!entry.name.startsWith(".") && entry.isDirectory() && depth < MAX_DEPTH && !SKIPPED_DIRS.has(entry.name)) {
        walk(join(at, entry.name), `${prefix}${entry.name}/`, depth + 1);
      }
    }
  };
  if (existsSync(dir)) walk(dir, "", 0);
  return found;
}
var reads = /* @__PURE__ */ new Map();
var MAX_READS = 2e4;
function parsedAt(path, file, stat = statSync(path)) {
  const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
  const cached = reads.get(path);
  if (cached && cached.stamp === stamp && cached.file === file) return cached.parsed;
  const parsed = parseNote(readFileSync(path, "utf8"), file);
  if (reads.size >= MAX_READS) reads.clear();
  reads.set(path, { stamp, parsed, file });
  return parsed;
}
function notesIn(dir) {
  return filesIn(dir).flatMap((file) => {
    const path = join(dir, ...file.split("/"));
    try {
      const stat = statSync(path);
      const { name, description, pinned, spaces = "all" } = parsedAt(path, file, stat);
      const folder = folderOf(file);
      return [
        {
          key: `global:${file}`,
          name,
          description,
          scope: scopeOf(spaces),
          spaces,
          file,
          path,
          ...folder && { folder },
          ...pinned && { pinned },
          edited: stat.mtimeMs,
          created: stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs
        }
      ];
    } catch {
      return [];
    }
  });
}
var collator = new Intl.Collator(void 0, { numeric: true, sensitivity: "base" });
var byName = (a, b) => collator.compare(a.name, b.name) || collator.compare(a.file, b.file);
var SORTS = ["edited", "created", "title"];
function sortNotes(notes, sort) {
  const time = (note) => (sort === "created" ? note.created : note.edited) ?? 0;
  return [...notes].sort(sort === "title" ? byName : (a, b) => time(b) - time(a) || byName(a, b));
}
var globalDir = (host) => host.storage.dir;
var spaceDir = (host, spaceId) => join(host.chatStorage(spaceId).dir, NOTES_DIR);
function allNotes(host) {
  migrateSpaceNotes(host);
  const notes = notesIn(globalDir(host)).sort(byName);
  return [...notes.filter((note) => note.scope === "global"), ...notes.filter((note) => note.scope === "space")];
}
function notesFor(host, chatId) {
  const space = chainOf(host, chatId)[0];
  const notes = allNotes(host);
  if (!hasSpaceNotes(space)) return notes;
  return notes.filter((note) => showsIn(note, space.id));
}
var LEGACY_BACKUP = "notes (before sharing)";
function migrateSpaceNotes(host) {
  let moved = 0;
  for (const { chatId, storage } of host.everyChatStorage()) {
    const from = join(storage.dir, NOTES_DIR);
    if (!existsSync(from)) continue;
    try {
      moved += moveIntoPool(from, globalDir(host), chatId);
      renameSync(from, freeDir(join(storage.dir, LEGACY_BACKUP)));
    } catch {
    }
  }
  return moved;
}
function freeDir(path) {
  if (!existsSync(path)) return path;
  for (let i = 2; ; i++) if (!existsSync(`${path} ${i}`)) return `${path} ${i}`;
}
function placeAt(path, bytes, gap = " ") {
  const dot = path.lastIndexOf(".") > path.lastIndexOf(sep) ? path.lastIndexOf(".") : path.length;
  for (let i = 1; ; i++) {
    const at = i === 1 ? path : `${path.slice(0, dot)}${gap}${i}${path.slice(dot)}`;
    const wanted = bytes(at);
    if (!existsSync(at)) {
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, wanted);
      return at;
    }
    if (readFileSync(at).equals(wanted)) return at;
  }
}
function everyFileIn(dir) {
  const found = [];
  const walk = (at, prefix) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
      if (entry.isDirectory()) walk(join(at, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile()) found.push(prefix + entry.name);
    }
  };
  walk(dir, "");
  return found;
}
function moveIntoPool(from, pool, spaceId) {
  const files = everyFileIn(from);
  const renamed = /* @__PURE__ */ new Map();
  for (const file of files.filter((f) => !/\.md$/i.test(f))) {
    const bytes = readFileSync(join(from, ...file.split("/")));
    const at = placeAt(join(pool, ...file.split("/")), () => bytes, "-");
    const now = relative(pool, at).split(sep).join("/");
    if (now !== file) renamed.set(file, now);
  }
  let moved = 0;
  for (const file of files.filter((f) => /\.md$/i.test(f))) {
    const parsed = parseNote(readFileSync(join(from, ...file.split("/")), "utf8"), file);
    let body = parsed.body;
    const dir = posix.dirname(file) === "." ? "" : posix.dirname(file);
    for (const picture of attachmentsIn(body)) {
      const to = renamed.get(posix.join(dir, picture));
      if (!to) continue;
      const next = posix.relative(dir || ".", to);
      body = body.split(`(${picture})`).join(`(${next})`).split(`(<${picture}>)`).join(`(<${next}>)`).split(`(${encodeURI(picture)})`).join(`(${encodeURI(next)})`);
    }
    const text = (at) => {
      const kept = parsed.frontMatter === false ? { noName: true, noDescription: true } : { extra: parsed.extra, noName: parsed.noName, noDescription: parsed.noDescription, tight: parsed.tight };
      const sameFile = relative(pool, at).split(sep).join("/") === file;
      const shape = { ...kept, pinned: parsed.pinned, spaces: [spaceId], noName: kept.noName && sameFile };
      return Buffer.from(noteText(parsed.name, parsed.description, body, true, shape));
    };
    placeAt(join(pool, ...file.split("/")), text);
    moved++;
  }
  return moved;
}
function setSpaces(note, spaces) {
  const parsed = parseNote(readFileSync(note.path, "utf8"), note.file);
  const kept = parsed.frontMatter === false ? { noName: true, noDescription: true } : { extra: parsed.extra, noName: parsed.noName, noDescription: parsed.noDescription, tight: parsed.tight };
  writeFileSync(note.path, noteText(parsed.name, parsed.description, parsed.body, true, { ...kept, pinned: parsed.pinned, spaces }));
}
function unshareSpace(host, spaceId) {
  let changed = 0;
  for (const note of notesIn(globalDir(host))) {
    if (note.spaces === "all" || !note.spaces.includes(spaceId)) continue;
    try {
      setSpaces(note, note.spaces.filter((id) => id !== spaceId));
      changed++;
    } catch {
    }
  }
  return changed;
}
var spacesWithNotes = (host) => host.chats().filter((chat) => chat.parentId === void 0 && hasSpaceNotes(chat));
var bodyOf = (note) => parsedAt(note.path, note.file).body;
var safeBody = (note) => {
  try {
    return bodyOf(note);
  } catch {
    return "";
  }
};
function find(notes, name) {
  const wanted = oneLine(name).toLowerCase();
  return notes.find((note) => note.name.toLowerCase() === wanted) ?? notes.find((note) => note.file.toLowerCase() === `${slugOf(wanted)}.md`) ?? notes.find((note) => baseOf(note.file).toLowerCase() === wanted);
}
function saveNote(host, chatId, input, replacing, sameName = "replace", exact = false) {
  const name = oneLine(input.name);
  if (!name) throw new Error("A note needs a name");
  if (name.length > MAX_NAME) throw new Error(`A note's name is at most ${MAX_NAME} characters`);
  const description = oneLine(input.description);
  if (description.length > MAX_DESCRIPTION) throw new Error(`A note's description is one line of at most ${MAX_DESCRIPTION} characters`);
  const slug = slugOf(name);
  if (!slug) throw new Error("A note's name needs a letter or digit");
  const space = chainOf(host, chatId)[0];
  if (!space) throw new Error(`Unknown chat "${chatId}"`);
  const asked = input.scope === "global" || input.scope === "all" ? "global" : input.scope === "space" ? "space" : hasSpaceNotes(space) ? "space" : "global";
  const scope = input.spaces ? scopeOf(input.spaces) : replacing ? replacing.scope : asked;
  if (!input.spaces && !replacing && scope === "space" && !hasSpaceNotes(space)) {
    throw new Error(`${space.name} has no space of its own; save the note for all spaces`);
  }
  const notes = notesFor(host, chatId);
  const pool = notesIn(globalDir(host));
  const target = replacing ?? (sameName === "replace" ? notes.find((n) => n.scope === scope && n.name.toLowerCase() === name.toLowerCase()) : void 0);
  const spaces = input.spaces ?? target?.spaces ?? (scope === "global" ? "all" : [space.id]);
  const keepsFile = !!target && target.name === name;
  const folder = target ? target.folder ?? "" : folderName(input.folder);
  let file = keepsFile ? target.file : `${folder ? `${folder}/` : ""}${slug}.md`;
  const existing = pool.find((note) => note.key === `global:${file}`);
  if (existing && existing.key !== target?.key) {
    const reached = notes.some((note) => note.key === existing.key) && existing.scope === scope;
    if (reached) {
      const where = scope === "global" ? "for all spaces" : "in this space";
      if (existing.name.toLowerCase() !== name.toLowerCase()) {
        throw new Error(`"${name}" would share the file ${file} with the note "${existing.name}" ${where}: pick another name`);
      }
      if (sameName === "refuse") throw new Error(`A note named "${existing.name}" already exists ${where}: pick another name`);
    } else file = freeFile(pool, file);
  }
  const key = `global:${file}`;
  const before = target ? readShape(target) : void 0;
  const shape = {
    ...before,
    spaces,
    pinned: input.pinned ?? target?.pinned ?? false,
    // The name line stays left out only while the file (or its heading) still names the note.
    noName: !!before?.noName && (baseOf(file) === name || keepsFile && target.name === name)
  };
  const text = noteText(name, description, String(input.body ?? ""), exact, shape);
  host.storage.write(file, text);
  if (replacing && replacing.key !== key) removeNote(host, replacing);
  const saved2 = notesIn(globalDir(host)).find((note) => note.key === key);
  if (!saved2) throw new Error("The note was saved but can't be read back");
  return saved2;
}
function freeFile(pool, file) {
  const taken = new Set(pool.map((note) => note.file.toLowerCase()));
  const stem = file.replace(/\.md$/i, "");
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}.md`.toLowerCase())) return `${stem}-${i}.md`;
}
function folderName(folder) {
  const parts = (folder ?? "").split("/").map((part) => part.trim()).filter(Boolean);
  if (parts.some((part) => part.startsWith(".") || /[\\:]/.test(part))) throw new Error(`"${folder}" isn't a folder a note can be made in`);
  return parts.join("/");
}
function readShape(note) {
  try {
    const parsed = parseNote(readFileSync(note.path, "utf8"), note.file);
    if (parsed.frontMatter === false) return { noName: true, noDescription: true };
    return { extra: parsed.extra, noName: parsed.noName, noDescription: parsed.noDescription, tight: parsed.tight };
  } catch {
    return {};
  }
}
function removeNote(host, note) {
  host.storage.remove(note.file);
}
function freeName(notes, scope, base = "Untitled") {
  const taken = new Set(notes.filter((n) => n.scope === scope).flatMap((n) => [n.file.toLowerCase(), n.name.toLowerCase()]));
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!taken.has(`${slugOf(name)}.md`) && !taken.has(name.toLowerCase())) return name;
  }
}
var closestTo = (notes, label) => {
  const wanted = label.toLowerCase();
  const slug = slugOf(label);
  return notes.find((note) => slug && note.file.toLowerCase() === `${slug}.md`) ?? notes.find((note) => wanted && (note.name.toLowerCase().includes(wanted) || wanted.includes(note.name.toLowerCase())));
};
function noteToDelete(notes, name, scope) {
  const wantedScope = scope === "all" ? "global" : scope;
  const scoped = wantedScope === "global" || wantedScope === "space";
  const wanted = scoped ? notes.filter((note) => note.scope === wantedScope) : notes;
  const label = oneLine(name);
  const exact = wanted.filter((note) => note.name.toLowerCase() === label.toLowerCase());
  if (exact.length > 1) throw new Error(`More than one note is named "${label}" (one for all spaces, one for this space): say which with scope`);
  if (exact[0]) return exact[0];
  const closest = closestTo(notes, label);
  const hint = closest ? `; the closest is "${closest.name}" (${closest.scope === "global" ? "all spaces" : "space"})` : "";
  throw new Error(`No note named "${label}"${scoped ? ` in ${wantedScope === "global" ? "notes for all spaces" : "this space\u2019s notes"}` : ""}${hint}; list_notes lists them`);
}
function fuzzyMatches(text, query) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return false;
  const t = text.toLowerCase();
  let at = 0;
  for (const ch of q) {
    at = t.indexOf(ch, at);
    if (at < 0) return false;
    at++;
  }
  return true;
}
function searchNotes(notes, query, body = bodyOf, fuzzy = false) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return notes;
  const whole = words.join(" ");
  const starts = [];
  const named = [];
  const inText = [];
  const loose = [];
  for (const note of notes) {
    const head = `${note.name}
${note.description}`.toLowerCase();
    if (words.every((w) => head.includes(w))) (note.name.toLowerCase().startsWith(whole) ? starts : named).push(note);
    else {
      let text = "";
      try {
        text = body(note).toLowerCase();
      } catch {
      }
      if (words.every((w) => head.includes(w) || text.includes(w))) inText.push(note);
      else if (fuzzy && fuzzyMatches(note.name, whole)) loose.push(note);
    }
  }
  return [...starts, ...named, ...inText, ...loose];
}
function snippetOf(text, query, max = 90) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return void 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const lower = line.toLowerCase();
    const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0));
    if (!Number.isFinite(at)) continue;
    const start = Math.max(0, at - 30);
    const cut = line.slice(start, start + max);
    return `${start > 0 ? "\u2026" : ""}${cut}${start + max < line.length ? "\u2026" : ""}`;
  }
  return void 0;
}
var linkTarget = (inner) => inner.split("|")[0].split("#")[0].trim();
var CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|`[^`\n]*`/gm;
var withoutCode = (text) => text.replace(CODE, "");
function outsideCode(text, edit) {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(CODE)) {
    out += edit(text.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return out + edit(text.slice(last));
}
function linksIn(text) {
  const found = [];
  for (const match of withoutCode(text).matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
    const target = linkTarget(match[1]);
    if (target && !found.includes(target)) found.push(target);
  }
  return found;
}
function tagsIn(text) {
  const found = [];
  for (const match of withoutCode(text).matchAll(/(?:^|[\s(])#([\p{L}\p{N}_\-/]+)/gmu)) {
    const tag = match[1];
    if (!/^\d+$/.test(tag) && !found.includes(tag)) found.push(tag);
  }
  return found;
}
function frontMatterTags(extra) {
  const found = [];
  const add = (tag) => {
    const clean = tag.trim().replace(/^["']|["']$/g, "").replace(/^#/, "");
    if (clean && !found.includes(clean)) found.push(clean);
  };
  let inTags = false;
  for (const line of extra ?? []) {
    const field = /^(tags?)\s*:\s*(.*)$/i.exec(line);
    if (field) {
      inTags = true;
      for (const tag of field[2].replace(/^\[|\]$/g, "").split(/[,\s]+/)) add(tag);
      continue;
    }
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (inTags && item) add(item[1]);
    else if (!/^\s/.test(line)) inTags = false;
  }
  return found;
}
var indexes = /* @__PURE__ */ new WeakMap();
function linkIndexOf(notes) {
  let index = indexes.get(notes);
  if (index) return index;
  index = { byName: /* @__PURE__ */ new Map(), byFile: /* @__PURE__ */ new Map(), byBase: /* @__PURE__ */ new Map() };
  const add = (map, key, i) => {
    const list = map.get(key);
    if (list) list.push(i);
    else map.set(key, [i]);
  };
  notes.forEach((note, i) => {
    const own = note.file.toLowerCase();
    add(index.byName, note.name.toLowerCase(), i);
    add(index.byFile, own, i);
    add(index.byBase, baseOf(own), i);
  });
  indexes.set(notes, index);
  return index;
}
function resolveLink(notes, target) {
  const wanted = target.trim().toLowerCase();
  const { byName: byName3, byFile, byBase } = linkIndexOf(notes);
  const hits = [...byName3.get(wanted) ?? [], ...byFile.get(`${wanted}.md`) ?? [], ...byFile.get(`${slugOf(target)}.md`) ?? [], ...byBase.get(wanted) ?? []];
  if (!hits.length) return void 0;
  hits.sort((a, b) => a - b);
  return notes[hits.find((i) => notes[i].scope === "space") ?? hits[0]];
}
function backlinksOf(notes, to, body = bodyOf) {
  return notes.filter((note) => {
    if (note.key === to.key) return false;
    try {
      return linksIn(body(note)).some((target) => resolveLink(notes, target)?.key === to.key);
    } catch {
      return false;
    }
  });
}
function relink(text, points, to) {
  return outsideCode(
    text,
    (part) => part.replace(/\[\[([^[\]\n]+)\]\]/g, (whole, inner) => {
      if (!points(linkTarget(inner))) return whole;
      const cut = inner.search(/[|#]/);
      return `[[${to}${cut < 0 ? "" : inner.slice(cut)}]]`;
    })
  );
}
function relinkEverywhere(host, from, to, savedKey) {
  const others = notesIn(globalDir(host)).filter((n) => n.key !== savedKey && n.key !== from.key);
  const view = (spaceId) => {
    const seen = [...others.filter((n) => showsIn(n, spaceId)), from];
    const global = seen.filter((n) => n.scope === "global").sort(byName);
    return [...global, ...seen.filter((n) => n.scope === "space").sort(byName)];
  };
  const groups = spacesWithNotes(host).filter((space) => showsIn(from, space.id)).map((space) => view(space.id));
  const spaceIds = new Set(spacesWithNotes(host).map((space) => space.id));
  const reachedBySpace = (n) => n.spaces === "all" || n.spaces.some((id) => spaceIds.has(id));
  groups.push(view(void 0).filter((n) => n.key === from.key || !reachedBySpace(n)));
  const handled = /* @__PURE__ */ new Set();
  const changed = /* @__PURE__ */ new Set();
  for (const notes of groups) {
    for (const note of notes) {
      if (note.key === from.key || note.key === savedKey || handled.has(note.path)) continue;
      handled.add(note.path);
      let text;
      try {
        text = readFileSync(note.path, "utf8");
      } catch {
        continue;
      }
      const head = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[0] ?? "";
      const body = text.slice(head.length);
      const next = relink(body, (target) => resolveLink(notes, target)?.key === from.key, to);
      if (next === body) continue;
      writeFileSync(note.path, head + next);
      changed.add(note.path);
    }
  }
  return changed.size;
}
function mentionsOf(notes, to, body = bodyOf) {
  if (to.name.trim().length < 3) return [];
  const escaped = to.name.trim().replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  const name = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu");
  return notes.filter((note) => {
    if (note.key === to.key) return false;
    try {
      const text = body(note);
      if (linksIn(text).some((target) => resolveLink(notes, target)?.key === to.key)) return false;
      return name.test(withoutCode(text).replace(/\[\[[^\]\n]*\]\]/g, " "));
    } catch {
      return false;
    }
  });
}
var spaceSlug = (name) => name.trim().toLowerCase().replace(/\s+/g, "-");
function parseQuery(query) {
  const parsed = { text: "", tags: [], paths: [], spaces: [] };
  const words = [];
  for (const word of query.split(/\s+/).filter(Boolean)) {
    const filter = /^(tag|path|in):(.+)$/i.exec(word);
    const kind = filter?.[1].toLowerCase();
    if (filter) (kind === "tag" ? parsed.tags : kind === "in" ? parsed.spaces : parsed.paths).push(filter[2].replace(/^#/, "").toLowerCase());
    else if (/^#[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*$/u.test(word)) parsed.tags.push(word.slice(1).toLowerCase());
    else words.push(word);
  }
  parsed.text = words.join(" ");
  return parsed;
}
function passesFilters(note, tags, query) {
  const own = tags.map((t) => t.toLowerCase());
  const file = note.file.toLowerCase();
  return query.tags.every((tag) => own.some((t) => t === tag || t.startsWith(`${tag}/`))) && query.paths.every((path) => file.includes(path));
}
function tagsOf(note) {
  try {
    const parsed = parsedAt(note.path, note.file);
    return [.../* @__PURE__ */ new Set([...frontMatterTags(parsed.extra), ...tagsIn(parsed.body)])];
  } catch {
    return [];
  }
}
var DAILY_DIR = "Daily";
var TEMPLATES_DIR = "Templates";
var dayName = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
var templatesIn = (notes) => notes.filter((note) => note.folder === TEMPLATES_DIR || note.folder?.startsWith(`${TEMPLATES_DIR}/`)).sort(byName);
function fillTemplate(text, title, at) {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return text.replace(/\{\{\s*(title|date|time)\s*\}\}/gi, (_, key) => ({ title, date: dayName(at), time })[key.toLowerCase()]);
}
function editedBody(body, edit) {
  let text = body;
  if (edit.old !== void 0) {
    const old = String(edit.old);
    if (!old) throw new Error("old must be some text from the note");
    const at = text.indexOf(old);
    if (at < 0) throw new Error("old isn\u2019t in the note: read_note it and copy the passage exactly");
    if (text.indexOf(old, at + 1) >= 0) throw new Error("old is in the note more than once: include more of the lines around it");
    text = text.slice(0, at) + String(edit.new ?? "") + text.slice(at + old.length);
  }
  if (edit.append !== void 0 && String(edit.append)) {
    text = `${text.replace(/\n*$/, "")}${text.trim() ? "\n" : ""}${String(edit.append).replace(/\n*$/, "")}
`;
  }
  return text;
}
function hitsIn(note, query, maxHits = 3, maxChars = 200) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return bodyOf(note).split("\n").filter((line) => words.some((w) => line.toLowerCase().includes(w))).slice(0, maxHits).map((line) => line.length > maxChars ? `${line.slice(0, maxChars - 1)}\u2026` : line);
}
var wordCount = (text) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0;
function importFolder(from, to) {
  const source = realOf(resolve(from));
  if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error(`No folder at ${from}`);
  const target = resolve(to);
  const realTarget = realOf(target);
  const inside = (a, b) => a === b || a.startsWith(b + sep);
  if (inside(realTarget, source) || inside(source, realTarget)) throw new Error("Pick a folder outside the notes folder");
  const result = { notes: 0, attachments: 0, skipped: 0, written: [] };
  let seen = 0;
  const walk = (at, depth) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (seen >= MAX_FILES) return;
      if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) walk(path, depth + 1);
        continue;
      }
      const note = /\.md$/i.test(entry.name);
      if (!entry.isFile() || !note && !ATTACHMENT.test(entry.name)) continue;
      seen++;
      const rel = relative(source, path);
      let dest = join(target, rel);
      if (existsSync(dest)) {
        if (readFileSync(dest).equals(readFileSync(path))) {
          result.skipped++;
          continue;
        }
        dest = freePath(dest);
      }
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(path, dest);
      if (note) {
        result.notes++;
        result.written.push(dest);
      } else result.attachments++;
    }
  };
  walk(source, 0);
  return result;
}
function realOf(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
function freePath(path) {
  const dot = path.lastIndexOf(".");
  for (let i = 2; ; i++) {
    const next = `${path.slice(0, dot)} ${i}${path.slice(dot)}`;
    if (!existsSync(next)) return next;
  }
}
function headingsIn(text) {
  const found = [];
  let fence;
  text.split("\n").forEach((raw, i) => {
    const open = /^\s{0,3}(```|~~~)/.exec(raw)?.[1];
    if (open) {
      if (!fence) fence = open;
      else if (open === fence) fence = void 0;
      return;
    }
    if (fence) return;
    const match = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    if (!match || !match[2].trim()) return;
    found.push({ level: match[1].length, text: match[2].replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/[*_`~]+/g, "").trim(), line: i + 1 });
  });
  return found;
}
function wordRanges(text, query) {
  const lower = text.toLowerCase();
  const ranges = [];
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) ranges.push([at, at + word.length]);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}
function fuzzyRanges(text, query) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const t = text.toLowerCase();
  const ranges = [];
  let at = 0;
  for (const ch of q) {
    at = t.indexOf(ch, at);
    if (at < 0) return [];
    ranges.push([at, at + 1]);
    at++;
  }
  return ranges;
}
function linkMention(text, name) {
  const escaped = name.trim().replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  if (name.trim().length < 3) return text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu");
  let done = false;
  return outsideCode(text, (part) => {
    if (done) return part;
    const skip = /\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+/g;
    let out = "";
    let last = 0;
    const scan = (piece) => {
      if (done) return piece;
      const match = pattern.exec(piece);
      if (!match) return piece;
      done = true;
      const link = match[0] === name.trim() ? `[[${name.trim()}]]` : `[[${name.trim()}|${match[0]}]]`;
      return piece.slice(0, match.index) + link + piece.slice(match.index + match[0].length);
    };
    for (const m of part.matchAll(skip)) {
      out += scan(part.slice(last, m.index)) + m[0];
      last = m.index + m[0].length;
    }
    return out + scan(part.slice(last));
  });
}
var PASTED_PICTURE = /^attachments\/[A-Za-z0-9-]{1,80}\.(png|jpg|jpeg|gif|webp)$/;
function attachmentsIn(text) {
  const found = [];
  for (const match of withoutCode(text).matchAll(/!\[[^\]\n]*\]\(<?(attachments\/[^)\s>]+)>?\)/g)) {
    let path;
    try {
      path = decodeURI(match[1]);
    } catch {
      continue;
    }
    if (!path.split("/").includes("..") && !found.includes(path)) found.push(path);
  }
  return found;
}

// src/list-sort.ts
var SORT_FILE = ".list-sort.json";
var byDate = (value, label) => ({ value, label, asc: "Oldest first", desc: "Newest first", first: "desc" });
var byName2 = (value = "name", label = "Name") => ({ value, label, asc: "A to Z", desc: "Z to A", first: "asc" });
var saved = (host) => {
  try {
    const parsed = JSON.parse(host.storage.read(SORT_FILE) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};
function orderOf(host, list, options, fallback) {
  const order = saved(host)[list];
  const known = options.some((o) => o.value === order?.by) && (order?.direction === "asc" || order?.direction === "desc");
  return known ? { by: order.by, direction: order.direction } : fallback;
}
function saveOrder(host, list, options, value) {
  const v = value;
  if (!v || !options.some((o) => o.value === v.by) || v.direction !== "asc" && v.direction !== "desc") return;
  host.storage.write(SORT_FILE, `${JSON.stringify({ ...saved(host), [list]: { by: v.by, direction: v.direction } })}
`);
}
var sortView = (options, order, action) => ({
  type: "sort",
  value: order.by,
  direction: order.direction,
  action,
  options
});
function sortRows(rows, order, keys, lead) {
  const key = keys[order.by];
  if (!key) return rows;
  const sign = order.direction === "asc" ? 1 : -1;
  const empty = (k) => k === void 0 || k === "";
  const sorted = rows.filter((row) => !lead?.(row)).map((row, i) => ({ row, i, k: key(row) })).sort((a, b) => {
    if (empty(a.k) || empty(b.k)) return empty(a.k) === empty(b.k) ? a.i - b.i : empty(a.k) ? 1 : -1;
    const c = typeof a.k === "number" && typeof b.k === "number" ? a.k - b.k : String(a.k).localeCompare(String(b.k), void 0, { sensitivity: "base", numeric: true });
    return c * sign || a.i - b.i;
  }).map((s) => s.row);
  return lead ? [...rows.filter(lead), ...sorted] : sorted;
}

// src/index.ts
var MAX_HIT_NOTES = 20;
var KNOWN_VERSIONS = 8;
var PREFS = ".prefs.json";
var NOTE_SORTS = [byName2("title", "Name"), byDate("created", "Created"), byDate("edited", "Last changed")];
var UNTITLED = "Untitled";
var MAX_TITLE = 60;
var RENAME_OPEN = "rename-open";
var NOTE_ACTIONS = ["today", "template", "write", "keep", "jump", "picture", "link-mention", RENAME_OPEN, "describe", "cancel", "described", "pin", "sharing", "share", "shared", "context", "reveal"];
var EDITOR_SENT = ["write", "keep", "picture"];
var LOOKING = ["search", "tag", "sort-notes", "rows"];
var RENAME_ROW = "rename-row";
var MAX_LISTED = 200;
var OUTLINE_MIN_HEADINGS = 3;
var MAX_TEMPLATES = 10;
var DAILY_TEMPLATE = "daily";
var MAX_PICTURE_BASE64 = Math.ceil(10 * 1024 * 1024 * 4 / 3) + 4;
function noteWatcher(onChange, intervalMs = 2e3) {
  const watched = /* @__PURE__ */ new Map();
  let timer;
  const signature = (dir) => {
    try {
      return filesIn(dir).map((file) => {
        const stat = statSync2(join2(dir, file));
        return `${file}:${stat.size}:${stat.mtimeMs}`;
      }).sort().join("\n");
    } catch {
      return "";
    }
  };
  const check = () => {
    const owners = /* @__PURE__ */ new Set();
    for (const [dir, entry] of watched) {
      const now = signature(dir);
      if (now === entry.seen) continue;
      entry.seen = now;
      owners.add(entry.owner);
    }
    for (const owner of owners) onChange(owner);
  };
  const stopIfIdle = () => {
    if (watched.size || !timer) return;
    clearInterval(timer);
    timer = void 0;
  };
  return {
    add(dir, owner) {
      if (watched.has(dir)) return;
      watched.set(dir, { owner, seen: signature(dir) });
      if (timer) return;
      timer = setInterval(check, intervalMs);
      timer.unref?.();
    },
    // Takes in a change Kothar made itself, so it isn't reported back as one from outside.
    seen() {
      for (const [dir, entry] of watched) entry.seen = signature(dir);
    },
    // Stops watching what belongs to the owner: a space that was deleted.
    forget(owner) {
      for (const [dir, entry] of watched) if (entry.owner === owner) watched.delete(dir);
      stopIfIdle();
    },
    closeAll() {
      watched.clear();
      stopIfIdle();
    }
  };
}
var lineWidthOf = (values) => values.lineWidth === "narrow" || values.lineWidth === "full" ? values.lineWidth : "medium";
var textSizeOf = (values) => values.textSize === "small" || values.textSize === "large" ? values.textSize : "normal";
var liveSpacesOf = (host, note) => note.spaces === "all" ? [] : note.spaces.map((id) => host.chat(id)).filter((space) => hasSpaceNotes(space) && !space.archived).sort((a, b) => a.name.localeCompare(b.name, void 0, { sensitivity: "base", numeric: true }));
function whereLabel(host, note) {
  if (note.spaces === "all") return "All spaces";
  const names = liveSpacesOf(host, note).map((space) => space.name);
  return names.length ? names.join(" \xB7 ") : "Not shared";
}
var whereKeys = (host, note) => {
  if (note.spaces === "all") return ["all"];
  const slugs = liveSpacesOf(host, note).map((space) => spaceSlug(space.name));
  return slugs.length ? slugs : ["none"];
};
function inSpaces(keys, spaces) {
  return spaces.every((space) => space === "all" || space === "none" ? keys.includes(space) : keys.includes(space) || keys.includes("all"));
}
function sharedLabel(host, note, own) {
  if (note.spaces === "all") return "All spaces";
  const live = note.spaces.filter((id) => hasSpaceNotes(host.chat(id)));
  if (!live.length) return "Not shared";
  if (live.length > 1) return `Shared with ${live.length} spaces`;
  return live[0] === own ? "This space" : host.chat(live[0])?.name ?? "Not shared";
}
var listedNote = (note) => ({ name: note.name, description: note.description, scope: note.scope, path: note.path, tags: tagsOf(note) });
var filteredBy = (notes, input, query = parseQuery("")) => {
  const tags = [...query.tags, ...typeof input.tag === "string" && input.tag.trim() ? [input.tag.trim().replace(/^#/, "").toLowerCase()] : []];
  const folder = typeof input.folder === "string" ? input.folder.trim().replace(/^\/+|\/+$/g, "").toLowerCase() : "";
  return notes.filter((note) => {
    const inFolder = !folder || (note.folder ?? "").toLowerCase() === folder || (note.folder ?? "").toLowerCase().startsWith(`${folder}/`);
    return inFolder && passesFilters(note, tagsOf(note), { ...query, tags });
  });
};
var errorText = (error) => error instanceof Error ? error.message : String(error);
function deletedLine(name, linkedFrom) {
  const quoted = linkedFrom.map((n) => `\u201C${n}\u201D`);
  if (!quoted.length) return `Deleted \u201C${name}\u201D`;
  const who = quoted.length <= 2 ? quoted.join(" and ") : `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} more`;
  return `Deleted \u201C${name}\u201D. ${who} still ${quoted.length === 1 ? "links" : "link"} to it`;
}
function titleFrom(body) {
  const first = body.split("\n").find((line2) => line2.trim()) ?? "";
  const plain = first.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "").replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]+/g, "").replace(/[\\/:]/g, " ");
  const line = oneLine(plain);
  if (line.length <= MAX_TITLE) return line;
  const cut = line.slice(0, MAX_TITLE);
  return cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : MAX_TITLE).trim();
}
function createNotesExtension({ pollMs = 2e3, now = () => Date.now() } = {}) {
  const states = /* @__PURE__ */ new Map();
  const stateOf = (chatId) => {
    let state = states.get(chatId);
    if (!state) states.set(chatId, state = { query: "", fresh: true });
    return state;
  };
  const known = /* @__PURE__ */ new Map();
  const know = (path, text) => {
    const list = (known.get(path) ?? []).filter((t) => t !== text);
    list.push(text);
    known.set(path, list.slice(-KNOWN_VERSIONS));
  };
  let hostOf;
  const watcher = noteWatcher((owner) => {
    const host = hostOf;
    if (!host) return;
    if (owner === "global") return host.refresh();
    for (const chat of host.chats()) {
      if (chainOf(host, chat.id)[0]?.id !== owner) continue;
      try {
        host.refresh(chat.id);
      } catch {
      }
    }
  }, pollMs);
  const watchFor = (host) => {
    hostOf = host;
    watcher.add(globalDir(host), "global");
  };
  const sortOf = (host) => {
    try {
      const sort = JSON.parse(host.storage.read(PREFS) ?? "{}").sort;
      return SORTS.includes(sort) ? sort : "edited";
    } catch {
      return "edited";
    }
  };
  const noteOrder = (host) => {
    const before = sortOf(host);
    return orderOf(host, "notes", NOTE_SORTS, { by: before, direction: before === "title" ? "asc" : "desc" });
  };
  const ordered = (notes, order) => sortRows(sortNotes(notes, "title"), order, { edited: (n) => n.edited || void 0, created: (n) => n.created || void 0, title: (n) => n.name });
  const lookup = (host, notes) => {
    const bodies = new Map(notes.map((note) => [note.key, safeBody(note)]));
    const tagged = new Map(
      notes.map((note) => {
        let extra;
        try {
          extra = parsedAt(note.path, note.file).extra;
        } catch {
        }
        return [note.key, [.../* @__PURE__ */ new Set([...frontMatterTags(extra), ...tagsIn(bodies.get(note.key))])]];
      })
    );
    const where = new Map(notes.map((note) => [note.key, whereKeys(host, note)]));
    const names = new Map(notes.map((note) => [note.key, note.spaces === "all" ? "All spaces" : liveSpacesOf(host, note).map((space) => space.name).join("\n")]));
    const matching = (query) => {
      const parsed = parseQuery(query);
      const searchable = (note) => [bodies.get(note.key), ...tagged.get(note.key).map((tag) => `#${tag}`), names.get(note.key)].join("\n");
      const matched = searchNotes(notes, parsed.text, searchable, true).filter(
        (note) => passesFilters(note, tagged.get(note.key), parsed) && inSpaces(where.get(note.key), parsed.spaces)
      );
      return { parsed, matched };
    };
    return { bodies, tagged, where, matching };
  };
  const suggestions = (host, notes, tagged, where) => {
    const tagCounts = /* @__PURE__ */ new Map();
    for (const tags of tagged.values()) for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    const spaces = spacesOf2(host).map((space) => ({ value: spaceSlug(space.name), label: space.name })).filter((space, i, all) => all.findIndex((s) => s.value === space.value) === i).sort((a, b) => a.label.localeCompare(b.label, void 0, { sensitivity: "base", numeric: true }));
    const named = new Set([...where.values()].flat());
    const count = (slug) => slug === "all" || slug === "none" || named.has(slug) ? notes.filter((note) => inSpaces(where.get(note.key), [slug])).length : 0;
    return [
      {
        prefix: "#",
        options: [...tagCounts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([tag, n]) => ({ value: tag, count: n }))
      },
      {
        prefix: "in:",
        options: [
          { value: "all", label: "All spaces", count: count("all") },
          ...spaces.map((space) => ({ ...space, count: count(space.value) })),
          { value: "none", label: "Not shared", count: count("none") }
        ].filter((option) => option.count)
      }
    ];
  };
  const spacesOf2 = (host) => spacesWithNotes(host).filter((space) => !space.archived);
  const ownOf = (host, chat) => {
    const own = chainOf(host, chat.id)[0];
    return hasSpaceNotes(own) ? own : void 0;
  };
  const reachOf = (host, chat, note) => {
    const here = notesFor(host, chat.id);
    if (!note || here.some((n) => n.key === note.key)) return here;
    const space = liveSpacesOf(host, note)[0];
    return space ? notesFor(host, space.id) : allNotes(host);
  };
  const row = (host, note, open, sort, snippet, query = "") => {
    const time = sort === "created" ? note.created : note.edited;
    const detail = sort !== "title" && time ? host.time.ago(time, now()) : void 0;
    const hint = [note.description, note.folder && `In ${note.folder}`].filter(Boolean).join("\n");
    const words = wordRanges(note.name, query);
    const marks = query.trim() ? words.length ? words : fuzzyRanges(note.name, query) : [];
    return {
      key: note.key,
      label: note.name,
      selected: note.key === open,
      action: { name: "open", value: note.key },
      ...detail && { detail },
      ...hint && { hint },
      ...marks.length && { marks },
      ...snippet && { excerpt: { text: snippet, marks: wordRanges(snippet, query) } }
    };
  };
  const side = (chat, host, notes, state) => {
    const own = ownOf(host, chat);
    const spaceNotes = !!own;
    const order = noteOrder(host);
    const sort = order.by;
    const { bodies, tagged, where, matching } = lookup(host, notes);
    const { parsed, matched } = matching(state.query);
    const searching = !!parsed.text;
    const shown = searching ? matched : ordered(matched, order);
    const snippet = (note) => {
      if (!searching) return void 0;
      const words = parsed.text.toLowerCase().split(/\s+/).filter(Boolean);
      if (words.every((w) => note.name.toLowerCase().includes(w))) return void 0;
      return snippetOf(bodies.get(note.key), parsed.text);
    };
    const filtered = searching || !!parsed.tags.length || !!parsed.paths.length || !!parsed.spaces.length;
    const pinned = filtered ? [] : shown.filter((note) => note.pinned);
    const rest = shown.filter((note) => !pinned.includes(note));
    const rowOf = (note) => {
      const item = row(host, note, state.open, sort, snippet(note), parsed.text);
      return { ...item, detail: [whereLabel(host, note), item.detail].filter(Boolean).join(" \xB7 "), rename: { value: note.name } };
    };
    const drawn = state.allRows ? rest : rest.slice(0, MAX_LISTED);
    const cut = rest.length - drawn.length;
    const listing = { type: "list", label: "Notes", items: drawn.map(rowOf), rename: RENAME_ROW, ...filtered && { empty: "Nothing matches" } };
    const showAll = cut ? [
      {
        type: "row",
        children: [{ type: "button", label: `Show all ${rest.length.toLocaleString("en-US")}`, variant: "ghost", action: { name: "rows", value: true }, hint: "Or search to find one" }]
      }
    ] : [];
    const query = oneLine(state.query);
    const offerNew = query && query === oneLine(parsed.text) && query.length <= MAX_NAME && !notes.some((note) => note.name.toLowerCase() === query.toLowerCase());
    const templates = templatesIn(notesFor(host, chat.id));
    const scopeFor = spaceNotes ? "space" : "global";
    const into = spaceNotes ? "this space" : "all spaces";
    const more = {
      type: "actions",
      label: "Note actions",
      items: [
        ...spaceNotes ? [{ label: "New note for all spaces", action: { name: "new", value: "global" } }, { type: "divider" }] : [],
        ...templates.slice(0, MAX_TEMPLATES).map((t) => ({
          label: `New from \u201C${t.name}\u201D`,
          action: { name: "template", value: t.key },
          hint: `From ${t.folder}/`
        })),
        ...templates.length ? [{ type: "divider" }] : [],
        {
          label: "Import folder\u2026",
          action: { name: "import" },
          pick: { kind: "folder", title: `Import a folder of Markdown notes into ${into}` },
          hint: "An Obsidian vault or a Bear export"
        },
        { label: "Import from path\u2026", action: { name: "importing" } },
        { label: "Show folder", action: { name: "folder" } }
      ]
    };
    return {
      type: "stack",
      gap: "normal",
      children: [
        {
          type: "row",
          justify: "between",
          children: [
            {
              type: "row",
              children: [
                {
                  type: "button",
                  label: "New note",
                  variant: offerNew ? "normal" : "primary",
                  action: { name: "new", value: scopeFor },
                  hint: spaceNotes ? "In this space" : "For every space"
                },
                { type: "button", label: "Today", variant: "ghost", action: { name: "today" }, hint: `Today\u2019s note, in ${DAILY_DIR}/ in ${into}` }
              ]
            },
            more
          ]
        },
        {
          type: "row",
          children: [
            {
              type: "search",
              key: `${chat.id}:${state.opens ?? 0}`,
              value: state.query,
              placeholder: "Search, #tag, in:space",
              action: "search",
              submit: "go",
              // Opening the popup goes to the search box, unless a note was opened for typing (a link, a new note).
              autofocus: !state.open || !!state.quiet,
              suggest: suggestions(host, notes, tagged, where)
            },
            // While searching, the best matches lead, so there's no order to pick.
            ...searching ? [] : [sortView(NOTE_SORTS, order, "sort-notes")]
          ]
        },
        ...importForm(state, into),
        ...offerNew ? [
          {
            type: "button",
            label: `New note \u201C${query}\u201D`,
            variant: "primary",
            action: { name: "create", value: { name: query, scope: scopeFor } }
          }
        ] : [],
        ...state.deleted ? [
          {
            type: "row",
            justify: "between",
            children: [
              { type: "text", text: deletedLine(state.deleted.name, state.deleted.linkedFrom), tone: "muted", small: true },
              { type: "button", label: "Undo", variant: "ghost", action: { name: "undo" }, hint: `Brings \u201C${state.deleted.name}\u201D back` }
            ]
          }
        ] : [],
        ...state.notice ? [{ type: "text", text: state.notice.text, tone: state.notice.tone, small: true }] : [],
        ...pinned.length ? [
          { type: "heading", text: "Pinned", hint: "Pinned notes stay on top" },
          { type: "list", label: "Pinned", items: pinned.map((note) => rowOf(note)), rename: RENAME_ROW }
        ] : [],
        listing,
        ...showAll
      ]
    };
  };
  const importForm = (state, into) => state.importing ? [
    {
      type: "form",
      key: "import",
      fields: [{ name: "path", label: `Folder to import into ${into}`, placeholder: "~/Notes", mono: true }],
      submit: { label: "Import", action: "import" },
      cancel: { label: "Cancel", action: { name: "cancel-import" } }
    }
  ] : [];
  const inContext = (host, chat, note) => {
    const space = chainOf(host, chat.id)[0];
    if (!hasSpaceNotes(space)) return void 0;
    const real = (path) => {
      try {
        return realpathSync2(path);
      } catch {
        return path;
      }
    };
    return space.files.map(real).includes(real(note.path));
  };
  const sharingList = (host, note, ownId) => {
    const all = note.spaces === "all";
    return {
      type: "stack",
      gap: "normal",
      children: [
        {
          type: "row",
          justify: "between",
          children: [
            { type: "heading", text: "Shared with" },
            { type: "button", label: "Done", variant: "primary", action: { name: "shared" } }
          ]
        },
        { type: "text", text: "Agents in these spaces can read it. Home sees every note.", tone: "muted", small: true },
        {
          type: "list",
          label: "Shared with",
          grouped: true,
          items: [
            {
              key: "all",
              label: "All spaces",
              description: "New spaces too",
              button: { label: "All spaces", switch: true, pressed: all, action: { name: "share", value: "all" } }
            },
            ...spacesOf2(host).map((space) => ({
              key: space.id,
              label: space.name,
              ...space.id === ownId && { badges: [{ text: "This space", tone: "muted" }] },
              button: { label: space.name, switch: true, pressed: all || note.spaces.includes(space.id), action: { name: "share", value: space.id } }
            }))
          ]
        }
      ]
    };
  };
  const main = (host, chat, note, state, notes, values) => {
    if (!note) {
      if (notes.length) return { type: "empty", title: "Pick a note", text: "Or make a new one with New note." };
      return {
        type: "empty",
        title: "No notes yet",
        text: "Write one, or import a folder of Markdown notes from Actions.",
        action: { type: "button", label: "New note", action: { name: "new", value: ownOf(host, chat) ? "space" : "global" } }
      };
    }
    const context = inContext(host, chat, note);
    const own = chainOf(host, chat.id)[0];
    const ownId = hasSpaceNotes(own) ? own.id : void 0;
    const shared = sharedLabel(host, note, ownId);
    const body = bodyOf(note);
    know(note.path, body);
    const words = wordCount(body);
    const edited = note.edited ? `Edited ${host.time.agoSentence(note.edited, now())}` : "";
    const meta = [edited, `${words} ${words === 1 ? "word" : "words"}`].filter(Boolean).join(" \xB7 ");
    const about = [
      note.description,
      [note.folder, note.pinned && "Pinned"].filter(Boolean).join(" \xB7 "),
      meta
    ].filter(Boolean).join("\n");
    const header = {
      type: "row",
      justify: "between",
      children: [
        // Renamed in place: F2 or a double-click on it, or Rename in its ⋯.
        { type: "heading", text: note.name, rename: RENAME_OPEN, ...about && { hint: about } },
        {
          type: "row",
          children: [
            // Where the note shows; it opens the list of spaces to share it with.
            { type: "button", label: shared, variant: "ghost", action: { name: "sharing", value: note.key } },
            {
              type: "menu",
              label: `More for ${note.name}`,
              items: [
                ...context === void 0 ? [] : [
                  {
                    label: context ? "In context" : "Add to context",
                    disabled: context,
                    action: { name: "context", value: note.key },
                    hint: "Its agents get it in full"
                  }
                ],
                { label: note.pinned ? "Unpin" : "Pin", action: { name: "pin", value: note.key } },
                { label: "Rename", rename: RENAME_OPEN },
                { label: note.description ? "Edit description\u2026" : "Add description\u2026", action: { name: "describe" } },
                { label: "Show in Finder", action: { name: "reveal", value: note.key }, hint: note.path },
                { type: "divider" },
                { label: "Delete", action: { name: "delete", value: note.key }, danger: true }
              ]
            }
          ]
        }
      ]
    };
    if (state.sharing === note.key) return { type: "stack", gap: "normal", children: [header, sharingList(host, note, ownId)] };
    const describe = [
      ...state.renameError ? [{ type: "text", text: state.renameError, tone: "error" }] : [],
      ...state.describing ? [
        ...state.describing.error ? [{ type: "text", text: state.describing.error, tone: "error" }] : [],
        {
          type: "form",
          key: `describe:${note.key}`,
          fields: [{ name: "description", label: "Description", value: note.description, placeholder: "One line, optional" }],
          submit: { label: "Save", action: "described" },
          cancel: { label: "Cancel", action: { name: "cancel" } }
        }
      ] : []
    ];
    const reach = reachOf(host, chat, note);
    const backlinks = backlinksOf(reach, note, safeBody);
    const mentions = mentionsOf(reach, note, safeBody);
    const headings = headingsIn(body);
    const outline = headings.length >= OUTLINE_MIN_HEADINGS ? [
      {
        type: "card",
        title: "Outline",
        // Folded, so the note's text comes first; one click shows its headings.
        open: false,
        children: [
          {
            type: "list",
            label: "Outline",
            items: headings.map((h, i) => ({
              key: `${i}:${h.line}`,
              // Deeper headings sit further in.
              label: `${"\u2003".repeat(Math.max(0, h.level - headings.reduce((min, x) => Math.min(min, x.level), 6)))}${h.text}`,
              action: { name: "jump", value: h.line }
            }))
          }
        ]
      }
    ] : [];
    return {
      type: "stack",
      gap: "normal",
      children: [
        header,
        ...describe,
        ...outline,
        {
          type: "editor",
          key: state.doc ?? note.key,
          text: body,
          change: "write",
          links: "link",
          tags: "tag",
          label: note.name,
          placeholder: "Start typing. The first line names the note. [[Another note]] links, #tag tags",
          autofocus: !state.describing && !state.quiet,
          completions: [...new Set(reach.filter((n) => n.key !== note.key).map((n) => n.name))].sort((a, b) => a.localeCompare(b)),
          keep: "keep",
          // Pictures sit beside the note, in attachments/; pasted ones are saved there.
          files: dirname2(note.path),
          paste: "picture",
          width: lineWidthOf(values),
          size: textSizeOf(values),
          ...state.jump && { jump: state.jump }
        },
        // Links to the note, folded under the text so it comes first, and only when there are any.
        ...backlinks.length ? [
          {
            type: "card",
            title: "Linked from",
            open: false,
            badges: [{ text: String(backlinks.length), tone: "muted", hint: "Notes with a [[link]] to this one" }],
            children: [{ type: "list", label: "Linked from", items: backlinks.map((n) => row(host, n, void 0, "title")) }]
          }
        ] : [],
        ...mentions.length ? [
          {
            type: "card",
            title: "Mentioned in",
            open: false,
            badges: [{ text: String(mentions.length), tone: "muted", hint: `Notes that name \u201C${note.name}\u201D without a [[link]]` }],
            children: [
              {
                type: "list",
                label: "Mentioned in",
                items: mentions.map((n) => ({
                  ...row(host, n, void 0, "title", snippetOf(safeBody(n), note.name), note.name),
                  button: { label: "Link", action: { name: "link-mention", value: n.key }, hint: `Make its first mention a [[link]] to \u201C${note.name}\u201D` }
                }))
              }
            ]
          }
        ] : []
      ]
    };
  };
  const keepCopy = (chatId, host, notes, note, body, state) => {
    const copy = saveNote(
      host,
      chatId,
      { name: freeName(notes, note.scope, `${note.name} (changed outside)`.slice(0, MAX_NAME)), description: note.description, body, scope: note.scope, spaces: note.spaces },
      void 0,
      "refuse",
      true
    );
    state.notice = { text: `\u201C${note.name}\u201D changed outside Kothar while you typed. That version is kept as \u201C${copy.name}\u201D.`, tone: "warning" };
  };
  const openNote = (state, key) => {
    state.open = key;
    state.doc = key;
    delete state.jump;
    delete state.describing;
    delete state.auto;
    delete state.quiet;
    delete state.sharing;
  };
  return {
    id: "notes",
    name: "Notes",
    summary: "Your own notes, in a popup over the chat",
    docs: "https://kothar.sh/docs/extensions/notes/",
    description: "Your notes, as in Obsidian or Apple Notes: Markdown files, each shared with every space, some or none, in a popup over the chat (\u2318\u21E7N) with search, pins, tags, [[links]] and a live-preview editor. Agents read and write them with tools when you ask; nothing goes into their prompts.",
    enabledByDefault: true,
    // How an open note reads, as Obsidian's readable line length and font size. A change shows at once in an open popup.
    settings: [
      {
        key: "lineWidth",
        label: "Text width",
        description: "How wide a note\u2019s text runs: a narrow or medium column in the middle, or the full width.",
        type: "select",
        options: [
          { value: "narrow", label: "Narrow" },
          { value: "medium", label: "Medium" },
          { value: "full", label: "Full" }
        ],
        default: "medium"
      },
      {
        key: "textSize",
        label: "Text size",
        description: "How large a note\u2019s text is.",
        type: "select",
        options: [
          { value: "small", label: "Small" },
          { value: "normal", label: "Default" },
          { value: "large", label: "Large" }
        ],
        default: "normal"
      }
    ],
    onSettingsChanged(_changed, { host }) {
      host.refresh();
    },
    tools: [
      {
        name: "list_notes",
        description: "Lists the user\u2019s notes this chat can reach: the ones shared with all spaces and with its space (in Home, every note), with each one\u2019s description, scope (global: all spaces), file and tags. tag and folder narrow it. Use when the user mentions their notes.",
        inputSchema: {
          type: "object",
          properties: {
            tag: { type: "string", description: "Only notes with this tag (or one under it, as ops covers ops/oncall)" },
            folder: { type: "string", description: "Only notes in this sub-folder of the notes folder, such as Daily" }
          }
        },
        offered: () => true,
        run: (input, { caller, host }) => filteredBy(notesFor(host, caller.id), input).map(listedNote)
      },
      {
        name: "search_notes",
        description: "Searches the user\u2019s notes this chat can reach (shared with all spaces or this space) for words, in names, descriptions and text, and gives the matching notes with a few matching lines each. tag:x (or #x) and path:x in the query filter, as in Obsidian. read_note reads one in full.",
        inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1 } }, required: ["query"] },
        offered: () => true,
        run({ query }, { caller, host }) {
          const parsed = parseQuery(oneLine(query));
          return searchNotes(filteredBy(notesFor(host, caller.id), {}, parsed), parsed.text).slice(0, MAX_HIT_NOTES).map((note) => ({ ...listedNote(note), lines: parsed.text ? hitsIn(note, parsed.text) : [] }));
        }
      },
      {
        name: "read_note",
        description: "Reads one of the user\u2019s notes in full, by name.",
        inputSchema: { type: "object", properties: { name: { type: "string", minLength: 1 } }, required: ["name"] },
        offered: () => true,
        run({ name }, { caller, host }) {
          const note = find(notesFor(host, caller.id), name);
          if (!note) throw new Error(`No note named "${oneLine(name)}"; list_notes lists them`);
          return `${note.name}${note.description ? `: ${note.description}` : ""}
${note.path}

${bodyOf(note)}`;
        }
      },
      {
        name: "write_note",
        description: `Saves one of the user\u2019s notes, only when the user asks. Replaces a note of the same name; a name that would share another note\u2019s file is refused. A new note: scope "space" (the default) shares it with this space alone; "global" (or "all") with every space. Home has no space: its new notes are for every space. A note that's there keeps the spaces it's shared with (the user changes those in the Notes popup). description is one optional line about it. To add to a note or change part of it, use edit_note instead.`,
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: MAX_NAME },
            description: { type: "string", maxLength: MAX_DESCRIPTION },
            body: { type: "string" },
            scope: { type: "string", enum: ["space", "global", "all"] },
            folder: { type: "string", description: "A sub-folder for a new note, such as Daily; a note already there stays put" }
          },
          required: ["name", "body"]
        },
        offered: () => true,
        run(input, { caller, host }) {
          const before = notesFor(host, caller.id);
          const saved2 = saveNote(host, caller.id, input);
          host.refresh();
          return { saved: listedNote(saved2), replaced: !!before.find((note) => note.key === saved2.key) };
        }
      },
      {
        name: "edit_note",
        description: 'Changes part of one of the user\u2019s notes, only when the user asks, without rewriting the rest: old (a passage copied exactly from read_note, found once) is replaced by new, and/or append is added at the end, as for "add this to my log". The name must be the note\u2019s exact name (letter case aside); scope picks one when both have a note of that name.',
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1 },
            old: { type: "string", minLength: 1 },
            new: { type: "string" },
            append: { type: "string", minLength: 1 },
            scope: { type: "string", enum: ["space", "global", "all"] }
          },
          required: ["name"]
        },
        offered: () => true,
        run(input, { caller, host }) {
          if (input.old === void 0 && input.append === void 0) throw new Error("Give old and new, or append");
          if (input.old !== void 0 && input.new === void 0) throw new Error("Give new: the text that replaces old");
          const note = noteToDelete(notesFor(host, caller.id), input.name, input.scope);
          const body = editedBody(bodyOf(note), input);
          const saved2 = saveNote(host, caller.id, { name: note.name, description: note.description, body, scope: note.scope }, note, "replace", true);
          host.refresh();
          return { saved: listedNote(saved2) };
        }
      },
      {
        name: "delete_note",
        description: 'Deletes one of the user\u2019s notes, by name, only when the user asks. Reaches the notes shared with this space (a subagent: its space\u2019s) and with all spaces; a deleted note goes from every space it was shared with. The name must be the note\u2019s exact name (letter case aside). scope ("space", or "global" for all spaces) picks one when both have a note of that name.',
        inputSchema: {
          type: "object",
          properties: { name: { type: "string", minLength: 1 }, scope: { type: "string", enum: ["space", "global", "all"] } },
          required: ["name"]
        },
        offered: () => true,
        run({ name, scope }, { caller, host }) {
          const note = noteToDelete(notesFor(host, caller.id), name, scope);
          removeNote(host, note);
          host.refresh();
          return { deleted: listedNote(note) };
        }
      }
    ],
    panels: [
      {
        id: "notes",
        title: "Notes",
        icon: "note",
        placement: "popup",
        shortcut: "Mod+Shift+N",
        launcher: true,
        render(chat, { host, values }) {
          watchFor(host);
          const state = stateOf(chat.id);
          const notes = allNotes(host);
          if (state.fresh) {
            delete state.fresh;
            const own = ownOf(host, chat);
            const here = own ? notes.filter((note) => showsIn(note, own.id)) : notes;
            const recent = sortNotes(here.length ? here : notes, "edited")[0];
            if (recent) {
              openNote(state, recent.key);
              state.quiet = true;
            }
          }
          const open = notes.find((note) => note.key === state.open);
          if (state.open && !open) {
            delete state.open;
            delete state.doc;
            delete state.describing;
            delete state.auto;
          }
          return {
            type: "split",
            side: side(chat, host, notes, state),
            main: main(host, chat, open, state, notes, values),
            // A note the popup reopened by itself (quiet) leaves the list first when narrow.
            open: !!open && !state.quiet
          };
        },
        // Opened from its launcher or keys: the search starts empty and the last note shows quietly, as on a first look.
        onOpen(chat) {
          const state = stateOf(chat.id);
          state.query = "";
          state.opens = (state.opens ?? 0) + 1;
          delete state.deleted;
          delete state.notice;
          delete state.describing;
          delete state.importing;
          delete state.allRows;
          delete state.sharing;
          if (state.open) state.quiet = true;
        },
        async onAction(action, chat, { host }) {
          const state = stateOf(chat.id);
          const as = chat.id;
          const own = ownOf(host, chat);
          const spaceNotes = !!own;
          const notes = allNotes(host);
          const noteOf = (key) => {
            const note = notes.find((n) => n.key === key);
            if (!note) throw new Error("That note is gone");
            return note;
          };
          const renameNote = (note, fields) => {
            const name = oneLine(fields.name);
            const reach = reachOf(host, chat, note);
            const body = relink(bodyOf(note), (target) => resolveLink(reach, target)?.key === note.key, name);
            const saved2 = saveNote(host, as, { ...fields, body, scope: note.scope }, note, "refuse", true);
            if (state.open === note.key) {
              state.open = saved2.key;
              delete state.auto;
              if (body !== bodyOf(saved2)) state.doc = saved2.key;
            }
            if (saved2.name !== note.name) {
              const changed = relinkEverywhere(host, note, saved2.name, saved2.key);
              if (changed) state.notice = { text: `Updated links in ${changed} ${changed === 1 ? "note" : "notes"}`, tone: "muted" };
            }
          };
          delete state.fresh;
          delete state.renameError;
          if (!["write", ...LOOKING].includes(action.name)) delete state.notice;
          if (![...LOOKING, ...EDITOR_SENT, "undo"].includes(action.name)) delete state.deleted;
          if (NOTE_ACTIONS.includes(action.name)) delete state.quiet;
          switch (action.name) {
            case "search":
              state.query = String(action.value ?? "");
              return;
            case "open":
              openNote(state, noteOf(action.value).key);
              return;
            // Enter in the search box: the best match opens, or a note named as typed is made, as a quick switcher does.
            case "go": {
              const query = oneLine(action.value);
              state.query = String(action.value ?? "");
              if (!query) return;
              const { parsed, matched } = lookup(host, notes).matching(query);
              const best = (parsed.text ? matched : ordered(matched, noteOrder(host)))[0];
              if (best) {
                openNote(state, best.key);
                return;
              }
              if (query !== oneLine(parsed.text)) return;
              const made = saveNote(host, as, { name: query, body: "", scope: spaceNotes ? "space" : "global" }, void 0, "refuse", true);
              openNote(state, made.key);
              state.query = "";
              break;
            }
            // Today's note: opened if it's there, else made in Daily/, from Templates/Daily when there's one.
            case "today": {
              const scope = spaceNotes ? "space" : "global";
              const day = dayName(now());
              const found = notesFor(host, chat.id).find((n) => n.scope === scope && n.folder === DAILY_DIR && n.name === day);
              if (found) {
                openNote(state, found.key);
                return;
              }
              const template = templatesIn(notesFor(host, chat.id)).find((t) => t.name.toLowerCase() === DAILY_TEMPLATE);
              const body = template ? fillTemplate(safeBody(template), day, now()) : `# ${day}

`;
              const made = saveNote(host, as, { name: day, body, scope, folder: DAILY_DIR }, void 0, "refuse", true);
              openNote(state, made.key);
              state.query = "";
              break;
            }
            // A new note from a template, named after it and the day, with its {{title}} and {{date}} filled in.
            case "template": {
              const template = noteOf(action.value);
              const scope = spaceNotes ? "space" : "global";
              const name = freeName(notes, scope, `${template.name} ${dayName(now())}`.slice(0, MAX_NAME));
              const made = saveNote(host, as, { name, body: fillTemplate(safeBody(template), name, now()), scope }, void 0, "refuse", true);
              openNote(state, made.key);
              state.query = "";
              break;
            }
            case "new":
            case "create": {
              const asked = action.value ?? {};
              const scope = (action.name === "new" ? action.value : asked.scope) === "global" || !spaceNotes ? "global" : "space";
              const name = action.name === "create" ? oneLine(asked.name) : freeName(notes, scope, UNTITLED);
              const made = saveNote(host, as, { name, body: "", scope }, void 0, "refuse", true);
              openNote(state, made.key);
              if (action.name === "new") state.auto = made.key;
              state.query = "";
              break;
            }
            case "write": {
              const note = state.open ? notes.find((n) => n.key === state.open) : void 0;
              if (!note) return;
              const text = String(action.value ?? "");
              const onDisk = safeBody(note);
              const seen = known.get(note.path) ?? [];
              let conflict = false;
              if (onDisk !== text && seen.length && !seen.includes(onDisk)) {
                keepCopy(as, host, notes, note, onDisk, state);
                conflict = true;
              }
              let saved2 = saveNote(host, as, { name: note.name, description: note.description, body: text, scope: note.scope }, note, "refuse", true);
              know(saved2.path, text);
              if (state.auto === note.key) {
                const title = titleFrom(text);
                if (title && title !== note.name) {
                  try {
                    saved2 = saveNote(host, as, { name: title, description: note.description, body: text, scope: note.scope }, saved2, "refuse", true);
                    know(saved2.path, text);
                    state.open = saved2.key;
                    state.auto = saved2.key;
                  } catch {
                  }
                }
              }
              if (saved2.key === note.key && !conflict) return;
              break;
            }
            // "Keep mine" in the editor over a version changed elsewhere: that version is kept as a note of its own
            // first; the editor's text follows as a write.
            case "keep": {
              const note = state.open ? notes.find((n) => n.key === state.open) : void 0;
              const theirs = String(action.value ?? "");
              if (!note || !theirs.trim()) return;
              keepCopy(as, host, notes, note, theirs, state);
              break;
            }
            case "jump": {
              const line = Number(action.value);
              if (!Number.isInteger(line) || line < 1) return;
              state.jump = { key: `${now()}:${line}`, line };
              return;
            }
            // A picture pasted or dropped into the editor: saved beside the open note, in attachments/.
            case "picture": {
              const note = state.open ? notes.find((n) => n.key === state.open) : void 0;
              const { path, data } = action.value ?? {};
              if (!note) throw new Error("No note is open to save the picture with");
              if (typeof path !== "string" || !PASTED_PICTURE.test(path)) throw new Error("A pasted picture goes in attachments/, named by letters, digits and dashes");
              if (typeof data !== "string" || data.length > MAX_PICTURE_BASE64) throw new Error("That picture is too big (10 MB at most)");
              const file = join2(dirname2(note.path), ...path.split("/"));
              mkdirSync2(dirname2(file), { recursive: true });
              try {
                writeFileSync2(file, Buffer.from(data, "base64"), { flag: "wx" });
              } catch (error) {
                state.notice = { text: error.code === "EEXIST" ? `A picture named ${path} is already there; it shows instead` : errorText(error), tone: "error" };
                break;
              }
              return;
            }
            // One click on a mention of the open note in another note: its first mention becomes a [[link]].
            case "link-mention": {
              const open = noteOf(state.open);
              const other = noteOf(action.value);
              const text = readFileSync2(other.path, "utf8");
              const head = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[0] ?? "";
              const body = text.slice(head.length);
              const linked = linkMention(body, open.name);
              if (linked === body) return;
              writeFileSync2(other.path, head + linked);
              state.notice = { text: `Linked \u201C${other.name}\u201D to \u201C${open.name}\u201D`, tone: "muted" };
              break;
            }
            case "describe":
              state.describing = {};
              return;
            case "pin": {
              const note = noteOf(action.value);
              saveNote(host, as, { name: note.name, description: note.description, body: bodyOf(note), scope: note.scope, pinned: !note.pinned }, note, "refuse", true);
              break;
            }
            case "sharing":
              noteOf(action.value);
              state.sharing = String(action.value);
              return;
            // A switch in the open note's Shared with list. All spaces off leaves the space the popup is in (none in
            // Home); a space switched off while All spaces is on leaves every other space.
            case "share": {
              const note = notes.find((n) => n.key === state.sharing);
              if (!note) throw new Error("That note is gone");
              const here = own?.id;
              const spaces = spacesOf2(host).map((space) => space.id);
              let next;
              if (action.value === "all") next = note.spaces === "all" ? here ? [here] : [] : "all";
              else {
                const id = String(action.value);
                if (!spaces.includes(id)) throw new Error("That space is gone");
                const now2 = note.spaces === "all" ? spaces : note.spaces;
                next = now2.includes(id) ? now2.filter((x) => x !== id) : [...now2, id];
              }
              setSpaces(note, next);
              break;
            }
            // Done: the list of spaces closes, and the note's text shows again.
            case "shared":
              delete state.sharing;
              break;
            case "reveal":
              await host.reveal(noteOf(action.value).path);
              return;
            case "folder": {
              const dir = globalDir(host);
              mkdirSync2(dir, { recursive: true });
              await host.reveal(dir);
              return;
            }
            // The note joins the space's context files, as the user adding it in Context does; a subagent's space too.
            case "context":
              host.addContextFile(chat.id, noteOf(action.value).path);
              return;
            // A #tag clicked in a note: the search narrows to it, joining what's there. In a narrow popup the list
            // shows, with the note still open behind it.
            case "tag": {
              const tag = String(action.value ?? "").trim().replace(/^#/, "");
              if (!tag || /\s/.test(tag)) return;
              const words = state.query.split(/\s+/).filter(Boolean);
              if (!parseQuery(state.query).tags.includes(tag.toLowerCase())) state.query = [`#${tag}`, ...words].join(" ");
              state.opens = (state.opens ?? 0) + 1;
              state.quiet = true;
              return;
            }
            case "rows":
              state.allRows = !!action.value;
              return;
            case "sort-notes":
              saveOrder(host, "notes", NOTE_SORTS, action.value);
              break;
            // A [[link]] clicked in the editor: its note opens, made first if there's none, in this space (all spaces
            // for Home), as Obsidian does.
            case "link": {
              const target = oneLine(action.value);
              if (!target) return;
              const found = resolveLink(reachOf(host, chat, notes.find((n) => n.key === state.open)), target);
              if (found) {
                openNote(state, found.key);
                return;
              }
              const made = saveNote(host, as, { name: target, body: "" }, void 0, "refuse", true);
              openNote(state, made.key);
              break;
            }
            case "cancel":
              delete state.describing;
              return;
            case "described": {
              const { description } = action.value ?? {};
              const note = noteOf(state.open);
              try {
                renameNote(note, { name: note.name, description });
                delete state.describing;
              } catch (error) {
                state.describing = { error: errorText(error) };
                return;
              }
              break;
            }
            // The open note renamed in place from its heading: its description kept. A clash shows under the heading.
            case RENAME_OPEN: {
              const note = noteOf(state.open);
              const name = oneLine(action.value);
              if (!name || name === note.name) return;
              try {
                renameNote(note, { name, description: note.description });
              } catch (error) {
                state.renameError = errorText(error);
              }
              break;
            }
            // A row renamed in place in the list: a new name, its description kept. A clash shows as a notice.
            case RENAME_ROW: {
              const { key, text } = action.value ?? {};
              const note = noteOf(key);
              const name = oneLine(text);
              if (!name || name === note.name) return;
              try {
                renameNote(note, { name, description: note.description });
              } catch (error) {
                state.notice = { text: errorText(error), tone: "error" };
              }
              break;
            }
            case "delete": {
              const note = noteOf(action.value);
              const linkedFrom = backlinksOf(reachOf(host, chat, note), note, safeBody).map((n) => n.name);
              state.deleted = { name: note.name, scope: note.scope, file: note.file, text: readFileSync2(note.path, "utf8"), linkedFrom };
              removeNote(host, note);
              if (state.open === action.value) {
                delete state.open;
                delete state.doc;
              }
              delete state.describing;
              break;
            }
            case "undo": {
              const gone = state.deleted;
              if (!gone) return;
              delete state.deleted;
              let file = gone.file;
              if (host.storage.read(file) !== void 0) {
                const free = freeName(allNotes(host), gone.scope, gone.name);
                file = `${slugOf(free)}.md`;
              }
              host.storage.write(file, gone.text);
              const back = allNotes(host).find((n) => n.file === file);
              if (back) openNote(state, back.key);
              break;
            }
            case "importing":
              state.importing = true;
              return;
            case "cancel-import":
              delete state.importing;
              return;
            case "import": {
              const raw = typeof action.value === "string" ? action.value : String(action.value?.path ?? "");
              const path = raw.trim().replace(/^~(?=$|\/)/, process.env.HOME ?? "~");
              if (!path) return;
              try {
                const result = importFolder(path, globalDir(host));
                const stamp = own ? [own.id] : void 0;
                if (stamp) {
                  for (const file of result.written) {
                    try {
                      setSpaces({ path: file, file }, stamp);
                    } catch {
                    }
                  }
                }
                delete state.importing;
                const parts = [`${result.notes} ${result.notes === 1 ? "note" : "notes"}`];
                if (result.attachments) parts.push(`${result.attachments} ${result.attachments === 1 ? "picture or file" : "pictures and files"}`);
                const skipped = result.skipped ? `; ${result.skipped} already here` : "";
                state.notice = { text: `Imported ${parts.join(" and ")}${skipped}`, tone: "muted" };
              } catch (error) {
                state.notice = { text: errorText(error), tone: "error" };
              }
              break;
            }
            default:
              throw new Error(`Unknown action "${action.name}"`);
          }
          watcher.seen();
          host.refresh();
        }
      }
    ],
    // onStop is only called for an extension that started.
    // Space notes from before sharing move into the one folder (it's checked again whenever notes are read).
    onStart({ host }) {
      migrateSpaceNotes(host);
    },
    onStop() {
      watcher.closeAll();
    },
    // A deleted space's notes stay: a note shared with it no longer is, and one shared with it alone is left shared
    // with no space (Home still sees it). Notes it still kept from before sharing move over first.
    onChatRemoved(chat, { host }) {
      states.delete(chat.id);
      if (chat.parentId !== void 0) return;
      try {
        migrateSpaceNotes(host);
      } catch {
      }
      if (unshareSpace(host, chat.id)) host.refresh();
    }
  };
}
var index_default = createNotesExtension();
export {
  DAILY_DIR,
  LEGACY_BACKUP,
  MAX_DESCRIPTION,
  MAX_LISTED,
  MAX_NAME,
  NOTES_DIR,
  PASTED_PICTURE,
  SORTS,
  TEMPLATES_DIR,
  allNotes,
  attachmentsIn,
  backlinksOf,
  bodyOf,
  byName,
  chainOf,
  createNotesExtension,
  dayName,
  index_default as default,
  deletedLine,
  editedBody,
  filesIn,
  fillTemplate,
  find,
  freeName,
  frontMatterTags,
  fuzzyMatches,
  fuzzyRanges,
  globalDir,
  hasSpaceNotes,
  headingsIn,
  hitsIn,
  importFolder,
  inSpaces,
  linkMention,
  linkTarget,
  linksIn,
  mentionsOf,
  migrateSpaceNotes,
  nameFromFile,
  noteText,
  noteToDelete,
  noteWatcher,
  notesFor,
  notesIn,
  oneLine,
  parseNote,
  parseQuery,
  parsedAt,
  passesFilters,
  relink,
  relinkEverywhere,
  removeNote,
  resolveLink,
  safeBody,
  saveNote,
  searchNotes,
  setSpaces,
  sharedLabel,
  showsIn,
  slugOf,
  snippetOf,
  sortNotes,
  spaceDir,
  spaceSlug,
  spacesWithNotes,
  tagsIn,
  tagsOf,
  templatesIn,
  titleFrom,
  unshareSpace,
  whereLabel,
  wordCount,
  wordRanges
};
