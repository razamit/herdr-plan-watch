// The title rows of the parts of Usage that open and close, and what they say closed.
// fold.js decides what that is.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { settings } from "herdr";
import { bandColors, fillWidth, apiWindowParts } from "./model.js";
import { closedProvider, closedMachines } from "./fold.js";

const mono = () => settings().font_family ?? "JetBrains Mono";
const small = (text, color, size = 11) => div().flex_none().whitespace_nowrap().text_size(size).text_color(color).child(text);

// The whole row is the button. Without `toggle` it is only a row. The arrow has no
// color of its own, so it lights up with the row. `arrow` false: one of the parts has it.
export function titleRow(t, { id, open, toggle, height = 34, gap = 8, arrow: own = true }, parts) {
  return h_flex().id(id).min_h(height).flex_none().px(8).gap(gap).items_center().rounded(8).text_color(t.dim)
    .when(Boolean(toggle), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => toggle(cx)))
    .children(parts)
    .when(Boolean(toggle) && own, (el) => el.child(arrow(open)));
}
export const arrow = (open) => svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none();

// One window as in Compact: tag, small bar, percent.
export function windowFigure(t, w, bars = true) {
  const color = bandColors(t)[w.band] ?? t.muted;
  return h_flex().gap(4).items_center().flex_none()
    .child(div().font_family(mono()).text_size(11.5).text_color(t.dim).child(w.tag))
    .when(bars, (el) => el.child(div().w(18).h(6).rounded(3).bg(color + "26").child(div().h_full().rounded(3).bg(color).w(fillWidth(w)))))
    .child(div().when(bars, (el) => el.w(34)).text_right().text_size(12).text_color(color).child(`${w.displayPercent}%`));
}

const title = (t, name, count = "") => h_flex().flex_1().min_w(0).pl(1).gap(6).items_center()
  .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(name))
  .when(Boolean(count), (el) => el.child(small(count, t.dim)));

export function closedProviderParts(t, icon, g, report, width) {
  const said = closedProvider(g, report, width);
  return [
    icon,
    title(t, said.name, said.count),
    ...(said.warn ? [small("⚠", t.ansi1, 12)] : []),
    ...(said.placeholder ? [div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(said.placeholder)] : []),
    ...(said.windows.length ? [h_flex().gap(8).items_center()
      .when(said.wrap, (el) => el.max_w("65%").flex_wrap().justify_end().py(4)).when(!said.wrap, (el) => el.flex_none())
      .when(said.stale, (el) => el.opacity(0.45))
      .children(said.windows.map((w) => windowFigure(t, w, said.bars)))] : []),
  ];
}

// Pay as you go has no limit to be close to: its first window stands for it. A long raw
// amount shortens, so the arrow stays in the row.
export function closedApiParts(t, icon, a) {
  const { tag, tokens, cost } = apiWindowParts(a.windows?.[0], a.hasCost);
  return [
    icon,
    title(t, a.label ?? ""),
    ...(tag ? [small(tag, t.dim, 11.5).font_family(mono())] : []),
    ...(tokens ? [div().min_w(0).truncate().text_size(12).text_color(t.muted).child(tokens)] : []),
    ...(cost ? [div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(cost)] : []),
  ];
}

export const memoryTitle = (t) => div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.muted).child("Memory and CPU");

// `icon(machine, size)` draws a machine's icon.
export function closedMachinesParts(t, machines, width, icon) {
  const { high, mid } = bandColors(t);
  const { each, total } = closedMachines(machines, width);
  const memory = (c) => small(c.memory, c.memory === "…" ? t.dim : c.heavy ? mid : high, 12);
  if (each) {
    return [memoryTitle(t), ...each.map((c) => h_flex().flex_none().gap(4).items_center()
      .child(icon(c.machine, 13))
      .when(Boolean(c.open), (el) => el.child(small(c.open, t.muted)))
      .when(Boolean(c.said), (el) => el.child(small(c.said, c.machine.state === "failed" ? t.ansi1 : t.dim)))
      .when(Boolean(c.memory), (el) => el.child(memory(c))))];
  }
  const { off, missing, named, nameWidth, open } = total;
  return [
    memoryTitle(t),
    ...(off ? [small(off, t.dim).when(Boolean(named), (el) => el.pr(2))] : []),
    ...(named ? [h_flex().flex_none().gap(4).items_center()
      .child(icon(named, 11).text_color(mid))
      .child(small(named.name ?? "This computer", mid).max_w(nameWidth).truncate())] : []),
    ...(missing ? [small(missing, missing.endsWith("loading") ? t.dim : t.ansi1)] : []),
    ...(open || total.memory ? [h_flex().flex_none().gap(4).items_center()
      .when(Boolean(open), (el) => el.child(small(open, t.muted)))
      .when(Boolean(total.memory), (el) => el.child(memory(total)))] : []),
  ];
}
