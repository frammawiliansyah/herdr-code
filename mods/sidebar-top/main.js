// Copied from Herdr's "sheet-side" mod (Apache-2.0, see LICENSE and NOTICE); may be modified.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, checking, hc, keys, layout, openOverlay, props, run, spaces, theme, updates, window } from "herdr";
import { AgentList, groupedBySpace } from "./agents.js";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { SpaceList } from "./spaces.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarMode, rememberWidth, toggleSidebar } from "./sidebar.js";

export default class SheetSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }
    this.part = options?.part ?? "spaces";
    const persist = !checking();
    if (this.part === "spaces") {
      this.spaces = new SpaceList(cx, persist);
      this.scroll = ScrollHandle.new();
    } else if (this.part === "agents") {
      this.agents = new AgentList(cx, persist);
    } else if (this.part === "foot") {
      this.states = new Map(); // remote machine -> connection state
      this.seen = new Set(); // machines that have been connected at least once
      if (persist) {
        this.checkMachines(cx);
        cx.timer.every(1500, cx => { if (window()?.visible) this.checkMachines(cx); });
      }
    }
  }

  checkMachines(cx) {
    if (this.checkingMachines) return;
    this.checkingMachines = true;
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        const next = new Map(JSON.parse(r.stdout).machines.map(m => [m.name, m.state]));
        for (const [name, state] of next) if (state === "connected") this.seen.add(name);
        if (JSON.stringify([...next]) !== JSON.stringify([...this.states])) {
          this.states = next;
          cx.notify();
        }
      } catch {
        // Keep the last known state; the next tick tries again.
      } finally {
        this.checkingMachines = false;
      }
    });
  }

  // The remote that is not connected right now: the shown one first, else any.
  // A machine waiting for a password is not "connecting", so it is left out.
  waitingMachine(active) {
    const waiting = name => this.states?.has(name) && !["connected", "needs_login"].includes(this.states.get(name));
    const name = active && waiting(active) ? active : [...(this.states?.keys() ?? [])].find(waiting);
    if (!name) return null;
    const title = name.length <= 3 ? name.toUpperCase() : name;
    return { title, text: this.seen.has(name) ? "Reconnecting..." : "Connecting..." };
  }

  button(t, id, glyph, label, action) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(icon(glyph, 15));
  }

  // Search field removed; keeps the space so the sidebar button stays on the right.
  search() {
    return div().flex_1();
  }

  // No fold button: the sidebar stays open. This row is only for dragging the window.
  top() {
    return div().size_full();
  }

  // "Agents 12": the window has no status row to count them. Grouped by space, no
  // "Needs you" group says how many need you, so the heading does.
  agentsTitle(t) {
    const list = agents();
    const needs = groupedBySpace() ? list.filter(a => a.status === "blocked").length : 0;
    return h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(String(list.length))))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }

  heading(t, title) {
    return h_flex().h(30).flex_none().px(8).items_center().justify_between()
      .text_size(11.5).font_medium().text_color(t.dim).child(title);
  }

  footer(t, narrow) {
    const machine = spaces().find(s => s.active)?.machine ?? null;
    const label = machine ? (machine.length <= 3 ? machine.toUpperCase() : machine) : "This computer";
    const openMachines = () => openOverlay({ mod: "sidebar-top", kind: "popup", width: 220, height: 320,
      props: { menu: "machines" } });
    const { app, mode } = updates();
    const settings = this.button(t, "sheet-settings", "settings", "Settings", () => run("app.settings"))
      .relative().when(Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading))), el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));
    if (narrow) return h_flex().size_full().items_center().justify_center()
      .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines).w(22))
      .child(settings.w(22));

    // A hairline like the one over Agents: a long list ends here instead of running into the footer.
    const lights = window()?.platform === "macos" && !window()?.fullscreen;
    const waiting = this.waitingMachine(machine);
    return h_flex().size_full().pl(lights ? 80 : 8).pr(8).pt(lights ? 8 : 0).pb(5).items_center().justify_between().border_b(1).border_color(t.border)
      .child(h_flex().id("sheet-machines").h(28).min_w(0).px(8).gap(9).items_center().rounded(7)
        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(openMachines)
        .when(Boolean(waiting), el => el.tooltip(`${waiting?.title}: ${waiting?.text}`)
          .child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900))
          .child(div().min_w(0).truncate().text_color(t.working).child(waiting?.text ?? "")))
        .when(!waiting, el => el.child(icon(machine ? "server" : "monitor", 15))
          .child(div().min_w(0).truncate().child(label)))
        .child(icon("chevron-down", 13)))
      .child(settings);
  }

  revealSpace() {
    if (this.spaces.activeAt >= 0) this.scroll.scroll_to_item(this.spaces.activeAt);
  }

  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null) return;
    this.spaces.pressed = this.spaces.over = null;
    cx.notify();
  }

  spaceList(t, narrow, mac, width) {
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const allSpaces = spaces();
    const spaceRows = this.spaces.rows(t, narrow, allSpaces);
    const active = allSpaces.find(s => s.active)?.id;
    if (active !== this.revealed || this.spaces.activeAt !== this.revealedAt || this.narrow !== narrow) {
      this.revealed = active;
      this.revealedAt = this.spaces.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })
      .when(searchRow, el => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, width))))
      .child(this.heading(t, narrow ? "" : "Spaces").mt(1).mx(narrow ? 0 : 8)
        .when(narrow, el => el.justify_center().px(0))
        .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new"))))
      .child(v_flex().id("sheet-spaces").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.spaces.activeAt < 0) return;
          this.revealSpace();
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
        .children(spaceRows));
  }

  agentList(t, narrow) {
    const grouped = groupedBySpace();
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "clock",
      `Sort agents: ${grouped ? "Grouped by space" : "Priority"}`,
      () => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }));
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!narrow, el => el.child(this.heading(t, this.agentsTitle(t)).mx(8).mt(6).child(sort)))
      .when(!narrow && agents().length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))
      .when(narrow, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("sheet-agents-expand").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .on_click(toggleSidebar).child("»"))));
  }

  render() {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    if (this.part === "top") rememberWidth(root, node);
    switch (this.part) {
      case "top": return this.top(t, narrow, window()?.platform === "macos", width);
      case "foot": return this.footer(t, narrow);
      case "agents": return this.agents ? this.agentList(t, narrow) : div().size_full();
      default: return this.spaces ? this.spaceList(t, narrow, window()?.platform === "macos", width) : div().size_full();
    }
  }
}
