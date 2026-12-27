// Pure logic of the tree: which agents sit under which space, in what order,
// what a closed space says, and which spaces are open.
// No herdr or gpui imports, so `node --test` can run it.

export const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };

// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is
// the news. A kept one (with a pane) is in agents() and keeps its own status.
export function kidStatus(kid, listed) {
  if (listed.has(kid.address)) return listed.get(kid.address);
  return kid.status === "error" ? "blocked" : kid.status === "done" ? "idle" : kid.status;
}

// What a helper adds to its parent's or space's state: its done is not news.
const kidNews = (kid, listed) => {
  const s = kidStatus(kid, listed);
  return s === "done" ? "idle" : s;
};

// agents() and terminals() as the tree shows them.
// `since(a)`: when the agent last changed (ms), 0 when unknown.
export function buildModel(agents, terminals, since = (a) => a.since ?? 0) {
  const listed = new Map(agents.map((a) => [a.address, a.status]));
  const home = new Map(agents.map((a) => [a.address, a.space]));
  const kids = new Map();
  for (const k of terminals) {
    if (!k.parent || k.state !== "live") continue;
    if (!kids.has(k.parent)) kids.set(k.parent, []);
    kids.get(k.parent).push(k);
  }
  // Live sub-agents of `address`, depth first, each with the tree lines before it.
  // One with a pane in another space than the tree's belongs there, with its own helpers.
  const walk = (address, space, lead, path) => {
    const mine = (kids.get(address) ?? []).filter((k) => !path.includes(k.address) && (home.get(k.address) ?? space) === space);
    return mine.flatMap((k, i) => {
      const last = i === mine.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...walk(k.address, space, [...lead, last ? "" : "│"], [...path, k.address]),
      ];
    });
  };
  const subs = new Map(agents.map((a) => [a.address, walk(a.address, a.space, [], [a.address])]));
  // A kept sub-agent in its parent's space shows in the parent's tree, with a row of its own only when pinned.
  const nested = new Set([...subs.values()].flat().map((s) => s.t.address));
  const rank = new Map(agents.map((a) => [a.address, Math.max(
    RANK.idle, RANK[a.status] ?? 0,
    ...subs.get(a.address).map((s) => RANK[kidNews(s.t, listed)] ?? 0),
  )]));
  const bySpace = new Map();
  for (const a of agents) {
    if (nested.has(a.address) && !a.pinned) continue;
    if (!bySpace.has(a.space)) bySpace.set(a.space, []);
    bySpace.get(a.space).push(a);
  }
  // Pinned, then needs you, done, working, idle, then newest first.
  for (const list of bySpace.values()) list.sort((x, y) =>
    Number(Boolean(y.pinned)) - Number(Boolean(x.pinned))
    || rank.get(y.address) - rank.get(x.address)
    || since(y) - since(x)
    || (y.seq ?? 0) - (x.seq ?? 0));
  return { listed, subs, bySpace };
}

export const agentsOf = (model, space) => model.bySpace.get(space) ?? [];

// What happens inside these spaces, each terminal counted once.
export const summarize = (model, spaceIds) => tally(model, spaceIds.flatMap((id) => agentsOf(model, id)));

// The same for these agents and their helpers.
function tally(model, roots) {
  const status = new Map(roots.map((a) => [a.address, a.status]));
  for (const a of roots) for (const { t: k } of model.subs.get(a.address)) {
    if (!status.has(k.address)) status.set(k.address, kidNews(k, model.listed));
  }
  const count = { blocked: 0, done: 0, working: 0 };
  for (const s of status.values()) if (Object.hasOwn(count, s)) count[s]++;
  return { ...count, top: count.blocked ? "blocked" : count.done ? "done" : count.working ? "working" : null };
}

// The order while sorting is on: what needs the user, then what works or is done
// but not looked at yet, then the quiet ones. The groups follow the marks the rows
// show. Done shares a group with working, so finishing by itself moves nothing out
// of it. Looking at a finished one makes it idle, and it drops.
const tier = ({ top }) => (top === "blocked" ? 2 : top ? 1 : 0);

// Inside a group the latest to start working or to need the user goes first. Only
// that is stamped and stored, finishing leaves the stamp alone. An agent's helpers
// count as the agent. `saved`: the stored text; `save(text)` stores it.
const KEEP_ORDER = 500; // closed or disconnected ones remembered, latest first

