// Right-click menu of the Files panel, and the dialogs it opens.
// props: { path, kind: "file" | "folder" | "root", on: machine or null }
//        action (set for a dialog): "new-file" | "new-folder" | "rename" | "delete"
// Download opens mods/downloads.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, openOverlay, closeOverlay, run, props, theme, appHome, readTextFile, setShared, notify, window } from "herdr";

const title = (name) => (name.length <= 3 ? name.toUpperCase() : name);
const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

const base = (path) => path.split("/").filter(Boolean).pop() ?? "/";
const dirname = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const join = (dir, name) => `${dir.replace(/\/$/, "")}/${name}`;

const ITEMS = {
  file: [["rename", "Rename..."], ["delete", "Delete..."], ["copy", "Copy Path"], ["download", "Download"]],
  folder: [["new-file", "New File..."], ["new-folder", "New Folder..."], ["rename", "Rename..."], ["delete", "Delete..."], ["copy", "Copy Path"], ["download", "Download"]],
  root: [["refresh", "Refresh"], ["new-file", "New File..."], ["new-folder", "New Folder..."], ["copy", "Copy Path"]],
};

const MANAGER = { macos: "Show in Finder", windows: "Show in Explorer" };
// In a file manager a file is selected inside its folder, a folder is opened.
const REVEAL = 'if [ "$(uname)" = Darwin ]; then if [ -d "$1" ]; then open "$1"; else open -R "$1"; fi; elif [ -d "$1" ]; then nohup xdg-open "$1" >/dev/null 2>&1 & elif command -v nautilus >/dev/null; then nohup nautilus --select "$1" >/dev/null 2>&1 & else nohup xdg-open "$(dirname "$1")" >/dev/null 2>&1 & fi';

// Download only makes sense for a remote machine, the file manager for this computer.
export function menuItems(kind, on) {
  const items = (ITEMS[kind] ?? []).filter(([id]) => id !== "download" || Boolean(on));
  if (!on) items.push(["reveal", MANAGER[window()?.platform] ?? "Show in Files"]);
  return items;
}

