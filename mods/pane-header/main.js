// Copied from Herdr's "sheet-pane" mod (Apache-2.0, see LICENSE and NOTICE); may be modified.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, spaces, shared, setShared } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

// The file an editor or image tab shows. project-files records it in shared "editor.tabs".
function editorFile(p) {
  const space = spaces().find(s => s.tabs.some(t => t.id === p.tab));
  const tab = space?.tabs.find(t => t.id === p.tab);
  if (!tab) return null;
  const mine = Object.entries(shared("editor.tabs") ?? {}).filter(([k]) => k.startsWith(`${space.id}:`)).map(([k, id]) => [k.slice(space.id.length + 1), id]);
  let file = mine.find(([, id]) => id === tab.id)?.[0];
  if (!file) {
    const named = mine.filter(([f]) => f.split("/").pop() === tab.name);
    if (named.length === 1) file = named[0][0];
  }
  // A new file with no path yet is keyed by its tab name (see the editor mod).
  const fresh = !file && p.mod === "editor" && /^Untitled-\d+$/.test(tab.name);
  return { file: file ?? null, name: file ? file.split("/").pop() : tab.name, key: file ? `${space.machine ?? ""}:${file}` : fresh ? `${space.machine ?? ""}:untitled:${tab.name}` : null };
}

export default class Pane extends View {
  init() { this.hovered = false; }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  modeButton(t, key, label, preview, current, setting = "editor.preview") {
    const active = current === preview;
    return h_flex().id(`ph-mode-${label}`).h(18).px(8).rounded(5).items_center().cursor_pointer().text_size(11.5)
      .bg(active ? t.selected : t.background)
      .text_color(active ? t.foreground : t.dim)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        setShared(setting, { ...(shared(setting) ?? {}), [key]: preview });
      })
      .child(label);
  }

  // Same row as a terminal's: icon, name, then the path, all on one line.
  editorHeader(p) {
    const t = theme();
    const pane = p.pane;
    const info = editorFile(p);
    const name = info?.name ?? "editor";
    const dir = info?.file ? info.file.slice(0, info.file.lastIndexOf("/")) || "/" : "";
    const status = info?.key ? shared("editor.status")?.[info.key] : null;
    const markdown = Boolean(info?.key) && /\.(md|markdown|mdx)$/i.test(name);
    const preview = markdown && shared("editor.preview")?.[info.key] === true;
    const picture = p.mod === "image-view" && Boolean(info?.key) && !/\.svg$/i.test(name);
    const actual = picture && shared("image.actual")?.[info.key] === true;
    return h_flex().id(`pane-head-${pane}`).size_full().px(14).gap(8).items_center().bg(t.background).text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .child(svg("mods/files/file.svg").size(14).flex_none().text_color(p.focused ? t.foreground : t.dim))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(dir))
      .when(Boolean(status), el => el.child(div().flex_none().text_color(status?.error ? t.blocked : t.muted).child(status?.text ?? "")))
      .when(markdown, el => el.child(h_flex().flex_none().p(1).gap(2).rounded(6).border_1().border_color(t.border)
        .child(this.modeButton(t, info.key, "Edit", false, preview))
        .child(this.modeButton(t, info.key, "Preview", true, preview))))
      .when(picture, el => el.child(h_flex().flex_none().p(1).gap(2).rounded(6).border_1().border_color(t.border)
        .child(this.modeButton(t, info.key, "Fit", false, actual, "image.actual"))
        .child(this.modeButton(t, info.key, "100%", true, actual, "image.actual"))))
      .when(this.hovered, el => el.child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    if (p.mod === "editor" || p.mod === "image-view") return this.editorHeader(p);
    if (p.mod === "desktop") {
      const t = theme();
      return h_flex().id(`pane-head-${pane}`).size_full().px(14).gap(8).items_center().bg(t.background).text_size(12.5)
        .on_click(() => run("pane.focus", { pane }))
        .child(svg("mods/desktop/monitor.svg").size(14).flex_none().text_color(t.foreground))
        .child(div().font_medium().text_color(t.foreground).child("Desktop"));
    }
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // A program that sets no title leaves the terminal's address ("t16"): that isn't a name.
    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed: ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().text_color(t.dim).child(p.branch ? `${folder(p.cwd)} | ${p.branch}` : folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
