// The rows under an open space: its agents and their sub-agents. Adapted
// from Herdr's agents mod (0.1.20, Apache-2.0), without the space's name.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run } from "herdr";
import { dropLine, TREE_INDENT } from "./spaces.js";
import { programIcon, statusMark } from "./ui.js";
import { RANK, agentName, duration, kidStatus } from "./model.js";

// Where an agent's icon starts, and its sub-agents' lines.
const AGENT_LEFT = 41;
const SUB_LEFT = AGENT_LEFT + 8;
// The line from a space to its agents, under the middle of its avatar, or of a
// worktree's smaller branch icon.
const SPACE_LINE = 28;
const TREE_LINE = 26;

const agentHeight = (context) => (context ? 42 : 30);
const subHeight = (context) => (context ? 38 : 26);

// How far a first line reaches up into the row above: to the avatar, the
// worktree's icon or the parent agent's icon.
const SPACE_REACH = 5;
const TREE_REACH = 6.5;
const SUB_REACH = 4;

const lineColor = (t) => t.dim + "99";

// The line going by a row on its way to the next one.
const passing = (t, x, reach = 0) => div().absolute().left(x).top(-reach).bottom(0).w(1.5).bg(lineColor(t));

// A row's own piece of line: a rounded corner on the last row, else a branch off
// the passing line. The pieces never overlap: the color is see-through and would
// get darker there.
function connector(t, x, height, reach, last) {
  const middle = height / 2 + 0.75;
  const at = (left, top) => div().absolute().left(left).top(top);
  if (last) return [at(x, -reach).w(9).h(middle + reach).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(lineColor(t))];
  return [passing(t, x, reach), at(x + 1.5, middle - 1.5).w(7.5).h(1.5).bg(lineColor(t))];
}

// A sub-agent's lines, one per level above it. `first`: of its parent's.
function subLines(t, lines, height, first) {
  return lines.map((l) => div().relative().w(9).h_full().mr(4).flex_none()
    .when(l === "│", (el) => el.child(passing(t, 0)))
    .when(l === "└" || l === "├", (el) => el.children(connector(t, 0, height, first ? SUB_REACH : 0, l === "└"))));
}

function withContext(t, label, context) {
  if (!context) return label.flex_1();
  return v_flex().flex_1().min_w(0)
    .child(label)
    .child(div().min_w(0).truncate().text_size(10.5).line_height("12px").text_color(t.dim).child(context));
}

function toggleSubs(view, a, cx) {
  cx.stop_propagation();
  if (!view.foldedSubs.delete(a.address)) view.foldedSubs.add(a.address);
  cx.notify();
}

// The sub-agents' chevron; folded, the count too, colored by the most urgent one.
function subsFold(view, a, subs, t) {
  const open = !view.foldedSubs.has(a.address);
  const top = subs.map((s) => kidStatus(s.t, view.model.listed))
    .reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
  return h_flex()
    .id(`fold-${a.address}`)
    .h(18)
    .px(3)
    .gap(3)
    .flex_none()
    .items_center()
    .rounded(4)
    .text_size(11)
    .text_color(open ? t.dim : (t[top] ?? t.dim))
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => toggleSubs(view, a, cx))
    .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
    .when(!open, (el) => el.child(String(subs.length)));
}

function pinButton(view, a, t) {
  return div()
    .id(`pin-${a.address}`)
    .flex_none()
    .p(2)
    .rounded(4)
    .text_color(t.dim)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(a.pinned ? "Unpin" : "Pin to the top of its space")
    .on_click((_e, cx) => {
      cx.stop_propagation();
      run("terminal.pin", { terminal: a.address, pinned: !a.pinned });
      // The row moves away from under the pointer, and no hover-out comes.
      view.hoveredAgent = null;
      cx.notify();
    })
    .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13));
}

