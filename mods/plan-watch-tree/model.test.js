import { test } from "node:test";
import assert from "node:assert/strict";
import * as m from "./model.js";

const A = (address, space, status, x = {}) => ({ address, space, status, since: 1, seq: 0, pinned: false, tab: "t", ...x });
const K = (address, parent, status, x = {}) => ({ address, parent, status, state: "live", ...x });

test("order: pinned, needs you, done, working, idle, newest first", () => {
  const agents = [A("i", "s", "idle"), A("w1", "s", "working", { since: 5 }), A("w2", "s", "working", { since: 9 }), A("d", "s", "done"), A("b", "s", "blocked"), A("p", "s", "idle", { pinned: true }), A("o", "s2", "idle")];
  const model = m.buildModel(agents, []);
  assert.deepEqual(m.agentsOf(model, "s").map((a) => a.address), ["p", "b", "d", "w2", "w1", "i"]);
  assert.deepEqual(m.agentOrder(model, ["s2", "s"]), ["o", "p", "b", "d", "w2", "w1", "i"]);
});

test("helpers: error is blocked, done is no news, dead ones ignored", () => {
  const agents = [A("a", "s", "working"), A("b", "s", "done")];
  const model = m.buildModel(agents, [K("k1", "a", "error"), K("k2", "k1", "working"), K("k3", "a", "done"), K("k4", "a", "blocked", { state: "exited" })]);
  assert.deepEqual(m.summarize(model, ["s"]), { blocked: 1, done: 1, working: 2, top: "blocked" });
  assert.deepEqual(m.agentsOf(model, "s").map((a) => a.address), ["a", "b"]);
  assert.deepEqual(model.subs.get("a").map((s) => [s.t.address, s.lines.join("")]), [["k1", "├"], ["k2", "│└"], ["k3", "└"]]);
});

test("a kept helper sits under its parent, counts once, keeps its place in the order", () => {
  const model = m.buildModel([A("a", "s", "idle"), A("k", "s", "done"), A("z", "s", "idle", { since: 0 })], [K("k", "a", "done")]);
  assert.deepEqual(m.agentsOf(model, "s").map((a) => a.address), ["a", "z"]);
  assert.equal(m.summarize(model, ["s"]).top, null);
  assert.deepEqual(m.agentOrder(model, ["s"]), ["a", "k", "z"]);
  const pinned = m.buildModel([A("a", "s", "idle"), A("k", "s", "working", { pinned: true })], [K("k", "a", "working")]);
  assert.equal(m.summarize(pinned, ["s"]).working, 1);
  assert.deepEqual(m.agentOrder(pinned, ["s"]), ["k", "a"]);
});

test("idle or empty spaces say nothing", () => {
  const model = m.buildModel([A("a", "s", "idle")], []);
  assert.equal(m.summarize(model, ["s"]).top, null);
  assert.equal(m.summarize(model, ["none"]).top, null);
  assert.equal(m.summaryText({ blocked: 2, done: 0, working: 1 }), "2 need you, 1 working");
});

test("fold: first run opens the active space once, then only clicks", () => {
  let saved = null;
  const f = new m.FoldState(null, (s) => (saved = s));
  f.start(undefined); assert.equal(saved, null);
  f.start("a"); f.start("b");
  assert.ok(f.isOpen("a") && !f.isOpen("b"));
  f.toggle("a"); f.toggle("c");
  const g = new m.FoldState(saved, () => {});
  g.start("z");
  assert.deepEqual([...g.open], ["c"]);
  f.closeAll();
  const h = new m.FoldState(saved, () => {}); h.start("a");
  assert.equal(h.isOpen("a"), false);
  h.openAll(["x", "y"]); assert.ok(h.isOpen("x") && h.isOpen("y"));
  const bad = new m.FoldState("{oops", () => {}); bad.start("a"); assert.ok(bad.isOpen("a"));
});

test("names never repeat the space", () => {
  const a = A("t1", "s", "idle", { space_name: "api", program: { name: "Claude", key: "claude" }, title: "✳ Fix login" });
  assert.equal(m.agentName(a, { name: "1", named: false }, { ...a, terminal: "t1" }, false), "Fix login");
  assert.equal(m.agentName(a, { name: "Deploy", named: true }, { ...a, terminal: "t1" }, false), "Deploy");
  assert.equal(m.agentName({ ...a, title: "api" }, { name: "1", named: false }, { ...a, title: "api" }, false), "Claude");
  assert.equal(m.agentName({ ...a, title: "" }, { name: "2", named: false }, undefined, false), "Claude");
});

test("worktrees nest under their checkout", () => {
  const r = (id, g) => ({ w: { id }, i: 0, g });
  const out = m.nestWorktrees([r("wt", { repo: "R", linked: true }), r("x", null), r("main", { repo: "R", linked: false }), r("lone", { repo: "Q", linked: true })]);
  assert.deepEqual(out.map((o) => [o.w.id, o.tree]), [["x", false], ["main", false], ["wt", true], ["lone", false]]);
});

