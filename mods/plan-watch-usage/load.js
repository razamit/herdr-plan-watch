// Pure logic of the memory and CPU block: what the open agent sessions of each
// machine use. No herdr or gpui imports, so `node --test` can run it (load.test.js).
// reading.js gets the processes, computer.js holds the view.

import { MODEL_ROW } from "./models.js";

const GB = 1024 ** 3;
export const HEAVY = 10 * GB;
const TOP = 3;

// Herdr's app, its terminal core and its command line tool.
const HERDR = new Set(["Herdr", "herdr-app", "herdr-core", "hc"]);
// The parent of all that lost its own: launchd or init, and on Linux also the user's own
// systemd, which Herdr's core can run under as well.
const adopts = (p) => p.pid === 1 || p.name === "systemd";
// ps gives whole seconds, and a terminal's first process starts within one of it.
const START_SLACK_MS = 2000;

// The nearest answer at or above each process: `own(process)` gives one, or
// undefined to go on to its parent. pid -> answer, undefined when there is none.
function inherit(processes, byPid, own) {
  const found = new Map();
  for (const p of processes) {
    const path = [];
    let at = p, answer;
    while (at && !found.has(at.pid)) {
      found.set(at.pid, undefined); // also ends a parent loop
      path.push(at.pid);
      answer = own(at);
      if (answer !== undefined) break;
      at = byPid.get(at.parent);
    }
    if (answer === undefined && at) answer = found.get(at.pid);
    for (const pid of path) found.set(pid, answer);
  }
  return found;
}

// Where the parents place each process: pid -> the nearest session's address, null
// under Herdr but in no session, undefined when they don't tell. Herdr's own
// processes and all above a terminal's first process never belong to a session,
// also when Herdr was started from one.
function placeByParents({ pids, processes }, addresses) {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const roots = new Map();
  for (const address of addresses) {
    const pid = pids.get(address);
    if (byPid.has(pid) && !roots.has(pid)) roots.set(pid, address);
  }
  const core = new Set();
  for (const pid of pids.values()) {
    let at = byPid.get(byPid.get(pid)?.parent);
    while (at && !adopts(at) && !core.has(at.pid)) {
      core.add(at.pid);
      at = byPid.get(at.parent);
    }
  }
  const placed = inherit(processes, byPid, (p) => roots.get(p.pid) ?? (core.has(p.pid) || HERDR.has(p.name) ? null : undefined));
  return { byPid, roots, placed };
}

// The processes to ask for their terminal (origin.js): those the parents don't
// place, without the ones older than every session.
export function unplaced(reading, addresses) {
  const { roots, placed } = placeByParents(reading, addresses);
  const first = Math.min(...[...roots.values()].map((address) => reading.created.get(address) ?? Infinity));
  return reading.processes.filter((p) => !adopts(p) && placed.get(p.pid) === undefined && p.started >= first - START_SLACK_MS).map((p) => p.pid);
}

// What each of these sessions uses: address -> { memory, cpu, holder, holderMemory },
// the holder being the program with most of the memory. A process belongs to the
// nearest session above it, so one session inside another isn't counted twice.
// Without one, `origins` (pid -> address) decides, its own or the nearest above it.
// An address that is not one of these sessions counts for none, and neither does a
// process older than its terminal: that one had the address before. A session with no
// process in the reading is left out. `cpu` is a share of the whole computer, 0 to 1.
export function measure(reading, addresses, origins = new Map()) {
  const { processes, cores, created } = reading;
  const { byPid, roots, placed } = placeByParents(reading, addresses);
  const usage = new Map([...roots.values()].map((address) => [address, { memory: 0, cpu: 0, names: new Map() }]));
  const started = inherit(processes, byPid, (p) => {
    if (adopts(p)) return null; // what it runs says for itself
    const address = origins.get(p.pid);
    if (address === undefined) return undefined;
    return usage.has(address) && p.started >= (created.get(address) ?? Infinity) - START_SLACK_MS ? address : null;
  });
  for (const p of processes) {
    const at = placed.get(p.pid);
    const own = usage.get(at === undefined ? started.get(p.pid) : at);
    if (!own) continue;
    own.memory += p.memory;
    own.cpu += p.cpu / 100 / cores;
    own.names.set(p.name, (own.names.get(p.name) ?? 0) + p.memory);
  }
  return new Map([...usage].map(([address, { memory, cpu, names }]) => {
    const [holder, holderMemory] = [...names].reduce((best, next) => (next[1] > best[1] ? next : best));
    return [address, { memory, cpu, holder, holderMemory }];
  }));
}

