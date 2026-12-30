import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCommand, parseReading } from "./reading.js";
import { parseModels, keepModels, modelName, workingModels, modelRows } from "./models.js";

const unix = { skip: process.platform === "win32" };
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const AGENT = "a0123456789abcdef";
const json = JSON.stringify;
const PID = process.pid; // a process that runs, for its start
const FILE = `sessions/${PID}.json`;
const answer = (model, extra = {}, content = []) => json({ parentUuid: null, isSidechain: false, message: { model, id: "msg", type: "message", role: "assistant", content }, type: "assistant", ...extra });
const terminal = (address, fields = {}) => ({ address, pid: 10, state: "live", created_ms: 1000, status: { app: "claude-code", state: "working", msg: "" }, foreground: { argv: ["claude"], cwd: "/", name: "claude", pid: PID }, records: {}, ...fields });
const front = (pid, ...argv) => ({ foreground: { argv, cwd: "/", name: argv[0], pid } });

// Runs the real script with a stand-in for hc. `files`: path under ~/.claude -> text.
// `edit`: changes the script, for a stand-in of the system.
function run(t, terminals, files = {}, edit = (script) => script) {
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
  const script = edit(args[1], home).replace('PATH="/usr/bin', `PATH="${home}:/usr/bin`);
  const text = execFileSync(command, ["-c", script, ...args.slice(2)], { env: { HOME: home, PATH: home }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 });
  return { text, models: parseReading(text).models };
}
const about = (startedAt = Date.now()) => json({ pid: PID, sessionId: SESSION, cwd: "/x", startedAt });
// A transcript's first line is never an answer.
const FIRST = `${json({ type: "user" })}\n`;
const claude = (transcript, more = {}) => ({ [FILE]: about(), [`projects/p/${SESSION}.jsonl`]: FIRST + transcript, ...more });
const model = (t, ...args) => run(t, [terminal("t1")], ...args).models.get("t1").model;

test("Claude's model is that of the last answer, also after a change", unix, (t) => {
  assert.equal(model(t, claude(`${answer("claude-opus-5-6")}\n`)), "claude-opus-5-6");
  assert.equal(model(t, claude([answer("claude-opus-5-6"), answer("claude-sonnet-5-6"), answer("<synthetic>"), json({ type: "user", message: { role: "user", content: "x" } }), ""].join("\n"))), "claude-sonnet-5-6");
  assert.equal(model(t, claude(`${answer("us.anthropic.claude-fable-5-2-v1:0")}\n`)), "claude-fable-5-2-v1");
});

test("the transcript says more than the arguments, which stand in for it", unix, (t) => {
  const own = [terminal("t1", front(PID, "claude", "--model", "opus[1m]"))];
  assert.equal(run(t, own, claude(`${answer("claude-sonnet-5-6")}\n`)).models.get("t1").model, "claude-sonnet-5-6");
  assert.equal(run(t, own, claude("")).models.get("t1").model, "opus");
  assert.equal(run(t, own).models.get("t1").model, "opus");
});

test("a missing or broken file leaves the model unknown and the reading whole", unix, (t) => {
  for (const files of [{}, { [FILE]: "{" }, { [FILE]: json({ sessionId: "../../x", startedAt: Date.now() }) }, { [FILE]: about() }, claude("not json\n{\n")]) {
    const { text, models } = run(t, [terminal("t1")], files);
    assert.deepEqual(models.get("t1"), { working: true, model: null, agents: [] });
    assert.ok(parseReading(text).processes.length > 1);
  }
});

test("a session with two transcripts has the newer one's model, and a file in several lines is read", unix, (t) => {
  const files = claude(`${answer("claude-opus-5-6")}\n`, { [`projects/old/${SESSION}.jsonl`]: `${FIRST}${answer("claude-fable-5-2")}\n`, [`projects/a/x.jsonl`]: "" });
  files[FILE] = JSON.stringify({ name: "\"sessionId\":\"x\"", sessionId: SESSION, startedAt: Date.now() }, null, 2);
  assert.equal(model(t, files), "claude-opus-5-6");
});

