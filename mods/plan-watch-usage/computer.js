// The memory and CPU block at the bottom of Usage: every machine with its open agent
// sessions, their memory and CPU, the models at work, and the three heaviest of all.
// readings.js reads them, load.js has the sums, sessions.js and models.js the counting.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, spaces, panes, terminals, settings } from "herdr";
import { workingCount, openText, workingText, sessionNames } from "./sessions.js";
import { rowSpaces, machineState, heaviest, blockFit, memoryText, memoryOfText, cpuText, totalCpuText } from "./load.js";
import { bandColors } from "./model.js";
import { MEMORY } from "./fold.js";
import { titleRow, arrow, memoryTitle, closedMachinesParts } from "./titles.js";
import { MODEL_ROW, modelRows } from "./models.js";
import Readings from "./readings.js";

const percent = (share) => `${Math.round(share * 1000) / 10}%`;
const FAILED = "Could not read memory and CPU";

export default class Computer {
  constructor(shown, everyMs) {
    this.everyMs = everyMs;
    this.readings = new Readings(shown, everyMs);
  }

  read(cx) { this.readings.read(cx); }

  // null when the panel is too low for it. Too low for the open block only, its closed row
  // stands in and is no button.
  render(cx, t, size, folds) {
    this.readings.catchUp(cx);
    const machines = this.readings.machines().map((m) => ({ ...m, rows: modelRows(m.models, size.width), state: machineState(m.connected, m.open.length, m.failed, m.load) }));
    const fit = blockFit(size.width, size.height, machines.length, machines.map((m) => m.rows.length));
    if (!fit.row) return null;
    const open = fit.block && folds.open(MEMORY);
    const row = { id: "fold-memory", open, toggle: fit.block ? (cx) => folds.toggle(MEMORY, cx) : null, height: 22 };
    const box = () => v_flex().id("computer").flex_none().pt(4).border_t(1).border_color(t.border).bg(t.background);
    if (!open) return box().pb(4).child(v_flex().px(6).child(titleRow(t, row, closedMachinesParts(t, machines, size.width, (m, px) => this.icon(t, m, px)))));
    const top = heaviest(machines.filter((m) => m.state === "ready").map((m) => m.load));
    const waiting = !top.length && machines.some((m) => m.state === "loading");
    const list = fit.sessions && (top.length > 0 || waiting);
    return box()
      .when(!list, (el) => el.pb(6))
      .child(v_flex().flex_none().px(6).child(titleRow(t, { ...row, arrow: !fit.lines }, [memoryTitle(t), ...(fit.lines ? this.columns(t, fit) : [])])))
      .child(fit.lines
        ? v_flex().flex_none().px(14).children(machines.map((m) => this.withModels(t, m, fit, this.line(t, m, fit))))
        : v_flex().flex_none().gap(4).children(machines.map((m) => this.machine(t, m, fit))))
      .when(list, (el) => el.child(v_flex().flex_none().px(6).pt(4).pb(6)
        .child(h_flex().h(18).px(8).items_center().text_size(11).text_color(t.dim).child(waiting ? "Heaviest sessions · Loading…" : "Heaviest sessions"))
        .children(waiting ? [120, 92, 106].map((width) => this.placeholder(t, width)) : this.sessions(t, machines, top, fit))));
  }

  icon(t, m, size = 16) {
    return svg(`mods/workspace-chrome/${m.name === null ? "monitor" : "server"}.svg`).size(size).flex_none().text_color(m.connected ? t.muted : t.dim);
  }

  name(t, m) {
    return div().min_w(0).truncate().font_semibold().text_color(m.connected ? t.foreground : t.dim).child(m.name ?? "This computer");
  }

  // The models at work under a machine's line, each with its program's icon and how many.
  withModels(t, m, fit, line) {
    if (!fit.models || !m.rows.length) return line;
    return v_flex().flex_none().child(line).child(this.models(t, m).pb(2));
  }

  models(t, m) {
    return v_flex().flex_none().pl(24).children(m.rows.map((row) => h_flex().h(MODEL_ROW).flex_none().gap(12).items_center()
      .children(row.map(({ label, count, program }) => h_flex().flex_none().max_w("100%").gap(4).items_center().text_size(11).whitespace_nowrap()
        .child(this.program(t, program, 12))
        .child(div().min_w(0).truncate().text_color(t.muted).child(label))
        .child(div().flex_none().text_color(t.foreground).child(String(count)))))));
  }

