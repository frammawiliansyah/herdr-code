// Projects sidebar. props.part:
//   "list"   "Projects" header and the open projects on the current machine
//   (none)   the folder picker dialog
// The current machine is the one chosen in the sidebar footer.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, machines, spaces, run, openOverlay, closeOverlay, props, theme, checking } from "herdr";

// Empty $1: start in ~/Repositories if it exists, otherwise in home.
const LIST = `
if [ -n "$1" ]; then cd -- "$1" || exit 1
else cd "$HOME/Repositories" 2>/dev/null || cd "$HOME" || exit 1
fi
pwd
for d in */; do [ -d "$d" ] && printf '%s\\n' "\${d%/}"; done
`;

const MAX_ROWS = 10;

function currentMachine() {
  const active = spaces().find((s) => s.active);
  if (active) return active.machine ?? null;
  return machines().find((m) => m.name)?.name ?? null;
}

export default class ProjectOpen extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "dialog";
    this.width = null;
    if (this.part === "list") {
      this.height = null;
      this.remote = null;
      if (!checking()) cx.timer.every(300, () => this.fit());
      return;
    }
    this.machine = currentMachine();
    this.path = "";
    this.folders = [];
    this.error = null;
    this.loading = false;
    this.request = 0;
    this.load("", cx);
  }

  load(path, cx) {
    const request = ++this.request;
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", LIST, "sh", path], { on: this.machine, timeout: 15000 });
        if (request !== this.request) return;
        const lines = r.stdout.split("\n").filter(Boolean);
        if (!lines.length) throw new Error(r.stderr.trim() || "Cannot open this folder");
        this.path = lines[0];
        this.folders = lines.slice(1);
      } catch (e) {
        if (request !== this.request) return;
        this.error = String(e.message ?? e);
      }
      this.loading = false;
      cx.notify();
    });
  }

  close() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  folderName() {
    return this.path.split("/").filter(Boolean).pop() ?? "/";
  }

  open() {
    run("space.new", { machine: this.machine ?? "", folder: this.path, name: this.folderName() });
    this.close();
  }

  // Keeps the list block exactly as tall as its content, so Files starts
  // right after the last project. Scrolls past MAX_ROWS.
  fit() {
    const machine = currentMachine();
    // The Ports panel is only for remote machines.
    const remote = Boolean(spaces().find((s) => s.active)?.machine);
    if (remote !== this.remote) {
      this.remote = remote;
      run(remote ? "layout.show" : "layout.hide", { id: "sidebar-ports" });
    }
    const count = spaces().filter((s) => (s.machine ?? null) === machine).length;
    const rows = Math.min(Math.max(count, 1), MAX_ROWS);
    const height = 32 + 8 + rows * 34 + 4;
    if (height === this.height) return;
    this.height = height;
    run("layout.resize", { id: "spaces", px: height });
  }

  projectList() {
    const t = theme();
    const machine = currentMachine();
    const list = spaces().filter((s) => (s.machine ?? null) === machine);
    const narrow = this.width !== null && this.width < 100;

    const rows = list.map((s, i) => {
      const name = s.name || (s.folder ?? "").split("/").filter(Boolean).pop() || "Untitled";
      const row = h_flex().id(`pl-${i}`).h(32).flex_none().px(10).gap(10).rounded(7).items_center()
        .cursor_pointer()
        .bg(s.active ? t.selected : t.chrome)
        .text_color(s.active ? t.foreground : t.muted)
        .hover((x) => x.bg(s.active ? t.selected : t.hover))
        .on_click(() => run("space.select", { id: s.id }));
      if (narrow) return row.px(0).justify_center().child(name.slice(0, 1).toUpperCase());
      return row
        .child(svg("mods/files/folder.svg").size(15).flex_none().text_color(s.active ? t.foreground : t.dim))
        .child(div().flex_1().min_w(0).truncate().child(name))
        .child(h_flex().id(`pl-x-${i}`).size(20).flex_none().rounded(5).items_center().justify_center()
          .text_color(t.dim)
          .hover((x) => x.bg(t.hover).text_color(t.foreground))
          .tooltip("Close project")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run("space.close", { id: s.id });
          })
          .child("×"));
    });

    return v_flex().id("pl-root").size_full().min_h(0).text_size(13)
      .on_size_change((size, cx) => {
        this.width = size.width;
        cx.notify();
      })
      .child(h_flex().h(32).flex_none().px(narrow ? 0 : 14).gap(8).items_center()
        .when(narrow, (el) => el.justify_center())
        .text_size(12.5)
        .when(!narrow, (el) => el.child(div().flex_1().font_medium().text_color(t.foreground).child("Projects")))
        .child(h_flex().id("pl-add").size(22).flex_none().rounded(5).items_center().justify_center()
          .cursor_pointer().text_size(17).text_color(t.dim)
          .hover((x) => x.bg(t.hover).text_color(t.foreground))
          .tooltip("Open folder")
          .on_click(() => openOverlay({ mod: "project-open", kind: "dialog", width: 480, height: 520 }))
          .child("+")))
      .child(v_flex().id("pl-scroll").flex_1().min_h(0).px(narrow ? 4 : 10).py(4).gap(2)
        .overflow_y_scrollbar()
        .children(rows.length ? rows : [div().px(10).py(6).text_color(t.dim).child("No open projects")]));
  }

  button(id, label, primary, onClick) {
    const t = theme();
    return h_flex().id(id).h(32).px(14).rounded(7).items_center().justify_center().cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.popover)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .font_medium()
      .hover((s) => (primary ? s : s.bg(t.hover)))
      .on_click(onClick)
      .child(label);
  }

  row(id, label, onClick) {
    const t = theme();
    return h_flex().id(id).h(30).flex_none().px(10).gap(10).rounded(6).items_center().cursor_pointer()
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .child(svg("mods/files/folder.svg").size(15).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(label));
  }

  message(text, color) {
    return div().px(10).py(8).text_color(color).child(text);
  }

  render() {
    if (this.part === "list") return this.projectList();

    const t = theme();
    const up = this.path.replace(/\/[^/]*$/, "") || "/";
    const ready = Boolean(this.path) && !this.loading && !this.error;

    let list;
    if (this.loading) list = [this.message("Loading...", t.dim)];
    else {
      list = [this.row("po-up", "..", (_e, cx) => this.load(up, cx))];
      if (this.error) list.push(this.message(this.error, t.blocked));
      else if (!this.folders.length) list.push(this.message("No subfolders", t.dim));
      else list.push(...this.folders.map((f, i) =>
        this.row(`po-f-${i}`, f, (_e, cx) => this.load(`${this.path.replace(/\/$/, "")}/${f}`, cx))));
    }

    return v_flex().size_full().p(16).gap(12).text_size(13).bg(t.popover)
      .child(v_flex().gap(2)
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Open folder"))
        .child(div().text_color(t.dim).child(`Choose a project folder on ${this.machine ? (this.machine.length <= 3 ? this.machine.toUpperCase() : this.machine) : "this computer"}.`)))
      .child(v_flex().flex_1().min_h(0).rounded(8).border_1().border_color(t.border)
        .child(div().flex_none().px(12).py(8).truncate().text_size(12).text_color(t.muted)
          .child(this.path || " "))
        .child(div().flex_none().h(1).bg(t.border))
        .child(v_flex().id("po-list").flex_1().min_h(0).p(4).overflow_y_scrollbar().children(list)))
      .child(h_flex().gap(8).justify_end()
        .child(this.button("po-cancel", "Cancel", false, () => this.close()))
        .when(ready, (el) =>
          el.child(this.button("po-open", `Open "${this.folderName()}"`, true, () => this.open()))));
  }
}