export default class FileMenu extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.path = p.path ?? "";
    this.kind = p.kind ?? "root";
    this.on = p.on ?? null;
    this.action = p.action ?? null;
    this.busy = false;
    this.error = null;
    if (this.action === "rename" || this.action === "new-file" || this.action === "new-folder") {
      this.text = this.action === "rename" ? base(this.path) : "";
      this.input = InputState.new({ value: this.text });
      this.input.on("change", (_e, cx) => {
        this.text = this.input.value();
        cx.notify();
      });
    }
  }

  dismiss() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  // Close the menu first: a dialog opened while the menu is up goes away with it.
  choose(action) {
    this.dismiss();
    if (action === "reveal") {
      this.reveal();
    } else if (action === "refresh") {
      setShared("files.changed", { at: Date.now(), gone: null, reload: true });
    } else if (action === "copy") {
      exec("sh", ["-c", 'if command -v pbcopy >/dev/null; then printf %s "$1" | pbcopy; elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy >/dev/null 2>&1; else printf %s "$1" | xclip -selection clipboard >/dev/null 2>&1; fi', "copy", this.path]);
      notify({ title: "Path copied", body: this.path });
    } else if (action === "download") {
      openOverlay({ mod: "downloads", kind: "dialog", width: 480, height: 400, props: { start: { path: this.path, kind: this.kind, on: this.on } } });
    } else {
      const height = action === "delete" ? 260 : 300;
      openOverlay({ mod: "file-menu", kind: "dialog", width: 480, height, props: { path: this.path, kind: this.kind, on: this.on, action } });
    }
  }

  reveal() {
    const failed = (e) => notify({ title: "Cannot open the file manager", body: String(e.message ?? e) });
    if (window()?.platform === "windows") {
      const path = this.path.replace(/\//g, "\\");
      // Explorer exits with 1 even when it worked.
      exec("explorer", [this.kind === "file" ? `/select,${path}` : path]).catch(failed);
      return;
    }
    exec("sh", ["-c", REVEAL, "reveal", this.path]).then((r) => { if (r.code !== 0) failed(r.stderr.trim()); }, failed);
  }

  async operate(args) {
    const script = await readTextFile(`${appHome()}/mods/file-menu/ops.sh`);
    const r = await exec("sh", ["-c", script, "ops", ...args], { on: this.on, timeout: 30000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "That did not work");
  }

  submit(cx) {
    if (this.busy) return;
    let args;
    let gone = null;
    if (this.action === "delete") {
      args = ["trash", this.path];
      gone = this.path;
    } else {
      const name = this.text.trim();
      if (!name || name.includes("/") || name === "." || name === "..") {
        this.error = 'Enter a name without "/"';
        cx.notify();
        return;
      }
      if (this.action === "rename") {
        if (name === base(this.path)) return this.dismiss();
        args = ["rename", this.path, join(dirname(this.path), name)];
        gone = this.path;
      } else {
        args = [this.action, join(this.path, name)];
      }
    }
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.operate(args);
        setShared("files.changed", { at: Date.now(), gone });
        this.dismiss();
      } catch (e) {
        this.error = String(e.message ?? e);
        this.busy = false;
        cx.notify();
      }
    });
  }

  button(id, label, primary, onClick) {
    const t = theme();
    return h_flex().id(id).h(36).flex_1().rounded(9).items_center().justify_center().cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .when(primary, (el) => el.bg(t.solid))
      .text_color(primary ? t.solid_foreground : t.foreground)
      .font_medium()
      .hover((s) => (primary ? s.opacity(0.9) : s.bg(t.hover)))
      .on_click(onClick)
      .child(label);
  }

  menu() {
    const t = theme();
    return v_flex().id("fm-menu").size_full().p(5).bg(t.popover).text_size(12.8)
      .children(menuItems(this.kind, this.on).map(([id, label]) =>
        h_flex().id(`fm-${id}`).h(28).flex_none().px(10).rounded(6).items_center().cursor_pointer()
          .text_color(id === "delete" ? t.blocked : t.foreground)
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.choose(id))
          .child(label)));
  }

  dialog() {
    const t = theme();
    const name = base(this.path);
    const folder = this.kind !== "file";
    const where = this.on ? title(this.on) : "this computer";
    const view = {
      "new-file": { title: "New file", ok: "Create", glyph: "file-text", text: `Creates an empty file inside ${name}.` },
      "new-folder": { title: "New folder", ok: "Create", glyph: "folder-plus", text: `Creates a folder inside ${name}.` },
      rename: { title: `Rename ${this.kind}`, ok: "Rename", glyph: "square-pen", text: "Type the new name. It stays in the same folder." },
      delete: { title: `Delete ${this.kind}?`, ok: "Move to Trash", glyph: folder ? "folder" : "file-text",
        text: `${folder ? "The folder and everything in it" : "The file"} will be moved to the Trash on ${where}, so you can still get it back.` },
    }[this.action];
    const danger = this.action === "delete";

    return v_flex().size_full().text_size(13).bg(t.popover)
      .child(h_flex().flex_none().px(18).pt(16).pb(12).gap(10).items_center()
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.title))
          .child(div().text_size(12).text_color(t.dim).child(`On ${where}`)))
        .child(h_flex().id("fm-close").size(28).flex_none().rounded(7).items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.dismiss())
          .child(icon("x", 15))))
      .child(v_flex().flex_1().min_h(0).px(18).gap(8)
        .child(v_flex().flex_none().p(14).gap(12).rounded(12).border_1().border_color(t.border).bg(t.background)
          .child(h_flex().gap(12).items_center()
            .child(h_flex().size(40).flex_none().rounded(10).bg(t.hover).items_center().justify_center()
              .text_color(danger ? t.blocked : t.foreground).child(icon(view.glyph, 19)))
            .child(v_flex().flex_1().min_w(0).gap(3)
              .child(div().truncate().text_size(14.5).font_semibold().text_color(t.foreground).child(name))
              .child(div().truncate().text_size(12).text_color(t.dim).child(this.path))))
          .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child(view.text))
          .when(Boolean(this.input), (el) => el.child(
            Input.new(this.input).h(32).px(10).rounded(7).border_1().border_color(t.input).bg(t.popover).text_color(t.foreground))))
        .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error ?? ""))))
      .child(h_flex().flex_none().px(18).pt(12).pb(16).gap(8)
        .child(this.button("fm-cancel", "Cancel", false, () => this.dismiss()))
        .child(this.button("fm-ok", this.busy ? "Working..." : view.ok, true, (_e, cx) => this.submit(cx))));
  }

  render() {
    return this.action ? this.dialog() : this.menu();
  }
}
