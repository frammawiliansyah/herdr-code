// Ports: forward a port from the current remote machine to localhost here.
// props.part "panel" draws the sidebar section; otherwise draws the "forward a port" dialog.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, hc, spaces, run, openOverlay, closeOverlay, props, theme, appHome, checking, notify } from "herdr";

const MAX_ROWS = 6;

function currentMachine() {
  return spaces().find((s) => s.active)?.machine ?? null;
}

const label = (machine) => (machine && machine.length <= 3 ? machine.toUpperCase() : machine);

// Plain ssh machines, plus the ones routed through mods/machines/gate.sh.
function sshAddress(m) {
  if (!m) return null;
  if (!m.via) return m.target;
  const [command, , address] = m.target.split(" ");
  return command.endsWith("/machines/gate.sh") ? address : null;
}

// The ssh destination herdr-core uses for this machine.
async function sshTarget(machine) {
  const r = await hc(["machine", "ls", "--json"]);
  const found = JSON.parse(r.stdout).machines.find((m) => m.name === machine);
  const address = sshAddress(found);
  if (!address) throw new Error("This machine is not reached over plain SSH");
  return address;
}

async function ports(args) {
  const r = await exec("sh", [`${appHome()}/mods/ports/ports.sh`, ...args], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
  return r.stdout.trim();
}

// `ss -ltnpH` output -> [{ port, host, program }]
function parseListening(text) {
  const found = new Map();
  for (const line of text.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const at = cols[3].lastIndexOf(":");
    const port = Number(cols[3].slice(at + 1));
    let host = cols[3].slice(0, at).replace(/%.*$/, "").replace(/^\[|\]$/g, "");
    if (!port || host.startsWith("127.0.0.5")) continue;
    if (["0.0.0.0", "*", "::", "::1"].includes(host) || host.startsWith("127.")) host = "localhost";
    const program = line.match(/\(\("([^"]+)"/)?.[1] ?? "";
    const old = found.get(port);
    if (!old) found.set(port, { port, host, program });
    else if (host === "localhost") old.host = host;
  }
  return [...found.values()].sort((a, b) => a.port - b.port);
}

export default class Ports extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "dialog";
    this.error = null;
    if (this.part === "panel") {
      this.forwards = [];
      this.machine = null;
      this.height = null;
      this.busy = false;
      if (!checking()) {
        cx.timer.every(2000, (cx) => this.refresh(cx));
        this.refresh(cx);
      }
      return;
    }
    this.machine = currentMachine();
    this.listening = null;
    this.working = false;
    this.text = "";
    this.input = InputState.new({ value: "" });
    this.input.on("change", (_e, cx) => {
      this.text = this.input.value();
      cx.notify();
    });
    if (!checking() && this.machine) this.scan(cx);
  }

  refresh(cx) {
    const machine = currentMachine();
    if (!machine || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const target = await sshTarget(machine);
        const out = await ports(["list", machine, target]);
        this.forwards = out.split("\n").filter(Boolean).map((l) => {
          const [remote, local] = l.split(" ").map(Number);
          return { remote, local };
        }).sort((a, b) => a.remote - b.remote);
        this.machine = machine;
        this.error = null;
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.busy = false;
      this.fit();
      cx.notify();
    });
  }

  // As tall as its rows, so Files gets the rest of the sidebar.
  fit() {
    const rows = Math.min(Math.max(this.forwards.length, 1), MAX_ROWS);
    const height = 32 + rows * 30 + 12;
    if (height === this.height) return;
    this.height = height;
    run("layout.resize", { id: "sidebar-ports", px: height });
  }

  stop(remote, cx) {
    const machine = this.machine;
    cx.spawn(async (cx) => {
      try {
        await ports(["stop", machine, await sshTarget(machine), String(remote)]);
        this.forwards = this.forwards.filter((f) => f.remote !== remote);
        this.fit();
      } catch (e) {
        notify({ title: "Could not stop forwarding", body: String(e.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  scan(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("ss", ["-ltnpH"], { on: this.machine, timeout: 15000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot list ports");
        this.listening = parseListening(r.stdout);
      } catch (e) {
        this.listening = [];
        this.error = String(e.message ?? e);
      }
      cx.notify();
    });
  }

  forward(port, host, cx) {
    if (this.working) return;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      this.error = "Enter a port number from 1 to 65535";
      cx.notify();
      return;
    }
    this.working = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const local = await ports(["add", this.machine, await sshTarget(this.machine), host, String(port)]);
        notify({ title: `Port ${port} forwarded`, body: `Open at localhost:${local}` });
        this.close();
      } catch (e) {
        this.error = String(e.message ?? e);
        this.working = false;
        cx.notify();
      }
    });
  }

  close() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  panel() {
    const t = theme();
    const rows = this.forwards.map((f, i) =>
      h_flex().id(`pf-${i}`).h(30).flex_none().px(10).gap(10).rounded(7).items_center().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip("Open in browser")
        .on_click(() => exec("open", [`http://localhost:${f.local}`]))
        .child(div().flex_none().size(7).rounded_full().bg(t.done))
        .child(div().flex_none().text_color(t.foreground).child(String(f.remote)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`localhost:${f.local}`))
        .child(h_flex().id(`pf-x-${i}`).size(20).flex_none().rounded(5).items_center().justify_center()
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Stop forwarding")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.stop(f.remote, cx);
          })
          .child("×")));
    if (!rows.length) {
      rows.push(div().px(10).py(5).truncate().text_color(this.error ? t.blocked : t.dim)
        .child(this.error ?? "No forwarded ports"));
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .child(h_flex().h(32).flex_none().px(14).gap(8).items_center().text_size(12.5)
        .child(div().flex_1().font_medium().text_color(t.foreground).child("Ports"))
        .child(h_flex().id("pf-add").size(22).flex_none().rounded(5).items_center().justify_center()
          .cursor_pointer().text_size(17).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Forward a port")
          .on_click(() => openOverlay({ mod: "ports", kind: "dialog", width: 440, height: 480 }))
          .child("+")))
      .child(v_flex().id("pf-list").flex_1().min_h(0).px(10).overflow_y_scrollbar().children(rows));
  }

  button(id, text, primary, onClick) {
    const t = theme();
    return h_flex().id(id).h(32).flex_none().px(14).rounded(7).items_center().justify_center().cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.popover)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .font_medium()
      .on_click(onClick)
      .child(text);
  }

  dialog() {
    const t = theme();
    const message = (text) => div().px(10).py(8).text_color(t.dim).child(text);
    let list;
    if (!this.machine) list = [message("Port forwarding is only for remote machines.")];
    else if (this.listening === null) list = [message("Loading...")];
    else if (!this.listening.length) list = [message("No listening ports found")];
    else list = this.listening.map((p, i) =>
      h_flex().id(`pd-${i}`).h(30).flex_none().px(10).gap(12).rounded(6).items_center().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.forward(p.port, p.host, cx))
        .child(div().w(56).flex_none().text_color(t.foreground).child(String(p.port)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(p.program)));

    return v_flex().size_full().p(16).gap(12).text_size(13).bg(t.popover)
      .child(v_flex().gap(2)
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Forward a port"))
        .child(div().text_color(t.dim).child(`Open a port from ${label(this.machine) ?? "a remote machine"} on this computer.`)))
      .child(h_flex().gap(8)
        .child(div().flex_1().child(Input.new(this.input).h(32).px(10).rounded(7).border_1()
          .border_color(t.input).bg(t.background).text_color(t.foreground)))
        .child(this.button("pd-forward", this.working ? "Forwarding..." : "Forward", true,
          (_e, cx) => this.forward(Number(this.text.trim()), "localhost", cx))))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error ?? "")))
      .child(div().text_color(t.muted).child("Or pick a port that is already listening:"))
      .child(v_flex().id("pd-list").flex_1().min_h(0).p(4).rounded(8).border_1().border_color(t.border)
        .overflow_y_scrollbar().children(list))
      .child(h_flex().justify_end().child(this.button("pd-cancel", "Cancel", false, () => this.close())));
  }

  render() {
    return this.part === "panel" ? this.panel() : this.dialog();
  }
}
