// Asks before closing a space, tab or pane. Replaces Herdr's own confirm mod,
// which opens it with props { title, detail, command: { name, args } }.
// Enter confirms (runs the command), Esc cancels.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, openOverlay, closeOverlay, theme, spaces, panes } from "herdr";

const title = (name) => (name.length <= 3 ? name.toUpperCase() : name);
const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const base = (path) => path.split("/").filter(Boolean).pop() ?? "/";
const ROWS = 4;

// What one pane is running, in words.
function running(p) {
  if (!p.terminal) return p.name ?? p.title ?? p.mod;
  // A shell that set no title is only known by its terminal id ("t3").
  const own = p.title && !/^(.*\/)?t\d+$/.test(p.title) ? p.title : "Shell";
  return p.name ?? (p.app ? title(p.app) : own);
}

const STATUS = { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" };

// What the command is about to close: the space, tab or pane and its panes.
function target(command) {
  const args = command?.args ?? {};
  const all = spaces();
  const open = panes();
  if (command?.name === "space.close") {
    const space = all.find((s) => (args.id ? s.id === args.id : s.active));
    if (!space) return null;
    const tabs = new Set(space.tabs.map((tab) => tab.id));
    return { kind: "space", space, name: space.name, glyph: "folder", tabs: space.tabs.length,
      panes: open.filter((p) => tabs.has(p.tab)) };
  }
  if (command?.name === "tab.close") {
    for (const space of all) {
      const tab = space.tabs.find((t) => (args.id ? t.id === args.id : space.active && t.active));
      if (!tab) continue;
      const inside = open.filter((p) => p.tab === tab.id);
      return { kind: "tab", space, name: tab.named ? tab.name : `Tab ${tab.name}`, glyph: "square",
        tabs: 1, last: space.tabs.length === 1, panes: inside };
    }
  }
  if (command?.name === "pane.close") {
    const pane = open.find((p) => (args.pane ? p.pane === args.pane : p.focused));
    if (!pane) return null;
    const space = all.find((s) => s.tabs.some((t) => t.id === pane.tab));
    return { kind: "pane", space, name: running(pane), glyph: "terminal", tabs: 0, panes: [pane] };
  }
  return null;
}

export default class Confirm extends View {
  init(_props, cx) {
    // Herdr opens this 340px wide; open it again as wide as the other dialogs.
    const p = props();
    if (p && !p.wide) {
      closeOverlay(p.overlay);
      openOverlay({ mod: "confirm", kind: "dialog", width: 480,
        props: { title: p.title, detail: p.detail, command: p.command, wide: true } });
    }
    this.handle = cx.focus_handle();
    this.handle.focus();
    // Read once: the list must not change under the person's pointer.
    this.target = target(props()?.command);
  }

  yes() {
    const p = props();
    closeOverlay(p.overlay);
    run(p.command.name, p.command.args ?? {});
  }

  no() {
    closeOverlay(props().overlay);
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

  paneRow(p, i) {
    const t = theme();
    const busy = p.status === "working" || p.status === "blocked";
    return h_flex().id(`cf-pane-${i}`).gap(8).items_center().text_size(12)
      .child(div().text_color(t.dim).child(icon(p.terminal ? "terminal" : "file-text", 13)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(running(p)))
      .when(Boolean(p.status), (el) => el.child(
        div().flex_none().text_color(busy ? t.blocked : t.dim).child(STATUS[p.status] ?? p.status)));
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const x = this.target;
    const where = x?.space ? (x.space.machine ? title(x.space.machine) : "this computer") : null;
    const heading = p.title ?? "Are you sure?";
    const action = x ? `Close ${x.kind}` : "Confirm";
    const busy = x?.panes.filter((q) => q.status === "working" || q.status === "blocked").length ?? 0;
    const terminals = x?.panes.filter((q) => q.terminal).length ?? 0;

    let subtitle = null;
    let text = p.detail ?? "";
    let path = "";
    if (x) {
      subtitle = x.kind === "space" ? `On ${where}` : `In ${x.space?.name ?? "this space"} on ${where}`;
      if (x.kind === "space") {
        path = x.space.folder || "Home folder";
        text = `${terminals ? "Every program running in it will be stopped" : "Its tabs will be closed"}. The folder and its files stay on disk.`;
      } else {
        const cwd = x.panes.find((q) => q.cwd)?.cwd;
        path = cwd ?? "";
        text = terminals ? "Its programs will be stopped. Files stay on disk." : "Only the view is closed. Files stay on disk.";
        if (x.last) text += ` This is the last tab, so ${base(x.space.name)} closes too.`;
      }
    }

    const summary = x && [x.kind === "space" ? count(x.tabs, "tab") : null, count(terminals, "terminal")].filter(Boolean).join(", ");
    const rows = x?.panes.slice(0, ROWS) ?? [];
    const more = (x?.panes.length ?? 0) - rows.length;

    return v_flex()
      .id("confirm")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.yes();
        else if (e.key === "escape") this.no();
        else return;
        cx.stop_propagation();
      })
      .w_full()
      .text_size(13)
      .bg(t.popover)
      .child(h_flex().flex_none().px(18).pt(16).pb(12).gap(10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(heading))
          .when(Boolean(subtitle), (el) => el.child(div().truncate().text_size(12).text_color(t.dim).child(subtitle ?? ""))))
        .child(h_flex().id("cf-close").size(28).flex_none().rounded(7).items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.no())
          .child(icon("x", 15))))
      .child(v_flex().flex_none().px(18)
        .child(v_flex().p(14).gap(12).rounded(12).border_1().border_color(t.border).bg(t.background)
          .when(Boolean(x), (el) => el.child(h_flex().gap(12).items_center()
            .child(h_flex().size(40).flex_none().rounded(10).bg(t.hover).items_center().justify_center()
              .text_color(t.blocked).child(icon(x?.glyph ?? "folder", 19)))
            .child(v_flex().flex_1().min_w(0).gap(3)
              .child(h_flex().gap(8).items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(14.5).font_semibold().text_color(t.foreground).child(x?.name ?? ""))
                .child(div().flex_none().px(8).py(2).rounded(6).bg(t.hover).text_size(11).text_color(t.muted).child(summary || "")))
              .when(Boolean(path), (c) => c.child(div().truncate().text_size(12).text_color(t.dim).child(path))))))
          .when(rows.length > 0 && x?.kind !== "pane", (el) => el.child(
            v_flex().pt(10).gap(7).border_t_1().border_color(t.border)
              .children(rows.map((q, i) => this.paneRow(q, i)))
              .when(more > 0, (c) => c.child(div().text_size(12).text_color(t.dim).child(`and ${more} more`)))))
          .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child(text))
          .when(busy > 0, (el) => el.child(div().text_size(12.5).line_height("18px").text_color(t.blocked)
            .child(busy === 1 ? "1 agent is still busy and will be interrupted." : `${busy} agents are still busy and will be interrupted.`)))))
      .child(h_flex().flex_none().px(18).pt(12).pb(16).gap(8)
        .child(this.button("cf-cancel", "Cancel", false, () => this.no()))
        .child(this.button("cf-ok", action, true, () => this.yes())));
  }
}
