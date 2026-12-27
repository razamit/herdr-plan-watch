import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCommand, parseReading, parseMac, ageMs, programName } from "./reading.js";
import { measure } from "./load.js";
import { lookUp, parseOrigins } from "./origin.js";

const GB = 1024 ** 3;
const unix = { skip: process.platform === "win32" };
const LIVE = { state: "live", created_ms: 1000 };
const answer = (...terminals) => JSON.stringify({ id: 1, jsonrpc: "2.0", result: { hidden_finished: 0, machines: [{ address: "t9", pid: 9, state: "live" }], terminals } });

// Runs a script with stand-ins for the programs in `bin`, and /proc in `dir` when it has one.
function run(t, { command, args }, bin, dir = null) {
  const home = mkdtempSync(join(tmpdir(), "plan-watch-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(bin)) writeFileSync(join(home, name), `#!/bin/sh\n${source}\n`, { mode: 0o700 });
  let script = args[1].replace(/PATH="?\/usr\/bin/, (start) => start.replace("/usr/bin", `${home}:/usr/bin`));
  if (dir) script = script.replaceAll("/proc/", `${dir}/proc/`);
  return execFileSync(command, ["-c", script, ...args.slice(2)], { env: { HOME: home, PATH: home }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const hc = (line) => `read -r request; case "$request" in *terminal.list*) cat <<'END'\n${line}\nEND\n;; esac`;

function fakeProc(t, processes) {
  const dir = mkdtempSync(join(tmpdir(), "plan-watch-proc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "proc"));
  const put = (path, text) => writeFileSync(join(dir, "proc", path), text);
  put("uptime", "100.00 900.00\n");
  put("meminfo", "MemTotal:       16777216 kB\nMemFree: 1 kB\n");
  for (const { pid, parent, name, ticks = 0, start = 0, pages = 1, exe, environ } of processes) {
    mkdirSync(join(dir, "proc", String(pid)));
    put(`${pid}/stat`, `${pid} (${name}) S ${parent} 0 0 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0 ${start} 99 ${pages} 18446744073709551615 0 0\n`);
    if (exe) symlinkSync(exe, join(dir, "proc", String(pid), "exe"));
    if (environ) put(`${pid}/environ`, environ);
  }
  return dir;
}
const LINUX = { uname: "echo Linux", getconf: "case $1 in PAGESIZE) echo 4096;; CLK_TCK) echo 100;; *) echo 4;; esac", sleep: ":" };

test("only addresses, process IDs and start times of live terminals leave the list", unix, (t) => {
  const list = answer(
    { ...LIVE, address: "t1", pid: process.pid, argv: ["tool", "--key=SECRET \"{\\", "\\"], labels: { pid: 5, state: "dead" }, title: "\"terminals\":[{\"address\":\"t8\"" },
    { ...LIVE, address: "t2", pid: 5, state: "finished" }, { ...LIVE, address: "t3", pid: null }, { ...LIVE, address: "server/t4", pid: 7 },
    { ...LIVE, address: "t5;SECRET", pid: 7 }, { address: "t6", pid: 77, state: "live", created_ms: null, foreground: { pid: 78 } },
  );
  const text = run(t, readCommand(true), { hc: hc(list) });
  assert.ok(text.includes(`--\nok\nt1 ${process.pid} 1000\nt6 77 -\n--\n`), text.slice(0, 200));
  assert.ok(!text.includes("SECRET"));
  const r = parseReading(text);
  assert.deepEqual([...r.pids], [["t1", process.pid], ["t6", 77]]);
  assert.deepEqual([...r.created.values()], [1000, null]);
  assert.ok(r.memory > GB / 4 && r.cores >= 1);
  assert.ok(measure(r, ["t1"]).get("t1").memory > 0);
});

test("a missing hc, an answer without terminals and an unknown system are no reading, and say nothing", unix, (t) => {
  const none = { hc: "echo SECRET >&2; exit 1" };
  assert.throws(() => parseReading(run(t, readCommand(false), none)), { message: "incomplete reading" });
  assert.throws(() => parseReading(run(t, readCommand(false), { hc: hc('{"id":1,"error":"terminals SECRET"}') })), { message: "incomplete reading" });
  assert.throws(() => run(t, readCommand(false), { uname: "echo Plan9", hc: hc(answer()) }), (e) => e.status === 1 && !e.stdout && !e.stderr);
  for (const text of ["", "secret", "Linux 5 4\n--\n--\nok\n--\n5\nclock 1 0\n", "Darwin 5 4\n--\n--\nok\n--\n5\n", "Darwin 5 4\n--\n--\n--\n5\n1 0 5 0.0 00:01 a"]) {
    assert.throws(() => parseReading(text), { message: "incomplete reading" });
  }
});

test("the machine's own Herdr session is asked for by name", unix, (t) => {
  const text = run(t, readCommand(false, "my work"), { hc: `[ "$2" = --session ] && [ "$3" = "my work" ] && echo '${answer()}'` });
  assert.ok(text.includes("\n--\n--\nok\n--\n"));
});

test("Linux: names with spaces and brackets, files instead of titles, and the start", unix, (t) => {
  const dir = fakeProc(t, [
    { pid: 1, parent: 0, name: "systemd", pages: 256 },
    { pid: 10, parent: 1, name: "npm run SECRET", exe: "/opt/node dir/node", start: 5000, pages: 262144 },
    { pid: 11, parent: 10, name: "a) S 9 (b c", exe: "/home/user-1/.local/share/claude/versions/2.1.0" },
    { pid: 12, parent: 10, name: "x) R 1 (y", start: 9000 },
    { pid: 13, parent: 10, name: "two\nlines", exe: "/opt/tool (deleted)" },
    { pid: 14, parent: 10, name: "title SECRET" },
  ]);
  const text = run(t, readCommand(false), { ...LINUX, hc: hc(answer({ ...LIVE, address: "t1", pid: 10 })) }, dir);
  assert.ok(!text.includes("SECRET") && !text.includes("/opt"));
  const r = parseReading(text);
  assert.deepEqual([r.memory, r.cores], [16 * GB, 4]);
  assert.deepEqual(r.processes.map((p) => [p.pid, p.parent, p.name]), [[1, 0, "systemd"], [10, 1, "node"], [11, 10, "claude"], [12, 10, "x)"], [13, 10, "tool"], [14, 10, "title"]]);
  assert.equal(r.processes[1].memory, GB);
  assert.equal(r.processes[3].started - r.processes[1].started, 40000);
  assert.ok(Number.isNaN(r.processes[1].cpu), "one moment says nothing about the use now");
});

test("Linux: two samples at once, for the first reading", unix, (t) => {
  const dir = fakeProc(t, [{ pid: 10, parent: 1, name: "node", ticks: 500, start: 10 }]);
  // The second's pause, in which the process uses half a second.
  const sleep = `echo "101.00 9" > ${dir}/proc/uptime; sed 's/ 500 / 550 /' ${dir}/proc/10/stat > ${dir}/new; cat ${dir}/new > ${dir}/proc/10/stat`;
  const r = parseReading(run(t, readCommand(true), { ...LINUX, sleep, hc: hc(answer()) }, dir));
  assert.equal(r.processes[0].cpu, 50);
});

test("Linux: the CPU use between two readings, also of a process ID used again", () => {
  const at = (uptime, ...rows) => `Linux 1000 4\n--\n--\nok\n--\n500\nclock ${uptime} 100\n${rows.join("\n")}`;
  const first = parseReading(at(100, "10 1 5 1000 50 a", "11 1 5 9000 60 b", "12 1 5 300 70 c"));
  const cpu = (text, previous) => parseReading(text, previous).processes.map((p) => p.cpu);
  // 11 is another process now, 13 is new, 14 was there but not in the sample.
  const next = at(110, "10 1 5 1500 50 a", "11 1 5 100 10500 x", "12 1 5 300 70 c", "13 1 5 200 10200 d", "14 1 5 7000 20 e");
  assert.deepEqual(cpu(next, first.sample), [50, 10, 0, 20, 0]);
  assert.ok(cpu(at(5, "10 1 5 1 50 a"), first.sample).every(Number.isNaN), "started again since");
  assert.ok(cpu(next, null).every(Number.isNaN));
});

test("Linux: the variable of the user's own processes, and nothing else", unix, (t) => {
  const dir = fakeProc(t, [
    [20, "A=SECRET\0HC_TERMINAL_ID=t1d8\0B=1\0"], [21, "HC_TERMINAL_ID=t5\0N=x\nHC_TERMINAL_ID=t6\0"], [22, "HC_TERMINAL_ID=t5\0HC_TERMINAL_ID=t6\0"],
    [23, "NOT_HC_TERMINAL_ID=t6\0HC_TERMINAL_ID_OLD=t6\0"], [24, "HC_TERMINAL_ID=SECRET\0"], [25, "A=\x0120\0"], [26, "HC_TERMINAL_ID=t7"], [27, null],
  ].map(([pid, environ]) => ({ pid, parent: 1, name: "a", environ })));
  const text = run(t, lookUp([20, 21, 22, 23, 24, 25, 26, 27, 99]), LINUX, dir);
  assert.equal(text, "20 t1d8\n21 t5\n26 t7\n");
  assert.equal(parseOrigins(text).size, 3);
});

test("names keep their spaces and lose their path", () => {
  assert.equal(programName("/Applications/My App.app/Contents/MacOS/My App (Renderer)"), "My App (Renderer)");
  assert.equal(programName("-zsh"), "zsh");
  assert.equal(programName("claude/versions/2.1.0"), "claude");
  assert.deepEqual(["/opt/node/bin/claude.exe", ".exe"].map(programName), ["claude", ".exe"]);
  assert.deepEqual(parseMac(["12 1 2048 1,5 01:30 llama server", "broken"], 100000),
    [{ pid: 12, parent: 1, memory: 2048 * 1024, cpu: 1.5, started: 10000, name: "llama server" }]);
  assert.deepEqual(["00:05", "02:00:01", "1-00:00:00"].map(ageMs), [5000, 7201000, 86400000]);
  assert.ok(Number.isNaN(ageMs("-")));
});
