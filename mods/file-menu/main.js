// Right-click menu of the Files panel, and the dialogs it opens.
// props: { path, kind: "file" | "folder" | "root", on: machine or null }
//        action (set for a dialog): "new-file" | "new-folder" | "rename" | "delete" | "download"
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, hc, openOverlay, closeOverlay, run, props, theme, appHome, readTextFile, setShared, notify, checking } from "herdr";

// Plain ssh machines, plus the ones routed through mods/machines/gate.sh.
function sshAddress(m) {
  if (!m) return null;
  if (!m.via) return m.target;
  const [command, , address] = m.target.split(" ");
  return command.endsWith("/machines/gate.sh") ? address : null;
}

const base = (path) => path.split("/").filter(Boolean).pop() ?? "/";
const dirname = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const join = (dir, name) => `${dir.replace(/\/$/, "")}/${name}`;

const ITEMS = {
  file: [["rename", "Rename..."], ["delete", "Delete..."], ["copy", "Copy Path"], ["download", "Download"]],
  folder: [["new-file", "New File..."], ["new-folder", "New Folder..."], ["rename", "Rename..."], ["delete", "Delete..."], ["copy", "Copy Path"], ["download", "Download"]],
  root: [["new-file", "New File..."], ["new-folder", "New Folder..."], ["copy", "Copy Path"]],
};

// Download only makes sense for a remote machine.
export function menuItems(kind, on) {
  return (ITEMS[kind] ?? []).filter(([id]) => id !== "download" || Boolean(on));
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
    if (this.action === "download" && !checking()) this.download(cx);
  }

  dismiss() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  // Close the menu first: a dialog opened while the menu is up goes away with it.
  choose(action) {
    this.dismiss();
    if (action === "copy") {
      exec("sh", ["-c", 'if command -v pbcopy >/dev/null; then printf %s "$1" | pbcopy; elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy >/dev/null 2>&1; else printf %s "$1" | xclip -selection clipboard >/dev/null 2>&1; fi', "copy", this.path]);
      notify({ title: "Path copied", body: this.path });
    } else {
      const height = action === "delete" ? 180 : action === "download" ? 150 : 170;
      openOverlay({ mod: "file-menu", kind: "dialog", width: 420, height, props: { path: this.path, kind: this.kind, on: this.on, action } });
    }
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

  download(cx) {
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        const target = sshAddress(JSON.parse(r.stdout).machines.find((m) => m.name === this.on));
        if (!target) throw new Error("Cannot find the SSH address of this machine");
        const kind = this.kind === "folder" ? "folder" : "file";
        const d = await exec("bash", [`${appHome()}/mods/file-menu/download.sh`, target, this.path, kind], { timeout: 600000 });
        if (d.code !== 0) throw new Error(d.stderr.trim() || "Download failed");
        notify({ title: "Downloaded", body: d.stdout.trim() });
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
    return h_flex().id(id).h(30).px(14).rounded(7).items_center().justify_center().cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.popover)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .font_medium()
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
    const title = {
      "new-file": "New file", "new-folder": "New folder", rename: `Rename ${name}`,
      delete: `Delete ${name}?`, download: `Download ${name}`,
    }[this.action];
    const ok = { "new-file": "Create", "new-folder": "Create", rename: "Rename", delete: "Move to Trash" }[this.action];

    let body;
    if (this.input) {
      body = Input.new(this.input).h(32).px(10).rounded(7).border_1().border_color(t.input).bg(t.background).text_color(t.foreground);
    } else if (this.action === "delete") {
      body = div().text_color(t.dim).child(`The ${this.kind} will be moved to the Trash.`);
    } else {
      body = div().text_color(t.dim).child(this.busy ? "Downloading to your Downloads folder..." : "");
    }

    return v_flex().size_full().p(18).gap(10).justify_between().bg(t.popover).text_size(13)
      .child(v_flex().gap(10)
        .child(div().truncate().text_size(15).font_semibold().text_color(t.foreground).child(title))
        .child(body)
        .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error ?? ""))))
      .child(h_flex().gap(8).justify_end()
        .child(this.button("fm-cancel", this.action === "download" ? "Close" : "Cancel", false, () => this.dismiss()))
        .when(Boolean(ok), (el) => el.child(this.button("fm-ok", this.busy ? "Working..." : ok, true, (_e, cx) => this.submit(cx)))));
  }

  render() {
    return this.action ? this.dialog() : this.menu();
  }
}