function agentRow(view, a, subs, left, names, now, t) {
  const pic = programIcon(a.program, 16, t.foreground);
  const context = view.paneContext?.text(a.address);
  const when = view.since(a);
  const quiet = a.status === "idle" && !a.focused;
  const hovered = view.hoveredAgent === a.address;
  const name = agentName(a, names.tabs.get(a.tab), names.leads.get(a.tab), names.perTab.get(a.tab) > 1);
  return h_flex()
    .id(`ag-${a.address}`)
    .pl(left + AGENT_LEFT)
    .pr(8)
    .h(agentHeight(context))
    .flex_none()
    .rounded(8)
    .items_center()
    .gap(8)
    .when(a.focused, (el) => el.bg(t.selected))
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_hover((on, cx) => {
      if (on) view.hoveredAgent = a.address;
      else if (view.hoveredAgent === a.address) view.hoveredAgent = null;
      cx.notify();
    })
    .on_click(() => run("pane.focus", { pane: a.pane }))
    .when(Boolean(pic), (el) => el.child(div().id(`agent-fold-${a.address}`).flex_none()
      .when(subs.length > 0, (el) => el.on_click((_e, cx) => toggleSubs(view, a, cx)))
      .child(pic)))
    .child(withContext(t, div().min_w(0).truncate().text_color(quiet ? t.muted : t.foreground).child(name), context))
    .when(subs.length > 0, (el) => el.child(subsFold(view, a, subs, t)))
    // Pinned rows keep a small pin in view: it is why they come first.
    .when(!hovered && a.pinned, (el) => el.child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.dim)))
    .when(hovered, (el) => el.child(pinButton(view, a, t)))
    .when(!hovered && when > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
    .child(statusMark(t, a.status));
}

function subRow(view, key, { t: k, lines }, first, left, shown, t) {
  const { listed } = view.model;
  const pic = programIcon(k.program, 14, t.foreground);
  const on = k.address === shown;
  const context = view.paneContext?.text(k.address);
  return h_flex()
    .id(key)
    .pl(left + SUB_LEFT)
    .pr(8)
    .rounded(8)
    .h(subHeight(context))
    .flex_none()
    .items_center()
    .text_size(12.5)
    .when(on, (el) => el.bg(t.raised))
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
    .children(subLines(t, lines, subHeight(context), first))
    .when(Boolean(pic), (el) => el.child(div().mr(8).flex_none().child(pic)))
    .child(withContext(t, div().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address), context))
    .child(statusMark(t, kidStatus(k, listed)));
}

// An open space's rows: [{ key, agent, el }]. `names`: { tabs, leads, perTab } for titles.
// `shown`: the agent an agent block shows. Each row drops a dragged space beside this one.
export function agentRows(view, { w, i, tree }, agents, names, shown, now, t) {
  const left = tree ? TREE_INDENT : 0;
  const x = left + (tree ? TREE_LINE : SPACE_LINE), reach = tree ? TREE_REACH : SPACE_REACH;
  const rows = agents.flatMap((a, n) => {
    const last = n === agents.length - 1;
    const subs = view.model.subs.get(a.address);
    const own = { key: `ag-${a.address}`, agent: a.address, el: agentRow(view, a, subs, left, names, now, t).relative()
      .children(connector(t, x, agentHeight(view.paneContext?.text(a.address)), n === 0 ? reach : 0, last)) };
    if (view.foldedSubs.has(a.address)) return [own];
    // A kept sub-agent may show under two parents' rows when pinned: name the parent too.
    return [own, ...subs.map((s, j) => {
      const key = `sub-${a.address}-${s.t.address}`;
      const first = s.lines.length > (subs[j - 1]?.lines.length ?? 0);
      return { key, agent: s.t.address, el: subRow(view, key, s, first, left, shown, t).relative().when(!last, (row) => row.child(passing(t, x))) };
    })];
  });
  const under = view.drag.edge(w, i) === "bottom";
  return rows.map(({ key, agent, el }, n) => ({
    key,
    agent,
    el: view.drag.zone(el, w).when(under && n === rows.length - 1, (row) => row.child(dropLine(t, "bottom"))),
  }));
}