// The space to show after a row's name, when the name alone doesn't tell which session
// it is: it is only the program's name, or another row has the same. address -> space.
export function rowSpaces(rows, names) {
  const count = new Map();
  for (const s of rows) count.set(names.get(s.address), (count.get(names.get(s.address)) ?? 0) + 1);
  return new Map(rows.filter((s) => {
    const name = names.get(s.address);
    return s.agent?.space_name && s.agent.space_name !== name && (name === s.program?.name || count.get(name) > 1);
  }).map((s) => [s.address, s.agent.space_name]));
}

// Heavy is 10 GB, or a quarter of the machine's memory when that is less.
export const heavyLimit = (memory) => (memory > 0 ? Math.min(HEAVY, memory / 4) : HEAVY);

// One machine's figures for its sessions open now. `usage` may be a moment older:
// one that closed since is gone from the sums, one that opened since is not in yet.
export function summarizeLoad(open, usage, memory) {
  const limit = heavyLimit(memory);
  const rows = open.filter((s) => usage.has(s.address)).map((s) => {
    const own = usage.get(s.address);
    return { ...s, ...own, heavy: own.memory >= limit };
  });
  const total = (list, key) => list.reduce((sum, r) => sum + r[key], 0);
  const used = total(rows, "memory");
  return { rows, memory: used, cpu: Math.min(1, total(rows, "cpu")), bar: splitBar(total(rows.filter((r) => r.heavy), "memory"), used, memory) };
}

// The heaviest sessions of all machines. Equals keep the order they came in.
export const heaviest = (loads) => loads.flatMap((load) => load.rows).sort((a, b) => b.memory - a.memory).slice(0, TOP);

// The memory bar: the heavy sessions' share and the rest, both of the machine's
// memory. Memory that programs share is counted in each, so the sum may pass it.
export function splitBar(heavy, used, memory) {
  const all = Math.max(used, memory);
  return all > 0 ? { heavy: heavy / all, rest: (used - heavy) / all } : { heavy: 0, rest: 0 };
}

// "~27 GB", "~0.6 GB". Never rounded up to 10 GB from below it.
export function memoryText(bytes) {
  if (bytes >= HEAVY) return `~${Math.round(bytes / GB)} GB`;
  const tenths = Math.min(99, Math.round(bytes / GB * 10));
  return tenths < 1 ? "<0.1 GB" : `~${(tenths / 10).toFixed(1)} GB`;
}

// "~14" and " of 128 GB", which have their own colors.
export const memoryOfText = (used, memory) => [memoryText(used).replace(/ GB$/, ""), ` of ${Math.round(memory / GB)} GB`];
// CPU use is NaN until two moments can be compared.
export function cpuText(share) {
  if (Number.isNaN(share)) return "…";
  const percent = share * 100;
  return `${percent < 9.95 ? Number(percent.toFixed(1)) : Math.round(percent)}%`;
}
export function totalCpuText(share) {
  if (Number.isNaN(share)) return "…";
  return share > 0 && share < 0.005 ? "<1%" : `${Math.round(share * 100)}%`;
}

// What to draw for a machine: "away" (not connected), "none" (no sessions), "failed",
// "loading" or "ready".
export function machineState(connected, open, failed, load) {
  if (!connected) return "away";
  if (!open) return "none";
  if (failed) return "failed";
  return load.rows.length ? "ready" : "loading";
}

// What fits in a panel of this size, in px. The block sits under the limits and never
// scrolls, so in a low panel it gives way: first the list of sessions goes, when it would
// leave the limits less than 160, then what would leave them less than 110: two lines for
// a machine become one, and at last the whole block goes.
// `lines`: one line for each machine. `bars`: whether those lines have room for bars.
// `models`: whether the models at work have room under their machines. They go before the
// whole block does. `rows`: how many rows of them each machine has.
// `roomy`: whether two lines have room for all their words. `row`: whether the title row
// alone fits, which is all there is of the closed block.
const REST = 84; // the panel's header, footer and borders
const SESSIONS = 94; // their heading, three rows and padding, less the padding below without them
const MODELS_END = 2; // below them, where a machine has one line
export function blockFit(width, height, machines, rows = []) {
  const top = 33; // the block's border, title row and padding
  const left = (block) => height - REST - block;
  const all = rows.reduce((sum, count) => sum + count * MODEL_ROW, 0);
  const pick = (more, end) => {
    const two = top + machines * 42 + (machines - 1) * 4 + more, one = top + machines * 22 + more + end;
    const lines = machines > 2 || (machines > 1 && left(two) < 110);
    return { lines, usual: machines > 2 ? one : two, block: left(lines ? one : two) >= 110 };
  };
  const full = pick(all, rows.filter(Boolean).length * MODELS_END);
  const { lines, usual, block } = full.block ? full : pick(0, 0);
  return {
    roomy: width >= 320, bars: width >= 360, lines, block, models: full.block, sessions: left(usual + SESSIONS) >= 160,
    row: left(31) >= 110,
  };
}