test("a folded machine's rail cell carries the most urgent state", () => {
  const model = m.buildModel([A("a", "r1", "working"), A("b", "r2", "done")], [K("k", "a", "error")]);
  const s = m.summarize(model, ["r1", "r2"]);
  assert.deepEqual(m.machineCell("vps · connected", true, s), { top: "blocked", tooltip: "vps · connected · 3 agents: 1 needs you, 1 done, 1 working" });
  assert.deepEqual(m.machineCell("vps", false, s), { top: null, tooltip: "vps" });
  assert.equal(m.machineCell("vps", true, m.summarize(model, [])).top, null);
});

test("a kept helper in another space is listed and counted there, once", () => {
  for (const status of ["blocked", "done"]) {
    const model = m.buildModel([A("a", "s", "working"), A("v/k", "v/s", status), A("g", "s", "idle")],
      [K("v/k", "a", status), K("h", "v/k", "working"), K("g", "v/k", "idle")]);
    assert.deepEqual(m.agentsOf(model, "v/s").map((a) => a.address), ["v/k"]);
    assert.deepEqual(m.agentsOf(model, "s").map((a) => a.address), ["a", "g"]);
    assert.deepEqual(model.subs.get("a"), []);
    assert.deepEqual(model.subs.get("v/k").map((s) => s.t.address), ["h"]);
    assert.equal(m.summarize(model, ["v/s"])[status], 1);
    assert.equal(m.summarize(model, ["v/s"]).working, 1);
    assert.equal(m.summarize(model, ["s"]).top, "working");
    assert.equal(m.summarize(model, ["s", "v/s"])[status], 1);
    assert.deepEqual(m.agentOrder(model, ["s", "v/s"]), ["a", "g", "v/k"]);
  }
});

test("Finder goes first, then the tail, then one mark", () => {
  const s = { blocked: 2, done: 1, working: 3, top: "blocked" };
  const steps = [];
  for (let room = 300; room > 0; room--) {
    const f = m.fit(room, s), step = `${f.finder ? "F" : ""}${f.tail ? "T" : ""}${f.combined ? "1" : ""}`;
    if (steps.at(-1) !== step) steps.push(step);
  }
  assert.deepEqual(steps, ["FT", "T", "", "1"]);
  // A nested worktree in a 160 px list leaves 77.
  assert.deepEqual(m.fit(77, s), { count: false, finder: false, tail: false, combined: true });
  assert.equal(m.fit(77, null).combined, false);
});

test("a new space waits for git unless someone in it needs the user", () => {
  const model = m.buildModel([A("a", "new", "blocked"), A("b", "calm", "working")], [K("k", "c", "error")]);
  assert.equal(m.mayShow(model, "new", false, 0), true);
  assert.equal(m.mayShow(model, "calm", false, 0), false);
  assert.equal(m.mayShow(model, "calm", true, 0), true);
  assert.equal(m.mayShow(model, "calm", false, 1501), true);
  assert.deepEqual(m.agentOrder(model, ["calm", "new"]), ["b", "a"]);
});

test("session count gives way after the git tail and before the marks merge", () => {
  const s = { blocked: 2, done: 1, working: 3, top: "blocked" };
  const steps = [];
  for (let room = 300; room > 0; room--) {
    const f = m.fit(room, s, 12), step = `${f.finder ? "F" : ""}${f.tail ? "T" : ""}${f.count ? "#" : ""}${f.combined ? "1" : ""}`;
    if (steps.at(-1) !== step) steps.push(step);
  }
  assert.deepEqual(steps, ["FT#", "T#", "#", "", "1"]);
  assert.equal(m.fit(300, null, 0).count, false);
});

test("active order: needs you, then working or done, then quiet, the latest to start first", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ w: { id }, tree: false }));
  let saved = null;
  let order = new m.ActiveOrder(null, (text) => (saved = text));
  let now = 1000;
  const see = (state, kids = []) => {
    const model = m.buildModel(Object.entries(state).map(([id, s]) => A(`t-${id}`, id, s)), kids);
    order.update(model, now += 1000);
    return order.sortSpaces(rows, model).map((r) => r.w.id).join("");
  };
  assert.equal(see({ a: "idle", b: "idle", c: "working", d: "idle" }), "cabd");
  assert.equal(see({ a: "idle", b: "idle", c: "done", d: "idle" }), "cabd", "finishing by itself moves nothing");
  assert.equal(see({ a: "idle", b: "working", c: "done", d: "idle" }), "bcad", "starting pushes the others down");
  assert.equal(see({ a: "idle", b: "working", c: "idle", d: "blocked" }), "dbca");
  assert.equal(see({ a: "idle", b: "done", c: "idle", d: "idle" }), "bdca", "a quiet one drops, a finished one stays up");
  assert.equal(see({ a: "idle", b: "done", c: "idle", d: "idle" }, [K("h", "t-a", "working")]), "abdc", "a helper counts as its agent");
  const text = saved;
  assert.equal(see({ a: "idle", b: "done", c: "idle", d: "idle" }, [K("h", "t-a", "working"), K("h2", "t-a", "working")]), "abdc");
  assert.equal(saved, text, "nothing new, nothing stored");
  order = new m.ActiveOrder(saved, () => {});
  assert.equal(see({}), "adbc", "kept over a restart, before the agents are back");
  assert.equal(see({ a: "idle", b: "done", c: "idle", d: "idle" }), "badc");
  assert.equal(see({ a: "idle", b: "done", c: "working", d: "idle" }), "cbad");
  now = 0;
  assert.equal(see({ a: "idle", b: "working", c: "working", d: "idle" }), "bcad", "a clock set back changes nothing");
  assert.equal(new m.ActiveOrder("{oops", () => {}).fresh, true);
});

