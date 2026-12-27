// Pure logic of the parts of Usage that open and close: which are closed, and what
// their single row says. No herdr or gpui imports, so `node --test` can run it
// (fold.test.js). titles.js draws the rows.
import { percentWord, compactPlaceholder, groupName } from "./model.js";
import { memoryText } from "./load.js";
import { openText } from "./sessions.js";

const STORED = "closed";
export const MEMORY = "memory";
export const providerKey = (group) => `provider:${group.family}`;
export const apiKey = (api) => `api:${api.backendId ?? api.label ?? api.family}`;

// The keys of the closed parts, so everything is open at first.
export class Folds {
  constructor(storage) {
    this.storage = storage;
    this.closed = new Set();
    try {
      const saved = JSON.parse(storage.getItem(STORED) ?? "[]");
      if (Array.isArray(saved)) this.closed = new Set(saved.filter((key) => typeof key === "string"));
    } catch { /* all open */ }
  }

  open(key) { return !this.closed.has(key); }

  toggle(key, cx) {
    if (!this.closed.delete(key)) this.closed.add(key);
    this.storage.setItem(STORED, JSON.stringify([...this.closed]));
    cx.notify();
  }
}

// What is left of a window in percent, whichever of the two the panel shows.
export function remaining(w, word) {
  if (Number.isFinite(w.remainingPercent)) return w.remainingPercent;
  if (Number.isFinite(w.usedPercentage)) return 100 - w.usedPercentage;
  if (!Number.isFinite(w.displayPercent)) return Infinity;
  return word === "used" ? 100 - w.displayPercent : w.displayPercent;
}

// The account with the least left in any window. Equals: the first.
export function closestAccount(members, word) {
  let closest = null, least = Infinity;
  for (const p of members) {
    if (!p.windows?.length) continue;
    const left = Math.min(...p.windows.map((w) => remaining(w, word)));
    if (!closest || left < least) { closest = p; least = left; }
  }
  return closest;
}

// Widths in px, about right for the app's fonts: the name gives way for what is missing.
const textWidth = (text, size) => String(text).length * size * 0.51;
const monoWidth = (text, size) => String(text).length * size * 0.6;
const GAP = 8, ARROW = 11;
const inner = (width) => width - 30 - ARROW - GAP; // the panel's borders and paddings, then the arrow

// A closed provider's row. `warn`: an account runs out before its reset, or needs a login
// that the figures of another would hide. `count`: "2 accounts", when it fits. `bars`: whether there is
// room for them. `wrap`: too many windows for one line also without bars.
export function closedProvider(g, report, width) {
  const word = percentWord(report);
  const name = groupName(g) ?? "";
  const shown = closestAccount(g.members, word);
  const windows = shown?.windows ?? [];
  const warn = g.members.some((p) => p.windows?.some((w) => w.runOut?.text) || (windows.length > 0 && p.status === "needs-login"));
  const needy = g.members.find((p) => p.status === "needs-login") ?? g.members[0] ?? {};
  const placeholder = windows.length ? "" : compactPlaceholder(needy) || "needs login";
  const count = g.members.length > 1 ? `${g.members.length} accounts` : "";
  const room = inner(width) - 16 - GAP - 1 - textWidth(name, 13) - (warn ? 12 + GAP : 0);
  const figures = (bars) => windows.reduce((sum, w) => sum + GAP + monoWidth(w.tag ?? "", 11.5) + 4
    + (bars ? 18 + 4 + 34 : textWidth(`${w.displayPercent}%`, 12)), placeholder ? GAP + textWidth(placeholder, 11.5) : 0);
  return {
    name, windows, warn, placeholder, stale: shown?.status === "stale",
    count: figures(true) + 6 + textWidth(count, 11) <= room ? count : "",
    bars: figures(true) <= room,
    wrap: windows.length > 0 && figures(false) > room,
  };
}

const NAMED = 40; // the least room worth starting a machine's name in

// The closed row of the memory and CPU block. `machines`: each with its `state`
// (machineState). Either `each` (one or two machines that fit) or `total` of all.
// `off`: "1 off". `missing`: machines the total is without, and why. `heavy`: the machine
// to name, of those with a heavy session the one that uses the most.
export function closedMachines(machines, width) {
  const room = inner(width) - 97 - GAP; // 97: "Memory and CPU"
  const heavy = (m) => m.load.rows.some((s) => s.heavy);
  const each = machines.map((m) => ({
    machine: m, heavy: heavy(m),
    open: m.state === "away" ? "" : openText(m.open.length),
    said: { away: "Not connected", failed: "Could not read" }[m.state] ?? "",
    memory: { ready: memoryText(m.load.memory), loading: "…" }[m.state] ?? "",
  }));
  const cell = (c) => 13 + [[c.open, 11], [c.said, 11], [c.memory, 12]].reduce((sum, [text, size]) => sum + (text ? 4 + textWidth(text, size) : 0), 0);
  if (machines.length < 3 && each.reduce((sum, c) => sum + cell(c), (each.length - 1) * GAP) <= room) return { each };

  const of = (state) => machines.filter((m) => m.state === state);
  const ready = of("ready"), failed = of("failed").length, loading = of("loading").length, away = of("away").length;
  const memory = ready.length ? memoryText(ready.reduce((sum, m) => sum + m.load.memory, 0)) : loading && !failed ? "…" : "";
  const missing = failed ? `${failed + loading} not read` : loading && ready.length ? `${loading} loading` : "";
  const open = openText(machines.reduce((sum, m) => sum + m.open.length, 0));
  const top = ready.filter(heavy).sort((a, b) => b.load.memory - a.load.memory)[0] ?? null;
  // In a narrow panel the machine's name goes first, then "1 off", then the open count.
  let left = room - textWidth(memory, 12) - (missing ? textWidth(missing, 11) + GAP : 0);
  const takes = (text, size, gap) => {
    const needs = textWidth(text, size) + gap;
    if (!text || needs > left) return "";
    left -= needs;
    return text;
  };
  const shownOpen = takes(open, 11, 4);
  const off = takes(away && shownOpen ? `${away} off` : "", 11, 10);
  const nameWidth = Math.floor(left - 11 - 4 - GAP);
  return { total: { open: shownOpen, off, missing, memory, heavy: Boolean(top), named: top && nameWidth >= NAMED ? top : null, nameWidth } };
}
