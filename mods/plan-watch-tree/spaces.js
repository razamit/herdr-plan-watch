// A space's row: chevron, avatar, name, git tail, what goes on inside when
// closed. Also its rail cell and dragging. Adapted from Herdr's spaces mod
// (0.1.21, Apache-2.0).

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, exec, notify, window } from "herdr";
import { place } from "./git.js";
import { avatar, cornerMark, marks, railCell, EMOJI, RAIL_CELL } from "./ui.js";
import { fit, totalText } from "./model.js";

// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
// Both of them, the Finder button and the gaps.
const ROOMY = 2 * SIDE_MIN + 22 + 16;
// How far a worktree's row, and everything under it, sits to the right.
export const TREE_INDENT = 18;

// Shows a space's current folder in Finder. Only for spaces on this Mac.
async function openInFinder(path) {
  let problem;
  try { const r = await exec("open", ["-a", "Finder", path]); if (r.code !== 0) problem = r.stderr; }
  catch (e) { problem = String(e); }
  if (problem !== undefined) notify({ title: "Couldn't open in Finder", body: problem || path, level: "error" });
}

function menu(w) {
  // A popup is as tall as its items; height is only the most.
  openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
}

// Dragging a space over the list. An open space's agent rows belong to it, so a
// drop anywhere in the block lands beside the whole block.
export class Drag {
  constructor() {
    this.enabled = true; // off while the list sorts itself: a drop would not stay
    this.stop();
  }

  start(id) {
    this.pressed = id;
    this.over = id;
  }

  stop() {
    this.pressed = null;
    this.over = null;
  }

  // Makes a row of space `w` a place to drop on. `click`: what a plain release does.
  zone(el, w, click) {
    return el
      .on_mouse_move((e, cx) => {
        if (this.pressed === null) return;
        // Released outside the list: no mouse-up came here.
        if (e.pressed_button !== "left") { this.stop(); cx.notify(); return; }
        const source = spaces().find((s) => s.id === this.pressed);
        const over = source && (this.enabled || source.id === w.id) && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over === over) return;
        this.over = over;
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => {
        const { pressed: from, over } = this;
        this.stop();
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) click?.();
        cx.notify();
      });
  }

  // Which edge of space `w`'s block the dragged one would land on, or null.
  edge(w, i) {
    if (this.pressed === null || this.over !== w.id || this.pressed === w.id) return null;
    const from = spaces().findIndex((s) => s.id === this.pressed);
    return from < i ? "bottom" : "top";
  }
}

// The line showing where a dragged space lands. Its row must be relative().
export const dropLine = (t, edge) => div().absolute().left(0).right(0).h(2).bg(t.accent)
  .when(edge === "bottom", (el) => el.bottom(0))
  .when(edge === "top", (el) => el.top(0));

// Only what's unusual, after the name: "herdr · spike ↓2 ↑1". The repo or
// branch goes when the name already says it (a worktree is named after its branch),
// and master/main go: nearly every space is on one. When the row is full, it
// and the name both start from their text's width and give way in proportion;
// beside marks or in a tight row (`first`) it gives way before the name does, down to nothing.
function gitTail(g, tree, name, first, t) {
  const raw = g.branch ?? "detached";
  const fullName = name.toLowerCase();
  const emoji = EMOJI.exec(name)?.[0];
  const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
  const same = (a) => [fullName, label].includes(a.toLowerCase());
  const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
  const repo = tree || same(g.name) ? "" : g.name;
  const text = [repo, branch].filter(Boolean).join(" · ");
  return h_flex()
    .flex_auto()
    .min_w(text && !first ? SIDE_MIN : 0)
    .when(first, (el) => el.flex_shrink(1000).overflow_hidden())
    .gap(5)
    .justify_end()
    .items_center()
    .text_size(11.5)
    .text_color(t.dim)
    .when(Boolean(text), (el) => el.child(div().min_w(0).truncate().child(text)))
    .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`↑${g.ahead}`)))
    .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`↓${g.behind}`)));
}