test("without a log, Codex and Antigravity have it in their arguments", unix, (t) => {
  const app = (name) => ({ status: { app: name, state: "working" } });
  const { models } = run(t, [
    terminal("t1", { ...app("codex"), ...front(PID, "/x/codex", "--model", "gpt-6.3-astra", "say \"--model\"") }),
    terminal("t2", { ...app("agy"), ...front(21, "agy", "--model=gemini-4-neon-high") }),
    terminal("t3", { ...app("codex"), ...front(22, "codex", "-m", "gpt-6.3-astra") }),
    terminal("t4", { ...app("codex"), ...front(23, "codex", "", "--model") }),
    terminal("t5", { ...app("codex"), ...front(24, "codex", "--model", "/home/SECRET") }),
    terminal("t6", { ...app("codex"), foreground: null }),
  ], claude(`${answer("claude-opus-5-6")}\n`));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => models.get(`t${n}`).model), ["gpt-6.3-astra", "gemini-4-neon-high", "gpt-6.3-astra", null, null, null], "nor is t1 the Claude process that had its ID before");
});

// Codex's log: whose it is, and a turn.
const meta = (extra = {}) => json({ timestamp: "x", type: "session_meta", payload: { id: SESSION, source: "cli", thread_source: "user", base_instructions: { text: "x".repeat(20000) }, ...extra } });
const REVIEWER = { source: { subagent: { other: "guardian" } }, thread_source: "guardian_review", parent_thread_id: SESSION };
const turn = (model, more = {}) => json({ timestamp: "x", type: "turn_context", payload: { turn_id: "1", cwd: "/x", model, collaboration_mode: { settings: { model: "gpt-1-nested" } } }, ...more });
const said = (text) => json({ timestamp: "x", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
// The logs are open in this process, as they are in Codex: its real files are looked up.
// `logs`: the lines of each, in the order they are listed. `argv`: Codex's arguments.
// `times`: when each was written, the last one last if not given.
function codex(t, logs, argv = [], edit, times = logs.map((_, i) => 1000 + i)) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "plan-watch-codex-")));
  const folder = join(home, "sessions", "2026", "01", "02");
  mkdirSync(folder, { recursive: true });
  const open = logs.map((lines, i) => {
    const file = join(folder, `rollout-${i}.jsonl`);
    writeFileSync(file, `${lines.join("\n")}\n`);
    utimesSync(file, times[i], times[i]);
    return openSync(file, "r");
  });
  t.after(() => { open.forEach((file) => closeSync(file)); rmSync(home, { recursive: true, force: true }); });
  try {
    const own = terminal("t1", { status: { app: "codex", state: "working" }, ...front(PID, "codex", ...argv) });
    const { text, models } = run(t, [own], {}, edit && ((script, stand) => edit(script, stand, folder)));
    assert.ok(parseReading(text).processes.length > 1);
    assert.doesNotMatch(text, /^@|SECRET|rollout|codex\d/m);
    return models.get("t1").model;
  } finally { open.splice(0).forEach((file) => closeSync(file)); }
}

test("Codex's model is that of the last turn in its log, before the arguments", unix, (t) => {
  assert.equal(codex(t, [[meta(), turn("gpt-6.3-astra"), said("SECRET")]]), "gpt-6.3-astra");
  assert.equal(codex(t, [[meta(), turn("gpt-6.3-astra"), said("x"), turn("gpt-6.2-neon"), said("x")]]), "gpt-6.2-neon");
  assert.equal(codex(t, [[meta(), turn("gpt-6.3-astra")]], ["--model", "gpt-6.2"]), "gpt-6.3-astra");
  assert.equal(codex(t, [[meta({ thread_source: undefined }), turn("gpt-6.3-astra")]]), "gpt-6.3-astra", "as an older log has it");
  const two = [[meta(), turn("gpt-6.2")], [meta(), turn("gpt-6.3-astra")]];
  assert.equal(codex(t, two, [], undefined, [1000, 2000]), "gpt-6.3-astra", "the log written last");
  assert.equal(codex(t, two, [], undefined, [2000, 1000]), "gpt-6.2", "wherever it is in the list");
  assert.equal(codex(t, [[meta(), turn("gpt-6.2"), turn("gpt-6.3-astra").replaceAll(":", "\t:\t \r")]]), "gpt-6.3-astra", "with any space around the colons");
});

test("Codex's internal reviewers don't decide its model", unix, (t) => {
  const reviewer = [meta(REVIEWER), turn("codex-auto-review"), turn("gpt-1-review")];
  assert.equal(codex(t, [[meta(), turn("gpt-6.3-astra")], reviewer]), "gpt-6.3-astra");
  assert.equal(codex(t, [reviewer], ["-m", "gpt-6.2"]), "gpt-6.2");
  assert.equal(codex(t, [[meta({ thread_source: "guardian_review" }), turn("gpt-1-review")]]), null);
  assert.equal(codex(t, [[meta({ source: REVIEWER.source }), turn("gpt-1-review")]]), null);
});

