// Copied from Herdr's "files" mod (Apache-2.0, see LICENSE and NOTICE); may be modified.
// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, run, shared, setShared, notify, openOverlay } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

// The last finished listing of each project, so a project opens with its old list
// while the new one loads. One entry per project name; the oldest are dropped.
const listings = globalThis[Symbol.for("herdr.projectFiles.listings")] ??= new Map();
const MAX_LISTINGS = 20;
const projectName = (cwd) => cwd?.split(/[\\/]/).filter(Boolean).pop() ?? null;
// A folder is kept as soon as it is listed, even if the user has already moved on.
function rememberFolder(name, path, list) {
  if (!name) return;
  const old = listings.get(name) ?? { entries: new Map(), marks: {}, folders: new Set(), limited: false };
  old.entries.set(path, list);
  listings.delete(name);
  listings.set(name, old);
  while (listings.size > MAX_LISTINGS) listings.delete(listings.keys().next().value);
}
function rememberListing(name, entries, marks, folders, limited) {
  if (!name) return;
  listings.delete(name);
  listings.set(name, { entries: new Map(entries), marks, folders: new Set(folders), limited });
  while (listings.size > MAX_LISTINGS) listings.delete(listings.keys().next().value);
}

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
// Rows added to the tree per step, so a long list shows up bit by bit.
const BATCH = 100;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

