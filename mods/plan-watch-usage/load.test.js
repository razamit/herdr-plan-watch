import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HEAVY, heavyLimit, measure, unplaced, summarizeLoad, heaviest, splitBar, rowSpaces, machineState, blockFit,
  memoryText, memoryOfText, cpuText, totalCpuText,
} from "./load.js";
import { openSessions, sessionNames, workingCount } from "./sessions.js";

const GB = 1024 ** 3;
const proc = (pid, parent, gb = 0, name = "node", cpu = 0) => ({ pid, parent, memory: gb * GB, cpu, name });
const reading = (pids, processes, cores = 10) => ({ pids: new Map(Object.entries(pids)), processes, cores, memory: 100 * GB });
const sessions = (...addresses) => addresses.map((address) => ({ address }));
const load = (r, ...addresses) => summarizeLoad(sessions(...addresses), measure(r, addresses), r.memory);

test("a session is its whole process tree, as a share of all cores", () => {
  const r = reading({ t1: 10, t2: 20 }, [
    proc(1, 0, 1), proc(10, 1, 1, "claude", 50), proc(11, 10, 2, "node", 150), proc(12, 11, 3, "node"), proc(20, 1, 1, "codex"), proc(30, 1, 50),
  ]);
  const usage = measure(r, ["t1", "t2"]);
  assert.deepEqual(usage.get("t1"), { memory: 6 * GB, cpu: 0.2, holder: "node", holderMemory: 5 * GB });
  const all = load(r, "t1", "t2");
  assert.equal(all.memory, 7 * GB);
  assert.equal(all.cpu, 0.2);
});

test("a process gone since the last reading is out of the sums, also when it was the parent or the session", () => {
  const tree = [proc(10, 1, 1, "claude"), proc(11, 10, 2), proc(12, 11, 4)];
  const sum = (processes) => load(reading({ t1: 10 }, processes), "t1");
  assert.equal(sum(tree).memory, 7 * GB);
  assert.equal(sum(tree.slice(0, 2)).memory, 3 * GB);
  assert.equal(sum([tree[0], tree[2]]).memory, 1 * GB, "a child whose parent is gone has no session");
  assert.equal(sum(tree.slice(1)).rows.length, 0);
});

test("a parent loop ends, and adds nothing to a session", () => {
  const loop = [proc(5, 6, 1), proc(6, 5, 2), proc(7, 7, 4), proc(8, 6, 8), proc(10, 1, 1)];
  assert.equal(load(reading({ t1: 10 }, loop), "t1").memory, 1 * GB);
  assert.equal(load(reading({ t1: 5 }, loop), "t1").memory, 1 * GB, "the others are above the session too");
});

test("a session with no matching process is not listed and adds nothing", () => {
  const r = reading({ t1: 10, t2: 99 }, [proc(10, 1, 1)]);
  const all = load(r, "t1", "t2", "t3");
  assert.equal(all.rows.length, 1);
  assert.deepEqual(heaviest([all]).map((s) => s.address), ["t1"]);
  assert.equal(all.memory, 1 * GB);
});

test("a session inside another one is counted once, for itself", () => {
  const r = reading({ outer: 10, inner: 12 }, [proc(13, 12, 8), proc(12, 10, 4), proc(11, 10, 2), proc(10, 1, 1)]);
  const usage = measure(r, ["outer", "inner"]);
  assert.equal(usage.get("outer").memory, 3 * GB);
  assert.equal(usage.get("inner").memory, 12 * GB);
  assert.equal(load(r, "outer", "inner").memory, 15 * GB);
  assert.equal(load(r, "outer").memory, 15 * GB, "a plain shell inside is part of the session");
});

test("no sessions", () => {
  const none = load(reading({}, [proc(10, 1, 1)]));
  assert.deepEqual(none, { rows: [], memory: 0, cpu: 0, bar: { heavy: 0, rest: 0 } });
  assert.equal(machineState(true, 0, true, none), "none");
  assert.equal(machineState(false, 0, true, none), "away");
});

test("the top three, equals in the order they came", () => {
  const r = reading({ a: 1, b: 2, c: 3, d: 4, e: 5 }, [proc(1, 0, 2), proc(2, 0, 5), proc(3, 0, 2), proc(4, 0, 2), proc(5, 0, 1)]);
  assert.deepEqual(heaviest([load(r, "a", "b", "c", "d", "e")]).map((s) => s.address), ["b", "a", "c"]);
});

test("the top three of all machines together, by memory", () => {
  const one = (name, sizes) => {
    const open = sizes.map((_, i) => ({ address: `${name}t${i}` }));
    return summarizeLoad(open, new Map(sizes.map((gb, i) => [`${name}t${i}`, { memory: gb * GB, cpu: 0 }])), 16 * GB);
  };
  const loads = [one("", [1, 6, 2]), one("a/", [3, 1]), one("b/", []), one("c/", [2])];
  assert.deepEqual(heaviest(loads).map((s) => s.address), ["t1", "a/t0", "t2"], "equals keep the order of the machines");
});

