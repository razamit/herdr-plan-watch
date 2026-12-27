// The menu link.js opens: Open, Show in Finder, Copy path. It looks and works
// like Herdr's own menu: up and down move, Enter runs, Esc closes.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, exec, notify, props, theme } from "herdr";
import { ITEMS } from "./model.js";

export default class LinkMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.busy = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(item, cx) {
    const { path, overlay } = props() ?? {};
    if (!path || this.busy) return;
    if (!item.command) {
      cx.write_to_clipboard(path);
      closeOverlay(overlay);
      return;
    }
    this.busy = true;
    // Closing the menu cancels its pending calls, so it closes after the
    // program has answered.
    cx.spawn(async () => {
      let problem;
      try {
        const result = await exec(...item.command(path));
        if (result.code !== 0) problem = result.stderr?.trim() || path;
      } catch (error) {
        problem = String(error);
      }
      if (problem) notify({ title: item.problem, body: problem, level: "error" });
      closeOverlay(overlay);
    });
  }

  render() {
    const t = theme();
    return v_flex()
      .id("link-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % ITEMS.length;
        else if (e.key === "up") this.at = (this.at + ITEMS.length - 1) % ITEMS.length;
        else if (e.key === "enter") this.choose(ITEMS[this.at], cx);
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.notify();
      })
      .children(ITEMS.map((item, i) =>
        h_flex()
          .id(`link-${item.id}`)
          .h(31)
          .px(8)
          .gap(9)
          .rounded(7)
          .items_center()
          .text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.choose(item, cx))
          .child(svg(`mods/plan-watch-links/${item.icon}.svg`).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(item.label))));
  }
}