// Images open in the image-view mod instead of the editor.
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?|svg)$/i;
const NOT_TEXT = /\.(aab|apk|ipa|jar|war|class|zip|gz|tgz|bz2|xz|7z|rar|tar|dmg|iso|exe|dll|so|dylib|bin|o|a|pyc|wasm|png|jpe?g|gif|webp|bmp|ico|icns|tiff?|heic|pdf|docx?|xlsx?|pptx?|mp[34]|mov|avi|mkv|wav|flac|ogg|ttf|otf|woff2?|eot|sqlite3?|db|keystore|jks|p12)$/i;
// Exit 3: too large. Exit 4: binary content.
const TEXT_CHECK = 'n=$(wc -c < "$1") || exit 2; [ "$n" -le 5242880 ] || exit 3; [ "$n" -eq 0 ] && exit 0; grep -Iq "" "$1" || exit 4';
const cannotOpen = (name, reason) => notify({ title: `Can't open ${name}`, body: reason });

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.picked = new Set(); this.visible = []; this.anchor = null; this.press = null; this.dragging = false;
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.limit = BATCH; this.growing = false;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    this.rememberTab();
    this.applyChanges();
    this.reveal(cx);
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) {
      this.refresh(cx);
      if (this.loading && this.stale) cx.notify();
    }
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    rememberFolder(projectName(root), path, entries.slice(0, PER_FOLDER).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      // Show the last listing of this project at once; the load below replaces it.
      const old = listings.get(projectName(cwd));
      if (old) {
        this.entries = new Map(old.entries); this.marks = old.marks; this.limited = old.limited;
        if (!saved) this.folders = new Set(old.folders);
      }
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    // The spinner is for opening a project or a manual refresh, not for the quiet background checks.
    this.stale = request.urgent;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
        rememberListing(projectName(cwd), this.entries, this.marks, this.folders, this.limited);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) { this.loading = false; this.stale = false; }
        cx.notify();
      }
    });
  }

  // Opens the file in an editor or image tab, or goes to the tab that already has it.
  openFile(path, name, cx) {
    const file = under(this.root, path);
    const space = spaces().find(s => s.active);
    const opened = shared("editor.tabs") ?? {};
    const key = `${space?.id}:${file}`;
    const tab = space?.tabs.find(t => t.id === opened[key]) ?? space?.tabs.find(t => t.name === name && opened[`tab:${t.id}`] === file);
    if (tab) { run("tab.select", { id: tab.id }); return; }
    const on = this.on ?? null;
    const picture = IMAGE.test(name);
    // Besides images, only files the editor can show get a tab: text, up to 5 MiB.
    if (!picture && NOT_TEXT.test(name)) { cannotOpen(name, "It is not a text file."); return; }
    cx.spawn(async () => {
      if (!picture) try {
        const r = await exec("sh", ["-c", TEXT_CHECK, "check", file], { on, timeout: 15000 });
        if (r.code === 3) return cannotOpen(name, "It is larger than 5 MB.");
        if (r.code === 4) return cannotOpen(name, "It is not a text file.");
        if (r.code !== 0) return cannotOpen(name, "It cannot be read.");
      } catch (e) {
        return cannotOpen(name, String(e.message ?? e));
      }
      const before = new Set(spaces().find(s => s.id === space?.id)?.tabs.map(t => t.id));
      run("tab.new", { mod: picture ? "image-view" : "editor", props: { file, on }, name, space: space?.id });
      this.pendingTab = { before, space: space?.id, file, until: Date.now() + 5000 };
    });
  }

  // The file shown in the active tab, as a path inside this folder (or null).
  activeFile() {
    const space = spaces().find(s => s.active);
    const tab = space?.tabs.find(t => t.active);
    if (!tab || !this.root) return null;
    const mine = Object.entries(shared("editor.tabs") ?? {}).filter(([k]) => k.startsWith(`${space.id}:`)).map(([k, id]) => [k.slice(space.id.length + 1), id]);
    let file = mine.find(([, id]) => id === tab.id)?.[0];
    if (!file) {
      // A tab reopened from the "save changes?" dialog has a new id: match by name if unambiguous.
      const named = mine.filter(([f]) => f.split("/").pop() === tab.name);
      if (named.length === 1) file = named[0][0];
    }
    const prefix = under(this.root, "");
    return file?.startsWith(prefix) ? file.slice(prefix.length) : null;
  }

  // Opens the folders above the active file when it changes, so its highlight is visible.
  reveal(cx) {
    const active = this.activeFile();
    if (!active || active === this.revealed || !this.entries.get("")) return;
    this.revealed = active;
    const parts = active.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (!this.folders.has(folder)) this.toggle(folder, cx);
    }
  }

  // Remembers which tab got the file, once the new tab shows up.
  rememberTab() {
    const p = this.pendingTab;
    if (!p) return;
    const tab = spaces().find(s => s.id === p.space)?.tabs.find(t => !p.before.has(t.id));
    if (tab) setShared("editor.tabs", { ...(shared("editor.tabs") ?? {}), [`${p.space}:${p.file}`]: tab.id });
    if (tab || Date.now() > p.until) this.pendingTab = null;
  }

  // Cmd-click adds or removes a row, Shift-click selects a range, a plain click opens.
  clickRow(e, path, entry, cx) {
    if (e.modifiers.platform) {
      if (this.picked.has(path)) this.picked.delete(path); else this.picked.add(path);
      this.anchor = path;
      cx.notify();
      return;
    }
    if (e.modifiers.shift && this.anchor) {
      const a = this.visible.indexOf(this.anchor), b = this.visible.indexOf(path);
      if (a >= 0 && b >= 0) {
        this.picked = new Set(this.visible.slice(Math.min(a, b), Math.max(a, b) + 1));
        cx.notify();
        return;
      }
    }
    this.picked.clear();
    this.anchor = path;
    cx.notify();
    if (entry.dir) this.toggle(path, cx); else this.openFile(path, entry.name, cx);
  }

  // What dragging this row carries: the whole selection if the row is part of it.
  dragged(path) {
    const rel = this.picked.has(path) ? this.visible.filter(p => this.picked.has(p)) : [path];
    return (rel.length ? rel : [path]).map(p => under(this.root, p));
  }

  // Terminals take the drag natively. Editors read it from shared "files.drag".
  dragMove(e) {
    if (e.pressed_button !== "left") { this.dragEnd(); return; }
    const p = this.press;
    if (!p || Math.hypot(e.position.x - p.x, e.position.y - p.y) < 5) return;
    this.press = null;
    this.dragging = true;
    setShared("files.drag", { paths: p.paths, at: Date.now() });
  }

  dragEnd() {
    this.press = null;
    if (!this.dragging) return;
    this.dragging = false;
    const drag = shared("files.drag");
    // The editor under the pointer may run after this, so mark it instead of clearing.
    if (drag) setShared("files.drag", { ...drag, released: Date.now() });
  }

  contextMenu(event, path, kind) {
    if (!this.root) return;
    const on = this.on ?? null;
    const items = kind === "file" ? 3 : kind === "folder" ? 5 : 4;
    // One more row: Download on another machine, the file manager on this one.
    const height = 10 + 28 * (items + (on && kind === "root" ? 0 : 1));
    openOverlay({ mod: "file-menu", kind: "popup", width: 190, height, at: event.position,
      props: { path: path ? under(this.root, path) : this.root, kind, on } });
  }

  // Files dragged in from this computer are uploaded into the folder they land on.
  drop(event, folder, cx) {
    cx.stop_propagation();
    if (!this.root || !event.paths?.length) return;
    openOverlay({ mod: "downloads", kind: "dialog", width: 480, height: 400,
      props: { upload: { paths: event.paths, folder: folder ? under(this.root, folder) : this.root, on: this.on ?? null } } });
  }

  // The menu changed something on disk, or asked to refresh: reload now, and forget folders that moved or went.
  applyChanges() {
    const change = shared("files.changed");
    if (!change || change.at === this.seenChange) return;
    this.seenChange = change.at;
    if (change.gone && this.root) {
      const prefix = under(this.root, "");
      if (change.gone.startsWith(prefix)) {
        const rel = change.gone.slice(prefix.length);
        for (const folder of [...this.folders]) if (folder === rel || folder.startsWith(rel + "/")) {
          this.folders.delete(folder);
          this.entries.delete(folder);
        }
      }
    }
    if (this.context) {
      this.context.pollAt = 0;
      // Refresh also asks Git again instead of reusing a recent answer.
      if (change.reload) this.context.catchUp = true;
    }
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file, no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n... (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // Draws the next batch after this one is on screen.
  grow(count, cx) {
    if (this.growing || count < this.limit || this.limit >= TOTAL) return;
    this.growing = true;
    cx.spawn(async cx => {
      await cx.sleep(30);
      this.growing = false;
      this.limit += BATCH;
      cx.notify();
    });
  }

  rows(prefix, depth, out, t, active) {
    if (out.length >= this.limit || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= this.limit) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      const current = !entry.dir && path === active, parent = entry.dir && Boolean(active?.startsWith(`${path}/`));
      this.visible.push(path);
      const picked = this.picked.has(path);
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(current ? t.selected : t.hover))
        .when(current, el => el.bg(t.selected).font_semibold())
        .when(parent, el => el.bg(t.hover))
        .when(picked, el => el.bg(t.accent + "33"))
        .drag_paths(this.dragged(path), { on: this.on ?? null })
        .on_mouse_down("left", (e) => { this.press = { x: e.position.x, y: e.position.y, paths: this.dragged(path) }; })
        .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.contextMenu(e, path, entry.dir ? "folder" : "file"); })
        .on_click((e, cx) => this.clickRow(e, path, entry, cx))
        // Dropping on a file means "next to it".
        .on_drop((e, cx) => this.drop(e, entry.dir ? path : prefix, cx))
        .child(entry.dir ? svg(`mods/project-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/project-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(current || parent ? t.accent : t.muted))
        .child(div().flex_1().min_w(0).truncate().when(current || parent, el => el.text_color(t.accent)).child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, active);
    }
    return out;
  }

  render(cx) {
    // Asking for another render while rendering throws and the view flashes "could not be re-rendered"
    // (seen when the window comes back to the front): the state is set before the tree is built below,
    // so a notify here is not needed.
    const quiet = new Proxy(cx, { get: (target, name) => (name === "notify" ? () => {} : typeof target[name] === "function" ? target[name].bind(target) : target[name]) });
    if (key() !== this.context?.key) this.refresh(quiet);
    else this.refreshIfDue(quiet);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    if (this.pickedRoot !== this.root) { this.pickedRoot = this.root; this.picked.clear(); this.anchor = null; this.limit = BATCH; }
    this.visible = [];
    const tree = this.file ? [] : this.rows("", 0, [], t, this.activeFile());
    this.grow(tree.length, cx);
    return v_flex().id("files").on_drop((e, cx) => this.drop(e, "", cx)).on_window_mouse_move((e) => this.dragMove(e)).on_window_mouse_up("left", () => this.dragEnd()).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        // A long list leaves no empty space, so the header opens the same menu.
        .on_mouse_down("right", (e) => this.contextMenu(e, "", "root"))
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(h_flex().gap(6).items_center().flex_none()
          .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
          .when(this.loading && this.stale && !this.file, el => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.dim).spin(900))))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(!this.file, el => el.child(v_flex().id("files-tree").on_mouse_down("right", (e) => this.contextMenu(e, "", "root")).flex_1().min_h(0).overflow_y_scrollbar().p(6).children(tree)
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files..." : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file...")));
  }
}