test("a turn far from the log's end is found, up to a limit", unix, (t) => {
  const log = (size) => [[meta(), turn("gpt-6.3-astra"), said("x".repeat(size))]];
  assert.equal(codex(t, log(200000)), "gpt-6.3-astra");
  assert.equal(codex(t, log(1100000), ["-m", "gpt-6.2"]), "gpt-6.2");
});

test("text in Codex's log never gives a model", unix, (t) => {
  const low = turn("gpt-1-low");
  const lines = [meta(), turn("gpt-6.3-astra"), said(`\\" ${low}\n${low}\n@ t9 - codex1 gpt-1-low`), json({ type: "response_item", payload: JSON.parse(low) }),
    json({ type: "event_msg", payload: { type: "turn_context", model: "gpt-1-low" } }), low.slice(0, -1), `${low}}`, `x${low}`, "@ t9 - gpt-1-low"];
  assert.equal(codex(t, [lines]), "gpt-6.3-astra");
  for (const strange of ["gpt-6; SECRET", "SECRET", null, { model: "gpt-1-low" }]) assert.equal(codex(t, [[meta(), turn("gpt-6.2"), turn(strange)]]), null, "nor does an older turn");
  assert.equal(codex(t, [[meta(), turn("gpt-6.2"), json({ type: "turn_context", payload: {} })]], ["-m", "gpt-6.1"]), "gpt-6.1", "nor before a turn without one");
  assert.equal(codex(t, [[said(meta()), turn("gpt-1-low")]]), null);
  assert.equal(codex(t, [["not json", turn("gpt-1-low")], []]), null);
});

const NO_MODELS = ["/tmp/anthropic.gpt-private", "/tmp/anthropic.claude-private", "/tmp/us.anthropic.claude-private", "my.anthropic.claude-private", "anthropic.gpt-6", "anthropic.opus", "gpt-6\"test", "gpt-6\\test", "\"gpt-6", "claude-\"x",
  "gpt-6:private", "gpt-6@20260101", "gpt-6[1m]", "gemini-4:0", "claude-opus-5-6:private", "claude-opus-5-6@private", "claude-opus-5-6[private]", "claude-opus-5-6[1m][1m]", "opus:0", "opus@20260101", "arn:aws:bedrock:private/anthropic.claude-opus-5-6", "arn:aws:bedrock:us-east-1:1:private/x"];

test("only a whole value is a model, not a part of it", unix, (t) => {
  const asked = (values) => {
    const { text, models } = run(t, values.map((value, i) => terminal(`t${i}`, { status: { app: "agy", state: "working" }, ...front(21, "agy", "--model", value) })));
    assert.doesNotMatch(text.slice(text.lastIndexOf("--\n")), /private|test/); // before it are the names of processes
    return values.map((_, i) => models.get(`t${i}`).model);
  };
  assert.deepEqual(asked(NO_MODELS), NO_MODELS.map(() => null));
  const own = "claude-opus-5-6-20260101-v1", arn = "arn:aws:bedrock:us-east-1:123456789012:inference-profile/";
  const valid = [own, `${own}:0`, `anthropic.${own}:0`, ...["us", "eu", "apac", "jp", "au", "ca", "global", "us-gov"].map((region) => `${region}.anthropic.${own}:0`), `us.anthropic.${own}:0[1m]`, `anthropic.${own}:0:200k`,
    `${arn}global.anthropic.${own}:0`, `arn:aws-us-gov:bedrock:us-gov-west-1::foundation-model/anthropic.${own}:0`, `${own}@20260101`, `${own}@default[1m]`, `${own}[1m]`];
  assert.deepEqual(asked(valid), valid.map(() => own));
  const short = ["opus", "sonnet", "haiku", "fable", "opusplan"];
  assert.deepEqual(asked([...short, ...short.map((name) => `${name}[1m]`), "gpt-6.3-astra", "gemini-4-neon-high"]), [...short, ...short, "gpt-6.3-astra", "gemini-4-neon-high"]);
  // And so in a log and a transcript.
  for (const value of NO_MODELS.slice(0, 11)) {
    assert.equal(codex(t, [[meta(), turn(value)]]), null, value);
    assert.equal(model(t, claude(`${answer(value)}\n`)), null, value);
  }
});

