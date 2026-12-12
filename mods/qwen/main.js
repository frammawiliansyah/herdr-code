// Qwen Code as a panel on the right, in the style of the agent in Cursor: the chat streams in,
// what the agent reads, edits and runs shows as compact steps, edits come with a diff and the
// files it changed are listed at the end of its answer. Each space has its own chat.
// Qwen runs on the machine of the space, in the space's folder, with full access, using the
// login and settings it already has there. runner.sh starts it in the background and this mod
// reads its stream from a file, so a turn goes on when the panel or the app is closed.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, ScrollHandle, TextView } from "gpui-base";
import { appHome, checking, exec, readTextFile, run, setShared, settings, shared, spaces, theme } from "herdr";

const MAX_LINES = 40, MAX_WIDTH = 200;
const SUGGESTIONS = ["Explain this project", "Find bugs in the latest changes", "Write tests for the main code", "Summarize recent git history"];

const newId = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const base = (p) => (p ?? "").split("/").filter(Boolean).pop() || "~";
const lineCount = (s) => (typeof s === "string" && s ? s.split("\n").length : 0);
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

function toolText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => c?.text ?? "").join("\n");
  return content == null ? "" : JSON.stringify(content);
}

// What a tool call shows in its one line: a verb, what it works on, and for edits the +/- counts.
function describe(m) {
  const i = m.input ?? {};
  const path = i.file_path ?? i.absolute_path ?? i.path ?? "";
  switch (m.name) {
    case "read_file": return { verb: "Read", target: base(path), path };
    case "write_file": return { verb: m.created === false ? "Wrote" : "Created", target: base(path), path, add: lineCount(i.content), del: 0, file: true };
    case "edit": return { verb: "Edited", target: base(path), path, add: lineCount(i.new_string), del: lineCount(i.old_string), file: true, diff: true };
    case "run_shell_command": return { verb: "Ran", target: oneLine(i.command), command: true };
    case "grep_search": case "search_file_content": return { verb: "Searched", target: oneLine(i.pattern) };
    case "glob": return { verb: "Found files", target: oneLine(i.pattern) };
    case "list_directory": return { verb: "Listed", target: base(path) };
    case "web_fetch": return { verb: "Fetched", target: oneLine(i.url) };
    case "web_search": return { verb: "Searched the web", target: oneLine(i.query) };
    case "todo_write": return { verb: "Updated the plan", target: "", todos: Array.isArray(i.todos) ? i.todos : [] };
    default: {
      const first = Object.values(i).find((v) => typeof v === "string");
      return { verb: m.name ?? "tool", target: first ? oneLine(first) : "" };
    }
  }
}

const fresh = (sid) => ({
  sid, msgs: [], open: new Set(), lines: 0, live: "", think: "", thinkAt: 0, busy: false, alive: false,
  model: null, error: null, polling: false, sending: false, stick: true, itemCount: 0,
});

export default class Qwen extends View {
  init(_props, cx) {
    this.chats = new Map();
    this.c = fresh(newId());
    this.spaceId = null;
    this.where = { on: null, folder: "", name: "" };
    this.avail = {};
    this.models = [];
    this.loadingModels = false;
    this.effort = shared("qwen.effort") ?? {};
    this.pick = shared("qwen.model") || "auto";
    this.modelMenu = false;
    this.script = null;
    this.view = "chat";
    this.hist = [];
    this.mention = null;
    this.files = new Map();
    this.mentionSeq = 0;
    this.scroll = ScrollHandle.new();
    this.input = TextareaState.new({ placeholder: "Ask Qwen Code, @ to add files", rows: 2 });
    this.input.set_auto_grow(2, 8);
    this.focused = false;
    this.input.on("focus", () => { this.focused = true; });
    this.input.on("blur", () => { this.focused = false; });
    this.input.on("submit", (e, cx) => { if (!e?.shift) this.send(cx); });
    this.input.on("change", (_e, cx) => this.watchMention(cx));
    if (checking()) return;
    this.follow(cx);
    cx.timer.every(350, (cx) => { this.follow(cx); this.poll(cx); });
  }

  // ---- the space this panel follows ----

  follow(cx) {
    const s = spaces().find((x) => x.active);
    if (!s) return;
    const where = { on: s.machine ?? null, folder: s.folder || "", name: s.name ?? "" };
    if (s.id === this.spaceId) { this.where = where; return; }
    this.spaceId = s.id;
    const machineChanged = where.on !== this.where.on || !this.checked;
    this.where = where;
    this.mention = null;
    let c = this.chats.get(s.id);
    if (!c) {
      const saved = (shared("qwen.chats") ?? {})[s.id];
      c = fresh(saved ?? newId());
      // A chat from before a restart is read again from its file.
      if (saved) c.busy = true;
      this.chats.set(s.id, c);
    }
    this.c = c;
    this.input.set_value("");
    if (machineChanged) this.detect(cx);
    this.loadFiles(cx, false);
    cx.notify();
    if (c.busy) this.pollNow(cx);
  }

