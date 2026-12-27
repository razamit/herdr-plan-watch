import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Host, loadDefault, flush, jsonResult, LOCAL_JSON, HOME, VISIBLE_MS } from "../../test-support/host-harness.js";

const host = new Host();
const layout = JSON.parse(await readFile(new URL("../../layouts/plan-watch.json", import.meta.url), "utf8"));
const main = fileURLToPath(new URL("./main.js", import.meta.url));
const codexText = "⛁ 31% (310k)";
const cursorText = "⛁ 5.0k";
let SpaceTree;

before(async () => { SpaceTree = await loadDefault(main, host); });
beforeEach(() => {
  host.reset();
  host.installGlobals();
  host.layout = structuredClone(layout);
});
afterEach(() => host.restoreGlobals());

function agent(address, key = "codex", fields = {}) {
  return {
    address, pane: `pane-${address}`, title: `Title ${address}`, app: key, program: { key, name: key },
    space: "s1", space_name: "Workspace", tab: `tab-${address}`, status: "working", seq: 1,
    ...fields,
  };
}

function terminal(address, pid, fields = {}) {
  return { address, state: "live", ...(pid == null ? {} : { foreground: { pid } }), ...fields };
}

function fixture(list, all) {
  host.agents = () => list;
  host.terminals = () => all;
}

async function boot(TreeView = SpaceTree) {
  const view = new TreeView();
  view.init({}, host.cx);
  view.render(host.cx);
  await flush();
  return view;
}

function node(tree, id) {
  if (tree?.attrs?.id === id) return tree;
  for (const child of tree?.elements ?? []) {
    const found = node(child, id);
    if (found) return found;
  }
}

function texts(tree) {
  if (typeof tree === "string") return [tree];
  return tree?.elements?.flatMap(texts) ?? [];
}

function render(view) { return view.render(host.cx); }
function panes(call) { return JSON.parse(call.args[2]); }
function report(rows) { return jsonResult({ version: 1, panes: rows }); }
function measured(paneId, context) { return { paneId, context }; }

// Listing the machines is the space list's own call, not a look at a terminal.
function countProbes(count) {
  return (args) => {
    if (args.join(" ") !== "machine ls --json") count();
    return jsonResult({ machines: [] });
  };
}

async function finish(call, result) {
  call.settle(result);
  await flush();
}

test("one CLI batch maps independent root and kept helper rows without touching remote or unconfirmed rows", async () => {
  const custom = "/opt/My Tools/usagebar";
  host.files.set(LOCAL_JSON, JSON.stringify({ binary: custom }));
  fixture([
    agent("t1", "codex", { pinned: true, focused: true }), agent("t2", "cursor-agent"),
    agent("remote/t3"), agent("missing"), agent("offline"),
  ], [
    terminal("t1", 101), terminal("t2", 202, { parent: "t1", name: "Kept helper" }),
    terminal("remote/t3", 303), terminal("missing", -3), terminal("offline", 505, { state: "exited" }),
  ]);
  let probes = 0;
  host.hc = countProbes(() => { probes += 1; });

  const view = await boot();
  assert.equal(probes, 0);
  assert.equal(host.count("pane-context"), 1);
  const [call] = host.pending("pane-context");
  assert.equal(call.binary, custom);
  assert.equal(call.args[1], "--panes");
  assert.deepEqual(panes(call), [
    { paneId: "t1", agent: "codex", pid: 101 },
    { paneId: "t2", agent: "cursor", pid: 202 },
  ]);
  assert.ok(Number.isFinite(call.raw.options.timeout) && call.raw.options.timeout > 0);

  await finish(call, report([
    measured("t2", cursorText), measured("missing", "not requested"), measured("t1", codexText),
    measured("unknown", "not a row"), measured("remote/t3", "not local"),
  ]));
  const tree = render(view);
  assert.ok(texts(node(tree, "ag-t1")).includes(codexText));
  assert.ok(!texts(node(tree, "ag-t1")).includes(cursorText));
  assert.equal(node(tree, "ag-t1").attrs.h, 42);
  assert.equal(node(tree, "sub-t1-t2").attrs.h, 38);
  assert.ok(texts(node(tree, "sub-t1-t2")).includes(cursorText));
  assert.equal(node(tree, "ag-t2"), undefined);
  for (const id of ["missing", "remote/t3", "offline"]) assert.equal(node(tree, `ag-${id}`).attrs.h, 30);
  assert.ok(!texts(tree).some((text) => text.startsWith("not ")));
  assert.equal(host.agentOrder[0], "t1");

  node(tree, "ag-t1").attrs.on_click();
  node(tree, "sub-t1-t2").attrs.on_click();
  node(tree, "ag-t1").attrs.on_hover(true, host.cx);
  node(render(view), "pin-t1").attrs.on_click(null, host.cx);
  assert.deepEqual(host.runs, [
    { name: "pane.focus", args: { pane: "pane-t1" } },
    { name: "pane.focus", args: { terminal: "t2" } },
    { name: "terminal.pin", args: { terminal: "t1", pinned: false } },
  ]);
  node(tree, "fold-t1").attrs.on_click(null, host.cx);
  assert.equal(node(render(view), "sub-t1-t2"), undefined);
});