test("a log with a very long first record is not used", unix, (t) => {
  const log = (size) => [[meta({ base_instructions: { text: "x".repeat(size) } }), turn("gpt-6.3-astra")]];
  assert.equal(codex(t, log(200000)), "gpt-6.3-astra");
  assert.equal(codex(t, log(300000), ["-m", "gpt-6.2"]), "gpt-6.2");
});

test("an lsof that is ended counts for nothing, and its child doesn't stay", { skip: process.platform !== "darwin" }, async (t) => {
  // It prints a log and starts a child that keeps its output open.
  const lsof = async (then) => {
    let mark;
    const found = codex(t, [[meta(), turn("gpt-6.3-astra")]], ["-m", "gpt-6.2"], (script, home, folder) => {
      mark = join(folder, "child");
      writeFileSync(join(home, "lsof"), `#!/bin/sh\nprintf 'p${PID}\\nn${folder}/rollout-0.jsonl\\n'\nsleep 15 &\necho $! > ${mark}\n${then}\n`, { mode: 0o700 });
      return script;
    });
    const child = Number(readFileSync(mark, "utf8")), runs = () => { try { return process.kill(child, 0); } catch { return false; } };
    assert.ok(child > 1);
    for (let i = 0; i < 20 && runs(); i++) await new Promise((done) => setTimeout(done, 50));
    assert.equal(runs(), false);
    return found;
  };
  const began = Date.now();
  assert.equal(await lsof("wait"), "gpt-6.2");
  assert.equal(await lsof("exit 1"), "gpt-6.3-astra", "one that ended by itself has printed all");
  assert.ok(Date.now() - began < 12000);
});

test("no log, and an lsof that is missing or hangs, leave Codex's arguments", unix, (t) => {
  const stand = (text) => (script, home) => { writeFileSync(join(home, "lsof"), `#!/bin/sh\n${text}\n`, { mode: 0o700 }); return script; };
  const log = [[meta(), turn("gpt-6.3-astra")]];
  assert.equal(codex(t, []), null);
  assert.equal(codex(t, [], ["-m", "gpt-6.2"]), "gpt-6.2");
  if (process.platform !== "darwin") return;
  const began = Date.now();
  assert.equal(codex(t, log, ["-m", "gpt-6.2"], stand("exit 127")), "gpt-6.2");
  assert.ok(Date.now() - began < 2900, "the limit is not waited for");
  assert.equal(codex(t, log, ["-m", "gpt-6.2"], stand("exec sleep 20")), "gpt-6.2");
  assert.ok(Date.now() - began < 10000);
});

test("lsof is not called when no Codex session works", unix, (t) => {
  const off = [terminal("t1"), terminal("t2", { status: { app: "codex", state: "idle" }, ...front(PID, "codex") }), terminal("t3", { status: { app: "agy", state: "working" }, ...front(21, "agy") })];
  const called = (terminals) => {
    let mark;
    run(t, terminals, {}, (script, home) => { mark = join(home, "called"); writeFileSync(join(home, "lsof"), `#!/bin/sh\necho >> ${mark}\n`, { mode: 0o700 }); return script; });
    return existsSync(mark);
  };
  assert.equal(called(off), false);
  if (process.platform === "darwin") assert.equal(called([terminal("t2", { status: { app: "codex", state: "working" }, ...front(PID, "codex") })]), true);
});

