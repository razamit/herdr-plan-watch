// Small shared pieces: status marks, avatars, the sidebar's width. Parts are from
// Herdr's spaces and agents mods (0.1.21 and 0.1.20, Apache-2.0).

import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, setShared, shared, theme } from "herdr";
import { totalText } from "./model.js";

export const RAIL_CELL = 32;
export const railCell = (el) => h_flex().flex_none().justify_center().child(el);

export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
export const sidebar = () => find(layout(), "sidebar");
export const narrow = (side = sidebar()) => (side?.size?.px ?? Infinity) < 160;

// From the rail back to the width the sidebar had.
export function expandSidebar() {
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", false);
  run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 380 });
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
export const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

export function avatar(w) {
  const color = (shared("space.colors") ?? {})[w.id] ?? "ansi6";
  const fill = color.startsWith("#") ? color : (MARK[color] ?? theme()[color]);
  const letter = EMOJI.exec(w.name)?.[0] ?? ([...w.name][0]?.toUpperCase() ?? "?");
  return h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center()
    .text_size(10.5).font_bold().text_color("#ffffff").child(letter);
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
export function programIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

const spinner = (t, size) => svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(t.working).spin(900);
const pill = (t) => h_flex().flex_none().h(18).px(6).rounded(5).bg(t.blocked + "26").items_center()
  .text_size(10.5).font_semibold().text_color(t.blocked);

// One agent's state at the end of its row.
export function statusMark(t, status) {
  if (status === "working") return spinner(t, 12).mx(1);
  if (status === "blocked") return pill(t).child("Needs you");
  const dot = div().size(7).mx(3).flex_none().rounded(4);
  if (status === "idle") return dot.border(1.5).border_color(t.idle ?? t.dim);
  return dot.bg(status === "done" ? t.done : t.dim + "00");
}

// What happens inside something closed: needs you, done, working, each with a
// count above 1. Never shrinks; the texts beside it do. `combined`: only the most
// urgent, without counts, for a row with no room; the tooltip has the rest.
export function marks(t, summary, id, combined = false) {
  const { blocked, done, working } = combined ? { blocked: 0, done: 0, working: 0, [summary.top]: 1 } : summary;
  const count = (n, color) => div().flex_none().text_size(11).text_color(color).child(String(n));
  return h_flex().id(`marks-${id}`).flex_none().gap(7).items_center().tooltip(totalText(summary))
    .when(blocked > 0, (el) => el.child(pill(t).gap(3).child("!").when(blocked > 1, (p) => p.child(String(blocked)))))
    .when(done > 0, (el) => el.child(h_flex().flex_none().gap(3).items_center()
      .child(div().size(7).flex_none().rounded(4).bg(t.done))
      .when(done > 1, (g) => g.child(count(done, t.done)))))
    .when(working > 0, (el) => el.child(h_flex().flex_none().gap(3).items_center()
      .child(spinner(t, 12))
      .when(working > 1, (g) => g.child(count(working, t.working)))));
}

// The rail's version: the most urgent state on the icon's corner, or null.
// `upper`: the top corner, where the bottom one is taken.
export function cornerMark(t, top, upper = false) {
  if (!top) return null;
  const at = div().absolute().right(-5).when(upper, (el) => el.top(-5)).when(!upper, (el) => el.bottom(-4)).size(12).rounded(6).bg(t.chrome).flex().items_center().justify_center();
  return at.child(top === "working" ? spinner(t, 10) : div().size(8).flex_none().rounded(4).bg(t[top]));
}