  remember() {
    if (this.spaceId) setShared("qwen.chats", { ...(shared("qwen.chats") ?? {}), [this.spaceId]: this.c.sid });
  }

  async runner(args, timeout = 30000) {
    if (!this.script) this.script = await readTextFile(`${appHome()}/mods/qwen/runner.sh`);
    if (!this.script) throw new Error("Cannot read mods/qwen/runner.sh");
    return exec("bash", ["-c", this.script, "qwen", ...args], { on: this.where.on, timeout });
  }

  detect(cx) {
    this.checked = true;
    const on = this.where.on;
    const key = on || "local";
    // Show the last known list right away, then refresh it in the background.
    const cached = (shared("qwen.models") ?? {})[key];
    this.models = Array.isArray(cached) ? cached : [];
    this.loadingModels = true;
    cx.spawn(async (cx) => {
      try {
        const r = await this.runner(["check"]);
        if (on === this.where.on) this.avail = { qwen: r.stdout.includes("qwen 1") };
        const m = await this.runner(["models"]);
        if (on === this.where.on) {
          this.models = m.stdout.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => { const [id, name, ctx, think, img, eff, def] = l.split("\t"); return { id, name: name || id, ctx: Number(ctx) || 0, think: think || "", img: img === "1", eff: eff ? eff.split(",") : [], def: def || "" }; });
          setShared("qwen.models", { ...(shared("qwen.models") ?? {}), [key]: this.models });
        }
      } catch (e) { this.c.error = String(e.message ?? e); }
      if (on === this.where.on) this.loadingModels = false;
      cx.notify();
    });
  }

  // ---- the model ----

  // "auto" is qwen's own automatic choice when this machine lists it, else qwen's default model.
  modelArg() {
    if (this.pick === "auto") return this.models.some((m) => m.id === "auto") ? "auto" : "";
    return this.models.some((m) => m.id === this.pick) ? this.pick : "";
  }

  // The thinking effort chosen for the model in use (only for models that list tiers).
  effortOf(m) {
    if (!m || !m.eff || m.eff.length < 2) return "";
    const got = this.effort[m.id];
    return got && m.eff.includes(got) ? got : m.def && m.eff.includes(m.def) ? m.def : m.eff[m.eff.length - 1];
  }

  effortArg() {
    const m = this.pick !== "auto" && this.models.find((x) => x.id === this.pick);
    return m ? this.effortOf(m) : "";
  }

  setEffort(id, level, cx) {
    this.effort = { ...this.effort, [id]: level };
    setShared("qwen.effort", this.effort);
    this.hold = true;
    cx.notify();
  }

  modelLabel() {
    const known = this.pick !== "auto" && this.models.find((m) => m.id === this.pick);
    if (known) return known.name.toLowerCase();
    const used = this.c.model;
    return used && used !== "auto" ? `auto (${used.toLowerCase()})` : "auto";
  }

  setModel(id, cx) {
    this.pick = id;
    this.modelMenu = false;
    this.hold = true;
    setShared("qwen.model", id);
    cx.notify();
  }

  // ---- talking to qwen ----

  newChat(cx) {
    this.c = fresh(newId());
    this.chats.set(this.spaceId, this.c);
    this.view = "chat";
    this.mention = null;
    this.remember();
    cx.notify();
    cx.timer.after(100, () => this.input.focus());
  }

  async send(cx, given) {
    const c = this.c;
    const text = (given ?? this.input.value()).trim();
    if (!text || c.busy || c.sending) return;
    if (this.avail.qwen === false) { c.error = `Qwen Code is not installed on ${this.where.on ?? "this computer"}`; cx.notify(); return; }
    c.sending = true; c.error = null; c.stick = true; c.busy = true;
    this.mention = null;
    this.modelMenu = false;
    this.input.set_value("");
    cx.timer.after(60, () => this.input.set_value(""));
    this.remember();
    cx.notify();
    try {
      const r = await this.runner(["start", c.sid, this.where.folder, text, this.modelArg(), this.effortArg()]);
      if (r.code !== 0) throw new Error((r.stdout.trim() || r.stderr.trim() || "Could not start").split("\n").pop());
    } catch (e) {
      c.error = String(e.message ?? e);
      c.busy = false;
    }
    c.sending = false;
    cx.notify();
    this.pollNow(cx);
  }

  async stop(cx) {
    try { await this.runner(["stop", this.c.sid]); } catch (e) { this.c.error = String(e.message ?? e); }
    this.pollNow(cx);
  }

  pollNow(cx) { cx.spawn(async (cx) => this.poll(cx)); }

  async poll(cx) {
    const c = this.c;
    if (c.polling || c.sending || !c.busy || this.view !== "chat") return;
    c.polling = true;
    try {
      const r = await this.runner(["read", c.sid, String(c.lines)], 20000);
      if (r.code === 0) this.ingest(c, r.stdout);
      else c.error = r.stderr.trim() || "Cannot read the chat";
    } catch (e) { c.error = String(e.message ?? e); }
    c.polling = false;
    cx.notify();
    if (c.stick && c === this.c) cx.timer.after(30, () => this.toEnd(cx));
  }

  atEnd() {
    const o = this.scroll.offset().y, v = this.scroll.viewport_size().height, h = this.scroll.content_size().height;
    return h <= v + 1 || o + v >= h - 40;
  }

  toEnd(cx) {
    this.scroll.scroll_to_item(Math.max(0, this.c.itemCount - 1));
    cx.notify();
  }

  ingest(c, out) {
    const nl = out.indexOf("\n");
    const head = (nl < 0 ? out : out.slice(0, nl)).split(" ");
    const rest = nl < 0 ? "" : out.slice(nl + 1);
    if (head[0] === "#missing") { c.busy = false; return; }
    c.alive = head[0] === "#running";
    const lines = rest.split("\n").filter(Boolean);
    c.lines += lines.length;
    if (c === this.c && this.view === "chat" && !this.atEnd()) c.stick = false;
    for (const l of lines) {
      try { this.apply(c, JSON.parse(l)); } catch { /* a partial or foreign line */ }
    }
    if (!c.alive && c.busy) { c.busy = false; c.live = ""; c.think = ""; }
  }

  tool(c, id) { return c.msgs.find((m) => m.k === "tool" && m.id === id); }

  apply(c, d) {
    switch (d.event ?? d.type) {
      case "herdr_user": c.msgs.push({ k: "user", text: d.text }); c.busy = true; return;
      case "herdr_error": c.msgs.push({ k: "error", text: d.text }); c.busy = false; c.live = ""; c.think = ""; return;
      case "herdr_stopped": c.msgs.push({ k: "note", text: "Stopped" }); c.busy = false; c.live = ""; c.think = ""; return;
      case "system": if (d.model) c.model = d.model; return;
      case "stream_event": {
        const e = d.event;
        if (e?.type === "message_start" && e.message?.model) c.model = e.message.model;
        else if (e?.type === "content_block_start" && e.content_block?.type === "thinking") { c.think = ""; c.thinkAt = Date.now(); }
        else if (e?.type === "content_block_delta") {
          if (e.delta?.type === "text_delta") c.live += e.delta.text ?? "";
          else if (e.delta?.type === "thinking_delta") c.think += e.delta.thinking ?? "";
        }
        return;
      }
      case "assistant":
        for (const b of d.message?.content ?? []) {
          if (b.type === "thinking" && b.thinking?.trim()) {
            c.msgs.push({ k: "think", text: b.thinking.trim(), secs: c.thinkAt ? Math.max(1, Math.round((Date.now() - c.thinkAt) / 1000)) : null });
            c.think = ""; c.thinkAt = 0;
          } else if (b.type === "text" && b.text?.trim()) { c.msgs.push({ k: "text", text: b.text.trim() }); c.live = ""; }
          else if (b.type === "tool_use") c.msgs.push({ k: "tool", id: b.id, name: b.name, input: b.input, output: "", state: "running" });
        }
        return;
      case "user":
        for (const b of d.message?.content ?? []) {
          if (b.type !== "tool_result") continue;
          const t = this.tool(c, b.tool_use_id);
          if (t) { t.output = toolText(b.content); t.state = b.is_error ? "failed" : "done"; }
        }
        return;
      case "result": {
        if (d.is_error) c.msgs.push({ k: "error", text: String(d.result ?? "Qwen reported an error") });
        const parts = [];
        if (d.duration_ms) parts.push(`${(d.duration_ms / 1000).toFixed(1)}s`);
        const tokens = d.usage?.total_tokens;
        if (tokens) parts.push(tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k tokens` : `${tokens} tokens`);
        if (parts.length) c.msgs.push({ k: "meta", text: parts.join("  -  ") });
        c.busy = false; c.live = ""; c.think = "";
        return;
      }
      default:
    }
  }

  // ---- history ----

  openHistory(cx) {
    this.view = "history";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await this.runner(["list"]);
        this.hist = r.stdout.split("\n").filter(Boolean).map((l) => { const [sid, cwd, created, title] = l.split("\t"); return { sid, cwd, created: Number(created), title }; });
      } catch (e) { this.c.error = String(e.message ?? e); }
      cx.notify();
    });
  }

  openChat(h, cx) {
    this.c = { ...fresh(h.sid), busy: true };
    this.chats.set(this.spaceId, this.c);
    this.view = "chat";
    this.remember();
    cx.notify();
    this.pollNow(cx);
  }

  removeChat(h, cx) {
    this.hist = this.hist.filter((x) => x.sid !== h.sid);
    cx.notify();
    this.runner(["remove", h.sid]).catch(() => {});
    if (h.sid === this.c.sid) this.newChat(cx);
  }

  // ---- @ mentions: paths of the project to add to the message ----

  mentionAt() {
    const text = this.input.value();
    const cursor = this.input.selected_range().start;
    const m = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, cursor));
    return m ? { query: m[2], start: cursor - m[2].length - 1, end: cursor } : null;
  }

  // The files of the folder are listed once and kept, so typing after @ filters them at once.
  loadFiles(cx, force) {
    const key = `${this.where.on ?? ""}:${this.where.folder}`;
    const have = this.files.get(key);
    if (!this.where.folder || (have && (have.busy || (!force && Date.now() - have.at < 30000)))) return have;
    const entry = have ?? { list: null, at: 0, busy: false };
    entry.busy = true;
    this.files.set(key, entry);
    cx.spawn(async (cx) => {
      try {
        const r = await this.runner(["filelist", this.where.folder], 20000);
        entry.list = r.stdout.split("\n").filter(Boolean).map((p) => ({ p, l: p.toLowerCase(), n: p.slice(p.lastIndexOf("/") + 1).toLowerCase() }));
        entry.at = Date.now();
      } catch { /* keep what was known */ }
      entry.busy = false;
      this.refilter();
      cx.notify();
    });
    return entry;
  }

  filter(list, query) {
    const q = query.toLowerCase();
    if (!q) return list.slice(0, 8).map((f) => f.p);
    const byName = [], byPath = [];
    for (const f of list) {
      if (f.n.includes(q)) byName.push(f.p);
      else if (f.l.includes(q)) byPath.push(f.p);
      if (byName.length >= 8) break;
    }
    return byName.concat(byPath).slice(0, 8);
  }

  refilter() {
    const m = this.mention;
    if (!m) return;
    const have = this.files.get(`${this.where.on ?? ""}:${this.where.folder}`);
    if (have && have.list) { m.items = this.filter(have.list, m.query); m.at = 0; m.loading = false; }
  }

  watchMention(cx) {
    const at = this.mentionAt();
    if (!at && this.mention?.pin && Date.now() - this.mention.pin < 500) return;
    if (!at) { if (this.mention) { this.mention = null; cx.notify(); } return; }
    if (this.mention && this.mention.query === at.query) { this.mention.start = at.start; this.mention.end = at.end; return; }
    const fresh = !this.mention;
    this.mention = { ...at, items: [], at: 0, loading: true };
    const have = this.loadFiles(cx, fresh);
    this.refilter();
    cx.notify();
  }

  pickMention(cx, i) {
    const m = this.mention;
    const path = m?.items[i ?? m.at];
    if (!m || !path) return;
    const text = this.input.value();
    const next = `${text.slice(0, m.start)}@${path} ${text.slice(m.end)}`;
    this.mention = null;
    this.input.set_value(next);
    cx.notify();
    cx.timer.after(40, () => { this.input.focus(); const pos = m.start + path.length + 2; this.input.set_selected_range({ start: pos, end: pos }); });
  }

  startMention(cx) {
    const text = this.input.value();
    const lead = text && !/\s$/.test(text) ? " " : "";
    const next = `${text}${lead}@`;
    this.input.set_value(next);
    this.input.focus();
    this.modelMenu = false;
    // Open the list right away; the caret is moved to the end a moment later.
    this.mention = { query: "", start: next.length - 1, end: next.length, items: [], at: 0, loading: true, pin: Date.now() };
    this.loadFiles(cx, true);
    this.refilter();
    cx.notify();
    cx.timer.after(60, () => { const n = this.input.value().length; this.input.set_selected_range({ start: n, end: n }); if (this.mentionAt()) this.watchMention(cx); });
  }

  // ---- opening a file the agent touched ----

  openFile(path, cx) {
    const space = spaces().find((s) => s.active);
    if (!space || !path) return;
    const opened = shared("editor.tabs") ?? {};
    const key = `${space.id}:${path}`;
    const tab = space.tabs.find((t) => t.id === opened[key]);
    if (tab) { run("tab.select", { id: tab.id }); return; }
    const before = new Set(space.tabs.map((t) => t.id));
    run("tab.new", { mod: "editor", props: { file: path, on: this.where.on }, name: base(path), space: space.id });
    cx.timer.after(700, () => {
      const t = spaces().find((s) => s.id === space.id)?.tabs.find((x) => !before.has(x.id));
      if (t) setShared("editor.tabs", { ...(shared("editor.tabs") ?? {}), [key]: t.id });
    });
  }

  // ---- drawing ----

  iconButton(id, file, tip, onClick, size = 26) {
    const t = theme();
    return h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(7).cursor_pointer().tooltip(tip)
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick)
      .child(svg(file).size(14));
  }

  codeBlock(body, t, font) {
    const lines = body.split("\n");
    const shown = lines.slice(0, MAX_LINES).map((l) => clip(l, MAX_WIDTH));
    return v_flex().w_full().p(8).rounded(7).bg(t.background).border_1().border_color(t.border).font_family(font.font_family).text_size(11.5)
      .children(shown.map((l) => div().child(l || " ")))
      .when(lines.length > MAX_LINES, (el) => el.child(div().pt(4).text_color(t.dim).child(`${lines.length - MAX_LINES} more lines`)));
  }

  diffBlock(i, t, font) {
    const rows = [];
    const add = (text, sign, color, bg) => text.split("\n").slice(0, MAX_LINES).forEach((l) => rows.push(div().px(4).rounded(3).bg(bg).text_color(color).child(`${sign} ${clip(l, MAX_WIDTH)}`)));
    if (typeof i.old_string === "string" && i.old_string) add(i.old_string, "-", t.ansi1, t.ansi1 + "1c");
    if (typeof i.new_string === "string" && i.new_string) add(i.new_string, "+", t.ansi2, t.ansi2 + "1c");
    return v_flex().w_full().p(6).gap(1).rounded(7).bg(t.background).border_1().border_color(t.border).font_family(font.font_family).text_size(11.5).children(rows);
  }

  counts(info, t) {
    if (!info.file) return null;
    return h_flex().flex_none().gap(5).text_size(11.5).font_family(settings().font_family)
      .child(div().text_color(t.ansi2).child(`+${info.add}`))
      .when(info.del > 0, (el) => el.child(div().text_color(t.ansi1).child(`-${info.del}`)));
  }

  toolRow(m, i, t, font, cx) {
    const c = this.c;
    const info = describe(m);
    const open = c.open.has(i);
    const running = m.state === "running";
    const output = (m.output ?? "").trim();
    const expandable = Boolean(info.diff || output || info.command || info.file);
    const accent = m.state === "failed" ? t.ansi1 : t.dim;
    return v_flex().id(`tool-${i}`).w_full().min_w(0)
      .child(h_flex().id(`toolhead-${i}`).h(24).gap(6).items_center().rounded(6).px(4)
        .when(expandable, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => { if (c.open.has(i)) c.open.delete(i); else c.open.add(i); cx.notify(); }))
        .child(running
          ? svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)
          : svg(open ? "mods/qwen/chevron-down.svg" : "mods/qwen/chevron.svg").size(11).flex_none().text_color(accent))
        .child(div().flex_none().text_size(12).text_color(accent).child(info.verb))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(m.state === "failed" ? t.ansi1 : t.foreground).when(Boolean(info.command || info.file), (x) => x.font_family(font.font_family)).child(info.target))
        .child(this.counts(info, t) ?? div()))
      .when(open, (el) => el.child(v_flex().pl(20).pt(2).pb(4).gap(6)
        .when(Boolean(info.diff), (e) => e.child(this.diffBlock(m.input, t, font)))
        .when(info.command, (e) => e.child(this.codeBlock(clip(`$ ${m.input?.command ?? ""}${output ? `\n${output}` : ""}`, 4000), t, font)))
        .when(!info.diff && !info.command && Boolean(output), (e) => e.child(this.codeBlock(clip(output, 3000), t, font)))
        .when(Boolean(info.file && info.path), (e) => e.child(h_flex().id(`open-${i}`).h(22).px(8).rounded(6).items_center().cursor_pointer().self_start()
          .text_size(11.5).text_color(t.accent).hover((s) => s.bg(t.hover)).on_click(() => this.openFile(info.path, cx)).child("Open file")))));
  }

  todoCard(m, i, t) {
    const todos = describe(m).todos;
    return v_flex().w_full().p(10).gap(5).rounded(8).border_1().border_color(t.border).bg(t.raised)
      .child(div().text_size(11.5).font_semibold().text_color(t.dim).child("Plan"))
      .children(todos.map((x) => h_flex().gap(8).items_start().text_size(12.5)
        .child(div().mt(4).w(8).h(8).flex_none().rounded(4).border_1().border_color(x.status === "completed" ? t.ansi2 : t.dim).bg(x.status === "completed" ? t.ansi2 : t.raised))
        .child(div().flex_1().min_w(0).text_color(x.status === "completed" ? t.dim : t.foreground).child(x.content ?? x.activeForm ?? ""))));
  }

  thinkRow(m, i, t, cx) {
    const c = this.c;
    const open = c.open.has(i);
    return v_flex().id(`think-${i}`).w_full().min_w(0)
      .child(h_flex().id(`thinkhead-${i}`).h(24).gap(6).items_center().rounded(6).px(4).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => { if (c.open.has(i)) c.open.delete(i); else c.open.add(i); cx.notify(); })
        .child(svg(open ? "mods/qwen/chevron-down.svg" : "mods/qwen/chevron.svg").size(11).flex_none().text_color(t.dim))
        .child(div().text_size(12).text_color(t.dim).child(m.secs ? `Thought for ${m.secs}s` : "Thought")))
      .when(open, (el) => el.child(div().pl(20).pr(4).pb(4).text_size(12).text_color(t.dim).child(clip(m.text, 3000))));
  }

  // The files changed in one turn, with their line counts; a click opens the file.
  summary(edits, t, font, key, cx) {
    const files = [...edits.entries()];
    const add = files.reduce((n, [, e]) => n + e.add, 0), del = files.reduce((n, [, e]) => n + e.del, 0);
    return v_flex().w_full().rounded(8).border_1().border_color(t.border).bg(t.raised).overflow_hidden()
      .child(h_flex().h(28).px(10).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().flex_1().text_color(t.dim).child(`${files.length} ${files.length === 1 ? "file" : "files"} changed`))
        .child(div().text_color(t.ansi2).child(`+${add}`))
        .when(del > 0, (el) => el.child(div().text_color(t.ansi1).child(`-${del}`))))
      .children(files.map(([path, e], n) => h_flex().id(`${key}-f${n}`).h(26).px(10).gap(8).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => this.openFile(path, cx)).text_size(12)
        .child(div().flex_1().min_w(0).truncate().font_family(font.font_family).child(base(path)))
        .child(div().text_color(t.ansi2).text_size(11.5).child(`+${e.add}`))
        .when(e.del > 0, (el) => el.child(div().text_color(t.ansi1).text_size(11.5).child(`-${e.del}`)))));
  }

  items(t, font, cx) {
    const c = this.c;
    const out = [];
    let edits = new Map();
    const flush = (key) => {
      if (edits.size) out.push(this.summary(edits, t, font, key, cx));
      edits = new Map();
    };
    c.msgs.forEach((m, i) => {
      if (m.k === "user") {
        flush(`sum-${i}`);
        out.push(div().w_full().px(11).py(8).rounded(10).bg(t.raised).border_1().border_color(t.border).text_size(13)
          .child(v_flex().children(m.text.split("\n").map((l) => div().child(l || " ")))));
      } else if (m.k === "text") {
        out.push(div().w_full().min_w(0).text_size(13).text_color(t.foreground).child(TextView.markdown(`md-${c.sid}-${i}`, m.text).selectable(true).raw_html(false)));
      } else if (m.k === "think") {
        out.push(this.thinkRow(m, i, t, cx));
      } else if (m.k === "tool") {
        const info = describe(m);
        if (info.todos) out.push(this.todoCard(m, i, t));
        else out.push(this.toolRow(m, i, t, font, cx));
        if (info.file && info.path && m.state !== "failed") {
          const e = edits.get(info.path) ?? { add: 0, del: 0 };
          e.add += info.add; e.del += info.del;
          edits.set(info.path, e);
        }
      } else if (m.k === "error") {
        out.push(div().w_full().px(11).py(8).rounded(8).bg(t.ansi1 + "22").border_1().border_color(t.ansi1).text_size(12.5).text_color(t.ansi1).child(clip(m.text, 600)));
      } else if (m.k === "note") {
        out.push(div().text_size(12).text_color(t.dim).child(m.text));
      } else if (m.k === "meta") {
        flush(`sum-${i}`);
        out.push(div().text_size(11).text_color(t.dim).child(m.text));
      }
    });
    if (!c.busy) flush("sum-end");
    if (c.think.trim()) {
      out.push(h_flex().gap(6).items_start().text_size(12).text_color(t.dim)
        .child(svg("mods/workspace-chrome/spinner.svg").size(11).mt(3).flex_none().text_color(t.working).spin(900))
        .child(div().flex_1().min_w(0).child(`Thinking: ${clip(c.think.trim().split("\n").pop(), 160)}`)));
    }
    if (c.live.trim()) out.push(div().w_full().min_w(0).text_size(13).text_color(t.foreground).child(TextView.markdown(`live-${c.sid}`, c.live.trim()).selectable(true).raw_html(false)));
    if (c.busy && !c.think.trim() && !c.live.trim() && !c.msgs.some((m, n) => m.k === "tool" && m.state === "running" && n >= 0)) {
      out.push(h_flex().gap(8).items_center().text_size(12).text_color(t.dim)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
        .child("Working"));
    }
    return out;
  }

  empty(t, cx) {
    const missing = this.avail.qwen === false;
    return v_flex().flex_1().items_center().justify_center().gap(10).px(24)
      .child(div().text_size(16).font_semibold().child(missing ? "Qwen Code not found" : "Ask Qwen Code"))
      .child(div().text_size(12).text_center().text_color(t.dim).child(missing
        ? `Install qwen on ${this.where.on ?? "this computer"} and it works here.`
        : `It works in ${this.where.folder || "the home folder"}${this.where.on ? ` on ${this.where.on}` : ""}, with full access: it edits files and runs commands without asking.`))
      .when(!missing, (el) => el.child(v_flex().w_full().gap(6).pt(6)
        .children(SUGGESTIONS.map((s, n) => div().id(`sg-${n}`).w_full().px(11).py(7).rounded(8).border_1().border_color(t.border).bg(t.raised)
          .text_size(12.5).text_color(t.muted).cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click(() => { this.input.set_value(s); this.input.focus(); cx.notify(); }).child(s)))));
  }

  historyView(t, cx) {
    const age = (s) => { const m = Math.max(0, Math.round((Date.now() / 1000 - s) / 60)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
    return v_flex().id("qwen-history").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(6)
      .when(!this.hist.length, (el) => el.child(div().p(8).text_size(12.5).text_color(t.dim).child("No chats yet")))
      .children(this.hist.map((h) => h_flex().id(`h-${h.sid}`).w_full().px(10).py(8).gap(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.raised)
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openChat(h, cx))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(12.5).font_medium().child(h.title || "(empty)"))
          .child(div().truncate().text_size(11).text_color(t.dim).child(`${base(h.cwd)}, ${age(h.created)}`)))
        .child(div().id(`hx-${h.sid}`).p(4).rounded(6).cursor_pointer().hover((s) => s.bg(t.selected))
          .on_click((e, cx) => { cx.stop_propagation(); this.removeChat(h, cx); })
          .child(svg("mods/workspace-chrome/x.svg").size(12).text_color(t.dim)))));
  }

  mentionList(t, font, cx) {
    const m = this.mention;
    if (!m || (!m.items.length && !m.loading)) return null;
    return v_flex().w_full().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
      .when(m.loading && !m.items.length, (el) => el.child(h_flex().h(24).px(8).gap(7).items_center().text_size(11.5).text_color(t.dim)
        .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
        .child("Loading files")))
      .children(m.items.map((p, n) => h_flex().id(`mn-${n}`).h(24).px(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12)
        .when(n === m.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.pickMention(cx, n))
        .child(div().flex_none().font_family(font.font_family).child(base(p)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""))));
  }

  modelNote(m) {
    const bits = [];
    if (m.ctx) bits.push(m.ctx >= 1000000 ? `${Math.round(m.ctx / 100000) / 10}M context` : `${Math.round(m.ctx / 1000)}k context`);
    if (m.think) bits.push(m.think === "on" ? "thinking" : `thinking ${m.think}`);
    if (m.img) bits.push("images");
    return bits.join(", ");
  }

  effortSlider(m, t, cx) {
    const at = m.eff.indexOf(this.effortOf(m));
    const stop = (level, n) => v_flex().id(`ef-${level}`).flex_1().min_w(0).items_center().gap(5).py(3).cursor_pointer()
      .on_click((_e, cx) => this.setEffort(m.id, level, cx))
      .child(h_flex().w_full().h(14).items_center()
        .child(div().flex_1().h(2).rounded(1).bg(n === 0 ? "#00000000" : n <= at ? t.accent : t.border))
        .child(div().flex_none().size(n === at ? 14 : 10).rounded(7).border_2().border_color(n <= at ? t.accent : t.border).bg(n === at ? t.accent : t.popover))
        .child(div().flex_1().h(2).rounded(1).bg(n === m.eff.length - 1 ? "#00000000" : n < at ? t.accent : t.border)))
      .child(div().text_size(11).text_color(n === at ? t.foreground : t.dim).when(n === at, (el) => el.font_semibold()).child(level));
    return v_flex().flex_none().mt(8).px(12).pt(10).pb(8).gap(4).border_t(1).border_color(t.border)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(11.5).font_medium().child("Thinking effort"))
        .child(div().text_size(11).text_color(t.dim).child(m.eff[at] === m.def ? "model default" : "custom")))
      .child(h_flex().w_full().children(m.eff.map((level, n) => stop(level, n))));
  }

  modelList(t, cx) {
    if (!this.modelMenu) return null;
    const rest = this.models.filter((m) => m.id !== "auto");
    const row = (id, name, note, tag) => h_flex().id(`md-${id}`).w_full().px(12).py(8).gap(10).items_center().rounded(8).cursor_pointer()
      .when(id === this.pick, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.setModel(id, cx))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(h_flex().gap(8).items_center()
          .child(div().min_w(0).truncate().text_size(12.5).font_medium().child(name.toLowerCase()))
          .when(Boolean(tag), (el) => el.child(div().flex_none().px(6).py(1).rounded(4).bg(t.accent + "33").text_size(10).text_color(t.accent).child(tag))))
        .when(Boolean(note), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(note))))
      .when(id === this.pick, (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("selected")));
    const loading = this.loadingModels;
    const cur = this.pick !== "auto" && this.models.find((m) => m.id === this.pick);
    return v_flex().id("qwen-models").w_full().rounded(12).border_1().border_color(t.border).bg(t.popover).overflow_hidden()
      .child(v_flex().id("qwen-model-rows").w_full().max_h(300).overflow_y_scrollbar().p(6).gap(2)
        .child(row("auto", "auto", "Qwen picks the model for each task", "default"))
        .children(rest.map((m) => row(m.id, m.name, this.modelNote(m), "")))
        .when(loading, (el) => el.child(h_flex().px(12).py(6).gap(8).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
          .child(rest.length ? "Checking for new models" : "Loading models")))
        .when(!loading && !rest.length, (el) => el.child(div().px(12).py(6).text_size(11.5).text_color(t.dim).child("No other models found in the qwen settings of this machine")))
        // Padding at the end of a scrolling list is not kept, so the space above the divider is a real element.
        )
      .when(Boolean(cur && cur.eff.length > 1), (el) => el.child(this.effortSlider(cur, t, cx)));
  }

  composer(t, font, cx) {
    const c = this.c;
    const list = this.mentionList(t, font, cx);
    const models = this.modelList(t, cx);
    return v_flex().flex_none().px(10).pb(10).pt(6).gap(6)
      .when(Boolean(c.error), (e) => e.child(div().text_size(11.5).text_color(t.ansi1).child(clip(c.error ?? "", 300))))
      .child(v_flex().relative().rounded(12).border_1().border_color(this.focused ? t.accent : t.input).bg(t.raised)
        // The model list floats over the chat, so opening it does not resize (and re-lay-out) the conversation.
        .when(Boolean(models), (e) => e.child(div().absolute().bottom_full().left(0).right(0).pb(8).child(models)))
        .when(Boolean(list), (e) => e.child(div().absolute().bottom_full().left(0).right(0).pb(8).child(list)))
        .child(Textarea.new(this.input).px(10).pt(9).pb(4).text_size(13).text_color(t.foreground))
        .child(h_flex().h(34).px(8).gap(6).items_center()
          .child(this.iconButton("qw-at", "mods/qwen/at.svg", "Add a file (@)", (_e, cx) => this.startMention(cx), 24))
          .child(h_flex().id("qw-model").h(24).px(7).gap(4).items_center().min_w(0).rounded(6).cursor_pointer().tooltip("Model")
            .text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.modelMenu = !this.modelMenu; this.mention = null; this.hold = true; cx.notify(); })
            .child(div().min_w(0).truncate().child(this.modelLabel()))
            .child(svg("mods/qwen/chevron-down.svg").size(10).flex_none()))
          .child(div().flex_1())
          .child(c.busy
            ? h_flex().id("qw-stop").size(26).flex_none().items_center().justify_center().rounded(13).bg(t.ansi1).text_color(t.solid_foreground).cursor_pointer().tooltip("Stop")
                .hover((s) => s.opacity(0.85)).on_click(() => this.stop(cx)).child(svg("mods/qwen/stop.svg").size(12))
            : h_flex().id("qw-send").size(26).flex_none().items_center().justify_center().rounded(13).bg(t.solid).text_color(t.solid_foreground).cursor_pointer().tooltip("Send (Enter)")
                .hover((s) => s.opacity(0.85)).on_click(() => this.send(cx)).child(svg("mods/qwen/send.svg").size(14)))));
  }

  render(cx) {
    const t = theme(), font = settings();
    const c = this.c;
    const chat = this.view === "chat";
    // Opening or closing the model list changes nothing in the conversation, so reuse it instead of rebuilding every message.
    const items = chat ? (this.hold && this.cache ? this.cache : this.items(t, font, cx)) : [];
    this.cache = items; this.hold = false;
    c.itemCount = items.length;
    const title = c.msgs.find((m) => m.k === "user")?.text;
    return v_flex().id("qwen").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.modelMenu) { this.modelMenu = false; cx.notify(); cx.stop_propagation(); return; }
        const m = this.mention;
        if (m && m.items.length && this.focused) {
          if (e.key === "down" || e.key === "up") { m.at = (m.at + (e.key === "down" ? 1 : m.items.length - 1)) % m.items.length; cx.notify(); cx.stop_propagation(); return; }
          if (e.key === "enter" || e.key === "tab") { this.pickMention(cx); cx.stop_propagation(); return; }
          if (e.key === "escape") { this.mention = null; cx.notify(); cx.stop_propagation(); return; }
        }
        if (e.key === "enter" && !e.modifiers.shift && this.focused && chat) { this.send(cx); cx.stop_propagation(); }
      })
      .child(h_flex().h(52).flex_none().px(12).gap(9).items_center().border_b(1).border_color(t.border)
        .when(!chat, (el) => el.child(h_flex().id("qw-back").h(26).px(9).items_center().rounded(7).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.view = "chat"; cx.notify(); }).child("Back")))
        .when(!chat, (el) => el.child(div().flex_1().font_semibold().child("History")))
        .when(chat, (el) => el.child(div().flex_none().size(32).rounded(10).bg(t.accent + "22").border_1().border_color(t.accent + "44").flex().items_center().justify_center()
          .child(svg("mods/qwen/logo.svg").size(20).text_color(t.accent))))
        .when(chat, (el) => el.child(v_flex().flex_1().min_w(0)
          .child(h_flex().h(17).gap(7).items_center().min_w(0)
            .child(div().flex_none().font_semibold().text_size(13).child("Qwen Code"))
            .when(c.busy, (e) => e.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))))
          .child(div().truncate().text_size(11).text_color(t.dim).child(title ? clip(oneLine(title), 60) : "New chat"))))
        .when(chat, (el) => el.child(this.iconButton("qw-history", "mods/workspace-chrome/clock.svg", "History", () => this.openHistory(cx))))
        .when(chat, (el) => el.child(this.iconButton("qw-new", "mods/workspace-chrome/plus.svg", "New chat", () => this.newChat(cx)))))
      .when(!chat, (el) => el.child(this.historyView(t, cx)))
      .when(chat && !items.length, (el) => el.child(this.empty(t, cx)))
      .when(chat && items.length > 0, (el) => el.child(v_flex().id("qwen-msgs").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(12).py(10).gap(8).children(items)))
      .when(chat, (el) => el.child(this.composer(t, font, cx)));
  }
}
