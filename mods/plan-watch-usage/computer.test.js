// The memory and CPU block in the real panel, with a stand-in for Herdr.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Host, loadDefault, flush, jsonResult, layoutWith, VISIBLE_MS } from "../../test-support/host-harness.js";

const host = new Host();
let Usage;
before(async () => { host.installGlobals(); Usage = await loadDefault(fileURLToPath(new URL("./main.js", import.meta.url)), host); });
beforeEach(() => {
  host.reset();
  host.installGlobals();
  host.layout = layoutWith({ active: "usage" });
  open(["t1", "t2"]);
});
afterEach(() => host.restoreGlobals());

const GB_KIB = 1024 ** 2;
// Agents by address: "t1" here, "server/t1" there.
function open(addresses, fields = {}) {
  host.agents = () => addresses.map((address) => ({ address, pane: `pane-${address}`, tab: address, space: "s1", space_name: "Workspace", title: `Title ${address}`, status: "working", program: { key: "claude", name: "Claude Code", icon: null, agent: true }, ...fields[address] }));
  host.terminals = () => addresses.map((address) => ({ address, state: "live", program: { agent: true } }));
}
// `others`: name -> state, as hc has them.
function connect(others, sessions = {}) {
  host.machines = () => [{ name: null, layout: "ready" }, ...Object.entries(others).map(([name, state]) => ({ name, layout: state === "connected" ? "ready" : "unavailable" }))];
  host.hc = () => jsonResult({ machines: Object.entries(others).map(([name, state]) => ({ name, state, temporary: false, session: sessions[name] ?? null })) });
}
const on = (name) => (c) => name === undefined || (c.raw.options.on ?? null) === name;
const readings = (name) => host.calls.filter((c) => c.raw.args?.[2] === "plan-watch-load").filter(on(name));
const looks = (name) => host.calls.filter((c) => c.raw.args?.[2] === "plan-watch-origin").filter(on(name));
// `sizes`: address there -> GB. `more`: further lines as ps prints them.
function printed(sizes, { first = 100, more = [], memory = 128, cores = 18 } = {}) {
  const live = Object.keys(sizes).map((address, i) => `${address} ${first + i} 0`);
  const lines = Object.values(sizes).map((gb, i) => `${first + i} 1 ${gb * GB_KIB} 18.0 10:00 tool ${i}`);
  return { code: 0, stderr: "", stdout: [`Darwin ${memory * 1024 ** 3} ${cores}`, "--", "--", "ok", ...live, "--", "1700000000", ...lines, ...more, ""].join("\n") };
}
const fails = (call) => call.settle(Promise.reject(new Error("secret")));
const texts = (el) => (typeof el === "string" ? [el] : el?.elements?.flatMap(texts) ?? []);
function node(el, id) {
  if (el?.attrs?.id === id) return el;
  for (const child of el?.elements ?? []) { const found = node(child, id); if (found) return found; }
}
const block = (view) => texts(node(view.render(host.cx), "computer"));
async function boot() {
  const view = new Usage();
  view.init({}, host.cx);
  view.render(host.cx);
  await flush();
  return view;
}

test("loading, then the figures, in Full and Compact, and a click goes to the session", async () => {
  const view = await boot();
  assert.equal(readings().length, 1);
  assert.ok(block(view).includes("Heaviest sessions · Loading…") && block(view).includes("2 open"));
  readings()[0].settle(printed({ t1: 1, t2: 26 }));
  await flush();
  for (const compact of [false, true]) {
    view.setCompact(compact, host.cx);
    const said = block(view);
    for (const text of ["2 open", "2 working", "~27", " of 128 GB", "2%", "Title t2", "tool 1", " · ~26 GB", "~1.0 GB", "1%"]) assert.ok(said.includes(text), `${text}: ${said}`);
    assert.ok(!said.includes("tool 0"), "a lighter session has no second line");
  }
  node(view.render(host.cx), "load-t2").attrs.on_click();
  assert.deepEqual(host.runs.at(-1), { name: "pane.focus", args: { pane: "pane-t2" } });
});

test("a narrow panel says the count alone, and the space instead of the program", async () => {
  const view = await boot();
  readings()[0].settle(printed({ t1: 1, t2: 26 }));
  await flush();
  view.render(host.cx).attrs.on_size_change({ width: 280, height: 860 }, host.cx);
  const said = block(view);
  assert.ok(said.includes("tool 1") && said.includes("2") && said.includes("~27 GB"));
  assert.ok(!said.includes(" · ~26 GB") && !said.includes("2 working") && !said.includes("1%"));
  open(["t1", "t2"], { t1: { title: "" } });
  assert.ok(block(view).includes("Workspace") && !block(view).includes("Claude Code"));
});

