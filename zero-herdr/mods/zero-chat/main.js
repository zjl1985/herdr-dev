import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, TextView, ScrollHandle } from "gpui-base";
import { appHome, checking, exec, layout, openOverlay, panes, run, shared, spaces, terminals, theme, watchFolder, window } from "herdr";

const STACK = "main-view";
const CHAT = "conversation";
const SOURCE = "zero.chat.source";
const TICK = 1800;
const WATCH_RECHECK = 30_000;
const POLL_FALLBACK = 6000;

function stackIn(node) {
  if (node?.id === STACK) return node;
  for (const child of node?.children ?? []) {
    const match = stackIn(child);
    if (match) return match;
  }
  return null;
}

function source() {
  const selected = shared(SOURCE);
  const space = spaces().find(item => item.active);
  const tab = space?.tabs?.find(item => item.active);
  if (!selected || !tab || space.machine) return null;
  const pane = panes().find(item => item.tab === tab.id && item.terminal === selected.terminal
    && (item.program?.key === "codex" || item.app === "codex"));
  if (!pane?.terminal || pane.terminal.includes("/")) return null;
  const terminal = terminals().find(item => item.address === pane.terminal);
  return {
    key: JSON.stringify([pane.terminal, selected.opened]),
    pane: pane.pane,
    title: pane.title || terminal?.title || "",
    folders: [pane.cwd, terminal?.cwd, space.folder],
  };
}

function action(t, id, label, callback) {
  return div().id(id).h(26).px(9).flex().items_center().flex_none().rounded(5)
    .text_size(12).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .cursor_pointer().on_click(callback).child(label);
}

function fileMenu(file) {
  const mac = window()?.platform === "macos";
  const count = mac ? (file.exists ? (file.dir ? 2 : 3) : (file.parent ? 2 : 1)) : 1;
  openOverlay({
    mod: "files-menu",
    kind: "popup",
    at: "pointer",
    width: 206,
    height: 11 + count * 33,
    props: { context: "conversation", path: file.path, dir: file.dir, exists: file.exists, parent: file.parent },
  });
}

function attachment(t, id, file) {
  return h_flex().id(id).w_full().max_w(470).h(35).px(9).gap(7).items_center().rounded(6).text_size(13)
    .bg(t.surface).hover(s => s.bg(t.hover)).border(1).border_color(t.border)
    .cursor_pointer().tooltip(file.path)
    .on_click(() => fileMenu(file))
    .on_mouse_down("right", (_event, cx) => {
      cx.stop_propagation();
      fileMenu(file);
    })
    .child(svg(`mods/zero-ui/icons/${file.dir ? "folder" : "file"}.svg`).size(14).text_color(t.muted).flex_none())
    .child(div().min_w(0).truncate().text_color(t.accent).child(file.label))
    .when(!file.exists, el => el.child(div().flex_none().text_color(t.dim).text_size(11).child("File unavailable")));
}

function message(t, row) {
  const user = row.role === "user";
  const progress = row.phase === "commentary";
  return v_flex().id(`chat-message-${row.id}`).gap(7).p(12).rounded(8)
    .bg(user ? t.surface : t.background)
    .child(div().text_size(11).font_semibold().text_color(user ? t.accent : t.muted)
      .child(user ? "You" : progress ? "Codex · Progress" : "Codex"))
    .children(row.parts.map((part, i) => {
      const id = `chat-part-${row.id}-${i}`;
      return part.attachment
        ? attachment(t, id, part.attachment)
        : TextView.markdown(id, part.markdown).raw_html(false).selectable(true)
          .text_color(progress ? t.muted : t.foreground).text_size(13);
    }));
}

function newConversation(key) {
  return {
    key, thread: null, choices: null, rows: [], older: null, fileId: null, size: 0,
    revision: null, error: null, loading: false, nextReadAt: 0, dirty: false,
  };
}

