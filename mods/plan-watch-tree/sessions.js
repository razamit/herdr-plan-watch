// Which agent sessions are open on a computer, and what they are called.
// The same file is in plan-watch-tree and plan-watch-usage, so the sidebar and
// the panel always agree; a test compares the two copies. The naming is from
// Herdr's agents mod (0.1.20, Apache-2.0).
// No herdr or gpui imports, so `node --test` can run it.

const REPORTED = new Set(["blocked", "done", "working", "idle", "error"]);

// The machine a terminal runs on, from its address ("server/t3"): null for this computer.
export const machineOf = (address) => (address.includes("/") ? address.slice(0, address.indexOf("/")) : null);

// Open sessions on one machine (null: this computer): live terminals that run an
// agent, with a pane or without one (a helper in the background). Plain shells
// don't count. `agents`, `terminals`: herdr's own lists. In the order the spaces have them.
export function openSessions(agents, terminals, machine = null) {
  const live = new Map(terminals.filter((k) => k.state === "live" && machineOf(k.address) === machine).map((k) => [k.address, k]));
  const out = new Map();
  for (const a of agents) {
    if (live.has(a.address)) out.set(a.address, { address: a.address, status: a.status, program: a.program, agent: a, terminal: live.get(a.address) });
  }
  for (const k of live.values()) {
    if (out.has(k.address) || !(k.program?.agent || (!k.program?.shell && REPORTED.has(k.status)))) continue;
    out.set(k.address, { address: k.address, status: k.status, program: k.program, agent: null, terminal: k });
  }
  return [...out.values()];
}

export const workingCount = (open) => open.filter((s) => s.status === "working").length;
export const openText = (open) => `${open} open`;
export const workingText = (working) => (working > 0 ? `${working} working` : "");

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

// The names of open sessions as the sidebar's rows have them: address -> name.
// `terminals`: all of them, as a helper's parent can be a plain shell.
export function sessionNames(open, spaces, panes, terminals = open.map((s) => s.terminal)) {
  const tabs = new Map(spaces.flatMap((s) => s.tabs ?? []).map((tab) => [tab.id, tab]));
  const leads = leadPanes(panes);
  const byAddress = new Map(open.map((s) => [s.address, s]));
  const parents = new Map(terminals.filter((k) => k.state === "live").map((k) => [k.address, k.parent]));
  // A helper sits under the nearest agent above it that has a pane, when both are in
  // the same space, so it takes no share of the tab.
  const nested = ({ agent, terminal }) => {
    if (agent.pinned) return false;
    const seen = new Set([terminal.address]);
    let at = terminal.parent;
    while (at && !seen.has(at) && parents.has(at) && !byAddress.get(at)?.agent) {
      seen.add(at);
      at = parents.get(at);
    }
    return !seen.has(at) && byAddress.get(at)?.agent?.space === agent.space;
  };
  const perTab = new Map();
  for (const s of open) if (s.agent && !nested(s)) perTab.set(s.agent.tab, (perTab.get(s.agent.tab) ?? 0) + 1);
  return new Map(open.map((s) => {
    const { agent: a, terminal: k } = s;
    if (a && !nested(s)) return [s.address, agentName(a, tabs.get(a.tab), leads.get(a.tab), perTab.get(a.tab) > 1)];
    return [s.address, k.name || k.template || k.program?.name || k.address];
  }));
}