test("nothing is read while the panel or the window is hidden, and once when it shows again", async () => {
  host.layout = layoutWith({ active: "files" });
  const view = await boot();
  await host.advance(VISIBLE_MS * 5);
  assert.equal(readings().length, 0);
  host.layout = layoutWith({ active: "usage" });
  host.windowVisible = false;
  view.render(host.cx);
  await host.advance(VISIBLE_MS);
  assert.equal(readings().length, 0);
  host.windowVisible = true;
  view.render(host.cx);
  view.render(host.cx);
  await flush();
  assert.equal(readings().length, 1);
});

test("one reading at a time, every 15 s, and Refresh reads too", async () => {
  const view = await boot();
  await host.advance(VISIBLE_MS);
  view.refreshAll(host.cx);
  await flush();
  assert.equal(readings().length, 1, "the first is still running");
  readings()[0].settle(printed({ t1: 1, t2: 1 }));
  await flush();
  await host.advance(VISIBLE_MS);
  assert.equal(readings().length, 2);
  readings()[1].settle(printed({ t1: 1, t2: 1 }));
  await flush();
  view.refreshAll(host.cx);
  await flush();
  assert.equal(readings().length, 3);
});

test("a failed reading says so, keeps the count, and the next good one clears it", async () => {
  const view = await boot();
  readings()[0].settle({ code: 1, stdout: "secret", stderr: "secret" });
  await flush();
  assert.deepEqual(block(view).filter((s) => s !== "This computer"), ["2 open", "2 working", "Could not read memory and CPU", " · again in 15s"]);
  await host.advance(VISIBLE_MS);
  readings()[1].settle(printed({ t1: 1, t2: 1 }));
  await flush();
  assert.ok(block(view).includes("~2.0"));
});

test("a terminal whose program was replaced is found again", async () => {
  const view = await boot();
  readings()[0].settle(printed({ t1: 1, t2: 1 }));
  await flush();
  await host.advance(VISIBLE_MS);
  readings()[1].settle(printed({ t1: 3, t2: 4 }, { first: 900 }));
  await flush();
  assert.ok(block(view).includes("~7.0"));
});

test("without sessions nothing is read, and the panel's own empty state stays", async () => {
  open([]);
  const view = await boot();
  await host.advance(VISIBLE_MS);
  assert.equal(readings().length, 0);
  assert.deepEqual(block(view), ["This computer", "0 open", "No agent sessions open"]);
  host.pending("collect")[0].settle(jsonResult({ version: 1, providers: [], apiUsage: [], emptyMessage: "(no agent panes open)" }));
  await flush();
  assert.ok(texts(view.render(host.cx)).includes("No agent panes open"));
});

test("a check runs no program", async () => {
  host.checking = true;
  await boot();
  assert.equal(host.calls.length, 0);
});

test("a program that outlived its shell counts after a second look, for the processes without a session only", async () => {
  const view = await boot();
  readings()[0].settle(printed({ t1: 1, t2: 2 }, { more: [`200 1 ${20 * GB_KIB} 0.0 05:00 server`] }));
  await flush();
  assert.deepEqual(looks().map((c) => c.raw.args[3]), ["200"]);
  assert.ok(block(view).includes("Heaviest sessions · Loading…"));
  await host.advance(VISIBLE_MS);
  assert.equal(readings().length, 1, "still the same reading");
  looks()[0].settle({ code: 0, stdout: "200 t1\n", stderr: "" });
  await flush();
  for (const text of ["~23", "~21 GB", "server"]) assert.ok(block(view).includes(text), text);
});

test("a failed second look leaves what the parents place", async () => {
  const view = await boot();
  const more = [`200 1 ${20 * GB_KIB} 0.0 05:00 server`];
  readings()[0].settle(printed({ t1: 1, t2: 2 }, { more }));
  await flush();
  looks()[0].settle({ code: 1, stdout: "200 t1\n", stderr: "secret" });
  await flush();
  assert.ok(block(view).includes("~3.0") && !block(view).includes("Could not read memory and CPU"));
});

