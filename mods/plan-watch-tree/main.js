// Herdr's spaces (0.1.21) and agents (0.1.20) lists, both Apache-2.0, joined for Plan Watch.
//
// One list for the sidebar: spaces, with each space's agents under it. A space
// opens and closes with its chevron; closed, it shows who inside needs you, is
// done or is working.
//   model.js    order, summaries, open spaces (pure, tested with node)
//   spaces.js   a space's row, its rail cell, dragging
//   agents.js   the rows under an open space
//   ui.js       marks, avatars, the sidebar's width
//   git.js, order.js, machines.js, context.js   what feeds them
//   sessions.js   which sessions are open and their names, the same file as plan-watch-usage's
//   usage-model.js   a copy of plan-watch-usage/model.js, for context.js

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import * as herdr from "herdr";
import { spaces, panes, agents, terminals, focused, run, theme, settings, shared, setShared, setAgentOrder, window } from "herdr";
import PaneContext from "./context.js";
import SpaceGit from "./git.js";
import SpaceOrder from "./order.js";
import Machines from "./machines.js";
import { Drag, spaceRow, spaceCell } from "./spaces.js";
import { agentRows } from "./agents.js";
import { ActiveOrder, FoldState, agentOrder, agentsOf, buildModel, leadPanes, summarize } from "./model.js";
import { openSessions, workingCount } from "./sessions.js";
import { expandSidebar, find, narrow, railCell, sidebar } from "./ui.js";

const OPEN_KEY = "spaces.open";
const SORT_KEY = "spaces.activeFirst"; // "off", else on
const ORDER_KEY = "spaces.activeOrder"; // when each space and agent last started working or needing the user
const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

// Context lines are measured only while they can be seen.
function listVisible(side = sidebar()) {
  if (narrow(side) || !side || side.hidden || !window()?.visible) return false;
  const lists = find(side, "sidebar-lists"), block = find(lists, "spaces");
  return Boolean(block && !lists.hidden && !block.hidden);
}