export class ActiveOrder {
  constructor(saved, save) {
    this.save = save;
    this.agents = new Map(); // address -> { s: "blocked" | "working" | null, at }
    this.spaces = new Map(); // id -> at
    this.fresh = true; // nothing stored: busy ones go first, then the latest to change
    try {
      const { agents, spaces } = JSON.parse(saved);
      this.agents = new Map(agents);
      this.spaces = new Map(spaces);
      this.fresh = false;
    } catch {}
    this.last = Math.max(0, ...this.spaces.values());
  }

  update(model, now, since = (a) => a.since ?? 0) {
    const at = Math.max(now, this.last + 1); // later than every earlier move, whatever the clock does
    let changed = false;
    for (const [space, list] of model.bySpace) for (const a of list) {
      const all = [a.status, ...model.subs.get(a.address).map((k) => kidStatus(k.t, model.listed))];
      const s = all.includes("blocked") ? "blocked" : all.includes("working") ? "working" : null;
      const old = this.agents.get(a.address);
      if (old && old.s === s) continue;
      const moved = s ? at : this.fresh ? since(a) : old?.at ?? 0;
      this.agents.set(a.address, { s, at: moved });
      if (this.fresh || s) this.spaces.set(space, Math.max(moved, this.spaces.get(space) ?? 0));
      this.last = Math.max(this.last, moved);
      changed = true;
    }
    if (!changed) return;
    this.fresh = false;
    const latest = (map, of) => new Map([...map].sort((x, y) => of(y[1]) - of(x[1])).slice(0, KEEP_ORDER));
    if (this.agents.size > KEEP_ORDER * 2) this.agents = latest(this.agents, (v) => v.at);
    if (this.spaces.size > KEEP_ORDER * 2) this.spaces = latest(this.spaces, (v) => v);
    this.save(JSON.stringify({ agents: [...this.agents], spaces: [...this.spaces] }));
  }

  // The agents inside each space: pinned, then by group, then the latest to start.
  sortAgents(model) {
    const at = (a) => this.agents.get(a.address)?.at ?? 0;
    for (const list of model.bySpace.values()) {
      const group = new Map(list.map((a) => [a, tier(tally(model, [a]))]));
      list.sort((x, y) =>
        Number(Boolean(y.pinned)) - Number(Boolean(x.pinned))
        || group.get(y) - group.get(x)
        || at(y) - at(x)
        || (x.address < y.address ? -1 : 1));
    }
  }

  // The spaces, inside each machine: by group, then the latest to start. Equals
  // keep their own order. A repo moves together with its worktrees, in the group of
  // its most urgent row.
  sortSpaces(rows, model) {
    const blocks = [];
    for (const r of rows) {
      if (r.tree && blocks.length) blocks.at(-1).push(r);
      else blocks.push([r]);
    }
    const machineOf = (b) => b[0].w.machine ?? null;
    const at = new Map(blocks.map((b) => [b, Math.max(...b.map((r) => this.spaces.get(r.w.id) ?? 0))]));
    const group = new Map(blocks.map((b) => [b, tier(summarize(model, b.map((r) => r.w.id)))]));
    return [...new Set(blocks.map(machineOf))].flatMap((m) =>
      blocks.filter((b) => machineOf(b) === m).sort((x, y) => group.get(y) - group.get(x) || at.get(y) - at.get(x)).flat());
  }
}

export function summaryText({ blocked, done, working }) {
  return [
    blocked && (blocked === 1 ? "1 needs you" : `${blocked} need you`),
    done && `${done} done`,
    working && `${working} working`,
  ].filter(Boolean).join(", ");
}

// A mark's tooltip: what, and how many in all when it's more than the mark says.
export function totalText(summary) {
  const all = summary.blocked + summary.done + summary.working;
  return all > 1 ? `${all} agents: ${summaryText(summary)}` : summaryText(summary);
}

// A machine's cell on the rail: folded, its spaces' cells are gone, so it says
// their most urgent state itself. `base`: its own tooltip.
export function machineCell(base, folded, summary) {
  if (!folded || !summary.top) return { top: null, tooltip: base };
  return { top: summary.top, tooltip: `${base} · ${totalText(summary)}` };
}

