// A file editor in its own tab. props: { file: absolute path, on: machine or null }.
// Without a file (props { untitled: tab name, dir: folder }) it is a new file: the first
// save asks for the full path, later saves go to that same path.
// Ctrl+S (or Cmd+S) saves, every time, even when nothing changed, and always rewrites the
// one file in place (never a copy). Closing a tab with unsaved changes asks what to do;
// the text is kept as a draft until the person decides, so nothing is lost.
// props { confirm: key } draws that question as a dialog.
// The title row is drawn by the pane-header mod: this mod publishes its status in
// shared "editor.status" and reads the Edit/Preview choice from "editor.preview".
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input } from "gpui-base";
import { writeTextFile, exec, hc, run, spaces, shared, setShared, openOverlay, closeOverlay, props, theme, settings, appHome, nextCommand, checking } from "herdr";

// Plain ssh machines, plus the ones routed through mods/machines/gate.sh.
function sshAddress(m) {
  if (!m) return null;
  if (!m.via) return m.target;
  const [command, , address] = m.target.split(" ");
  return command.endsWith("/machines/gate.sh") ? address : null;
}

const MARKDOWN = /\.(md|markdown|mdx)$/i;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };

const drafts = () => shared("editor.drafts") ?? {};
function setDraft(key, draft) {
  const all = { ...drafts() };
  if (draft) all[key] = draft;
  else delete all[key];
  setShared("editor.drafts", all);
}

// Herdr's own file read stops at 1 MiB, so the text comes through cat (up to 8 MiB), on this computer or the machine.
async function readText(file, { on } = {}) {
  const r = await exec("sh", ["-c", '[ -e "$1" ] || exit 44; cat -- "$1"', "read", file], { on, timeout: 30000 });
  if (r.code === 44) return null;
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read this file");
  return r.stdout;
}

async function writeFile(file, on, text) {
  let target = "";
  if (on) {
    const r = await hc(["machine", "ls", "--json"]);
    target = sshAddress(JSON.parse(r.stdout).machines.find((m) => m.name === on));
    if (!target) throw new Error("Cannot find the SSH address of this machine");
  }
  const tmp = `${appHome()}/data/editor-${Date.now()}-${Math.floor(Math.random() * 1e9)}.tmp`;
  await writeTextFile(tmp, text, null);
  const r = await exec("sh", [`${appHome()}/mods/editor/save.sh`, tmp, target, file], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not save");
}

const clock = () => new Date().toTimeString().slice(0, 8);

// An absolute path for what was typed: ~ and relative names resolve against the machine.
async function resolvePath(typed, dir, on) {
  let p = typed.trim();
  if (!p || p.endsWith("/")) throw new Error("Type the file name too, for example " + (dir || "/path") + "/notes.txt");
  if (p === "~" || p.startsWith("~/")) {
    const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 15000 });
    if (r.code !== 0 || !r.stdout) throw new Error("Cannot find the home folder");
    p = r.stdout + p.slice(1);
  } else if (!p.startsWith("/")) {
    p = `${(dir || "").replace(/\/$/, "")}/${p}`;
  }
  return p.replace(/\/{2,}/g, "/");
}