test("the block sits between the limits and the footer, in Full, Compact and the empty state", async () => {
  const view = await boot();
  const last = () => view.render(host.cx).elements.slice(-3);
  assert.equal(last()[1].attrs.id, "computer");
  assert.ok(texts(last()[2]).includes("Refresh"));
  host.pending("collect")[0].settle(jsonResult({ version: 1, providers: [], apiUsage: [{ label: "Api", family: "claude", windows: [] }] }));
  await flush();
  for (const compact of [false, true]) {
    view.setCompact(compact, host.cx);
    assert.deepEqual(last().slice(0, 2).map((el) => el.attrs.id), ["plan-watch-usage-list", "computer"]);
  }
  view.error = "broken";
  assert.equal(last()[1].attrs.id, "computer");
  view.size = { width: 368, height: 200 };
  assert.ok(!node(view.render(host.cx), "computer"));
});

test("two machines with the same addresses are never mixed", async () => {
  connect({ server: "connected" });
  open(["t4", "server/t4"]);
  const view = await boot();
  assert.deepEqual(readings().map((c) => c.raw.options.on), [null, "server"]);
  readings(null)[0].settle(printed({ t4: 1 }, { more: [`200 1 ${GB_KIB} 0.0 05:00 server`] }));
  await flush();
  assert.ok(block(view).includes("~1.0") === false && looks(null).length === 1);
  looks(null)[0].settle({ code: 0, stdout: "200 t4\n", stderr: "" });
  await flush();
  const mine = block(view);
  assert.ok(mine.includes("~2.0") && mine.includes("…"), "the other still loads");
  readings("server")[0].settle(printed({ t4: 5, t5: 9 }, { memory: 16, cores: 2, first: 200 }));
  await flush();
  looks("server")[0].settle({ code: 0, stdout: "", stderr: "" });
  await flush();
  const said = block(view);
  for (const text of ["~2.0", " of 128 GB", "~5.0", " of 16 GB", "~5.0 GB", "~2.0 GB", "server"]) assert.ok(said.includes(text), `${text}: ${said}`);
  assert.ok(!said.includes("~9.0 GB"), "a terminal there without a session here");
  assert.equal(said.indexOf("Title server/t4") < said.indexOf("Title t4"), true, "one list, the heaviest first");
  assert.ok(said.includes("tool 0"), "a quarter of 16 GB is heavy there");
  node(view.render(host.cx), "load-server/t4").attrs.on_click();
  assert.deepEqual(host.runs.at(-1).args, { pane: "pane-server/t4" });
});

test("a machine that fails or never answers leaves the others alone", async () => {
  connect({ bad: "connected", stuck: "connected" });
  open(["t1", "bad/t1", "stuck/t1"]);
  const view = await boot();
  readings(null)[0].settle(printed({ t1: 2 }));
  fails(readings("bad")[0]);
  await flush();
  const said = block(view);
  assert.ok(said.includes("~2.0 GB") && said.includes("Could not read") && said.includes("…"), String(said));
  assert.ok(!said.includes("secret"));
  await host.advance(VISIBLE_MS);
  assert.deepEqual([null, "bad", "stuck"].map((name) => readings(name).length), [2, 2, 1]);
  readings(null)[1].settle(printed({ t1: 3 }));
  await flush();
  await host.advance(VISIBLE_MS);
  assert.deepEqual([null, "bad", "stuck"].map((name) => readings(name).length), [3, 2, 2], "the ones that hang are given up");
  assert.ok(block(view).includes("~3.0 GB"));
  assert.equal(block(view).filter((text) => text === "Could not read").length, 2);
  readings("stuck")[0].settle(printed({ t1: 50 }));
  await flush();
  assert.ok(!block(view).includes("~50 GB"), "too late");
  readings("stuck")[1].settle(printed({ t1: 4 }));
  await flush();
  assert.ok(block(view).includes("~4.0 GB"));
});

test("a machine that goes away is gray, its running reading is dropped, and it starts anew when it is back", async () => {
  connect({ server: "connected" });
  open(["t1", "server/t1"]);
  const view = await boot();
  readings(null)[0].settle(printed({ t1: 2 }));
  readings("server")[0].settle(printed({ t1: 3 }));
  await flush();
  await host.advance(VISIBLE_MS);
  assert.equal(readings("server").length, 2);
  connect({ server: "unreachable" });
  block(view);
  await flush();
  assert.ok(block(view).includes("Not connected") && block(view).includes("~2.0") && !block(view).includes("~3.0 GB"));
  await host.advance(VISIBLE_MS);
  assert.equal(readings("server").length, 2);
  connect({ server: "connected" });
  block(view);
  await flush();
  assert.equal(readings("server").length, 3, "read at once");
  readings("server")[1].settle(printed({ t1: 50 }));
  await flush();
  assert.ok(block(view).includes("…") && !block(view).includes("~50 GB"));
  readings("server")[2].settle(printed({ t1: 4 }));
  await flush();
  assert.ok(block(view).includes("~4.0 GB"));
});