test("active order: spaces that woke for a moment don't stay above the ones still working", () => {
  const brief = ["b1", "b2", "b3", "b4", "b5", "b6"];
  const rows = [...brief, "w1", "w2", "n1", "n2"].map((id) => ({ w: { id }, tree: false }));
  const order = new m.ActiveOrder(null, () => {});
  let model;
  const see = (now, busy, others) => {
    const status = { w1: "working", w2: "working", n1: "idle", n2: "idle", ...others };
    for (const id of brief) status[id] = busy;
    model = m.buildModel(Object.entries(status).map(([id, s]) => A(`t-${id}`, id, s)), []);
    order.update(model, now);
    return order.sortSpaces(rows, model).map((r) => r.w.id);
  };
  see(1000, "idle", {});
  see(9000, "working", { n1: "blocked", n2: "blocked" });
  const stamps = [...order.spaces];
  assert.deepEqual(see(10000, "done", { n1: "blocked", n2: "blocked" }), ["n1", "n2", ...brief, "w1", "w2"]);
  assert.deepEqual(see(11000, "idle", { n1: "blocked", n2: "blocked" }), ["n1", "n2", "w1", "w2", ...brief]);
  assert.deepEqual([...order.spaces], stamps, "finishing and looking leave the stamps alone");
});

test("active order: agents inside a space, pinned on top", () => {
  const order = new m.ActiveOrder(null, () => {});
  let now = 1000;
  const see = (x, y, z) => {
    const model = m.buildModel([A("x", "s", x), A("y", "s", y), A("z", "s", z), A("p", "s", "idle", { pinned: true })], []);
    order.update(model, now += 1000);
    order.sortAgents(model);
    return m.agentsOf(model, "s").map((a) => a.address).join("");
  };
  assert.equal(see("idle", "idle", "idle"), "pxyz");
  assert.equal(see("idle", "working", "idle"), "pyxz");
  assert.equal(see("idle", "idle", "working"), "pzyx");
  assert.equal(see("idle", "idle", "done"), "pzyx");
  assert.equal(see("idle", "idle", "blocked"), "pzyx");
  assert.equal(see("working", "idle", "blocked"), "pzxy", "needing you goes above a later start");
  assert.equal(see("working", "idle", "idle"), "pxzy");
});

test("active order: per machine, worktrees stay with their repo", () => {
  const R = (id, tree = false, machine = null) => ({ w: { id, machine }, tree });
  const rows = [R("a"), R("b"), R("c"), R("c1", true), R("d"), R("v/x", false, "v"), R("v/y", false, "v")];
  const order = new m.ActiveOrder(null, () => {});
  let model = m.buildModel([], []);
  const see = (agents, now) => order.update(model = m.buildModel(agents, []), now);
  const ids = () => order.sortSpaces(rows, model).map((r) => r.w.id);
  assert.deepEqual(ids(), rows.map((r) => r.w.id));
  see([A("1", "b", "working"), A("2", "v/y", "working"), A("3", "c1", "idle")], 1000);
  see([A("1", "b", "working"), A("2", "v/y", "idle"), A("3", "c1", "blocked")], 2000);
  assert.deepEqual(ids(), ["c", "c1", "b", "a", "d", "v/y", "v/x"]);
  see([A("1", "b", "idle"), A("2", "v/y", "idle"), A("3", "c1", "blocked"), A("4", "a", "working")], 3000);
  assert.deepEqual(ids(), ["c", "c1", "a", "b", "d", "v/y", "v/x"], "a repo goes by its most urgent row");
  assert.deepEqual(order.sortSpaces([], model), []);
});

test("the computer's row: the working ones give way first, then the count, before the name and the marks", () => {
  const none = { blocked: 0, done: 0, working: 0, top: null }, marks = { blocked: 1, done: 1, working: 3, top: "blocked" };
  assert.equal(m.countText("This computer", 20, 3, false, none, 275), "20 open · 3 working");
  assert.equal(m.countText("This computer", 20, 0, false, none, 275), "20 open");
  assert.equal(m.countText("This computer", 20, 3, false, none, 150), "20 open");
  assert.equal(m.countText("This computer", 20, 3, false, none, 100), "");
  assert.equal(m.countText("This computer", 20, 3, true, marks, 275), "20 open");
  assert.equal(m.countText("This computer", 20, 3, true, marks, 150), "");
  assert.equal(m.countText("This computer", 0, 0, false, none, 275), "0 open");
  assert.equal(m.countText("a-server-with-a-long-name", 20, 3, false, none, 250), "20 open");
});