// A new space waits a moment for its git, so a worktree appears under its repo.
// One with an agent that needs the person doesn't wait.
const WAIT = 1500;
export const mayShow = (model, id, gitKnown, waited) =>
  gitKnown || waited > WAIT || summarize(model, [id]).blocked > 0;

// About how wide marks() draws a summary: pill, dot, spinner, counts, gaps.
export function marksWidth({ blocked, done, working }) {
  const count = (n) => (n > 1 ? 3 + 7 * String(n).length : 0);
  const parts = [blocked && 18 + count(blocked), done && 7 + count(done), working && 12 + count(working)].filter(Boolean);
  return parts.reduce((sum, w) => sum + w, 0) + 7 * Math.max(0, parts.length - 1);
}

// What fits after a row's avatar in `room` px, beside a readable name. The
// Finder button goes first, then the git tail, then the number of sessions
// (`agents`), then the marks become one.
const NAME = 40, GAP = 8, FINDER = 22, TAIL = 24;
export function fit(room, summary, agents = 0) {
  const marks = summary?.top ? marksWidth(summary) + GAP : 0;
  const free = room - NAME - marks;
  const wide = agents > 0 ? GAP + 7 * String(agents).length : 0;
  const spare = free - wide;
  return { count: agents > 0 && spare >= 0, finder: spare >= FINDER + 2 * GAP, tail: spare >= TAIL + GAP, combined: free < 0 };
}

// Every agent with a pane in the order the list has them, closed spaces included.
export function agentOrder(model, spaceIds) {
  const out = new Set();
  for (const id of spaceIds) for (const a of agentsOf(model, id)) {
    out.add(a.address);
    for (const { t: k } of model.subs.get(a.address)) if (model.listed.has(k.address)) out.add(k.address);
  }
  return [...out];
}

// Which spaces are open. `saved`: the stored JSON or null; `save(text)` stores it.
// Without a saved choice the first active space opens; after that only clicks count.
const KEEP = 500; // a machine that is away hides its spaces, so ids aren't dropped by absence
export class FoldState {
  constructor(saved, save) {
    this.save = save;
    this.open = null;
    try {
      const ids = JSON.parse(saved ?? "null");
      if (Array.isArray(ids)) this.open = new Set(ids);
    } catch {}
  }

  store() {
    this.save(JSON.stringify([...this.open].slice(-KEEP)));
  }

  start(activeId) {
    if (this.open || !activeId) return;
    this.open = new Set([activeId]);
    this.store();
  }

  isOpen(id) {
    return this.open?.has(id) ?? false;
  }

  toggle(id) {
    this.open ??= new Set();
    if (!this.open.delete(id)) this.open.add(id);
    this.store();
  }

  openAll(ids) {
    this.open = new Set([...(this.open ?? []), ...ids]);
    this.store();
  }

  closeAll() {
    this.open = new Set();
    this.store();
  }
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, and at an emoji, except for known status marks.
export const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

// Each tab's terminal that names it: first agent, else first focused, else first.
export function leadPanes(panes) {
  const leads = new Map();
  for (const p of panes) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function tabTitle(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

// An agent row's name: its tab's name or its own title. The space's name and an
// automatic tab number say nothing under the space, so the program's name stands in.
export function agentName(a, tab, lead, sharesTab) {
  const name = tab
    ? tabTitle(sharesTab ? { ...tab, named: false } : tab, sharesTab ? a : lead)
    : clean(a.title);
  const empty = !name || /^\d+$/.test(name) || name === a.space_name;
  return empty ? a.program?.name || name || a.address : name;
}

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Spaces in order, each worktree space moved under its main checkout's.
// `list`: [{ w, i, g }], g: its git info or null.
export function nestWorktrees(list) {
  const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
  const nested = (r) => r.g?.linked && mains.has(r.g.repo);
  const out = [];
  const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
  for (const r of list) {
    if (nested(r)) continue;
    out.push({ ...r, tree: false });
    if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
    placed.add(r.g.repo);
    for (const k of list) if (nested(k) && k.g.repo === r.g.repo) out.push({ ...k, tree: true });
  }
  return out;
}