test("sub-agents count with their own model, shells and what has ended don't", unix, (t) => {
  const other = "affffffffffffffff", gone = "a1111111111111111";
  const records = {
    [AGENT]: { app: "claude-code", state: "working", title: "\"state\":\"done\"" }, [other]: { app: "claude-code", state: "working" }, [gone]: { app: "claude-code", state: "done" },
    bwky1nons: { app: "claude-code", state: "working" }, b0123456789abcdef: { state: "working" }, a0123: { state: "working" },
  };
  const files = claude(`${answer("claude-opus-5-6")}\n`, { [`projects/p/${SESSION}/subagents/agent-${AGENT}.jsonl`]: `${FIRST}${answer("claude-sonnet-5-6", { isSidechain: true })}\n` });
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

test("a line cut at a header's sign is still a transcript's, and so is one that starts with it", unix, (t) => {
  const TAIL = 131072;
  // The end of the file starts exactly at the "@" in the first line's text.
  for (const said of ["@ t9 - PRIVATE_SAMPLE", "@ t9 - opus", `@ t9 ${AGENT} opus`]) {
    const cut = `${said}"}`, last = `${answer("claude-opus-5-6")}\n`;
    const fill = (size) => `${json({ type: "user", text: "x".repeat(size) })}\n`;
    const text = `{"type":"user","text":"${cut}\n${said}\n${fill(TAIL - cut.length - 1 - said.length - 1 - last.length - fill(0).length)}${last}`;
    assert.equal(text.slice(-TAIL).indexOf(cut), 0);
    const { text: out } = run(t, [terminal("t1")], claude(text));
    assert.ok(out.endsWith("--\nt1 - claude-opus-5-6\n"), out.slice(-200));
    assert.ok(!out.includes("PRIVATE") && !out.includes("t9"));
  }
});

test("a file of an earlier process with the same ID is not used", unix, (t) => {
  const files = (startedAt) => claude(`${answer("claude-opus-5-6")}\n`, { [FILE]: about(startedAt) });
  const asked = [terminal("t1", front(PID, "claude", "--model", "sonnet"))];
  const old = Date.now() - process.uptime() * 1000 - 60000;
  assert.equal(run(t, asked, files(Math.round(old))).models.get("t1").model, "sonnet");
  assert.equal(model(t, files(Math.round(old))), null);
  for (const broken of [null, "x", "1", -1]) assert.equal(model(t, files(broken)), null);
  assert.equal(run(t, asked, files(Date.now())).models.get("t1").model, "claude-opus-5-6");
  // One that ended since has no start.
  assert.equal(run(t, [terminal("t1", front(99999999, "claude"))], { ...files(), "sessions/99999999.json": about() }).models.get("t1").model, null);
});

// A stand-in of Linux with one process, 20. It started 40 s ago: the machine runs for 100 s,
// and it since second 60.
function linux(script, home) {
  mkdirSync(join(home, "proc", "20"), { recursive: true });
  const put = (path, text, mode) => writeFileSync(join(home, path), text, { mode });
  put("proc/uptime", "100.00 9.00\n");
  put("proc/meminfo", "MemTotal: 16777216 kB\n");
  put("proc/20/stat", `20 (a) S 1 (b) S 1 ${"0 ".repeat(9)}5 0 0 0 20 0 1 0 6000 99 1 0\n`);
  put("uname", "#!/bin/sh\necho Linux\n", 0o700);
  put("getconf", "#!/bin/sh\ncase $1 in PAGESIZE) echo 4096;; *) echo 100;; esac\n", 0o700);
  return script.replaceAll("/proc/", `${home}/proc/`);
}

test("Linux: the start comes from /proc", unix, (t) => {
  const at = (seconds) => run(t, [terminal("t1", front(20, "claude"))], claude(`${answer("claude-opus-5-6")}\n`, { "sessions/20.json": about(Date.now() - seconds * 1000) }), linux).models.get("t1").model;
  assert.deepEqual([38, 50].map(at), ["claude-opus-5-6", null]);
});

test("Linux: Codex's open log comes from /proc", unix, (t) => {
  const own = terminal("t1", { status: { app: "codex", state: "working" }, ...front(20, "codex") });
  const { models } = run(t, [own], { "sessions/2026/01/02/rollout-0.jsonl": `${meta()}\n${turn("gpt-6.3-astra")}\n` }, (script, home) => {
    const edited = linux(script, home), fd = join(home, "proc", "20", "fd");
    mkdirSync(fd);
    symlinkSync("/dev/null", join(fd, "0"));
    symlinkSync(join(home, ".claude/sessions/2026/01/02/rollout-0.jsonl"), join(fd, "3"));
    // One that would never end is not read.
    const pipe = join(home, ".claude/sessions/2026/01/02/rollout-1.jsonl");
    execFileSync("mkfifo", [pipe]);
    utimesSync(join(home, ".claude/sessions/2026/01/02/rollout-0.jsonl"), 1000, 1000);
    symlinkSync(pipe, join(fd, "4"));
    return edited;
  });
  assert.equal(models.get("t1").model, "gpt-6.3-astra");
});

test("a long transcript is read from its end, also when that cuts a line", unix, (t) => {
  const long = answer("claude-haiku-9", {}, [{ type: "text", text: "x".repeat(200000) }]);
  assert.equal(model(t, claude(`${long}\n${answer("claude-opus-5-6")}\n`)), "claude-opus-5-6");
  assert.equal(model(t, claude(`${answer("claude-opus-5-6")}\n${long}\n`)), "claude-haiku-9");
});

test("an answer before a line longer than the first read is found, up to a limit", unix, (t) => {
  const line = (size) => json({ type: "user", message: { role: "user", content: `${"x".repeat(size)} ${answer("claude-haiku-9")}` } });
  const opus = answer("claude-opus-5-6"), agent = `projects/p/${SESSION}/subagents/agent-${AGENT}.jsonl`;
  const read = (size, ...argv) => {
    const after = `${opus}\n${line(size)}\n`;
    const own = terminal("t1", { ...front(PID, "claude", ...argv), records: { [AGENT]: { state: "working" } } });
    const { text, models } = run(t, [own, terminal("t2", front(PID, "claude"))], claude(after, { [agent]: FIRST + after }));
    assert.ok(parseReading(text).processes.length > 1);
    assert.doesNotMatch(text, /^@|xxx/m);
    return [models.get("t1"), models.get("t2").model];
  };
  const both = (own, sub) => ({ working: true, model: own, agents: [sub] });
  assert.deepEqual(read(200000, "--model", "sonnet"), [both("claude-opus-5-6", "claude-opus-5-6"), "claude-opus-5-6"]);
  assert.deepEqual(read(1100000), [both(null, null), null]);
  assert.deepEqual(read(1100000, "--model", "sonnet"), [both("sonnet", null), null]);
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
  const read = parseModels(["t1 - gemini-4-neon-high", "t2 - gpt-6.3-astra", "t3 - claude-haiku-4-5", "t4 - claude-fable-5-2", "t5 - claude-opus-5-6", "t7 - claude-sonnet-5-6", `t7 ${AGENT} claude-sonnet-5-6`, `t5 ${AGENT} claude-opus-5-6`, "t99 - opus"]);
  const models = keepModels(read, null, open);
  assert.deepEqual(workingModels(open, models).map((m) => `${m.name} ${m.count}`),
    ["Opus 2", "Sonnet 1", "Fable 1", "Haiku 1", "Claude 1", "Astra 1", "Neon 1", "Aider 1", "Codex 1"]);
  assert.equal(workingModels(open, null), null);
  assert.deepEqual(workingModels([s("t1", AGY, "idle")], models), []);
});

test("a session that starts again has its last model at once", () => {
  const open = [{ address: "t1", status: "working", program: CLAUDE }];
  const keep = (lines, before, now = open) => keepModels(parseModels(lines), before, now);
  const next = keep([], keep(["t1 - claude-opus-5-6", `t1 ${AGENT} opus`], null));
  assert.deepEqual(next.get("t1"), { working: false, model: "claude-opus-5-6", agents: [], program: "claude" });
  assert.equal(workingModels(open, next)[0].name, "Opus");
  assert.equal(keep(["t1 - claude-fable-5-2"], next).get("t1").model, "claude-fable-5-2");
  assert.deepEqual(keep([`t1 ${AGENT} opus`], next).get("t1"), { working: false, model: "claude-opus-5-6", agents: ["opus"], program: "claude" });
});

test("another program in the same terminal doesn't get the model, and a closed session is forgotten", () => {
  const at = (program) => [{ address: "t1", status: "working", program }];
  const said = (open, models) => workingModels(open, models).map((m) => `${m.name} ${m.count}`);
  const claude = keepModels(parseModels(["t1 - claude-opus-5-6", `t1 ${AGENT} opus`]), null, at(CLAUDE));
  assert.deepEqual(said(at(CODEX), claude), ["Codex 1"], "before the next reading");
  const codex = keepModels(parseModels([]), claude, at(CODEX));
  assert.deepEqual(said(at(CODEX), codex), ["Codex 1"]);
  assert.deepEqual(said(at(CODEX), keepModels(parseModels(["t1 - gpt-6.3-astra"]), codex, at(CODEX))), ["Astra 1"]);
  assert.equal(keepModels(parseModels(["t1 - opus"]), claude, []).size, 0);
});

test("a working session whose model can't be read keeps its last one", () => {
  const at = (program) => [{ address: "t1", status: "working", program }];
  const keep = (id, before, program = CLAUDE) => keepModels(parseModels([`t1 - ${id}`]), before, at(program));
  const blank = keep("-", keep("claude-opus-5-6", null));
  assert.deepEqual(blank.get("t1"), { working: true, model: "claude-opus-5-6", agents: [], program: "claude" });
  assert.equal(keep("-", blank).get("t1").model, "claude-opus-5-6");
  assert.equal(keep("claude-fable-5-2", blank).get("t1").model, "claude-fable-5-2");
  assert.equal(keep("-", blank, CODEX).get("t1").model, null);
  assert.equal(workingModels(at(CLAUDE), keep("-", null))[0].name, "Claude");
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
