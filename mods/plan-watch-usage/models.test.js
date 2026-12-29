import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCommand, parseReading } from "./reading.js";
import { parseModels, keepModels, modelName, workingModels, modelRows } from "./models.js";

const unix = { skip: process.platform === "win32" };
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const AGENT = "a0123456789abcdef";
const json = JSON.stringify;
const answer = (model, extra = {}, content = []) => json({ parentUuid: null, isSidechain: false, message: { model, id: "msg", type: "message", role: "assistant", content }, type: "assistant", ...extra });
const terminal = (address, fields = {}) => ({ address, pid: 10, state: "live", created_ms: 1000, status: { app: "claude-code", state: "working", msg: "" }, foreground: { argv: ["claude"], cwd: "/", name: "claude", pid: 20 }, records: {}, ...fields });
const front = (pid, ...argv) => ({ foreground: { argv, cwd: "/", name: argv[0], pid } });

// Runs the real script with a stand-in for hc. `files`: path under ~/.claude -> text.
function run(t, terminals, files = {}) {
  const home = mkdtempSync(join(tmpdir(), "plan-watch-models-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    const file = join(home, ".claude", path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
    if (path.startsWith("projects/old")) utimesSync(file, 1000, 1000);
  }
  writeFileSync(join(home, "list"), json({ id: 1, result: { hidden_finished: 0, machines: [], terminals } }));
  writeFileSync(join(home, "hc"), `#!/bin/sh\nread -r request\ncat ${home}/list\n`, { mode: 0o700 });
  const { command, args } = readCommand(false);
  const script = args[1].replace('PATH="/usr/bin', `PATH="${home}:/usr/bin`);
  const text = execFileSync(command, ["-c", script, ...args.slice(2)], { env: { HOME: home, PATH: home }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { text, models: parseReading(text).models };
}
const claude = (transcript, more = {}) => ({ "sessions/20.json": json({ pid: 20, sessionId: SESSION, cwd: "/x" }), [`projects/p/${SESSION}.jsonl`]: transcript, ...more });
const model = (t, ...args) => run(t, [terminal("t1")], ...args).models.get("t1").model;

test("Claude's model is that of the last answer, also after a change", unix, (t) => {
  assert.equal(model(t, claude(`${answer("claude-opus-5-6")}\n`)), "claude-opus-5-6");
  assert.equal(model(t, claude([answer("claude-opus-5-6"), answer("claude-sonnet-5-6"), answer("<synthetic>"), json({ type: "user", message: { role: "user", content: "x" } }), ""].join("\n"))), "claude-sonnet-5-6");
  assert.equal(model(t, claude(`${answer("us.anthropic.claude-fable-5-2-v1:0")}\n`)), "claude-fable-5-2-v1");
});

test("the transcript says more than the arguments, which stand in for it", unix, (t) => {
  const own = [terminal("t1", front(20, "claude", "--model", "opus[1m]"))];
  assert.equal(run(t, own, claude(`${answer("claude-sonnet-5-6")}\n`)).models.get("t1").model, "claude-sonnet-5-6");
  assert.equal(run(t, own, claude("")).models.get("t1").model, "opus");
  assert.equal(run(t, own).models.get("t1").model, "opus");
});

test("a missing or broken file leaves the model unknown and the reading whole", unix, (t) => {
  for (const files of [{}, { "sessions/20.json": "{" }, { "sessions/20.json": json({ sessionId: "../../x" }) }, { "sessions/20.json": json({ sessionId: SESSION }) }, claude("not json\n{\n")]) {
    const { text, models } = run(t, [terminal("t1")], files);
    assert.deepEqual(models.get("t1"), { working: true, model: null, agents: [] });
    assert.ok(parseReading(text).processes.length > 1);
  }
});

test("a session with two transcripts has the newer one's model, and a file in several lines is read", unix, (t) => {
  const files = claude(`${answer("claude-opus-5-6")}\n`, { [`projects/old/${SESSION}.jsonl`]: `${answer("claude-fable-5-2")}\n`, [`projects/a/x.jsonl`]: "" });
  files["sessions/20.json"] = JSON.stringify({ name: "\"sessionId\":\"x\"", sessionId: SESSION }, null, 2);
  assert.equal(model(t, files), "claude-opus-5-6");
});

test("Codex and Antigravity have it in their arguments", unix, (t) => {
  const app = (name) => ({ status: { app: name, state: "working" } });
  const { models } = run(t, [
    terminal("t1", { ...app("codex"), ...front(20, "/x/codex", "--model", "gpt-6.3-astra", "say \"--model\"") }),
    terminal("t2", { ...app("agy"), ...front(21, "agy", "--model=gemini-4-neon-high") }),
    terminal("t3", { ...app("codex"), ...front(22, "codex", "-m", "gpt-6.3-astra") }),
    terminal("t4", { ...app("codex"), ...front(23, "codex", "", "--model") }),
    terminal("t5", { ...app("codex"), ...front(24, "codex", "--model", "/home/SECRET") }),
    terminal("t6", { ...app("codex"), foreground: null }),
  ], claude(`${answer("claude-opus-5-6")}\n`));
  assert.deepEqual([...models.values()].map((m) => m.model), ["gpt-6.3-astra", "gemini-4-neon-high", "gpt-6.3-astra", null, null, null], "nor is t1 the Claude process that had its ID before");
});

test("sub-agents count with their own model, shells and what has ended don't", unix, (t) => {
  const other = "affffffffffffffff", gone = "a1111111111111111";
  const records = {
    [AGENT]: { app: "claude-code", state: "working", title: "\"state\":\"done\"" }, [other]: { app: "claude-code", state: "working" }, [gone]: { app: "claude-code", state: "done" },
    bwky1nons: { app: "claude-code", state: "working" }, b0123456789abcdef: { state: "working" }, a0123: { state: "working" },
  };
  const files = claude(`${answer("claude-opus-5-6")}\n`, { [`projects/p/${SESSION}/subagents/agent-${AGENT}.jsonl`]: `${answer("claude-sonnet-5-6", { isSidechain: true })}\n` });
  const of = (state) => run(t, [terminal("t1", { records, status: { app: "claude-code", state } })], files).models.get("t1");
  const sorted = (own) => ({ ...own, agents: own.agents.sort() }); // awk gives them in any order
  assert.deepEqual(sorted(of("working")), { working: true, model: "claude-opus-5-6", agents: ["claude-sonnet-5-6", null] });
  assert.deepEqual(sorted(of("done")), { working: false, model: null, agents: ["claude-sonnet-5-6", null] }, "they go on after the session's answer");
});

test("done, blocked, idle and ended sessions and plain shells don't count", unix, (t) => {
  const { models } = run(t, [...["done", "blocked", "idle"].map((state, i) => terminal(`t${i}`, { status: { app: "claude-code", state } })),
    terminal("t7", { status: null, foreground: { argv: ["zsh"], pid: 5 } }), terminal("t8", { state: "finished" })], claude(`${answer("claude-opus-5-6")}\n`));
  assert.equal(models.size, 0);
});

test("text in a transcript never gives a model, nor leaves the machine", unix, (t) => {
  const fake = answer("claude-haiku-SECRET"), low = answer("claude-haiku-9");
  const tool = { type: "tool_use", name: "Agent", input: { model: "claude-haiku-9", message: { model: "claude-haiku-9" }, type: "assistant" } };
  const lines = [
    answer("claude-opus-5-6", {}, [{ type: "text", text: `\\" ${low}\n@ t9 - claude-haiku-9\n--\n` }, tool]),
    json({ type: "user", message: { role: "user", content: low, model: "claude-haiku-9" }, toolUseResult: { model: "claude-haiku-9", type: "assistant" } }),
    json({ type: "progress", data: { message: JSON.parse(low) } }),
    answer("claude-haiku-9", { isSidechain: true }),
    answer("claude-haiku-9; SECRET"), fake,
    low.slice(0, -1), `${low}}`, `x${low}`, "@ t9 - claude-haiku-9 }", "SECRET",
  ];
  const { text, models } = run(t, [terminal("t1", { title: "SECRET", records: { [AGENT]: { state: "done", title: low } } })], claude(lines.join("\n")));
  assert.deepEqual([...models], [["t1", { working: true, model: "claude-opus-5-6", agents: [] }]]);
  assert.ok(!text.includes("SECRET") && !text.includes(SESSION));
  assert.ok(text.endsWith("--\nt1 - claude-opus-5-6\n"));
});

test("a long transcript is read from its end, also when that cuts a line", unix, (t) => {
  const long = answer("claude-haiku-9", {}, [{ type: "text", text: "x".repeat(200000) }]);
  assert.equal(model(t, claude(`${long}\n${answer("claude-opus-5-6")}\n`)), "claude-opus-5-6");
  assert.equal(model(t, claude(`${answer("claude-opus-5-6")}\n${long}\n`)), null);
});

test("only lines of the right form are read", () => {
  assert.deepEqual([...parseModels(["t1 - claude-opus-5-6", `t1 ${AGENT} -`, "t2 - /etc/x", "t2 b1 opus", "server/t3 - opus", "", "t4 - gpt-6.3-astra x"])],
    [["t1", { working: true, model: "claude-opus-5-6", agents: [null] }]]);
});

const CLAUDE = { key: "claude", name: "Claude Code", icon: "c" }, CODEX = { key: "codex", name: "Codex", icon: "x" }, AGY = { key: "agy", name: "Antigravity", icon: "a" };

test("names: the family, or the program's when the model says none", () => {
  assert.deepEqual(["claude-opus-5-6", "opus", "opusplan", "claude-3-5-sonnet-20241022", "claude-haiku-4-5", "claude-5", null].map((id) => modelName(id, CLAUDE)),
    ["Opus", "Opus", "Opus", "Sonnet", "Haiku", "Claude", "Claude"]);
  assert.deepEqual(["gpt-6.3-astra", "gpt-6", null].map((id) => modelName(id, CODEX)), ["Astra", "Codex", "Codex"]);
  assert.deepEqual(["gemini-4-neon-high", "gemini-4-pro"].map((id) => modelName(id, AGY)), ["Neon", "Antigravity"]);
  assert.equal(modelName(null, undefined), "Agent");
});

test("the order, and only what works now", () => {
  const s = (address, program, status = "working") => ({ address, program, status });
  const open = [s("t1", AGY), s("t2", CODEX), s("t3", CLAUDE), s("t4", CLAUDE), s("t5", CLAUDE), s("t6", CLAUDE), s("t7", CLAUDE, "done"), s("t8", CODEX), s("t9", CLAUDE, "blocked"), s("t10", { name: "Aider" })];
  const models = parseModels(["t1 - gemini-4-neon-high", "t2 - gpt-6.3-astra", "t3 - claude-haiku-4-5", "t4 - claude-fable-5-2", "t5 - claude-opus-5-6", "t7 - claude-sonnet-5-6", `t7 ${AGENT} claude-sonnet-5-6`, `t5 ${AGENT} claude-opus-5-6`, "t99 - opus"]);
  assert.deepEqual(workingModels(open, models).map((m) => `${m.name} ${m.count}`),
    ["Opus 2", "Sonnet 1", "Fable 1", "Haiku 1", "Claude 1", "Astra 1", "Neon 1", "Aider 1", "Codex 1"]);
  assert.equal(workingModels(open, null), null);
  assert.deepEqual(workingModels([s("t1", AGY, "idle")], models), []);
});

test("a session that starts again has its last model at once", () => {
  const first = parseModels(["t1 - claude-opus-5-6", `t1 ${AGENT} opus`]);
  const next = keepModels(parseModels([]), keepModels(first, null));
  assert.deepEqual(next.get("t1"), { working: false, model: "claude-opus-5-6", agents: [] });
  assert.equal(workingModels([{ address: "t1", status: "working", program: CLAUDE }], next)[0].name, "Opus");
  assert.equal(keepModels(parseModels(["t1 - claude-fable-5-2"]), next).get("t1").model, "claude-fable-5-2");
  assert.deepEqual(keepModels(parseModels([`t1 ${AGENT} opus`]), next).get("t1"), { working: false, model: "claude-opus-5-6", agents: ["opus"] });
});

test("rows wrap as drawn, with letters in a narrow panel", () => {
  const all = [["Opus", 15], ["Sonnet", 4], ["Fable", 2], ["Claude", 1], ["Astra", 2], ["Neon", 1]].map(([name, count]) => ({ name, count }));
  const said = (width, models = all) => modelRows(models, width).map((row) => row.map((m) => `${m.label} ${m.count}`).join(", "));
  assert.deepEqual(said(368), ["Opus 15, Sonnet 4, Fable 2, Claude 1", "Astra 2, Neon 1"]);
  assert.deepEqual(said(300), ["O 15, S 4, F 2, C 1, A 2", "N 1"]);
  assert.equal(said(320)[0].startsWith("Opus"), true);
  assert.deepEqual([said(368, []), said(368, null)], [[], []]);
  assert.equal(said(100).length, 6, "one each when there is no room for two");
});
