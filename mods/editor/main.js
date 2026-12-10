// A file editor in its own tab. props: { file: absolute path, on: machine or null }.
// Ctrl+S (or Cmd+S) saves. Closing a tab with unsaved changes asks what to do;
// the text is kept as a draft until the person decides, so nothing is lost.
// props { confirm: key } draws that question as a dialog.
// The title row is drawn by the pane-header mod: this mod publishes its status in
// shared "editor.status" and reads the Edit/Preview choice from "editor.preview".
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { readTextFile, writeTextFile, exec, hc, run, spaces, shared, setShared, openOverlay, closeOverlay, props, theme, settings, appHome, nextCommand, checking } from "herdr";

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

export default class FileEditor extends View {
  init(_props, cx) {
    this.file = props()?.file ?? null;
    this.on = props()?.on ?? null;
    this.key = `${this.on ?? ""}:${this.file}`;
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
    if (checking() || !this.file || this.confirm) return;
    if (props()?.preview === true) setShared("editor.preview", { ...(shared("editor.preview") ?? {}), [this.key]: true });
    this.published = "";
    this.load(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "save") this.save(cx);
      }
    });
  }

  // Updates the title row, then redraws.
  changed(cx) {
    const text = this.error ?? (this.saving ? "Saving..." : this.dirty ? "Unsaved (Ctrl+S to save)" : this.message ?? "");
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
        const disk = await readTextFile(this.file, { on: this.on });
        if (disk === null) throw new Error("This file no longer exists");
        if (disk.includes("\0")) throw new Error("Binary file, cannot be edited");
        const draft = drafts()[this.key];
        const text = draft ? draft.text : disk;
        const t = theme();
        const name = this.file.split("/").pop();
        const ext = name.includes(".") ? name.split(".").pop() : "txt";
        this.original = draft ? draft.original : disk;
        this.dirty = text !== this.original;
        this.code = EditorState.new({
          language: LANG[ext] ?? ext,
          value: text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
        });
        this.code.on("change", (_e, cx) => {
          this.dirty = this.code.value() !== this.original;
          this.message = null;
          this.error = null;
          this.changed(cx);
        });
        if (draft) setDraft(this.key, null);
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.changed(cx);
    });
  }

  save(cx) {
    if (!this.code || this.saving) return;
    const text = this.code.value();
    if (text === this.original) return;
    this.saving = true;
    this.error = null;
    this.message = null;
    this.changed(cx);
    cx.spawn(async (cx) => {
      try {
        // Someone else (an agent, git) may have changed it since it was opened.
        const current = await readTextFile(this.file, { on: this.on });
        if (current !== this.original && !this.stale) {
          this.stale = true;
          throw new Error("File changed on disk. Press Ctrl+S again to overwrite.");
        }
        await writeFile(this.file, this.on, text);
        this.original = text;
        this.stale = false;
        this.dirty = this.code.value() !== text;
        this.message = "Saved";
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
    openOverlay({ mod: "editor", kind: "dialog", width: 420, height: 170, props: { confirm: this.key, file: this.file, on: this.on } });
  }

  dismiss() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  confirmSave(cx) {
    const draft = drafts()[this.confirm];
    if (!draft) return this.dismiss();
    if (this.saving) return;
    this.saving = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const current = await readTextFile(this.file, { on: this.on });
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

  reopen() {
    const draft = drafts()[this.confirm];
    this.dismiss();
    const space = spaces().some((s) => s.id === draft?.space) ? draft.space : undefined;
    run("tab.new", { mod: "editor", props: { file: this.file, on: this.on }, name: this.file.split("/").pop(), space });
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
          .child(`Save changes to ${this.file.split("/").pop()}?`))
        .child(div().text_color(this.error ? t.blocked : t.dim)
          .child(this.error ?? "Your changes will be lost if you don't save them.")))
      .child(h_flex().gap(8)
        .child(this.dialogButton("ed-discard", "Don't Save", false, () => {
          setDraft(this.confirm, null);
          this.dismiss();
        }))
        .child(div().flex_1())
        .child(this.dialogButton("ed-cancel", "Cancel", false, () => this.reopen()))
        .child(this.dialogButton("ed-confirm", this.saving ? "Saving..." : "Save", true, (_e, cx) => this.confirmSave(cx))));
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
        .child(this.error ?? (this.file ? "Loading file..." : "No file"));
    }
    const font = settings();
    const preview = this.markdown && shared("editor.preview")?.[this.key] === true;
    return v_flex().id("ed-root").size_full().min_h(0).bg(t.background)
      .on_window_mouse_up("left", (e, cx) => this.dropPaths(e, cx))
      .child(preview
        ? this.previewPane()
        : Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0));
  }
}