test("an empty batch neither loads the binary config nor starts usagebar", async () => {
  fixture([agent("remote/t1"), agent("unconfirmed"), agent("not-listed")], [
    terminal("remote/t1", 101), terminal("unconfirmed"),
  ]);
  let probes = 0;
  host.hc = countProbes(() => { probes += 1; });
  const view = await boot();
  assert.equal(probes, 0);
  assert.deepEqual(host.reads, []);
  assert.deepEqual(host.calls, []);
  assert.equal(node(render(view), "ag-unconfirmed").attrs.h, 30);
});

test("an in-flight result cannot attach to a changed provider, closed pane, or replaced foreground process", async () => {
  fixture([agent("t1"), agent("t2"), agent("t3"), agent("t4")], [
    terminal("t1", 101), terminal("t2", 202), terminal("t3", 303), terminal("t4", 404),
  ]);
  const view = await boot();
  const [call] = host.pending("pane-context");
  // No render before completion: the host can change while exec is pending.
  fixture([agent("t1", "pi"), agent("t3"), agent("t4")], [
    terminal("t1", 101), terminal("t3", 333), terminal("t4", 404),
  ]);
  await finish(call, report([
    measured("t1", "old provider"), measured("t2", "closed"),
    measured("t3", "old process"), measured("t4", codexText),
  ]));
  fixture([...host.agents(), agent("t2", "codex", { pane: "new-pane" })], [...host.terminals(), terminal("t2", 212)]);
  const tree = render(view);
  assert.ok(texts(node(tree, "ag-t4")).includes(codexText));
  assert.ok(!texts(tree).some((text) => ["old provider", "closed", "old process"].includes(text)));
});

test("foreground disappearance in the same live terminal drops both visible and in-flight context", async () => {
  const a = agent("t1");
  fixture([a], [terminal("t1", 101)]);
  const view = await boot();
  await finish(host.pending("pane-context")[0], report([measured("t1", codexText)]));
  assert.ok(texts(node(render(view), "ag-t1")).includes(codexText));

  await host.advance(VISIBLE_MS);
  const [refresh] = host.pending("pane-context");
  const notifications = host.uiNotifies;
  fixture([a], [terminal("t1")]);
  await finish(refresh, report([measured("t1", "stale context")]));
  assert.equal(host.uiNotifies, notifications);

  // Even if the PID returns before the next render, the old result was discarded.
  fixture([a], [terminal("t1", 101)]);
  assert.equal(node(render(view), "ag-t1").attrs.h, 30);
});