export default class ZeroChat extends View {
  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    this.state = null;
    this.watcher = null;
    if (checking()) return;
    cx.timer.after(60, cx => this.refresh(cx));
    cx.timer.every(TICK, cx => this.refresh(cx));
  }

  close() {
    this.stopWatching();
    this.scroll.release();
  }

  showTerminal() {
    const current = source();
    this.stopWatching();
    this.state = null;
    run("layout.select", { stack: STACK, child: "main" });
    if (current) run("pane.focus", { pane: current.pane });
  }

  chooseThread(id, cx) {
    this.stopWatching();
    const next = newConversation(this.state.key);
    next.thread = id;
    this.state = next;
    this.refresh(cx);
    cx.notify();
  }

  async call(request) {
    const result = await exec("node", [appHome() + "/mods/zero-chat/session.cjs", JSON.stringify(request)], { timeout: 5000 });
    if (result.code !== 0) throw new Error("Codex conversation helper failed");
    const payload = JSON.parse(result.stdout);
    if (payload.error) throw new Error(payload.error);
    return payload;
  }

  stopWatching() {
    const watcher = this.watcher;
    if (!watcher) return;
    this.watcher = null;
    watcher.pending?.cancel();
    watcher.state.dirty = true;
  }

  watchLog(state, log, cx) {
    if (this.watcher?.state === state && this.watcher.file === log.file) return;
    this.stopWatching();
    const watcher = { ...log, state, pending: null };
    this.watcher = watcher;
    // Cover changes between reading the page and starting the first watch.
    state.nextReadAt = Math.min(state.nextReadAt, Date.now() + TICK);
    cx.spawn(async () => {
      try {
        while (this.watcher === watcher) {
          watcher.pending = watchFolder(watcher.folder);
          const paths = await watcher.pending;
          watcher.pending = null;
          if (this.watcher !== watcher || !paths.length) break;
          if (paths.includes(watcher.file) || paths.includes(watcher.folder)) state.dirty = true;
        }
      } catch {
        // Herdr limits pending folder watches. Poll while this folder is unavailable.
      } finally {
        if (this.watcher === watcher) {
          this.watcher = null;
          state.nextReadAt = Date.now() + POLL_FALLBACK;
        }
      }
    });
  }

  refresh(cx, earlier = false, manual = false) {
    const shown = stackIn(layout())?.active === CHAT;
    if (!shown || window()?.visible === false) {
      this.stopWatching();
      if (!shown) this.state = null;
      return;
    }
    const current = source();
    if (!current) {
      this.state = null;
      this.showTerminal();
      return;
    }
    if (this.state?.key !== current.key) {
      this.stopWatching();
      this.state = newConversation(current.key);
    }
    const state = this.state;
    if (state.loading || (earlier && state.older === null)) return;
    if (!state.thread && !manual && state.choices?.length) return;
    const now = Date.now();
    if (!earlier && !manual && !state.dirty && now < state.nextReadAt) return;

    state.loading = true;
    if (!earlier) {
      state.dirty = false;
      const interval = this.watcher?.state === state ? WATCH_RECHECK : state.thread ? POLL_FALLBACK : TICK;
      state.nextReadAt = now + interval;
    }
    cx.spawn(async cx => {
      const stillCurrent = () => this.state === state && source()?.key === current.key
        && stackIn(layout())?.active === CHAT && window()?.visible !== false;
      let changed = false;
      try {
        if (!state.thread) {
          const directory = await this.call({
            action: "resolve", folders: current.folders, title: current.title,
          });
          if (!stillCurrent()) return;
          changed = manual || state.choices === null || Boolean(state.error) || Boolean(directory.choices.length);
          state.error = null;
          state.choices = directory.choices;
          state.thread = directory.thread;
          if (!state.thread) return;
        }
        const page = await this.call({
          action: "read", thread: state.thread, before: earlier ? state.older : null,
          revision: manual ? null : state.revision, fileId: state.fileId,
        });
        if (!stillCurrent()) return;
        if (page.log) this.watchLog(state, page.log, cx);
        changed ||= Boolean(state.error);
        state.error = null;
        if (page.unchanged) return;
        changed = true;
        if (page.reset) {
          state.revision = null;
          state.older = null;
          state.dirty = true;
          return;
        }
        if (earlier) this.prepend(page);
        else this.applyLatest(page);
      } catch {
        if (stillCurrent() && !state.error) {
          state.error = "Could not read this conversation. You can retry or return to the terminal.";
          changed = true;
        }
      } finally {
        state.loading = false;
        if (changed && stillCurrent()) cx.notify();
      }
    });
  }

  prepend(page) {
    const state = this.state;
    const firstId = state.rows[0]?.id ?? Infinity;
    const olderRows = page.messages.filter(row => row.id < firstId);
    state.rows = [...olderRows, ...state.rows];
    state.older = page.older;
    if (olderRows.length) this.scroll.scroll_to_item(olderRows.length + Number(state.older !== null));
  }

  applyLatest(page) {
    const state = this.state;
    const atBottom = this.scroll.offset().y + this.scroll.viewport_size().height >= this.scroll.content_size().height - 12;
    const sameFile = state.fileId === page.fileId && state.size <= page.size;
    const firstId = page.messages[0]?.id;
    const lastId = state.rows.at(-1)?.id;
    const overlaps = sameFile && (firstId === undefined || lastId >= firstId)
      && !(page.messages.at(-1)?.id < lastId);
    const retained = overlaps ? state.rows.filter(row => firstId === undefined || row.id < firstId) : [];
    state.rows = [...retained, ...page.messages];
    if (!retained.length) state.older = page.older;
    state.fileId = page.fileId;
    state.size = page.size;
    state.revision = page.revision;
    if (atBottom || !sameFile) this.jumpToLatest();
  }

  jumpToLatest() {
    const state = this.state;
    if (state?.rows.length) this.scroll.scroll_to_item(state.rows.length + Number(state.older !== null));
  }

  render() {
    const t = theme();
    const current = source();
    const state = current && this.state?.key === current.key ? this.state : null;
    const rows = state?.rows ?? [];
    const hasEarlier = state?.older != null;
    const choices = state?.thread ? [] : state?.choices ?? [];
    const list = v_flex().id("chat-scroll").flex_1().min_h(0).px(14).py(10).gap(8)
      .overflow_y_scrollbar().track_scroll(this.scroll)
      .when(hasEarlier, el => el.child(action(t, "chat-earlier", "Earlier messages", (_e, cx) => this.refresh(cx, true))))
      .children(rows.map(row => message(t, row)))
      .child(div().h(1).flex_none())
      .when(Boolean(state?.error || (!rows.length && !hasEarlier)), el =>
        el.child(div().p(10).text_size(13).text_color(t.muted).child(state?.error
          || (choices.length ? "Choose the Codex conversation in this folder."
            : state?.thread ? "There are no messages yet."
              : state?.choices ? "No saved conversation in this folder yet." : "Loading conversation…"))))
      .children(choices.map(choice =>
        h_flex().id(`chat-thread-${choice.id}`).px(10).py(7).gap(10).rounded(6).text_size(13).items_center()
          .tooltip(choice.title).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => this.chooseThread(choice.id, cx))
          .child(div().flex_1().min_w(0).truncate().child(choice.title))
          .child(div().flex_none().text_color(t.dim).text_size(11).child(choice.detail))));
    return v_flex().id("zero-chat").size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .child(h_flex().h(40).px(12).gap(6).items_center().flex_none().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).flex_1().min_w(0).truncate().child("Conversation"))
        .when(rows.length > 0, el => el.child(action(t, "chat-latest", "Latest", () => this.jumpToLatest())))
        .when(Boolean(state?.error || (!rows.length && state?.choices)), el =>
          el.child(action(t, "chat-retry", "Refresh", (_e, cx) => this.refresh(cx, false, true))))
        .child(action(t, "chat-terminal", "Terminal", () => this.showTerminal())))
      .child(list);
  }
}
