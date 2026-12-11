// An image viewer in its own tab. props: { file: absolute path, on: machine or null }.
// The app only draws files from its own folder, so the image is copied to data/images.
// The title row is drawn by the pane-header mod: this mod publishes the picture's
// size in shared "editor.status" and reads Fit/100% from "image.actual".
import { View, div, image } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, checking, exec, hc, props, setShared, settings, shared, theme } from "herdr";

// Plain ssh machines, plus the ones routed through mods/machines/gate.sh.
function sshAddress(m) {
  if (!m) return null;
  if (!m.via) return m.target;
  const [command, , address] = m.target.split(" ");
  return command.endsWith("/machines/gate.sh") ? address : null;
}

const size = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(1)} MB`);

export default class ImageView extends View {
  init(_props, cx) {
    this.file = props()?.file ?? null;
    this.on = props()?.on ?? null;
    this.key = `${this.on ?? ""}:${this.file}`;
    this.source = null;
    this.width = 0;
    this.height = 0;
    this.box = null;
    this.error = null;
    if (checking() || !this.file) return;
    this.load(cx);
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        let target = "";
        if (this.on) {
          const r = await hc(["machine", "ls", "--json"]);
          target = sshAddress(JSON.parse(r.stdout).machines.find((m) => m.name === this.on));
          if (!target) throw new Error("Cannot find the SSH address of this machine");
        }
        const ext = this.file.split(".").pop().toLowerCase();
        const copy = `data/images/${Date.now()}-${Math.floor(Math.random() * 1e9)}.${ext}`;
        const r = await exec("sh", [`${appHome()}/mods/image-view/fetch.sh`, target, this.file, `${appHome()}/${copy}`], { timeout: 120000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not open this image");
        const [bytes, width, height] = r.stdout.trim().split(" ").map(Number);
        this.source = copy;
        this.width = width;
        this.height = height;
        this.publish({ text: width ? `${width} × ${height} · ${size(bytes)}` : size(bytes), error: false });
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      cx.notify();
    });
  }

  publish(value) {
    const all = { ...(shared("editor.status") ?? {}) };
    if (value) all[this.key] = value;
    else delete all[this.key];
    setShared("editor.status", all);
  }

  async close() {
    if (!this.source) return;
    this.publish(null);
    await exec("rm", ["-f", `${appHome()}/${this.source}`]);
  }

  picture() {
    const el = image(this.source).flex_none();
    if (shared("image.actual")?.[this.key] === true && this.width) return el.w(this.width).h(this.height);
    if (!this.box) return el.size_full();
    const zoom = settings().zoom ?? 1;
    const room = { width: Math.max(this.box.width / zoom - 48, 1), height: Math.max(this.box.height / zoom - 48, 1) };
    // Without known dimensions the element fills the pane and keeps the aspect itself.
    if (!this.width) return el.w(room.width).h(room.height);
    // Small pictures stay at their own size instead of being blown up.
    const scale = Math.min(1, room.width / this.width, room.height / this.height);
    return el.w(Math.round(this.width * scale)).h(Math.round(this.height * scale));
  }

  render() {
    const t = theme();
    if (!this.source) {
      return div().size_full().p(16).bg(t.background).text_size(13).text_color(this.error ? t.blocked : t.dim)
        .child(this.error ?? (this.file ? "Loading image..." : "No image"));
    }
    const actual = shared("image.actual")?.[this.key] === true && Boolean(this.width);
    return v_flex().id("iv-root").size_full().min_h(0).bg(t.background)
      .on_size_change((box, cx) => {
        this.box = box;
        cx.notify();
      })
      .child(actual
        ? div().id("iv-scroll").size_full().overflow_scroll().p(24).child(this.picture())
        : v_flex().size_full().items_center().justify_center().child(this.picture()));
  }
}
