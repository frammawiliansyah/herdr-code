// Right-click menu of a tab. Same items as Herdr's own (Rename, New tab, Close) and, for terminal tabs,
// "Side by side": the terminal of another tab moves in beside this tab's terminal, and "Separate"
// gives each extra terminal of a split tab its own tab again. Opened as a popup with
// props { target: { id, space } }. Up/Down move, Enter runs, Esc closes.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes } from "herdr";

const ICON = (n) => `mods/workspace-chrome/${n}.svg`;

// A terminal leaves its pane, and a moment later is given a new place.
function relocate(list, place, cx, done) {
  const next = (i) => {
    if (i >= list.length) { done(); return; }
    const terminal = list[i];
    run("terminal.park", { terminal });
    let tries = 0;
    const wait = (cx) => {
      if (panes().some((p) => p.terminal === terminal) && tries++ < 25) { cx.timer.after(80, wait); return; }
      run("terminal.keep", { terminal, place: typeof place === "function" ? place(i) : place });
      cx.timer.after(250, () => next(i + 1));
    };
    cx.timer.after(120, wait);
  };
  next(0);
}

export default class TabContext extends View {
  init(_props, cx) {
    this.at = 0;
    this.busy = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // What the menu offers for the tab that was right-clicked.
  entries() {
    const tg = props()?.target ?? {};
    const space = spaces().find((s) => s.id === tg.space);
    const tabs = space?.tabs ?? [];
    const here = tabs.find((x) => x.id === tg.id);
    const mine = panes().filter((p) => p.tab === tg.id);
    const terminalOnly = mine.length > 0 && mine.every((p) => p.terminal);
    const list = [
      { label: "Rename", icon: ICON("square-pen"), run: () => run("tab.rename", { id: tg.id }) },
      { label: "New tab", icon: ICON("plus"), run: () => run("tab.new", { space: tg.space }) },
    ];
    const others = tabs.filter((x) => x.id !== tg.id);
    if (here && others.length) {
      list.push({ divider: true });
      list.push({ header: "Side by side with" });
      for (const o of others) {
        const op = panes().filter((p) => p.tab === o.id);
        const ok = terminalOnly && op.length === 1 && Boolean(op[0].terminal);
        list.push({
          label: o.name, icon: ICON("panel-right"), enabled: ok,
          hint: ok ? "" : !terminalOnly ? "needs terminals" : op.length > 1 ? "has splits" : "not a terminal",
          combine: ok ? { into: mine[mine.length - 1].pane, terminal: op[0].terminal } : null,
        });
      }
    }
    const extra = mine.filter((p, i) => i > 0 && p.terminal);
    if (terminalOnly && mine.length > 1) {
      list.push({ divider: true });
      list.push({ label: `Separate ${extra.length === 1 ? "split" : "splits"} into tabs`, icon: ICON("panel-left"), separate: extra.map((p) => p.terminal) });
    }
    list.push({ divider: true });
    list.push({ label: "Close", icon: ICON("x"), run: () => run("tab.close", { id: tg.id }) });
    return list;
  }

  rows(list) { return list.map((e, i) => ({ e, i })).filter(({ e }) => !e.divider && !e.header && e.enabled !== false); }

  choose(e, cx) {
    if (!e || this.busy || e.enabled === false) return;
    const tg = props()?.target ?? {};
    const overlay = props()?.overlay;
    if (e.combine) {
      this.busy = true; cx.notify();
      run("tab.select", { id: tg.id });
      cx.timer.after(120, (cx) => {
        run("pane.focus", { pane: e.combine.into });
        cx.timer.after(120, (cx) => relocate([e.combine.terminal], "right", cx, () => closeOverlay(overlay)));
      });
    } else if (e.separate) {
      this.busy = true; cx.notify();
      run("tab.select", { id: tg.id });
      cx.timer.after(120, (cx) => relocate(e.separate, "tab", cx, () => closeOverlay(overlay)));
    } else {
      closeOverlay(overlay);
      e.run?.();
    }
  }

  render(cx) {
    const t = theme();
    const list = this.entries();
    const pickable = this.rows(list);
    if (this.at >= pickable.length) this.at = 0;
    const current = pickable[this.at]?.i;
    return v_flex().id("tab-context").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((ev, cx) => {
        if (ev.key === "down") this.at = (this.at + 1) % pickable.length;
        else if (ev.key === "up") this.at = (this.at + pickable.length - 1) % pickable.length;
        else if (ev.key === "enter") this.choose(list[current], cx);
        else if (ev.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.notify();
      })
      .children(list.map((e, i) => {
        if (e.divider) return div().mx(7).my(4).h(1).bg(t.border);
        if (e.header) return div().px(9).pt(3).pb(2).text_size(11).text_color(t.dim).child(e.header);
        const enabled = e.enabled !== false;
        return h_flex().id(`tc-${i}`).h(31).px(8).gap(9).rounded(7).items_center()
          .text_color(enabled ? t.foreground : t.dim)
          .when(enabled && i === current, (el) => el.bg(t.selected))
          .when(enabled, (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer())
          .on_click((_ev, cx) => this.choose(e, cx))
          .child(svg(e.icon).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(e.label))
          .when(Boolean(e.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(e.hint)));
      }));
  }
}
