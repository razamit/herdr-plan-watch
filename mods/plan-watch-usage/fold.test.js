// Which parts of Usage are closed and what a closed provider says: the pure logic, then
// the real panel with a stand-in for Herdr.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Folds, remaining, closestAccount, closedProvider, closedMachines } from "./fold.js";
import { Host, loadDefault, flush, jsonResult, layoutWith } from "../../test-support/host-harness.js";

const host = new Host();
let Usage;
before(async () => { host.installGlobals(); Usage = await loadDefault(fileURLToPath(new URL("./main.js", import.meta.url)), host); });
beforeEach(() => { host.reset(); host.installGlobals(); host.layout = layoutWith({ active: "usage" }); });
afterEach(() => host.restoreGlobals());

const win = (tag, left, fields = {}) => ({ tag, displayPercent: left, barFill: left / 100, band: "high", resetIn: "", ...fields });
const account = (windows, fields = {}) => ({ providerId: "p", family: "claude", label: "Claude", status: "ok", source: "local", fetchedAtMs: 0, windows, ...fields });
const group = (...members) => ({ family: "claude", label: "Claude", members });
const texts = (el) => (typeof el === "string" ? [el] : el?.elements?.flatMap(texts) ?? []);
function node(el, id) {
  if (el?.attrs?.id === id) return el;
  for (const child of el?.elements ?? []) { const found = node(child, id); if (found) return found; }
}
async function boot(report) {
  const view = new Usage();
  view.init({}, host.cx);
  await flush();
  host.pending("collect").at(-1).settle(jsonResult({ version: 1, limitPercent: "remaining", providers: [], apiUsage: [], ...report }));
  await flush();
  return view;
}
const click = (view, key) => node(view.render(host.cx), `fold-${key}`).attrs.on_click({}, host.cx);
const said = (view, id) => texts(node(view.render(host.cx), id));

test("broken stored data means all open", () => {
  for (const stored of ["{", "null", "7", '{"a":1}', '"provider:claude"', "[1,null,{}]", null]) {
    assert.equal(new Folds({ getItem: () => stored }).closed.size, 0, String(stored));
  }
  assert.equal(new Folds({ getItem() { throw new Error("no storage"); } }).open("memory"), true);
});

test("the account closest to its limit has the least left, whether used or remaining is shown", () => {
  const a = account([win("5h", 90), win("7d", 40)]), b = account([win("5h", 30), win("7d", 80)]);
  assert.equal(closestAccount([a, b], "left"), b);
  assert.equal(closestAccount([a, b], "used"), a, "90% used");
  const c = account([win("5h", 5, { remainingPercent: 95 })]), d = account([win("5h", 80, { usedPercentage: 80 })]);
  assert.equal(closestAccount([c, d], "used"), d);
  assert.equal(closestAccount([account([]), a], "left"), a);
  assert.equal(closestAccount([account([]), account(undefined)], "left"), null);
  assert.equal(remaining({}, "left"), Infinity);
});

test("a closed provider drops the number of accounts first, then the bars, and wraps at last", () => {
  const g = group(account([win("5h", 31), win("7d", 12, { runOut: { text: "soon" } })]), account([win("5h", 90)]));
  const at = (width) => { const { count, bars, wrap, warn, windows } = closedProvider(g, null, width); return [count, bars, wrap, warn, windows.length]; };
  assert.deepEqual(at(368), ["2 accounts", true, false, true, 2]);
  assert.deepEqual(at(320), ["", true, false, true, 2]);
  assert.deepEqual(at(280), ["", false, false, true, 2]);
  const many = group(account(["Gemini 5h", "Gemini 7d", "Other 5h", "Other 7d"].map((tag) => win(tag, 50))));
  assert.deepEqual([closedProvider(many, null, 368).wrap, closedProvider(many, null, 368).windows.length], [true, 4]);
});

test("a click closes a provider, the choice outlives a restart and its absence, and Compact ignores it", async () => {
  const report = { providers: [account([win("5h", 66, { resetIn: "2h 40m" })]), account([win("7d", 29)], { family: "codex", label: "Codex" })] };
  const view = await boot(report);
  assert.ok(said(view, "group-0").includes("66% left"));
  click(view, "provider:claude");
  assert.deepEqual(said(view, "group-0"), ["Claude", "5h", "66%"]);
  assert.ok(said(view, "group-1").includes("29% left"), "the others stay open");
  view.setCompact(true, host.cx);
  assert.ok(!node(view.render(host.cx), "fold-provider:claude") && texts(view.render(host.cx)).includes("66%"));
  view.setCompact(false, host.cx);
  assert.deepEqual(said(view, "group-0"), ["Claude", "5h", "66%"]);
  const without = await boot({ providers: [report.providers[1]] });
  click(without, "provider:codex");
  const again = await boot(report);
  assert.deepEqual([said(again, "group-0"), said(again, "group-1")], [["Claude", "5h", "66%"], ["Codex", "7d", "29%"]]);
  click(again, "provider:claude");
  assert.ok(said(await boot(report), "group-0").includes("66% left"));
});

test("a closed provider keeps the warning of any account, with the figures of the closest", async () => {
  const view = await boot({ limitPercent: "used", providers: [
    account([win("5h", 20, { runOut: { text: "empty in ~1h" } })]), account([win("5h", 88)], { providerId: "q", status: "stale", staleMinutes: 40 }),
  ] });
  click(view, "provider:claude");
  assert.deepEqual(said(view, "group-0"), ["Claude", "2 accounts", "⚠", "5h", "88%"]);
});

test("a closed provider marks a login that the figures of another account hide", () => {
  const login = account([], { status: "needs-login", action: "claude login" });
  assert.equal(closedProvider(group(account([win("5h", 80)]), login), null, 368).warn, true);
  assert.equal(closedProvider(group(account([win("5h", 80)], { status: "needs-login" })), null, 368).warn, true);
  const alone = closedProvider(group(login), null, 368);
  assert.ok(!alone.warn && alone.placeholder, "alone, its words say it");
});

test("a closed provider without figures says why", async () => {
  for (const [status, action, text] of [["needs-login", "grok login", "grok login"], ["needs-login", "", "needs login"], ["no-data", "", "no usage yet"], ["stale", "", "no data"]]) {
    host.reset();
    host.layout = layoutWith({ active: "usage" });
    const view = await boot({ providers: [account([], { status, action })] });
    click(view, "provider:claude");
    assert.deepEqual(said(view, "group-0"), ["Claude", text]);
  }
});

test("a closed pay-as-you-go block has its first window", async () => {
  const view = await boot({ apiUsage: [{ backendId: "deep", family: "deep", label: "Deep", hasCost: true, windows: [{ tag: "24h", tokensText: "332k", costText: "$0.02" }, { tag: "7d", tokensText: "2M" }] }] });
  click(view, "api:deep");
  assert.deepEqual(said(view, "api-deep"), ["Deep", "24h", "332k", "$0.02"]);
});

test("the closed totals drop how many are off before the open count", () => {
  const machine = (state, open, memory = 0) => ({ name: state, state, open: Array(open).fill({}), load: { memory, rows: [] } });
  const machines = [machine("ready", 10, 15 * 1024 ** 3), machine("failed", 10), machine("away", 0)];
  for (let width = 400; width >= 240; width -= 2) {
    const { total } = closedMachines(machines, width);
    assert.ok(total.open || !total.off, `${width}`);
    assert.ok(total.memory && total.missing, `${width}`);
  }
});
