// Downloads from remote machines, and uploads of files dropped on the Files panel.
// props.part:
//   "bar"    summary at the bottom of the sidebar
//   (none)   the dialog with every transfer; props.start = {path, kind, on} begins a
//            download, props.upload = {paths, folder, on} begins uploads
// Closing the dialog only minimizes it: jobs.sh keeps copying in the background.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, hc, openOverlay, props, run, setShared, shared, theme, window } from "herdr";

const BAR = "sidebar-downloads";
const base = (path) => path.split("/").filter(Boolean).pop() ?? "/";
const title = (name) => (name.length <= 3 ? name.toUpperCase() : name);
const icon = (name, size) => svg(name === "download" || name === "upload" ? `mods/downloads/${name}.svg` : `mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const where = (machine) => (machine ? title(machine) : "this computer");
const word = (jobs) => (jobs.every((j) => j.up) ? "upload" : jobs.some((j) => j.up) ? "transfer" : "download");
const many = (n, name) => `${n} ${name}${n === 1 ? "" : "s"}`;

// Plain ssh machines, plus the ones routed through mods/machines/gate.sh.
function sshAddress(m) {
  if (!m) return null;
  if (!m.via) return m.target;
  const [command, , address] = m.target.split(" ");
  return command.endsWith("/machines/gate.sh") ? address : null;
}

function bytes(n) {
  if (n < 1000) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 1000 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

function duration(seconds) {
  if (seconds < 60) return `${Math.max(Math.round(seconds), 1)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

// A folder's size on the server is an estimate, so a running job stops at 99%.
const percent = (done, total) => (total > 0 ? Math.min(Math.floor((done / total) * 100), 99) : 0);

function progress(value, color) {
  const t = theme();
  return h_flex().h(4).flex_none().rounded_full().bg(t.hover)
    .child(div().h(4).flex_basis(0).flex_grow(value).rounded_full().bg(color))
    .child(div().h(4).flex_basis(0).flex_grow(100 - value));
}

export default class Downloads extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "dialog";
    this.jobs = null;
    this.error = null;
    this.ticks = 0;
    this.stamp = null;
    if (checking()) return;
    const start = props()?.start, upload = props()?.upload;
    if (start) this.start(start, cx);
    else if (upload) this.upload(upload, cx);
    else this.load(cx);
    cx.timer.every(1000, (cx) => {
      // The sidebar looks less often when nothing is moving.
      const stamp = shared("downloads.stamp") ?? null;
      const busy = this.jobs?.some((j) => j.state === "running");
      if (this.part === "bar" && !busy && stamp === this.stamp && ++this.ticks < 5) return;
      this.stamp = stamp;
      this.ticks = 0;
      if (window()?.visible) this.load(cx);
    });
  }

  jobsh(args) {
    return exec("bash", [`${appHome()}/mods/downloads/jobs.sh`, ...args], { timeout: 20000 });
  }

  async address(on) {
    const r = await hc(["machine", "ls", "--json"]);
    const target = sshAddress(JSON.parse(r.stdout).machines.find((m) => m.name === on));
    if (!target) throw new Error("Cannot find the SSH address of this machine");
    return target;
  }

  upload({ paths, folder, on }, cx) {
    cx.spawn(async (cx) => {
      try {
        const target = on ? await this.address(on) : "";
        for (const path of paths) {
          const s = await this.jobsh(["upload", target, on ?? "", path, folder]);
          if (s.code !== 0) throw new Error(s.stderr.trim() || "Could not start the upload");
        }
        run("layout.show", { id: BAR });
        setShared("downloads.stamp", Date.now());
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.load(cx);
      cx.notify();
    });
  }

  start({ path, kind, on }, cx) {
    cx.spawn(async (cx) => {
      try {
        const target = await this.address(on);
        const s = await this.jobsh(["start", target, on, path, kind === "folder" ? "folder" : "file"]);
        if (s.code !== 0) throw new Error(s.stderr.trim() || "Could not start the download");
        run("layout.show", { id: BAR });
        setShared("downloads.stamp", Date.now());
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.load(cx);
      cx.notify();
    });
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await this.jobsh(["list"]);
        this.jobs = r.stdout.split("\n").filter(Boolean).map((line) => {
          const [id, state, done, total, started, ended, now, machine, kind, source, dest, direction, folder, error] = line.split("\t");
          const seconds = Math.max(Number(ended || now) - Number(started), 1);
          return { id, state, done: Number(done), total: Number(total), seconds, machine, kind, source, dest, up: direction === "up", folder, error };
        }).reverse();
        // A finished upload is a new file for the Files panel to show.
        const uploaded = this.jobs.filter((j) => j.up && j.state === "done").map((j) => j.id).join();
        if (uploaded && uploaded !== this.uploaded) setShared("files.changed", { at: Date.now(), gone: null });
        this.uploaded = uploaded;
        if (this.part === "bar" && !this.jobs.length) run("layout.hide", { id: BAR });
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.loading = false;
      cx.notify();
    });
  }

  perform(args, cx) {
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const r = await this.jobsh(args);
        if (r.code !== 0 && r.stderr.trim()) this.error = r.stderr.trim();
        setShared("downloads.stamp", Date.now());
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.load(cx);
      cx.notify();
    });
  }

  close() {
    const id = props()?.overlay;
    if (id !== undefined && id !== null) closeOverlay(id);
    else run("overlay.close");
  }

  link(id, label, onClick, color) {
    const t = theme();
    return div().id(id).px(6).py(2).flex_none().rounded(5).cursor_pointer().text_size(12)
      .text_color(color ?? t.dim)
      .hover((s) => s.bg(t.hover).text_color(color ?? t.foreground))
      .on_click(onClick)
      .child(label);
  }

  card(j) {
    const t = theme();
    const name = base(j.source);
    const from = where(j.machine);
    const pct = percent(j.done, j.total);
    const speed = j.done / j.seconds;
    const left = speed > 0 && j.total > j.done ? ` · about ${duration((j.total - j.done) / speed)} left` : "";
    const look = {
      running: {
        badge: j.total ? `${pct}%` : "Starting", color: t.working,
        text: j.up
          ? `Uploading this ${j.kind} to ${from}. You can minimize and keep working.`
          : `Copying this ${j.kind} from ${from} to your Downloads folder. You can minimize and keep working.`,
        status: j.up && !j.done ? `Waiting to send ${bytes(j.total)}`
          : j.total ? `${bytes(j.done)} of ${bytes(j.total)} · ${bytes(Math.round(speed))}/s${left}` : "Checking the size...",
      },
      done: {
        badge: "Done", color: t.ansi2,
        text: `Saved ${j.up ? `on ${from} ` : ""}as ${j.dest.replace(/^\/(Users|home)\/[^/]+/, "~")}`,
        status: `${bytes(j.total)} in ${duration(j.seconds)}`,
      },
      failed: { badge: "Failed", color: t.blocked, text: j.error || `The ${j.up ? "upload" : "download"} did not finish.`, status: "Nothing was saved" },
      cancelled: { badge: "Cancelled", color: t.dim, text: `You stopped this ${j.up ? "upload" : "download"}.`, status: "Nothing was saved" },
    }[j.state];
    if (!look) return div();

    const footer = h_flex().min_h(38).px(14).py(6).gap(6).items_center().border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(look.status));
    if (j.state === "running") {
      footer.child(this.link(`dl-cancel-${j.id}`, "Cancel", (_e, cx) => this.perform(["cancel", j.id], cx), t.blocked));
    } else {
      if (j.state === "done") {
        // An upload ends up on the other machine, so there is nothing to open here.
        if (!j.up) footer.child(this.link(`dl-reveal-${j.id}`, window()?.platform === "macos" ? "Show in Finder" : "Open folder",
          (_e, cx) => this.perform(["reveal", j.id], cx), t.foreground));
      } else {
        footer.child(this.link(`dl-retry-${j.id}`, "Try again", (_e, cx) => this.perform(["retry", j.id], cx), t.foreground));
      }
      footer.child(this.link(`dl-remove-${j.id}`, "Remove", (_e, cx) => this.perform(["remove", j.id], cx)));
    }

    return v_flex().flex_none().rounded(12).border_1().border_color(t.border).bg(t.background)
      .child(v_flex().p(14).gap(12)
        .child(h_flex().gap(12).items_center()
          .child(h_flex().size(40).flex_none().rounded(10).bg(t.hover).items_center().justify_center()
            .text_color(look.color).child(icon(j.kind === "folder" ? "folder" : "file-text", 19)))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(h_flex().gap(8).items_center()
              .child(div().min_w(0).truncate().text_size(14.5).font_semibold().text_color(t.foreground).child(name))
              .child(h_flex().flex_none().gap(5).px(8).py(2).items_center().rounded_full().bg(t.hover)
                .child(j.state === "running"
                  ? svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(look.color).spin(900)
                  : div().size(6).flex_none().rounded_full().bg(look.color))
                .child(div().text_size(11).font_medium().text_color(look.color).child(look.badge))))
            .child(div().truncate().text_size(12).text_color(t.dim).child(j.up ? `To ${from}: ${j.folder}` : `${title(j.machine)}: ${j.source}`))))
        .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child(look.text))
        .when(j.state === "running", (el) => el.child(progress(pct, t.working))))
      .child(footer);
  }

  dialog() {
    const t = theme();
    const jobs = this.jobs ?? [];
    const running = jobs.filter((j) => j.state === "running").length;
    const finished = jobs.length - running;
    const summary = !this.jobs ? "Checking..." : running ? `${running} in progress` : jobs.length ? "Everything is finished" : "Files you copy between machines";
    const kind = props()?.upload && !jobs.length ? "upload" : jobs.length ? word(jobs) : "download";
    const heading = `${title(kind[0])}${kind.slice(1)}s`;
    let body;
    if (jobs.length) body = jobs.map((j) => this.card(j));
    else {
      body = [v_flex().flex_1().gap(10).items_center().justify_center().text_color(t.dim)
        .child(icon(props()?.upload ? "upload" : "download", 28))
        .child(div().child(!this.jobs || props()?.start || props()?.upload ? "Starting..." : "No downloads yet"))];
    }

    return v_flex().size_full().text_size(13).bg(t.popover)
      .child(h_flex().flex_none().px(18).pt(16).pb(12).gap(10).items_center()
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(heading))
          .child(div().text_size(12).text_color(t.dim).child(summary)))
        .child(h_flex().id("dl-close").size(28).flex_none().rounded(7).items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.close())
          .child(icon("x", 15))))
      .child(v_flex().id("dl-list").flex_1().min_h(0).px(18).gap(10).overflow_y_scrollbar().children(body))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(18).pt(8).text_size(12).text_color(t.blocked).child(this.error ?? "")))
      .child(v_flex().flex_none().px(18).pt(12).pb(16).gap(10)
        .child(h_flex().gap(8)
          .when(finished > 0, (el) => el.child(this.wide("dl-clear", "Clear finished", (_e, cx) => this.perform(["clear"], cx))))
          .child(this.wide("dl-minimize", running ? "Minimize" : "Close", () => this.close())))
        .child(div().text_size(11.5).text_color(t.dim)
          .child(`${heading} keep running when minimized. Follow them at the bottom of the sidebar.`)));
  }

  wide(id, label, onClick) {
    const t = theme();
    return h_flex().id(id).h(36).flex_1().items_center().justify_center().rounded(9).cursor_pointer()
      .border_1().border_color(t.border).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(label);
  }

  bar() {
    const t = theme();
    const jobs = this.jobs ?? [];
    if (!jobs.length) return div().size_full();
    const running = jobs.filter((j) => j.state === "running");
    const failed = jobs.filter((j) => j.state === "failed").length;
    const done = jobs.filter((j) => j.state === "done").length;
    const total = running.reduce((sum, j) => sum + j.total, 0);
    const got = running.reduce((sum, j) => sum + Math.min(j.done, j.total), 0);
    const pct = percent(got, total);
    const color = running.length ? t.working : failed ? t.blocked : t.ansi2;
    const kind = word(running.length ? running : jobs);
    const label = running.length === 1 ? base(running[0].source)
      : running.length ? many(running.length, kind)
      : failed ? `${many(failed, kind)} failed`
      : done ? `${many(done, kind)} complete` : `${title(kind[0])}${kind.slice(1)} cancelled`;
    const detail = running.length ? (total ? `${pct}% · ${bytes(got)} of ${bytes(total)}` : "Starting...") : "Click for details";

    return v_flex().size_full().px(10).justify_center().border_t(1).border_color(t.border)
      .child(v_flex().id("dl-bar").gap(6).px(8).py(6).rounded(8).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => openOverlay({ mod: "downloads", kind: "dialog", width: 480, height: 400 }))
        .child(h_flex().gap(9).items_center()
          .child(h_flex().flex_none().text_color(color).child(icon(running.length ? (kind === "upload" ? "upload" : "download") : failed ? "x" : "circle-check", 15)))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(12.5).text_color(t.foreground).child(label))
            .child(div().truncate().text_size(11).text_color(t.dim).child(detail)))
          .when(!running.length, (el) => el.child(h_flex().id("dl-dismiss").size(20).flex_none().rounded(5).items_center().justify_center()
            .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Dismiss")
            .on_click((_e, cx) => { cx.stop_propagation(); this.perform(["clear"], cx); })
            .child(icon("x", 12)))))
        .when(running.length > 0, (el) => el.child(progress(pct, color))));
  }

  render() {
    return this.part === "bar" ? this.bar() : this.dialog();
  }
}