// Every space keeps one color; new ones get the least used. Shared with the other mods.
function settleColors(sp) {
  const stored = shared("space.colors") ?? {};
  const ids = new Set(sp.map((s) => s.id));
  const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(stored).length;
  for (const s of sp) {
    if (kept[s.id] || s.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[s.id] = PALETTE.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
}

export default class SpaceTree extends View {
  init(_props, cx) {
    this.git = new SpaceGit();
    this.order = new SpaceOrder(this.git);
    this.machines = new Machines(cx);
    this.drag = new Drag();
    this.fold = new FoldState(localStorage.getItem(OPEN_KEY), (text) => { if (!herdr.checking?.()) localStorage.setItem(OPEN_KEY, text); });
    this.active = new ActiveOrder(localStorage.getItem(ORDER_KEY), (text) => { if (!herdr.checking?.()) localStorage.setItem(ORDER_KEY, text); });
    this.activeFirst = localStorage.getItem(SORT_KEY) !== "off";
    this.foldedSubs = new Set(); // agents whose sub-agents are hidden
    this.hoveredSpace = null;
    this.hoveredAgent = null;
    this.stamps = new Map(); // agents the core gives no change time for -> { s, at }
    this.scroll = ScrollHandle.new(); // the focused row is brought into view through it
    this.width = null; // the list's, in the px drawn with, once laid out
    this.targetAt = -1; // that row's place among the list's children, -1 when not drawn
    if (herdr.checking?.() === false) this.paneContext = new PaneContext(cx, listVisible);
    cx.timer.every(250, (cx) => {
      const now = Date.now();
      this.git.poll(now, this.machines.folded, cx);
      if (this.order.poll(now)) cx.notify();
    });
    // The times on the rows.
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // When an agent last changed (ms), 0 when unknown. The core says; for one it
  // has no time for, the change this list saw itself. Done and idle count as
  // one: looking at a finished agent isn't the agent doing anything.
  since(a) {
    return a.since ?? this.stamps.get(a.address)?.at ?? 0;
  }

  stamp(list, now) {
    const old = this.stamps;
    this.stamps = new Map(list.filter((a) => a.since == null).map((a) => {
      const s = a.status === "done" ? "idle" : a.status;
      const last = old.get(a.address);
      return [a.address, last?.s === s ? last : { s, at: last ? now : 0 }];
    }));
  }

  // A space's rows: itself, and its agents when open.
  space(r, ctx) {
    const { t, collapsed } = ctx;
    const mine = agentsOf(this.model, r.w.id);
    const summary = summarize(this.model, [r.w.id]);
    const key = `space-${r.w.id}`;
    if (collapsed) return [{ key, el: spaceCell(r, summary, t) }];
    const own = { key, el: spaceRow(this, r, mine.length, summary, t, ctx.width) };
    if (!mine.length || !this.fold.isOpen(r.w.id)) return [own];
    return [own, ...agentRows(this, r, mine, ctx.names, ctx.shown, ctx.now, t)];
  }

  // The whole list, under a header per machine once one isn't this computer.
  // `every`: all spaces; ones still waiting for their git count but get no row.
  items(every, ctx) {
    const { t, collapsed } = ctx;
    const { machines, order } = this;
    const plain = (el) => ({ key: null, el });
    const rows = every.filter((r) => order.shown.has(r.w.id));
    const remote = machines.remote(every);
    if (!remote.length) {
      if (!rows.length && machines.loading(null, order.shown)) return [plain(machines.loadingRow(null, t, collapsed))];
      return rows.flatMap((r) => this.space(r, ctx));
    }
    const cell = (el) => plain(collapsed ? railCell(el) : el);
    return [null, ...remote].flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const about = machines.about(m);
      const inside = every.filter((r) => (r.w.machine ?? null) === m).map((r) => r.w.id);
      const head = cell(machines.head(about, summarize(this.model, inside), t, collapsed, ctx.width, ctx.sessions(m)));
      if (!collapsed && about.rebuilt) return [head];
      const guidance = !collapsed && about.login ? [plain(machines.guidance(about, t))] : [];
      if (about.folded) return [head, ...guidance];
      if (mine.length) return [head, ...guidance, ...mine.flatMap((r) => this.space(r, ctx))];
      return [head, ...guidance, machines.loading(m, order.shown) ? plain(machines.loadingRow(m, t, collapsed)) : cell(machines.empty(m, t, collapsed))];
    });
  }

  // Bring the focused agent's row, or else the active space's, into view when it
  // becomes another one or its space is moved. Opening, closing and sorting don't scroll.
  reveal(items, rows, list) {
    const at = (key) => items.findIndex((i) => i.key === key);
    const agent = list.find((a) => a.focused);
    const place = rows.findIndex((r) => r.w.active);
    const spaceAt = place < 0 ? -1 : at(`space-${rows[place].w.id}`);
    const agentAt = agent ? items.findIndex((i) => i.agent === agent.address) : -1;
    this.targetAt = agentAt >= 0 ? agentAt : spaceAt;
    const target = JSON.stringify([rows[place]?.w.id, agent?.address, this.activeFirst ? null : place, spaceAt >= 0]);
    if (target === this.revealed) return;
    this.revealed = target;
    if (this.targetAt >= 0) this.scroll.scroll_to_item(this.targetAt);
  }

  header(sp, t, collapsed) {
    const button = (id, icon, tip, click, on = false) => h_flex().id(id).when(on, (el) => el.text_color(t.accent)).size(26).flex_none().items_center().justify_center().rounded(6)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(click).child(svg(icon).size(14));
    // Sorting has its button without agents too: while on, it keeps spaces from being dragged.
    // Only spaces with agents can look open or closed; "open all" covers the rest too.
    const withAgents = sp.filter((s) => agentsOf(this.model, s.id).length);
    const allOpen = withAgents.length > 0 && withAgents.every((s) => this.fold.isOpen(s.id));
    return h_flex().h(31).flex_none().pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
      .when(collapsed, (el) => el.pl(0).pr(0).justify_center())
      .when(!collapsed, (el) => el.child(div().flex_1().child("Spaces")))
      .when(!collapsed, (el) => el.child(button("active-first", "mods/plan-watch-tree/active-first.svg", this.activeFirst ? "Needs you first, then working (on). Turn off to drag spaces." : "Needs you first, then working (off)", (_e, cx) => {
        this.activeFirst = !this.activeFirst;
        localStorage.setItem(SORT_KEY, this.activeFirst ? "on" : "off");
        cx.notify();
      }, this.activeFirst)))
      .when(!collapsed && withAgents.length > 0, (el) => el.child(button("fold-all", `mods/plan-watch-tree/${allOpen ? "close" : "open"}-all.svg`, allOpen ? "Close all spaces" : "Open all spaces", (_e, cx) => {
        allOpen ? this.fold.closeAll() : this.fold.openAll(sp.map((s) => s.id));
        cx.notify();
      })))
      .child(button("space-new", "mods/workspace-chrome/plus.svg", "New space", () => run("space.new")));
  }

  render(cx) {
    const t = theme();
    const now = Date.now();
    const side = sidebar(), collapsed = narrow(side);
    // Read once: every host read copies the whole list into JS.
    const sp = spaces(), ps = panes(), list = agents(), all = terminals();
    settleColors(sp);
    this.stamp(list, now);
    this.paneContext?.render(cx, listVisible(side), list, all);
    this.fold.start(sp.find((s) => s.active)?.id);
    this.model = buildModel(list, all, (a) => this.since(a));
    // Kept up while off too, so turning it on shows the right order.
    this.active.update(this.model, now, (a) => this.since(a));
    if (this.activeFirst) this.active.sortAgents(this.model);
    const listed = this.order.rows(sp, ps, this.model);
    const rows = this.activeFirst ? this.active.sortSpaces(listed, this.model) : listed;
    this.drag.enabled = !this.activeFirst;
    setAgentOrder(agentOrder(this.model, rows.map((r) => r.w.id)));

    const perTab = new Map();
    for (const a of [...this.model.bySpace.values()].flat()) perTab.set(a.tab, (perTab.get(a.tab) ?? 0) + 1);
    const names = { tabs: new Map(sp.flatMap((s) => s.tabs ?? []).map((tab) => [tab.id, tab])), leads: leadPanes(ps), perTab };
    const sessions = (machine) => {
      const open = openSessions(list, all, machine);
      return { open: open.length, working: workingCount(open) };
    };
    const items = this.items(rows, { sessions, t, collapsed, now, names, shown: focused()?.agent, width: this.width ?? side?.size?.px ?? 380 });
    this.reveal(items, rows, list);

    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(this.header(sp, t, collapsed))
      .child(v_flex().id("tree-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // The window resizing shrinks this list and can push the focused row out.
        .on_size_change((size, cx) => {
          // Reported in window px, and the rows are drawn zoomed.
          this.width = size.width / (settings().zoom || 1);
          if (this.targetAt >= 0) this.scroll.scroll_to_item(this.targetAt);
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => { this.drag.stop(); cx.notify(); })
        .children(items.map((i) => i.el)))
      .when(collapsed, (el) => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("expand").text_size(13).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .tooltip("Show the sidebar").on_click(expandSidebar).child("»"))));
  }
}