test("a machine removed while its reading runs leaves nothing behind", async () => {
  connect({ server: "connected" });
  open(["t1", "server/t1"]);
  const view = await boot();
  readings(null)[0].settle(printed({ t1: 2 }));
  connect({});
  open(["t1"]);
  block(view);
  await flush();
  readings("server")[0].settle(printed({ t1: 50 }));
  await flush();
  assert.deepEqual(block(view).filter((text) => /server|50/.test(text)), []);
  assert.deepEqual(host.spawnErrors, []);
});

test("one, two, three and four machines", async () => {
  for (const names of [[], ["a"], ["a", "b"], ["a", "b", "c"]]) {
    host.reset();
    host.layout = layoutWith({ active: "usage" });
    connect(Object.fromEntries(names.map((name) => [name, "connected"])));
    open(["t1", ...names.map((name) => `${name}/t1`)]);
    const view = await boot();
    for (const [i, call] of readings().entries()) call.settle(printed({ t1: i + 1 }));
    await flush();
    const said = block(view), lines = names.length > 1;
    assert.equal(said.filter((text) => text === "1 open").length, names.length + 1);
    assert.equal(said.filter((text) => text === "RAM").length, lines ? 1 : names.length + 1);
    assert.equal(said.includes("1 working"), !lines);
    assert.equal(said.filter((text) => text.startsWith("Title")).length, Math.min(3, names.length + 1));
  }
});

test("a hidden panel reads nothing on any machine, nor their list", async () => {
  connect({ server: "connected" });
  open(["t1", "server/t1"]);
  let asked = 0;
  const { hc } = host;
  host.hc = (args) => { asked += 1; return hc(args); };
  host.layout = layoutWith({ active: "files" });
  const view = await boot();
  await host.advance(VISIBLE_MS * 5);
  view.refreshAll(host.cx);
  await flush();
  assert.deepEqual([asked, readings().length, looks().length], [0, 0, 0]);
  host.layout = layoutWith({ active: "usage" });
  block(view);
  await flush();
  assert.deepEqual([asked, readings().length], [1, 2]);
  // Hidden while the readings run: no second look, and a new reading when it shows.
  host.layout = layoutWith({ active: "files" });
  readings("server")[0].settle(printed({ t1: 1 }, { more: ["200 1 5 0.0 05:00 server"] }));
  await flush();
  assert.equal(looks().length, 0);
  host.layout = layoutWith({ active: "usage" });
  block(view);
  await flush();
  assert.equal(readings("server").length, 2);
});

test("only a machine without a recent sample takes two", async () => {
  const view = await boot();
  const twice = () => readings().map((c) => c.raw.args[4]);
  const linux = (uptime) => ({ code: 0, stderr: "", stdout: `Linux 16000000000 4\n--\n--\nok\nt1 10 0\n--\n1700000000\nclock ${uptime} 100\n10 1 5 ${uptime * 10} 50 node\n` });
  readings()[0].settle(linux(100));
  await flush();
  await host.advance(VISIBLE_MS);
  readings()[1].settle(linux(115));
  await flush();
  assert.ok(block(view).includes("3%"), String(block(view)));
  host.windowVisible = false;
  await host.advance(VISIBLE_MS * 4);
  host.windowVisible = true;
  block(view);
  await flush();
  assert.deepEqual(twice(), ["twice", "once", "twice"]);
});

test("a machine with a named Herdr session is read again once hc has told the name", async () => {
  open(["t1", "box/t1"]);
  connect({ box: "connected" }, { box: "work" });
  const view = await boot();
  await flush();
  assert.deepEqual(readings("box").map((c) => c.raw.args[5]), ["", "work"]);
  // What the first one found belongs to another session.
  readings("box")[0].settle(printed({ t1: 99 }));
  readings("box")[1].settle(printed({ t1: 3 }));
  await flush();
  const said = block(view).join(" ");
  assert.ok(said.includes("~3.0 GB") && !said.includes("~99 GB"), said);
  assert.equal(readings("box").length, 2);
});