test("one refresh stays in flight through both binary lookup and CLI execution; a failed refresh clears its metric", async (t) => {
  fixture([agent("t1")], [terminal("t1", 101)]);
  let finishRead;
  const config = new Promise((resolve) => { finishRead = resolve; });
  const read = t.mock.method(host, "readTextFile", () => config);
  const view = await boot();
  await host.advance(VISIBLE_MS * 2);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(host.count("pane-context"), 0);

  finishRead(null);
  await flush();
  const [call] = host.pending("pane-context");
  assert.equal(call.binary, "usagebar");
  await host.advance(VISIBLE_MS * 2);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(host.count("pane-context"), 1);

  await finish(call, report([measured("t1", codexText)]));
  assert.ok(texts(render(view)).includes(codexText));
  await host.advance(VISIBLE_MS);
  const [refresh] = host.pending("pane-context");
  await finish(refresh, jsonResult(null, 1, "usagebar failed"));
  const tree = render(view);
  assert.equal(node(tree, "ag-t1").attrs.h, 30);
  assert.ok(!texts(tree).includes(codexText));
});

test("bad or ambiguous result entries are omitted, and a malformed reply clears all prior metrics", async () => {
  fixture([agent("t1"), agent("t2"), agent("t3")], [terminal("t1", 101), terminal("t2", 202), terminal("t3", 303)]);
  const view = await boot();
  await finish(host.pending("pane-context")[0], report([
    measured("t1", codexText), measured("t2", { context: "invalid" }),
    measured("t3", "ambiguous first"), measured("t3", "ambiguous second"),
  ]));
  const tree = render(view);
  assert.ok(texts(node(tree, "ag-t1")).includes(codexText));
  assert.equal(node(tree, "ag-t2").attrs.h, 30);
  assert.equal(node(tree, "ag-t3").attrs.h, 30);
  await host.advance(VISIBLE_MS);
  await finish(host.pending("pane-context")[0], jsonResult({ version: 1, panes: {} }));
  assert.ok(!texts(render(view)).includes(codexText));
});

test("the same measurements do not re-render; a valid omission clears just the omitted pane", async () => {
  fixture([agent("t1"), agent("t2", "cursor-agent")], [terminal("t1", 101), terminal("t2", 202)]);
  const view = await boot();
  const both = report([measured("t1", codexText), measured("t2", cursorText)]);
  const before = host.uiNotifies;
  await finish(host.pending("pane-context")[0], both);
  assert.equal(host.uiNotifies, before + 1);
  const tree = render(view);
  assert.ok(texts(node(tree, "ag-t1")).includes(codexText));
  assert.ok(texts(node(tree, "ag-t2")).includes(cursorText));

  await host.advance(VISIBLE_MS);
  const beforeSame = host.uiNotifies;
  await finish(host.pending("pane-context")[0], both);
  assert.equal(host.uiNotifies, beforeSame);

  await host.advance(VISIBLE_MS);
  const beforeOmission = host.uiNotifies;
  await finish(host.pending("pane-context")[0], report([measured("t2", cursorText)]));
  assert.equal(host.uiNotifies, beforeOmission + 1);
  const updated = render(view);
  assert.equal(node(updated, "ag-t1").attrs.h, 30);
  assert.ok(texts(node(updated, "ag-t2")).includes(cursorText));
});

test("window and sidebar visibility suspend polling and rail rows hide context", async () => {
  fixture([agent("t1")], [terminal("t1", 101)]);
  host.windowVisible = false;
  const view = await boot();
  await host.advance(VISIBLE_MS * 2);
  assert.equal(host.calls.length, 0);
  host.windowVisible = true;
  render(view);
  await flush();
  await finish(host.pending("pane-context")[0], report([measured("t1", codexText)]));
  assert.ok(texts(render(view)).includes(codexText));

  const sidebar = host.layout.children.find((node) => node.id === "sidebar");
  sidebar.size.px = 76;
  const rail = render(view);
  assert.equal(node(rail, "ag-t1"), undefined);
  assert.ok(node(rail, "space-s1"));
  assert.ok(!texts(rail).includes(codexText));
  await host.advance(VISIBLE_MS);
  sidebar.size.px = 380;
  sidebar.hidden = true;
  await host.advance(VISIBLE_MS);
  assert.equal(host.count("pane-context"), 1);
  sidebar.hidden = false;
  render(view);
  await flush();
  assert.equal(host.count("pane-context"), 2);
  await finish(host.pending("pane-context")[0], report([]));
});

