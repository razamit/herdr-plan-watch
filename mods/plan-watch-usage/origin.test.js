import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { measure, unplaced } from "./load.js";
import { lookUp, parseOrigins } from "./origin.js";

const GB = 1024 ** 3;
const T0 = 1_000_000_000;
const proc = (pid, parent, gb = 1, name = "node", started = T0 + 60000) => ({ pid, parent, memory: gb * GB, cpu: 0, name, started });
// launchd > core 5 > the first processes of t1, t2 and the plain shell t3.
const base = [proc(1, 0, 1, "launchd", 0), proc(5, 1, 1, "herdr-core"), proc(10, 5, 1, "claude"), proc(20, 5, 1, "codex"), proc(30, 5, 1, "zsh")];
const reading = (...more) => ({
  pids: new Map([["t1", 10], ["t2", 20], ["t3", 30]]), created: new Map([["t1", T0], ["t2", T0], ["t3", T0]]), cores: 10, processes: [...base, ...more],
});
const gb = (r, origins) => {
  const usage = measure(r, ["t1", "t2"], new Map(origins));
  return ["t1", "t2"].map((address) => usage.get(address).memory / GB);
};

test("a detached server and its children count for the session it was started in", () => {
  const r = reading(proc(100, 1, 2), proc(101, 100, 20, "server"), proc(102, 101, 4), proc(200, 1, 8));
  assert.deepEqual(gb(r, [[100, "t1"], [101, "t1"]]), [27, 1], "102 shows no variable, its parent does");
  assert.equal(measure(r, ["t1"], new Map([[100, "t1"]])).get("t1").holder, "server");
  assert.deepEqual(gb(r, []), [1, 1], "without a second look, only the parents");
});

test("the parents win over the variable", () => {
  assert.deepEqual(gb(reading(proc(11, 10, 2)), [[11, "t2"], [10, "t2"]]), [3, 1]);
  assert.deepEqual(unplaced(reading(proc(11, 10, 2), proc(100, 1)), ["t1", "t2"]), [100]);
});

test("Herdr and all above a terminal never count, whatever their variable says", () => {
  // 4 is above the core under another name, 6 is the app, 7 another core with a session of its own.
  const r = reading(proc(4, 1, 9, "wrapper"), proc(6, 1, 9, "Herdr"), proc(7, 6, 9, "hc"), proc(8, 7, 9, "claude"), proc(31, 30, 9), proc(9, 5, 9));
  r.processes[1] = proc(5, 4, 9, "renamed-core");
  const origins = r.processes.slice(1).map((p) => [p.pid, "t1"]);
  assert.deepEqual(gb(r, origins), [1, 1]);
  assert.deepEqual(unplaced(r, ["t1", "t2"]), []);
  // Started from a session, and still under it.
  assert.deepEqual(gb(reading(proc(40, 10, 9, "Herdr"), proc(41, 40, 9)), [[41, "t1"]]), [1, 1]);
});

test("the address of a closed session or a plain shell counts for none, nor for the parent's", () => {
  const r = reading(proc(100, 1, 9), proc(101, 1, 9), proc(110, 1, 2), proc(111, 110, 9));
  assert.deepEqual(gb(r, [[100, "t77"], [101, "t3"], [110, "t1"], [111, "t77"]]), [3, 1]);
});

test("a process older than the terminal had its address before", () => {
  const old = proc(100, 1, 9, "server", T0 - 5000);
  assert.deepEqual(gb(reading(old, proc(101, 100, 9)), [[100, "t1"]]), [1, 1]);
  assert.deepEqual(unplaced(reading(old), ["t1", "t2"]), [], "not even asked for");
  assert.deepEqual(gb(reading(proc(100, 1, 9, "server", T0 - 500)), [[100, "t1"]]), [10, 1], "ps gives whole seconds");
  assert.deepEqual(gb(reading(proc(100, 1, 9, "server", NaN)), [[100, "t1"]]), [1, 1]);
});

test("a parent loop ends", () => {
  assert.deepEqual(gb(reading(proc(100, 101), proc(101, 100), proc(102, 101)), [[101, "t1"]]), [4, 1]);
});

test("only a process ID and an address are taken from the output", () => {
  assert.deepEqual([...parseOrigins("7 t1d8\n8 t1 x\n9 secret\nHC_TERMINAL_ID=t1\n10 T1\n11 t1/2\n 12 t1\n13 t123456789012\n")], [[7, "t1d8"]]);
});

// The script itself, on processes of this test. node, since macOS hides the
// environment of its own programs.
test("the script reads the real variable and prints nothing else", { skip: process.platform !== "darwin" }, async (t) => {
  const start = async (env, ...args) => {
    const child = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)", ...args], { env, stdio: ["ignore", "pipe", "ignore"] });
    t.after(() => child.kill());
    await new Promise((resolve) => child.stdout.once("data", resolve));
    return child.pid;
  };
  const look = (pids) => {
    const { command, args } = lookUp(pids);
    return execFileSync(command, args, { encoding: "utf8" });
  };
  const real = await start({ A_KEY: "secret one", HC_TERMINAL_ID: "t1d8", Z: "secret" });
  const both = await start({ HC_TERMINAL_ID: "t5" }, "HC_TERMINAL_ID=t6", "", "é\n99999 x HC_TERMINAL_ID=t7", "");
  const none = await Promise.all([
    start({ A: "1" }, "HC_TERMINAL_ID=t6"),
    start({ NOT_HC_TERMINAL_ID: "t6", HC_TERMINAL_ID_OLD: "t6" }),
    start({ HC_TERMINAL_ID: "secret" }),
    start({ HC_TERMINAL_ID: "t1;secret" }),
    start({ HC_TERMINAL_ID: "" }),
    start({ HC_TERMINAL_ID: "t5", NOTE: "was HC_TERMINAL_ID=t6 before" }),
  ]);
  assert.deepEqual(look([real, both, ...none]).trim().split("\n").sort(), [`${real} t1d8`, `${both} t5`].sort());
  assert.equal(look([999999]), "");
});