test("heavy starts at exactly 10 GB, or a quarter of a smaller machine's memory", () => {
  assert.deepEqual([128, 40, 16, 0].map((gb) => heavyLimit(gb * GB)), [HEAVY, HEAVY, 4 * GB, HEAVY]);
  const heavy = (gb, memory) => summarizeLoad(sessions("a"), new Map([["a", { memory: gb * GB, cpu: 0 }]]), memory * GB).rows[0].heavy;
  assert.deepEqual([heavy(10, 128), heavy(10 - 1e-6, 128), heavy(4, 16), heavy(4 - 1e-6, 16)], [true, false, true, false]);
  assert.equal(memoryText(HEAVY), "~10 GB");
  assert.equal(memoryText(HEAVY - 1024), "~9.9 GB");
  const { bar } = load(reading({ a: 1, b: 2 }, [proc(1, 0, 10), proc(2, 0, 9.9)]), "a", "b");
  assert.equal(bar.heavy, 0.1);
  assert.ok(Math.abs(bar.rest - 0.099) < 1e-9);
});

test("the bar never passes the computer's memory", () => {
  assert.deepEqual(splitBar(150, 200, 100), { heavy: 0.75, rest: 0.25 });
  assert.deepEqual(splitBar(0, 0, 0), { heavy: 0, rest: 0 });
});

test("a session that closed since the reading leaves the sums, a new one waits", () => {
  const usage = measure(reading({ t1: 10, t2: 20 }, [proc(10, 1, 1), proc(20, 1, 2)]), ["t1", "t2"]);
  assert.equal(summarizeLoad(sessions("t1", "t9"), usage, 100 * GB).memory, 1 * GB);
  assert.equal(machineState(true, 1, false, summarizeLoad(sessions("t9"), usage, 100 * GB)), "loading");
  assert.equal(machineState(true, 1, true, summarizeLoad(sessions("t1"), usage, 100 * GB)), "failed");
  assert.equal(machineState(true, 1, false, summarizeLoad(sessions("t1"), usage, 100 * GB)), "ready");
});

test("the figures as text", () => {
  assert.deepEqual([27.2 * GB, 0.6 * GB, 0.01 * GB].map(memoryText), ["~27 GB", "~0.6 GB", "<0.1 GB"]);
  assert.deepEqual(memoryOfText(14.2 * GB, 128 * GB), ["~14", " of 128 GB"]);
  assert.deepEqual(memoryOfText(2.44 * GB, 15.03 * GB), ["~2.4", " of 15 GB"]);
  assert.deepEqual([0.0112, 0.03, 0.0996, 1.2, NaN].map(cpuText), ["1.1%", "3%", "10%", "120%", "…"]);
  assert.deepEqual([0.021, 0.002, 0, NaN].map(totalCpuText), ["2%", "<1%", "0%", "…"]);
});

test("a narrow panel drops words, then bars, and three machines have a line each", () => {
  const fit = (width, height, machines) => blockFit(width, height, machines);
  assert.deepEqual(fit(368, 860, 2), { roomy: true, bars: true, lines: false, block: true, models: true, sessions: true, row: true });
  assert.deepEqual(fit(280, 860, 4), { roomy: false, bars: false, lines: true, block: true, models: true, sessions: true, row: true });
  assert.deepEqual([1, 2, 3, 4].map((n) => fit(368, 860, n).lines), [false, false, true, true]);
});

test("a low panel drops the sessions, then the second lines, then the block", () => {
  const at = (height, machines) => { const { sessions, lines, block } = blockFit(368, height, machines); return [sessions, lines, block]; };
  assert.deepEqual([459, 458, 315, 314, 271, 270].map((height) => at(height, 2)),
    [[true, false, true], [false, false, true], [false, false, true], [false, true, true], [false, true, true], [false, true, false]]);
  assert.deepEqual([413, 412, 269, 268].map((height) => at(height, 1)), [[true, false, true], [false, false, true], [false, false, true], [false, false, false]]);
  assert.deepEqual([268, 225, 224].map((height) => blockFit(368, height, 1).row), [true, true, false], "its closed row outlasts it");
});

test("rows of models take their height from the list first, and go before the block does", () => {
  const at = (height, machines, rows) => { const { sessions, lines, models, block } = blockFit(368, height, machines, rows); return [sessions, lines, models, block].map(Number).join(""); };
  // One machine: 75 px, and 18 more for each row.
  assert.deepEqual([449, 448, 305, 304, 269, 268].map((height) => at(height, 1, [2])), ["1011", "0011", "0011", "0001", "0001", "0000"]);
  // Two: two lines each, then one, then without the models. A row under one line has 2 px more.
  assert.deepEqual([495, 494, 351, 350, 311, 310, 271, 270].map((height) => at(height, 2, [1, 1])), ["1011", "0011", "0011", "0111", "0111", "0101", "0101", "0100"]);
  assert.deepEqual([453 + 36 + 2, 453 + 36 + 1].map((height) => at(height, 3, [2, 0, 0])), [at(453, 3, []), at(452, 3, [])]);
});