test("a check never probes a foreground, starts usagebar or saves the open spaces", async () => {
  fixture([agent("t1"), agent("t2")], [terminal("t1", 101), terminal("t2")]);
  let lookups = 0;
  host.hc = countProbes(() => { lookups += 1; });
  host.checking = true;
  const view = await boot();
  await host.advance(VISIBLE_MS * 2);
  render(view);
  await flush();
  assert.deepEqual(host.spawnErrors, []);
  assert.equal(lookups, 0);
  assert.deepEqual(host.calls, []);
  assert.deepEqual(host.reads, []);
  assert.equal(host.storage.getItem("spaces.open"), null);
});

test("a host without the checking export or window visibility renders stock rows without polling", async () => {
  fixture([agent("t1"), agent("t2")], [terminal("t1", 101), terminal("t2")]);
  let probes = 0;
  host.hc = countProbes(() => { probes += 1; });
  const view = await boot(await loadDefault(main, host, { legacy: true }));
  await host.advance(VISIBLE_MS * 2);
  const tree = render(view);
  for (const id of ["t1", "t2"]) assert.equal(node(tree, `ag-${id}`).attrs.h, 30);
  assert.equal(probes, 0);
  assert.deepEqual(host.calls, []);
  assert.deepEqual(host.reads, []);
  assert.deepEqual(host.spawnErrors, []);
});

function twoSpaces() {
  host.spaces = () => [
    { id: "s1", name: "notes", active: true, tabs: [] },
    { id: "s2", name: "recipes", tabs: [] },
    { id: "s3", name: "empty", tabs: [] },
  ];
  fixture([
    agent("t1"), agent("t2", "codex", { space: "s2", status: "blocked" }),
    agent("t3", "codex", { space: "s2" }), agent("t4", "codex", { space: "s2", status: "done" }),
    agent("t5", "codex", { space: "s2", status: "idle" }),
  ], []);
}

const click = (tree, id) => node(tree, id).attrs.on_click({}, host.cx);

test("a closed space shows its marks and session count; opening it swaps the marks for its agents", async () => {
  twoSpaces();
  const view = await boot();
  let tree = render(view);
  assert.ok(node(tree, "ag-t1"), "the active space starts open");
  assert.equal(node(tree, "marks-s1"), undefined);
  assert.equal(node(tree, "ag-t2"), undefined);
  assert.equal(node(tree, "marks-s2").attrs.tooltip, "3 agents: 1 needs you, 1 done, 1 working");
  assert.deepEqual(texts(node(tree, "count-s2")), ["4"]);
  assert.equal(node(tree, "count-s2").attrs.tooltip, "4 sessions");
  assert.equal(node(tree, "count-s1").attrs.tooltip, "1 session");
  for (const id of ["count-s3", "marks-s3", "space-fold-s3"]) assert.equal(node(tree, id), undefined);
  assert.deepEqual(host.agentOrder, ["t2", "t3", "t4", "t5", "t1"], "closed spaces keep their place in the order, the one that needs you first");

  click(tree, "space-fold-s2");
  tree = render(view);
  assert.ok(texts(node(tree, "ag-t2")).includes("Needs you"));
  assert.equal(node(tree, "marks-s2"), undefined);
  assert.ok(node(tree, "count-s2"), "the count stays on an open space");
  assert.deepEqual(host.runs, [], "the chevron does not select the space");
});

test("the header button opens all spaces, then closes them all, and the choice is saved", async () => {
  twoSpaces();
  const view = await boot();
  assert.equal(node(render(view), "fold-all").attrs.tooltip, "Open all spaces");
  click(render(view), "fold-all");
  assert.ok(node(render(view), "ag-t1") && node(render(view), "ag-t2"));
  assert.equal(node(render(view), "fold-all").attrs.tooltip, "Close all spaces");
  click(render(view), "fold-all");
  assert.equal(node(render(view), "ag-t1"), undefined);
  const again = await boot();
  assert.equal(node(render(again), "ag-t1"), undefined, "a saved choice wins over opening the active space");
});