// `view`: the mod's view, for drag, fold and hover state.
// `agents`: how many it lists. `summary`: what they are up to. `width`: the list's.
export function spaceRow(view, { w, i, g, tree }, agents, summary, t, width) {
  const { drag, fold } = view;
  const open = agents > 0 && fold.isOpen(w.id);
  const marked = !open && Boolean(summary.top);
  // Left after the list's and the row's paddings, the chevron and the avatar.
  const room = width - 16 - 8 - 20 - (tree ? TREE_INDENT + 13 : 18) - 8;
  const { count, finder, tail, combined } = fit(room, marked ? summary : null, agents);
  // No room for both texts at their least: the tail gives way first here too.
  const tight = marked || room < ROOMY;
  const edge = drag.edge(w, i);
  // Over an open space the bottom line goes under its last agent.
  const line = edge === "top" || (edge === "bottom" && !open);
  const hovered = view.hoveredSpace === w.id && drag.pressed === null && !w.machine && window()?.platform === "macos" && finder;
  const chevron = h_flex().id(`space-fold-${w.id}`).w(20).h_full().flex_none().items_center().justify_center()
    .cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground))
    .tooltip(`${open ? "Hide" : "Show"} ${agents === 1 ? "1 agent" : `${agents} agents`}`)
    // Its own press: the row would select the space or start a drag.
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); fold.toggle(w.id); cx.notify(); })
    .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none());
  const row = h_flex()
    .relative()
    .id(`space-${w.id}`)
    .pl(tree ? TREE_INDENT : 0)
    .pr(8)
    .h(tree ? 28 : 30)
    .flex_none()
    .items_center()
    .rounded(8)
    .when(w.active, (el) => el.bg(t.selected))
    .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
    .when(drag.enabled && drag.pressed === w.id && drag.over !== w.id, (el) => el.opacity(0.5))
    .when(line, (el) => el.child(dropLine(t, edge)))
    .on_hover((on, cx) => {
      if (on) view.hoveredSpace = w.id;
      else if (view.hoveredSpace === w.id) view.hoveredSpace = null;
      cx.notify();
    })
    .on_mouse_down("left", () => drag.start(w.id))
    .on_mouse_down("right", () => menu(w))
    .child(agents > 0 ? chevron : div().w(20).flex_none())
    .child(h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(tree ? svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim) : avatar(w))
      .child(div().when(tail, (el) => el.flex_initial()).when(!tail, (el) => el.flex_1()).min_w(tight ? 0 : SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
      .when(count, (el) => el.child(div().id(`count-${w.id}`).flex_none().text_size(11.5).text_color(t.dim)
        .tooltip(agents === 1 ? "1 session" : `${agents} sessions`).child(String(agents))))
      .when(tail, (el) => el.child(g ? gitTail(g, tree, w.name, tight, t) : div().flex_1()))
      .when(hovered, (el) => el.child(h_flex().id(`finder-${w.id}`).size(22).flex_none().items_center().justify_center().rounded(5)
        .cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip("Open in Finder")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); const path = place(w, panes()); if (path) openInFinder(path); })
        .child(svg("mods/plan-watch-tree/folder-open.svg").size(14))))
      .when(marked, (el) => el.child(marks(t, summary, w.id, combined))));
  return drag.zone(row, w, () => run("space.select", { id: w.id }));
}

// The rail: the avatar, with its most urgent state on the corner.
export function spaceCell({ w }, summary, t) {
  const corner = cornerMark(t, summary.top);
  const text = totalText(summary);
  return railCell(h_flex()
    .id(`space-${w.id}`)
    .w(RAIL_CELL)
    .h(30)
    .rounded(6)
    .justify_center()
    .items_center()
    .when(w.active, (el) => el.bg(t.selected))
    .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
    .tooltip(text ? `${w.name}: ${text}` : w.name)
    .on_click(() => run("space.select", { id: w.id }))
    .child(div().relative().flex_none().child(avatar(w)).when(Boolean(corner), (el) => el.child(corner))));
}
