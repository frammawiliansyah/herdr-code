// Machines dialog: status, Start, Stop, Connect, Route, Rename and Remove for ssh machines.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { appHome, checking, closeOverlay, exec, hc, props, run, theme } from "herdr";

const LIMIT = 30;
const title = (name) => (name.length <= 3 ? name.toUpperCase() : name);
const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

function ago(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

export default class Machines extends View {
  init(_props, cx) {
    this.list = null;
    this.error = null;
    this.busy = {};
    this.hosts = [];
    this.ips = {};
    this.edit = null; // { name, action: "rename" | "remove" }
    this.input = InputState.new();
    this.input.on("submit", (_e, cx) => this.rename(cx));
    if (checking()) return;
    cx.spawn(async (cx) => {
      const r = await this.ctl(["routes"], 5000);
      const lines = r.stdout.split("\n").filter(Boolean).map((line) => line.split(" "));
      this.hosts = lines.map(([host]) => host);
      this.ips = Object.fromEntries(lines);
      cx.notify();
    });
    this.load(cx);
    cx.timer.every(1000, (cx) => this.load(cx));
  }

  ctl(args, timeout = 45000) {
    return exec("sh", [`${appHome()}/mods/machines/ctl.sh`, ...args], { timeout });
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const [machines, state] = await Promise.all([hc(["machine", "ls", "--json"]), this.ctl(["state"], 5000)]);
        const gates = new Map(state.stdout.split("\n").filter(Boolean).map((line) => {
          const [id, stopped, trying] = line.split(" ");
          return [id, { stopped: stopped === "1", trying: Number(trying) }];
        }));
        this.list = JSON.parse(machines.stdout).machines.filter((m) => !m.temporary).map((m) => {
          const [command, id, address] = m.via ? m.target.split(" ") : [];
          const gated = Boolean(command?.endsWith("/machines/gate.sh"));
          const gate = gated ? gates.get(id) : null;
          let status = m.state === "connected" ? "connected" : m.state === "needs_login" ? "login" : "connecting";
          if (gate?.stopped) status = "stopped";
          else if (gate && status === "connecting" && gate.trying >= LIMIT) status = "paused";
          return {
            name: m.name, host: m.host, version: m.version, since: m.since_ms, via: m.via, gated, id,
            address: gated ? address : m.target, status, trying: gate?.trying ?? -1,
          };
        });
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.loading = false;
      cx.notify();
    });
  }

  // Runs a command, shows its error, then refreshes.
  perform(cx, work) {
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await work();
        if (r.code !== 0) {
          let message = r.stderr.trim() || r.stdout.trim();
          try { message = JSON.parse(message).error.message; } catch {}
          this.error = message || "It did not work";
        }
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.busy = {};
      this.load(cx);
      cx.notify();
    });
  }

  // Connect runs for up to 30s; Stop stays clickable meanwhile.
  connect(m, cx) {
    m.status = "connecting";
    m.trying = 0;
    this.perform(cx, () => this.ctl(["connect", m.id, m.name]));
  }

  stop(m, cx) {
    m.status = "stopped";
    this.perform(cx, () => this.ctl(["stop", m.id]));
  }

  enable(m, cx) {
    this.busy[m.name] = true;
    this.perform(cx, () => this.ctl(["enable", m.name, m.address]));
  }

  // Same machine, other way in: "local-rog-ssh" offers every "*-rog-ssh" host.
  routes(m) {
    const dash = m.address?.indexOf("-") ?? -1;
    if (!m.gated || dash < 0) return [];
    const suffix = m.address.slice(dash);
    return this.hosts.filter((h) => h.endsWith(suffix));
  }

  switchRoute(m, host, cx) {
    if (host === m.address || this.busy[m.name]) return;
    this.busy[m.name] = true;
    this.perform(cx, () => this.ctl(["enable", m.name, host]));
  }

  routeRow(m, routes) {
    const t = theme();
    return v_flex().gap(4)
      .child(div().text_size(12).text_color(t.dim).child("Route"))
      .children(routes.map((host) => {
        const on = host === m.address;
        const label = host.slice(0, host.indexOf("-"));
        return h_flex().id(`mc-route-${m.name}-${host}`).h(28).px(10).gap(10).flex_none().rounded(7).items_center()
          .cursor_pointer().text_size(12).border_1().border_color(on ? t.solid : t.border)
          .when(on, (el) => el.bg(t.solid))
          .text_color(on ? t.solid_foreground : t.foreground)
          .hover((s) => (on ? s.opacity(0.9) : s.bg(t.hover)))
          .on_click((_e, cx) => this.switchRoute(m, host, cx))
          .child(div().w(70).flex_none().font_medium().child(label))
          .child(div().flex_1().min_w(0).truncate().child(this.ips[host] ?? ""));
      }));
  }

  rename(cx) {
    const from = this.edit?.name;
    const to = this.input.value().trim();
    this.edit = null;
    if (!from || !to || to === from) return cx.notify();
    this.perform(cx, () => hc(["machine", "rename", from, to]));
  }

  remove(m, cx) {
    this.edit = null;
    this.perform(cx, () => hc(["machine", "rm", m.name]));
  }

  close() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  button(id, label, primary, onClick) {
    const t = theme();
    return h_flex().id(id).h(30).px(14).flex_none().rounded(8).items_center().justify_center().cursor_pointer()
      .text_size(12.5).font_medium()
      .border_1().border_color(primary ? t.solid : t.border)
      .when(primary, (el) => el.bg(t.solid))
      .text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => (primary ? s.opacity(0.9) : s.bg(t.hover)))
      .on_click(onClick)
      .child(label);
  }

  link(id, label, onClick, color) {
    const t = theme();
    return div().id(id).px(6).py(2).rounded(5).cursor_pointer().text_size(12)
      .text_color(color ?? t.dim)
      .hover((s) => s.bg(t.hover).text_color(color ?? t.foreground))
      .on_click(onClick)
      .child(label);
  }

  look(m) {
    const t = theme();
    const name = title(m.name);
    const left = Math.max(LIMIT - Math.max(m.trying, 0), 0);
    return {
      connected: { badge: "Connected", color: t.ansi2, text: `${name} is online. Its terminals and files are ready.` },
      connecting: { badge: "Connecting", color: t.working, text: m.trying >= 0 ? `Looking for ${name}. Gives up in ${left} seconds.` : `Looking for ${name}...` },
      paused: { badge: "Timed out", color: t.blocked, text: `${name} did not answer in ${LIMIT} seconds. Check that it is on and your VPN is connected.` },
      stopped: { badge: "Stopped", color: t.dim, text: `Herdr is not trying to connect. Programs on ${name} keep running.` },
      login: { badge: "Login needed", color: t.blocked, text: `Run "hc machine login ${m.name}" in a terminal.` },
    }[m.status];
  }

  actions(m) {
    const t = theme();
    const row = h_flex().gap(6).flex_none();
    if (this.busy[m.name]) return row.child(div().text_size(12).text_color(t.dim).child("Setting up..."));
    if (!m.gated) {
      if (!m.via) row.child(this.button(`mc-enable-${m.name}`, "Enable Start/Stop", false, (_e, cx) => this.enable(m, cx)));
      return row;
    }
    const connect = (_e, cx) => this.connect(m, cx);
    const stop = this.button(`mc-stop-${m.name}`, "Stop", false, (_e, cx) => this.stop(m, cx));
    if (m.status === "stopped") return row.child(this.button(`mc-start-${m.name}`, "Start", true, connect));
    row.child(stop);
    if (m.status === "paused") row.child(this.button(`mc-connect-${m.name}`, "Try again", true, connect));
    return row;
  }

  footerRow(m) {
    const t = theme();
    const edit = this.edit?.name === m.name ? this.edit.action : null;
    const cancel = this.link(`mc-cancel-${m.name}`, "Cancel", (_e, cx) => { this.edit = null; cx.notify(); });
    const row = h_flex().min_h(38).px(14).py(6).gap(6).items_center().border_t(1).border_color(t.border);
    if (edit === "rename") {
      return row
        .child(Input.new(this.input).flex_1().min_w(0).h(26).px(8).rounded(6).border_1().border_color(t.accent).text_size(12.5).text_color(t.foreground))
        .child(cancel)
        .child(this.link(`mc-save-${m.name}`, "Save", (_e, cx) => this.rename(cx), t.foreground));
    }
    if (edit === "remove") {
      return row
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(`Remove ${title(m.name)} from this list?`))
        .child(cancel)
        .child(this.link(`mc-confirm-${m.name}`, "Yes, remove", (_e, cx) => this.remove(m, cx), t.blocked));
    }
    const seen = m.status !== "connected" && m.since ? `Went offline ${ago(m.since)}` : `${m.host}, herdr-core ${m.version || "unknown"}`;
    return row
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(seen))
      .child(this.link(`mc-rename-${m.name}`, "Rename", (_e, cx) => {
        this.edit = { name: m.name, action: "rename" };
        this.input.set_value(m.name);
        this.input.focus();
        cx.notify();
      }))
      .child(this.link(`mc-remove-${m.name}`, "Remove", (_e, cx) => { this.edit = { name: m.name, action: "remove" }; cx.notify(); }));
  }

  card(m) {
    const t = theme();
    const look = this.look(m);
    const done = Math.min(Math.max(m.trying, 0), LIMIT);
    const routes = this.routes(m);
    return v_flex().flex_none().rounded(12).border_1().border_color(t.border).bg(t.background)
      .child(v_flex().p(14).gap(12)
        .child(h_flex().gap(12).items_center()
          .child(h_flex().size(40).flex_none().rounded(10).bg(t.hover).items_center().justify_center()
            .text_color(look.color).child(icon("server", 19)))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(h_flex().gap(8).items_center()
              .child(div().text_size(14.5).font_semibold().text_color(t.foreground).child(title(m.name)))
              .child(h_flex().gap(5).px(8).py(2).items_center().rounded_full().bg(t.hover)
                .child(m.status === "connecting"
                  ? svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(look.color).spin(900)
                  : div().size(6).flex_none().rounded_full().bg(look.color))
                .child(div().text_size(11).font_medium().text_color(look.color).child(look.badge))))
            .child(div().truncate().text_size(12).text_color(t.dim).child(m.address ?? "")))
          .child(this.actions(m)))
        .when(routes.length > 1, (el) => el.child(this.routeRow(m, routes)))
        .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child(look.text))
        .when(m.status === "connecting" && m.trying >= 0, (el) => el.child(h_flex().h(3).rounded_full().bg(t.hover)
          .child(div().h(3).flex_basis(0).flex_grow(done).rounded_full().bg(t.working))
          .child(div().h(3).flex_basis(0).flex_grow(LIMIT - done)))))
      .child(this.footerRow(m));
  }

  empty(text) {
    const t = theme();
    return v_flex().flex_1().gap(10).items_center().justify_center().text_color(t.dim)
      .child(icon("server", 28))
      .child(div().child(text));
  }

  render() {
    const t = theme();
    const list = this.list ?? [];
    const online = list.filter((m) => m.status === "connected").length;
    const summary = !this.list ? "Checking..." : list.length ? `${online} of ${list.length} online` : "Work on other computers over SSH";
    let body;
    if (!this.list) body = [this.empty("Loading...")];
    else if (!list.length) body = [this.empty("No remote machines yet")];
    else body = list.map((m) => this.card(m));

    return v_flex().size_full().text_size(13).bg(t.popover)
      .child(h_flex().flex_none().px(18).pt(16).pb(12).gap(10).items_center()
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child("Machines"))
          .child(div().text_size(12).text_color(t.dim).child(summary)))
        .child(h_flex().id("mc-close").size(28).flex_none().rounded(7).items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.close())
          .child(icon("x", 15))))
      .child(v_flex().id("mc-list").flex_1().min_h(0).px(18).gap(10).overflow_y_scrollbar().children(body))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(18).pt(8).text_size(12).text_color(t.blocked).child(this.error ?? "")))
      .child(v_flex().flex_none().px(18).pt(12).pb(16).gap(10)
        .child(h_flex().id("mc-add").h(36).gap(8).items_center().justify_center().rounded(9).cursor_pointer()
          .border_1().border_color(t.border).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => { this.close(); run("mod.open", { name: "machine-add" }); })
          .child(icon("plus", 14))
          .child("Add a machine"))
        .child(div().text_size(11.5).text_color(t.dim)
          .child(`Herdr tries for ${LIMIT} seconds, then waits for you. Stop pauses a machine without removing it.`)));
  }
}
