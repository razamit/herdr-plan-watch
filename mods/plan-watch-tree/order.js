// The spaces as listed: worktrees under their checkout, and that order written
// back to the app so keys and drops agree with it. From Herdr's
// spaces mod (0.1.21, Apache-2.0).

import { spaces, machines, run } from "herdr";
import { mayShow, nestWorktrees } from "./model.js";

export default class SpaceOrder {
  constructor(git) {
    this.git = git;
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.ordering = null;
  }

  // Whether the list should be drawn again: a new space, or a move to retry.
  poll(now) {
    const waiting = spaces().filter((s) => !this.shown.has(s.id));
    for (const s of waiting) this.born[s.id] ??= now;
    return waiting.length > 0 || this.due(now);
  }

  due(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every((name) => machines().some((m) => m.name === name && m.layout === "ready"));
  }

  // Every space, [{ w, i, g, tree }]: the space, its place in spaces(), its git, a
  // worktree under its repo. The list draws those in `shown`.
  rows(sp, ps, model) {
    const now = Date.now();
    const ready = (w) => mayShow(model, w.id, this.git.known(w, ps), now - (this.born[w.id] ??= now));
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const out = nestWorktrees(sp.map((w, i) => ({ w, i, g: this.git.info(w, ps) })));
    this.settle(sp, out, now);
    return out;
  }

  // Simulate the batch so later indexes include earlier moves. An attempted
  // write can lose a sync conflict: allow the echo to settle before retrying.
  settle(sp, out, now) {
    const order = sp.map((w) => w.id);
    const target = out.map((r) => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.due(now)) {
      const moved = new Set();
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering = { key, at: now, machines: [...moved] };
    }
  }
}