export default class FileEditor extends View {
  init(_props, cx) {
    this.file = props()?.file ?? null;
    this.on = props()?.on ?? null;
    // A new file has no path yet: the tab name stands in for it until the first save.
    this.untitled = this.file ? null : props()?.untitled ?? null;
    this.dir = props()?.dir ?? "";
    this.key = this.file ? `${this.on ?? ""}:${this.file}` : `${this.on ?? ""}:untitled:${this.untitled}`;
    this.asking = false;
    this.pathInput = null;
    this.findInput = null;
    this.find = null;
    this.overwrite = null;
    this.confirm = props()?.confirm ?? null;
    this.code = null;
    this.original = "";
    this.dirty = false;
    this.saving = false;
    this.stale = false;
    this.message = null;
    this.error = null;
    // Markdown files can switch between the source and a rendered preview.
    this.markdown = MARKDOWN.test(this.file ?? "");
    if (checking() || (!this.file && !this.untitled) || this.confirm) return;
    if (props()?.preview === true) setShared("editor.preview", { ...(shared("editor.preview") ?? {}), [this.key]: true });
    this.published = "";
    this.pathInput = InputState.new({ placeholder: "/full/path/to/file.txt" });
    this.pathInput.on("submit", (_e, cx) => this.saveAs(cx));
    this.findInput = InputState.new({ placeholder: "Replace with" });
    this.findInput.on("submit", (_e, cx) => this.replaceMarked(cx));
    if (this.file) this.load(cx); else this.loadNew(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "save") this.save(cx);
        if (command === "select_next") this.selectNext(cx);
      }
    });
  }

  // Updates the title row, then redraws.
  changed(cx) {
    const text = this.error ?? (this.saving ? "Saving..." : this.dirty ? "Unsaved (Ctrl+S to save)" : this.message ?? (this.untitled ? "New file (Ctrl+S to save)" : ""));
    const value = text ? { text, error: Boolean(this.error) } : null;
    const next = JSON.stringify(value);
    if (next !== this.published) {
      this.published = next;
      this.publish(value);
    }
    cx.notify();
  }

  publish(value) {
    const all = { ...(shared("editor.status") ?? {}) };
    if (value) all[this.key] = value;
    else delete all[this.key];
    setShared("editor.status", all);
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const disk = await readText(this.file, { on: this.on });
        if (disk === null) throw new Error("This file no longer exists");
        if (disk.includes("\0")) throw new Error("Binary file, cannot be edited");
        const draft = drafts()[this.key];
        const text = draft ? draft.text : disk;
        const t = theme();
        this.original = draft ? draft.original : disk;
        this.dirty = text !== this.original;
        this.makeCode(text);
        if (draft) setDraft(this.key, null);
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.changed(cx);
    });
  }

  // The editor widget for this text, with the highlighting the file name asks for.
  makeCode(text) {
    const t = theme();
    const name = this.file ? this.file.split("/").pop() : "";
    const ext = name.includes(".") ? name.split(".").pop() : "txt";
    this.code = EditorState.new({
      language: LANG[ext] ?? ext,
      value: text,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
    this.code.on("change", (_e, cx) => {
      // The marked places moved with the text, so they are forgotten.
      this.find = null;
      this.dirty = this.code.value() !== this.original;
      this.message = null;
      this.error = null;
      this.changed(cx);
    });
  }

  // A file that does not exist yet: starts empty, or with the draft that was kept.
  loadNew(cx) {
    const draft = drafts()[this.key];
    this.original = "";
    this.makeCode(draft ? draft.text : "");
    this.dirty = Boolean(draft?.text);
    if (draft) setDraft(this.key, null);
    if (props()?.saveas) this.ask(cx);
    this.changed(cx);
  }

  // Asks where to keep a new file: the folder it was made in, ready for the name.
  ask(cx) {
    this.asking = true;
    this.error = null;
    this.overwrite = null;
    const start = this.dir ? `${this.dir.replace(/\/$/, "")}/` : "";
    this.pathInput.set_value(start);
    cx.notify();
    cx.timer.after(80, () => { this.pathInput.focus(); this.pathInput.set_selected_range({ start: start.length, end: start.length }); });
  }

  cancelAsk(cx) {
    this.asking = false;
    this.error = null;
    this.overwrite = null;
    this.changed(cx);
    cx.timer.after(50, () => this.code?.focus());
  }

  // The path was typed: check it, then write the new file and become that file.
  saveAs(cx) {
    if (!this.code || this.saving || !this.asking) return;
    const typed = this.pathInput.value();
    this.saving = true;
    this.error = null;
    this.changed(cx);
    cx.spawn(async (cx) => {
      try {
        const file = await resolvePath(typed, this.dir, this.on);
        // One tab per file: a path another tab already shows would leave two copies of it open.
        const space = spaces().find((sp) => sp.tabs.some((t) => t.name === this.untitled));
        const other = space?.tabs.find((t) => t.name !== this.untitled && shared("editor.tabs")?.[`${space.id}:${file}`] === t.id);
        if (other) throw new Error("That file is already open in another tab. Close that tab or pick another name.");
        // Never replace a file by accident: it asks once more when the path is taken.
        const existing = await readText(file, { on: this.on });
        if (existing !== null && this.overwrite !== file) {
          this.overwrite = file;
          throw new Error("That file already exists. Press Save again to replace it.");
        }
        const text = this.code.value();
        await writeFile(file, this.on, text);
        this.becomes(file, text);
        this.message = `Saved ${clock()}`;
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.saving = false;
      this.changed(cx);
    });
  }

  // The new file now has a path: the tab, the Files panel and the header all follow it.
  becomes(file, text) {
    const old = this.key, tabName = this.untitled, name = file.split("/").pop();
    this.publish(null);
    this.file = file;
    this.untitled = null;
    this.asking = false;
    this.overwrite = null;
    this.original = text;
    this.dirty = false;
    this.stale = false;
    this.key = `${this.on ?? ""}:${file}`;
    this.markdown = MARKDOWN.test(file);
    this.published = "";
    // The language follows the new name.
    const cursor = this.code.selected_range();
    this.makeCode(text);
    this.code.set_selected_range(cursor);
    const space = spaces().find((s) => s.tabs.some((t) => t.name === tabName));
    const tab = space?.tabs.find((t) => t.name === tabName);
    if (tab) {
      setShared("editor.tabs", { ...(shared("editor.tabs") ?? {}), [`${space.id}:${file}`]: tab.id });
      run("tab.rename", { id: tab.id, name });
    }
    setDraft(old, null);
  }

  save(cx) {
    if (!this.code || this.saving) return;
    // A file with no path yet asks for one first.
    if (!this.file) return this.asking ? this.saveAs(cx) : this.ask(cx);
    const text = this.code.value();
    // No "nothing changed" shortcut: saving again just writes the same file again.
    this.saving = true;
    this.error = null;
    this.message = null;
    this.changed(cx);
    cx.spawn(async (cx) => {
      try {
        // Someone else (an agent, git) may have changed it since it was opened.
        const current = await readText(this.file, { on: this.on });
        if (current !== this.original && current !== text && !this.stale) {
          this.stale = true;
          throw new Error("File changed on disk. Press Ctrl+S again to overwrite.");
        }
        await writeFile(this.file, this.on, text);
        this.original = text;
        this.stale = false;
        this.dirty = this.code.value() !== text;
        this.message = `Saved ${clock()}`;
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.saving = false;
      this.changed(cx);
    });
  }

  // Files or folders dragged from the Files panel and released over this editor:
  // their full paths go in at the cursor, each in single quotes.
  dropPaths(e, cx) {
    const drag = shared("files.drag");
    if (!drag || !this.code) return;
    if (Date.now() - drag.at > 60000 || (drag.released && Date.now() - drag.released > 300)) return;
    const p = e.local_position, box = e.bounds;
    if (!p || !box || p.x < 0 || p.y < 0 || p.x > box.width || p.y > box.height) return;
    if (this.markdown && shared("editor.preview")?.[this.key] === true) return;
    setShared("files.drag", null);
    const quote = (path) => `'${path.replaceAll("'", `'\\''`)}'`;
    this.code.focus();
    // A space on each side keeps the paths apart from the text around the cursor.
    const value = this.code.value(), range = this.code.selected_range();
    const before = value.slice(0, range.start).slice(-1), after = value.slice(range.end).slice(0, 1);
    const lead = before && !/\s/.test(before) ? " " : "";
    const tail = after && !/\s/.test(after) ? " " : "";
    this.code.replace(lead + drag.paths.map(quote).join(" ") + tail);
    this.dirty = this.code.value() !== this.original;
    this.message = null;
    this.error = null;
    this.changed(cx);
  }

  // Ctrl+D: the editor has one cursor, so the matches are marked one by one and then replaced
  // together from the bar. The first press on a plain cursor only takes the word under it.
  selectNext(cx) {
    if (!this.code || (this.markdown && shared("editor.preview")?.[this.key] === true)) return;
    const value = this.code.value();
    if (!this.find) {
      let { start, end } = this.code.selected_range();
      const word = start === end;
      if (word) {
        const letter = /[\p{L}\p{N}_]/u;
        while (start > 0 && letter.test(value[start - 1])) start--;
        while (end < value.length && letter.test(value[end])) end++;
        if (start === end) return;
      }
      this.find = { term: value.slice(start, end), word, marks: [start], last: start };
      this.findInput.set_value(this.find.term);
      this.findInput.set_selected_range({ start: 0, end: this.find.term.length });
      if (!word) this.markAfter();
    } else {
      this.markAfter();
    }
    const { last, term } = this.find;
    this.code.set_selected_range({ start: last, end: last + term.length });
    this.findInput.focus();
    cx.notify();
  }

  // Every place the marked text occurs. A marked word only matches whole words.
  matches() {
    const { term, word } = this.find, value = this.code.value(), out = [];
    const letter = /[\p{L}\p{N}_]/u;
    for (let i = value.indexOf(term); i >= 0; i = value.indexOf(term, i + term.length)) {
      if (word && (letter.test(value[i - 1] ?? "") || letter.test(value[i + term.length] ?? ""))) continue;
      out.push(i);
    }
    return out;
  }

  markAfter() {
    const { term, marks, last } = this.find;
    const free = this.matches().filter((i) => !marks.some((m) => i < m + term.length && m < i + term.length));
    const next = free.find((i) => i > last) ?? free[0];
    if (next === undefined) return;
    marks.push(next);
    this.find.last = next;
  }

  markAll(cx) {
    const { term, marks } = this.find;
    for (const i of this.matches()) if (!marks.some((m) => i < m + term.length && m < i + term.length)) marks.push(i);
    this.findInput.focus();
    cx.notify();
  }

  // One edit from the first mark to the last, so one undo takes all of it back.
  replaceMarked(cx) {
    if (!this.find) return;
    const { term, marks } = this.find, value = this.code.value(), next = this.findInput.value();
    const sorted = [...marks].sort((a, b) => a - b);
    const start = sorted[0], end = sorted[sorted.length - 1] + term.length;
    let text = "", at = start;
    for (const mark of sorted) {
      text += value.slice(at, mark) + next;
      at = mark + term.length;
    }
    this.find = null;
    this.code.set_selected_range({ start, end });
    this.code.replace(text);
    this.code.focus();
    this.dirty = this.code.value() !== this.original;
    this.message = null;
    this.error = null;
    this.changed(cx);
  }

  cancelFind(cx) {
    this.find = null;
    this.code?.focus();
    cx.notify();
  }

  // The editor does not draw the marks while the bar has the keyboard, so the bar names their lines.
  markedLines() {
    const value = this.code.value();
    const lines = [...new Set([...this.find.marks].sort((a, b) => a - b).map((i) => value.slice(0, i).split("\n").length))];
    return lines.length > 12 ? `${lines.slice(0, 12).join(", ")} and more` : lines.join(", ");
  }

  findBar(t) {
    const total = this.matches().length;
    return h_flex().flex_none().px(14).py(8).gap(8).items_center().bg(t.popover).border_b(1).border_color(t.border).text_size(12.5)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.cancelFind(cx); cx.stop_propagation(); } })
      .child(div().flex_none().text_color(t.dim).child(`${this.find.marks.length} of ${total} selected, line ${this.markedLines()}`))
      .child(Input.new(this.findInput).flex_1().min_w(0).h(28).px(9).rounded(6).border_1().border_color(t.accent).text_color(t.foreground))
      .child(this.dialogButton("ed-find-all", "Select all", false, (_e, cx) => this.markAll(cx)))
      .child(this.dialogButton("ed-find-cancel", "Cancel", false, (_e, cx) => this.cancelFind(cx)))
      .child(this.dialogButton("ed-find-replace", "Replace", true, (_e, cx) => this.replaceMarked(cx)));
  }

  // The tab is going away. Keep unsaved text and ask about it.
  close() {
    if (!this.code) return;
    this.publish(null);
    if (this.code.value() === this.original) return;
    setDraft(this.key, {
      text: this.code.value(),
      original: this.original,
      space: spaces().find((s) => s.active)?.id ?? null,
    });
    openOverlay({ mod: "editor", kind: "dialog", width: 420, height: 170, props: { confirm: this.key, file: this.file, untitled: this.untitled, dir: this.dir, on: this.on } });
  }

  dismiss() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  confirmSave(cx) {
    const draft = drafts()[this.confirm];
    if (!draft) return this.dismiss();
    if (!this.file) {
      // A new file needs its path: the tab comes back with the question open.
      const space = spaces().some((s) => s.id === draft.space) ? draft.space : undefined;
      this.dismiss();
      this.reopenTab(space, true);
      return;
    }
    if (this.saving) return;
    this.saving = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const current = await readText(this.file, { on: this.on });
        if (current !== draft.original && !this.stale) {
          this.stale = true;
          throw new Error("File changed on disk. Click Save again to overwrite.");
        }
        await writeFile(this.file, this.on, draft.text);
        setDraft(this.confirm, null);
        this.dismiss();
      } catch (e) {
        this.error = String(e.message ?? e);
        this.saving = false;
        cx.notify();
      }
    });
  }

  // Brings the tab back (a new file keeps its name, so its draft is found again).
  reopenTab(space, saveas) {
    run("tab.new", { mod: "editor", props: { file: this.file, untitled: this.untitled, dir: this.dir, on: this.on, saveas }, name: this.file ? this.file.split("/").pop() : this.untitled, space });
  }

  reopen() {
    const draft = drafts()[this.confirm];
    this.dismiss();
    const space = spaces().some((s) => s.id === draft?.space) ? draft.space : undefined;
    this.reopenTab(space, false);
  }

  dialogButton(id, label, primary, onClick) {
    const t = theme();
    return h_flex().id(id).h(30).px(14).rounded(7).items_center().justify_center().cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.popover)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .font_medium()
      .on_click(onClick)
      .child(label);
  }

  dialog() {
    const t = theme();
    return v_flex().size_full().p(18).gap(8).justify_between().bg(t.popover).text_size(13)
      .child(v_flex().gap(6)
        .child(div().text_size(15).font_semibold().text_color(t.foreground)
          .child(`Save changes to ${this.file ? this.file.split("/").pop() : this.untitled}?`))
        .child(div().text_color(this.error ? t.blocked : t.dim)
          .child(this.error ?? "Your changes will be lost if you don't save them.")))
      .child(h_flex().gap(8)
        .child(this.dialogButton("ed-discard", "Don't Save", false, () => {
          setDraft(this.confirm, null);
          this.dismiss();
        }))
        .child(div().flex_1())
        .child(this.dialogButton("ed-cancel", "Cancel", false, () => this.reopen()))
        .child(this.dialogButton("ed-confirm", this.saving ? "Saving..." : this.file ? "Save" : "Save as...", true, (_e, cx) => this.confirmSave(cx))));
  }

  // The question for a new file: where to keep it, with its file name.
  askBar(t) {
    return v_flex().flex_none().px(14).py(10).gap(6).bg(t.popover).border_b(1).border_color(t.border).text_size(12.5)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.cancelAsk(cx); cx.stop_propagation(); } })
      .child(div().text_color(t.dim).child("Save as: the full path, including the file name. Missing folders are created."))
      .child(h_flex().gap(8).items_center()
        .child(Input.new(this.pathInput).flex_1().min_w(0).h(28).px(9).rounded(6).border_1().border_color(t.accent).text_color(t.foreground))
        .child(this.dialogButton("ed-ask-cancel", "Cancel", false, (_e, cx) => this.cancelAsk(cx)))
        .child(this.dialogButton("ed-ask-save", this.saving ? "Saving..." : "Save", true, (_e, cx) => this.saveAs(cx))))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)));
  }

  // Renders what is in the editor now, saved or not.
  previewPane() {
    const t = theme();
    return v_flex().id("ed-preview").flex_1().min_h(0).overflow_y_scrollbar()
      .child(div().flex_none().w_full().max_w(860).px(32).py(24).text_size(14).text_color(t.foreground)
        .child(TextView.markdown("ed-markdown", this.code.value()).selectable(true).raw_html(false)));
  }

  render() {
    const t = theme();
    if (this.confirm) return this.dialog();
    if (!this.code) {
      return div().size_full().p(16).bg(t.background).text_size(13).text_color(this.error ? t.blocked : t.dim)
        .child(this.error ?? (this.file || this.untitled ? "Loading file..." : "No file"));
    }
    const font = settings();
    const preview = this.markdown && shared("editor.preview")?.[this.key] === true;
    return v_flex().id("ed-root").size_full().min_h(0).bg(t.background)
      .on_window_mouse_up("left", (e, cx) => this.dropPaths(e, cx))
      .when(this.asking, (el) => el.child(this.askBar(t, font)))
      .when(Boolean(this.find) && !preview, (el) => el.child(this.findBar(t)))
      .child(preview
        ? this.previewPane()
        : Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0));
  }
}