  program(t, program, size) {
    if (!program?.icon) return div().size(size).flex_none();
    return program.tint ? svg(program.icon).size(size).flex_none().text_color(t.foreground) : image(program.icon).size(size).flex_none();
  }

  // Two lines: the name and its sessions, then the bars or why there are none. The models
  // say how many work, with the sub-agents that the count of sessions leaves out.
  machine(t, m, fit) {
    const working = workingCount(m.open), models = fit.models && m.rows.length > 0;
    const second = () => h_flex().h(18).flex_none().pl(24).gap(6).items_center();
    return v_flex().flex_none().px(14)
      .child(h_flex().h(24).flex_none().gap(8).items_center()
        .child(this.icon(t, m))
        .child(this.name(t, m))
        .when(m.connected, (el) => el.child(div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(openText(m.open.length))))
        .child(div().flex_1())
        .when(!m.connected, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("Not connected")))
        .when(working > 0 || models, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(working > 0 && !models, (el) => el
          .child(div().flex_none().text_size(12).text_color(t.working).child(fit.roomy ? workingText(working) : String(working)))))
      .when(m.state === "none", (el) => el.child(second().text_size(11.5).text_color(t.dim).child("No agent sessions open")))
      .when(m.state === "failed", (el) => el.child(second().gap(0)
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.ansi1).child(FAILED))
        .when(fit.roomy, (line) => line.child(div().flex_none().text_size(11).text_color(t.dim).child(` · again in ${this.everyMs / 1000}s`)))))
      .when(m.state === "loading" || m.state === "ready", (el) => {
        const { memory, cpu } = this.figures(t, m);
        const [used, all] = fit.roomy && memory.known ? memoryOfText(m.load.memory, m.total) : [memory.text, ""];
        return el.child(second()
          .child(this.tag(t, "RAM"))
          .child(this.bar(t, memory).flex_1().min_w(0))
          .child(h_flex().min_w(fit.roomy ? 84 : 46).flex_none().justify_end().items_center().text_size(12).text_color(memory.color).child(used)
            .when(Boolean(all), (line) => line.child(div().text_size(11.5).text_color(t.dim).child(all))))
          .child(div().w(fit.roomy ? 6 : 2).flex_none())
          .child(this.tag(t, "CPU"))
          .child(this.bar(t, cpu).w(fit.roomy ? 48 : 34).flex_none())
          .child(div().min_w(24).flex_none().whitespace_nowrap().text_right().text_size(12).text_color(cpu.color).child(cpu.text)));
      })
      .when(models, (el) => el.child(this.models(t, m)));
  }

  // The column names, in the title row. The arrow shares the last column, which without
  // bars is too narrow for both, so the names move a little to the left.
  columns(t, fit) {
    const { bars } = fit;
    const column = (width) => h_flex().w(width).flex_none().items_center().text_size(11);
    return [
      column(bars ? 94 : 37).when(!bars, (el) => el.justify_end()).child(div().text_color(t.dim).child("RAM")),
      column(bars ? 64 : 36).justify_between().child(div().text_color(t.dim).child("CPU")).child(arrow(true)),
    ];
  }

  // The same in one line, for three machines and more. A long figure, such as 100%, widens
  // its cell instead of breaking.
  line(t, m, fit) {
    const { memory, cpu } = this.figures(t, m);
    const said = { away: ["Not connected", t.dim], failed: ["Could not read", t.ansi1] }[m.state];
    const cell = (figure, bar, width) => h_flex().flex_none().gap(5).items_center()
      .when(fit.bars, (el) => el.child(this.bar(t, figure).w(bar).flex_none()))
      .child(div().min_w(width).flex_none().whitespace_nowrap().text_right().text_size(12).text_color(figure.color).child(figure.text));
    return h_flex().h(22).flex_none().gap(8).items_center()
      .child(h_flex().flex_1().min_w(0).gap(8).items_center().child(this.icon(t, m)).child(this.name(t, m)))
      .when(m.connected, (el) => el.child(div().min_w(42).flex_none().whitespace_nowrap().text_right().text_size(11).text_color(t.muted).child(openText(m.open.length))))
      .when(Boolean(said), (el) => el.child(div().min_w(fit.bars ? 166 : 81).flex_none().text_right().text_size(12).text_color(said[1]).child(said[0])))
      .when(m.state === "none", (el) => el.child(div().w(fit.bars ? 166 : 81).flex_none()))
      .when(m.state === "loading" || m.state === "ready", (el) => el.child(cell(memory, 42, 47)).child(cell(cpu, 33, 26)));
  }

  // The totals as text and as [share, color] pieces of a bar, from the left.
  figures(t, m) {
    const { high, mid } = bandColors(t), { load } = m;
    const of = (known, text, parts) => ({ known, text: known ? text : "…", parts: known ? parts : [], color: known ? high : t.dim });
    return {
      memory: of(m.state === "ready", memoryText(load.memory), [[load.bar.heavy, mid], [load.bar.rest, high]]),
      cpu: of(m.state === "ready" && !Number.isNaN(load.cpu), totalCpuText(load.cpu), [[load.cpu, high]]),
    };
  }

  tag(t, text) {
    return div().w(22).flex_none().font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted).child(text);
  }

  bar(t, { known, parts }) {
    return h_flex().h(6).gap(1).rounded(3).overflow_hidden().bg((known ? bandColors(t).high : t.muted) + "26")
      .children(parts.filter(([share]) => share > 0).map(([share, color]) => div().h_full().flex_none().min_w(4).rounded(3).bg(color).w(percent(share))));
  }

  placeholder(t, width) {
    return h_flex().h(24).flex_none().px(8).gap(9).items_center()
      .child(div().size(16).flex_none().rounded(4).bg(t.muted + "26"))
      .child(div().w(width).h(6).flex_none().rounded(3).bg(t.muted + "26"));
  }

  sessions(t, machines, top, fit) {
    const names = sessionNames(machines.flatMap((m) => m.open), spaces(), panes(), terminals());
    const where = rowSpaces(top, names);
    const on = new Map(machines.flatMap((m) => m.open.map((s) => [s.address, m.name])));
    return top.map((s) => this.session(t, s, names.get(s.address), where.get(s.address), on.get(s.address), fit));
  }

  // `space`: its space's name, only when `name` doesn't say enough. `machine`: null here.
  session(t, s, name, space, machine, fit) {
    const { mid } = bandColors(t);
    // A narrow panel has no room for the program's name, which the icon tells too.
    const [title, more] = !fit.roomy && space && name === s.program?.name ? [space, null] : [name, space];
    return h_flex().id(`load-${s.address}`).h(s.heavy ? 38 : 24).flex_none().px(8).gap(6).items_center().rounded(8)
      .cursor_pointer().hover((el) => el.bg(t.hover))
      // A helper without a pane opens in a window, as it does from the sidebar.
      .on_click(() => (s.agent ? run("pane.focus", { pane: s.agent.pane }) : run("terminal.peek", { terminal: s.address })))
      .child(this.program(t, s.program, 16))
      .child(v_flex().flex_1().min_w(0).pl(3).gap(1)
        .child(h_flex().w_full().min_w(0).overflow_hidden().gap(5).text_size(13).line_height("18px")
          // The space gets what the name leaves, so it shortens first.
          .child(div().flex_none().max_w("100%").truncate().text_color(t.foreground).child(title))
          .when(Boolean(more), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${more}`))))
        .when(s.heavy, (el) => el.child(h_flex().min_w(0).text_size(11).line_height("14px").text_color(mid)
          .child(div().min_w(0).truncate().child(s.holder))
          .when(fit.roomy, (line) => line.child(div().flex_none().child(` · ${memoryText(s.holderMemory)}`))))))
      .when(Boolean(machine), (el) => el.child(h_flex().flex_none().gap(4).items_center()
        .child(svg("mods/workspace-chrome/server.svg").size(11).flex_none().text_color(t.muted))
        .child(div().max_w(90).truncate().text_size(11).text_color(t.muted).child(machine))))
      .child(div().min_w(46).flex_none().text_right().text_size(12).text_color(s.heavy ? mid : t.muted)
        .when(s.heavy, (el) => el.font_medium()).child(memoryText(s.memory)))
      .when(fit.roomy, (el) => el.child(div().min_w(30).flex_none().text_right().text_size(11.5).text_color(t.dim).child(cpuText(s.cpu))));
  }
}