test("the Finder button shows on hover for this Mac's spaces only", async () => {
  host.spaces = () => [
    { id: "s1", name: "notes", active: true, tabs: [] },
    { id: "s2", name: "remote", machine: "server", tabs: [] },
  ];
  const view = await boot();
  const hover = (id) => {
    node(render(view), `space-${id}`).attrs.on_hover(true, host.cx);
    return node(render(view), `finder-${id}`);
  };
  assert.ok(hover("s1"));
  assert.equal(hover("s2"), undefined);
  host.platform = "linux";
  assert.equal(hover("s1"), undefined);
});

test("without agents the sorting toggle still shows and brings dragging back", async () => {
  host.spaces = () => [{ id: "s1", name: "notes", active: true, tabs: [] }, { id: "s2", name: "recipes", tabs: [] }];
  fixture([], []);
  const view = await boot();
  assert.equal(node(render(view), "fold-all"), undefined);
  assert.equal(view.drag.enabled, false);
  click(render(view), "active-first");
  render(view);
  assert.equal(view.drag.enabled, true);
});

test("needs you goes first, then working, the latest to start on top, until the toggle is turned off, which also brings dragging back", async () => {
  twoSpaces();
  const view = await boot();
  const order = () => {
    const ids = [];
    const walk = (el) => {
      if (/^space-s\d$/.test(el?.attrs?.id)) ids.push(el.attrs.id.slice(6));
      el?.elements?.forEach?.(walk);
    };
    walk(render(view));
    return ids;
  };
  const now = (one, two) => fixture([agent("t1", "codex", { status: one }), agent("t2", "codex", { space: "s2", status: two })], []);
  now("idle", "working");
  assert.deepEqual(order(), ["s2", "s1", "s3"]);
  now("idle", "done");
  assert.deepEqual(order(), ["s2", "s1", "s3"], "finishing by itself moves nothing");
  now("working", "done");
  assert.deepEqual(order(), ["s1", "s2", "s3"]);
  now("working", "blocked");
  assert.deepEqual(order(), ["s2", "s1", "s3"]);
  now("working", "idle");
  assert.deepEqual(order(), ["s1", "s2", "s3"], "a quiet one goes below");
  now("idle", "blocked");
  assert.deepEqual(order(), ["s2", "s1", "s3"]);
  assert.equal(node(render(view), "active-first").attrs.tooltip, "Needs you first, then working (on). Turn off to drag spaces.");
  assert.equal(view.drag.enabled, false);
  click(render(view), "active-first");
  assert.deepEqual(order(), ["s1", "s2", "s3"]);
  assert.equal(view.drag.enabled, true);
  const again = await boot();
  render(again);
  assert.equal(again.drag.enabled, true, "the choice is saved");
});

test("every connected machine's row counts its own open sessions, the rail doesn't", async () => {
  host.spaces = () => [{ id: "s1", name: "Here", tabs: [] }, { id: "s2", name: "There", machine: "server", tabs: [] }];
  fixture(
    [agent("t1"), agent("t2", "codex", { status: "idle" }), agent("server/t3", "codex", { space: "s2" })],
    [terminal("t1", 1), terminal("t2", 2), terminal("t4", 4, { program: { shell: true } }), terminal("server/t3", 3)],
  );
  host.hc = () => jsonResult({ machines: [{ name: "server", state: "connected" }] });
  const view = await boot();
  const row = (id) => texts(node(render(view), id));
  assert.ok(row("machine-local").includes("2 open · 1 working"));
  assert.ok(row("machine-server").includes("1 open · 1 working"));
  view.machines.list[0].state = "asleep";
  assert.ok(!row("machine-server").some((text) => text.includes("open")), "no count while it is away");
  click(render(view), "machine-local");
  assert.ok(row("machine-local").includes("2 open"));
  view.width = 170;
  assert.ok(!row("machine-local").some((text) => text.includes("open")));
  host.layout.children[0].size.px = 44;
  assert.ok(!row("machine-local").some((text) => text.includes("open")));
});
