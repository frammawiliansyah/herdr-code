// A "Desktop" tab: forwards the remote machine's Apache Guacamole port over SSH
// and opens it in a browser window without the address bar. Closing the tab
// stops the forward. Only one such tab is offered at a time (see tab-menu).
// props: { on: machine name }
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, hc, run, panes, props, shared, setShared, theme, appHome, checking } from "herdr";

// Where Guacamole listens on the remote machine.
const REMOTE_HOST = "127.0.0.1";
const REMOTE_PORT = "8082";

// A Chromium browser gives an app window; otherwise the default browser is used.
const OPEN_WINDOW = `
if [ "$(uname)" = Darwin ]; then
  open -na "Google Chrome" --args --app="$1" 2>/dev/null || open "$1"
else
  for b in google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
    if command -v "$b" >/dev/null; then nohup "$b" --app="$1" >/dev/null 2>&1 & exit 0; fi
  done
  nohup xdg-open "$1" >/dev/null 2>&1 &
fi
`;

// Plain ssh machines, plus the ones routed through mods/machines/gate.sh.
function sshAddress(m) {
  if (!m) return null;
  if (!m.via) return m.target;
  const [command, , address] = m.target.split(" ");
  return command.endsWith("/machines/gate.sh") ? address : null;
}

async function sshTarget(machine) {
  const r = await hc(["machine", "ls", "--json"]);
  const found = JSON.parse(r.stdout).machines.find((m) => m.name === machine);
  const address = sshAddress(found);
  if (!address) throw new Error("Open this tab on a computer that reaches this machine over SSH");
  return address;
}

async function ports(args) {
  const r = await exec("sh", [`${appHome()}/mods/ports/ports.sh`, ...args], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Port forwarding failed");
  return r.stdout.trim();
}

export default class Desktop extends View {
  init(_props, cx) {
    this.on = props()?.on ?? null;
    this.url = null;
    this.error = null;
    this.target = null;
    if (!checking() && this.on) this.connect(cx);
  }

  connect(cx) {
    this.url = null;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.target = await sshTarget(this.on);
        const listed = await ports(["list", this.on, this.target]);
        const existing = listed.split("\n").map((line) => line.split(" ")).find(([remote]) => remote === REMOTE_PORT);
        let local = existing?.[1];
        if (!local) {
          local = await ports(["add", this.on, this.target, REMOTE_HOST, REMOTE_PORT]);
          // Remember that this forward is ours, so closing the tab may stop it.
          setShared("desktop.owned", this.on);
        }
        this.url = `http://localhost:${local}/`;
        // Open the window right away only when the tab was just created from the menu.
        if (Date.now() - (shared("desktop.requested") ?? 0) < 15000) {
          setShared("desktop.requested", 0);
          await this.openWindow();
        }
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      cx.notify();
    });
  }

  openWindow() {
    return exec("sh", ["-c", OPEN_WINDOW, "open", this.url], { timeout: 15000 });
  }

  async close() {
    if (!this.target || shared("desktop.owned") !== this.on) return;
    setShared("desktop.owned", null);
    await exec("sh", [`${appHome()}/mods/ports/ports.sh`, "stop", this.on, this.target, REMOTE_PORT]);
  }

  button(id, label, primary, onClick) {
    const t = theme();
    return h_flex().id(id).h(32).px(16).rounded(7).items_center().justify_center().cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.background)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .font_medium()
      .on_click(onClick)
      .child(label);
  }

  render() {
    const t = theme();
    const name = this.on ? (this.on.length <= 3 ? this.on.toUpperCase() : this.on) : "";
    let status;
    if (this.error) status = div().text_color(t.blocked).child(this.error);
    else if (this.url) status = div().text_color(t.dim).child(`Connected through ${this.url}`);
    else status = h_flex().gap(8).items_center()
      .child(svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900))
      .child(div().text_color(t.dim).child("Connecting..."));

    return v_flex().size_full().items_center().justify_center().gap(14).bg(t.background).text_size(13)
      .child(svg("mods/desktop/monitor.svg").size(40).text_color(t.muted))
      .child(div().text_size(16).font_semibold().text_color(t.foreground).child(`Remote Desktop: ${name}`))
      .child(status)
      .child(h_flex().gap(8)
        .when(Boolean(this.url), (el) => el.child(this.button("rd-open", "Open window", true, () => this.openWindow())))
        .when(Boolean(this.error), (el) => el.child(this.button("rd-retry", "Retry", true, (_e, cx) => this.connect(cx))))
        .child(this.button("rd-close", "Disconnect", false, () => {
          const tab = panes().find((p) => p.mod === "desktop")?.tab;
          if (tab) run("tab.close", { id: tab });
        })));
  }
}