test("Linux: Herdr's core under the user's systemd leaves other programs of that systemd to the second look", () => {
  const at = (pid, parent, name, started = 1e6) => ({ pid, parent, memory: GB, cpu: 0, name, started });
  const r = { cores: 1, pids: new Map([["t1", 10]]), created: new Map([["t1", 1e6]]), processes: [
    at(1, 0, "systemd"), at(5, 1, "systemd"), at(6, 5, "herdr-core"), at(10, 6, "claude"), at(11, 6, "helper"), at(20, 5, "server"), at(21, 1, "server"), at(22, 5, "old", 0),
  ] };
  assert.deepEqual(unplaced(r, ["t1"]), [20, 21]);
  assert.equal(measure(r, ["t1"], new Map([[20, "t1"], [21, "t1"], [11, "t1"], [5, "t1"]])).get("t1").memory, 3 * GB);
});

const agent = (address, fields = {}) => ({ address, status: "idle", space: "s1", space_name: "Space", tab: address, title: `Title ${address}`, program: { name: "Agent", agent: true }, ...fields });
const live = (address, fields = {}) => ({ address, state: "live", program: { name: "Agent", agent: true }, ...fields });
const shell = { name: "zsh", shell: true, agent: false };

test("open sessions: live agents here, with or without a pane, each once", () => {
  const open = openSessions(
    [agent("t1", { status: "working" }), agent("server/t2", { status: "working" }), agent("gone"), agent("ended")],
    [live("t1"), live("server/t2"), live("ended", { state: "finished" }), live("t3", { program: shell }),
      live("t4", { parent: "t1", status: "working" }), live("server/t5"), live("t6", { program: { name: "tool" }, status: "blocked" }), live("t7", { program: { name: "vim" }, status: null })],
  );
  assert.deepEqual(open.map((s) => s.address), ["t1", "t4", "t6"]);
  assert.equal(workingCount(open), 2);
});

test("sessions are named as in the sidebar", () => {
  const open = openSessions(
    [agent("t1", { tab: "a" }), agent("t2", { tab: "a", title: "✦ Second" }), agent("t3", { tab: "b", title: "Third" }), agent("t4", { tab: "b" })],
    [live("t1"), live("t2"), live("t3"), live("t4", { parent: "t3", name: "Helper" }), live("t5", { template: "reviewer" })],
  );
  const spaces = [{ tabs: [{ id: "a", name: "Tab A", named: true }, { id: "b", name: "Tab B", named: true }] }];
  assert.deepEqual([...sessionNames(open, spaces, []).values()], ["Title t1", "Second", "Tab B", "Helper", "reviewer"]);
});

test("the sidebar has the same rule: its copy of sessions.js is identical", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.equal(read("../plan-watch-tree/sessions.js"), read("./sessions.js"));
});

test("a helper is named as a helper also when what started it has no pane or is a shell", () => {
  const agent = (address) => ({ address, pane: `p-${address}`, space: "s1", space_name: "Work", tab: "tab1", title: `Title ${address}`, status: "working", program: { name: "Claude", agent: true } });
  const spaces = [{ id: "s1", tabs: [{ id: "tab1", name: "Main tab", named: true }] }];
  for (const program of [{ name: "Claude", agent: true }, { name: "zsh", shell: true }]) {
    const agents = [agent("t1"), agent("t3")];
    const terminals = [
      { address: "t1", state: "live", program: { name: "Claude", agent: true } },
      { address: "t2", state: "live", parent: "t1", name: "Middle", program },
      { address: "t3", state: "live", parent: "t2", name: "Leaf", program: { name: "Claude", agent: true } },
    ];
    const names = sessionNames(openSessions(agents, terminals), spaces, [], terminals);
    assert.equal(names.get("t1"), "Main tab");
    assert.equal(names.get("t3"), "Leaf");
  }
  const loop = [{ address: "t1", state: "live", parent: "t2" }, { address: "t2", state: "live", parent: "t1", program: { shell: true } }];
  assert.equal(sessionNames(openSessions([agent("t1")], loop), spaces, [], loop).get("t1"), "Main tab");
});

test("a detached program is not counted for a terminal without a start time", () => {
  const process = (pid, parent, name) => ({ pid, parent, memory: 1, cpu: 0, name, started: 1000 });
  const reading = { cores: 1, pids: new Map([["t1", 10]]), created: new Map([["t1", null]]), processes: [process(1, 0, "launchd"), process(10, 1, "claude"), process(20, 1, "server")] };
  assert.equal(measure(reading, ["t1"], new Map([[20, "t1"]])).get("t1").memory, 1);
});

test("a row says its space only when its name doesn't tell which session it is", () => {
  const row = (address, space_name) => ({ address, program: { name: "Claude Code" }, agent: space_name ? { space_name } : null });
  const rows = [row("t1", "weather-app"), row("t2", "notes-cli"), row("t3", "recipe-box"), row("t4", "blog"), row("t5", null)];
  const names = new Map([["t1", "Claude Code"], ["t2", "Same title"], ["t3", "Same title"], ["t4", "Own title"], ["t5", "Claude Code"]]);
  assert.deepEqual([...rowSpaces(rows, names)], [["t1", "weather-app"], ["t2", "notes-cli"], ["t3", "recipe-box"]]);
});
