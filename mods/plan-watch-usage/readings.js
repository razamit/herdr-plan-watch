// Reads the memory and CPU of the agent sessions on every machine, each on its own:
// one that is slow, fails or goes away never holds up or changes another's figures.
// computer.js draws them.
import { exec, hc, machines, agents, terminals } from "herdr";
import { openSessions } from "./sessions.js";
import { readCommand, parseReading } from "./reading.js";
import { measure, unplaced, summarizeLoad } from "./load.js";
import { lookUp, parseOrigins } from "./origin.js";
import { keepModels, workingModels } from "./models.js";

const READ_TIMEOUT_MS = 10000, LOOK_TIMEOUT_MS = 5000;
// herdr ends a program that takes longer. One that still hasn't ended by then is given up.
const GIVE_UP_MS = READ_TIMEOUT_MS + LOOK_TIMEOUT_MS + 3000;
// An older CPU sample says nothing about now: two new ones are taken.
const SAMPLE_MS = 45000;

export default class Readings {
  // `shown()`: whether the panel can be seen. Nothing is read anywhere while it can't.
  // `everyMs`: how often the panel calls read().
  constructor(shown, everyMs) {
    this.shown = shown;
    this.everyMs = everyMs;
    this.known = new Map(); // connected machine (null: this computer) -> its last reading
    this.others = null; // the other machines, from hc: [{ name, connected, session }]
    this.listed = { run: null, at: -Infinity, seen: "" };
  }

  // This computer first, then the others by name. Until hc has told, herdr's own list.
  machines() {
    const others = this.others ?? machines().filter((m) => m.name).map((m) => ({ name: m.name, connected: m.layout !== "unavailable", session: null }));
    return [{ name: null, connected: true, session: null }, ...others].map((m) => {
      const open = m.connected ? openSessions(agents(), terminals(), m.name) : [];
      const own = this.known.get(m.name);
      const models = own?.failed ? null : workingModels(open, own?.models);
      return { ...m, open, models, failed: Boolean(own?.failed), total: own?.memory ?? 0, load: summarizeLoad(open, own?.usage ?? new Map(), own?.memory ?? 0) };
    });
  }

  // Every machine that has no reading running, and the list of machines.
  read(cx) {
    if (!this.shown()) return;
    this.list(cx);
    for (const m of this.current()) this.readOne(m, cx);
  }

  // The panel was just opened, a machine came back, or its first session was opened:
  // don't wait for the timer.
  catchUp(cx) {
    if (!this.shown()) return;
    const late = (at) => Date.now() - at > this.everyMs * 1.5;
    if (late(this.listed.at) || this.listed.seen !== seen()) this.list(cx);
    for (const m of this.current()) if (late(this.known.get(m.name)?.at ?? -Infinity)) this.readOne(m, cx);
  }

  // The connected machines. What was read from another is dropped, with the reading that
  // may still run there: it starts anew when it is back. The same when hc names another
  // Herdr session for it than the one that was read, as it can right after the start.
  current() {
    const connected = this.machines().filter((m) => m.connected);
    for (const [name, own] of [...this.known]) if (!connected.some((m) => m.name === name && m.session === own.session)) this.known.delete(name);
    return connected;
  }

  list(cx) {
    const { listed } = this;
    if (listed.run && Date.now() - listed.at < GIVE_UP_MS) return;
    const run = listed.run = {};
    listed.at = Date.now();
    listed.seen = seen();
    cx.spawn(async (cx) => {
      let others;
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          others = JSON.parse(r.stdout).machines.filter((m) => !m.temporary)
            .map((m) => ({ name: m.name, connected: m.state === "connected", session: m.session ?? null }))
            .sort((a, b) => (a.name < b.name ? -1 : 1));
        }
      } catch { /* the last list stays */ }
      if (listed.run !== run) return;
      listed.run = null;
      if (!others) return;
      this.others = others;
      this.catchUp(cx);
      cx.notify();
    });
  }

  readOne({ name, open, session }, cx) {
    if (!open.length) return;
    if (!this.known.has(name)) this.known.set(name, { session, usage: new Map(), models: null, memory: 0, failed: false, at: -Infinity, run: null, sample: null, sampledAt: -Infinity });
    const own = this.known.get(name);
    if (own.run) {
      if (Date.now() - own.at < GIVE_UP_MS) return;
      own.failed = true; // it never answered, and what it may still say is dropped
    }
    const run = own.run = {};
    const wanted = () => own.run === run && this.known.get(name) === own;
    own.at = Date.now();
    cx.spawn(async (cx) => {
      try {
        const recent = own.sample && Date.now() - own.sampledAt < SAMPLE_MS ? own.sample : null;
        const { command, args } = readCommand(!recent, session);
        const r = await exec(command, args, { on: name, timeout: READ_TIMEOUT_MS });
        if (!wanted()) return;
        if (!this.shown()) { own.at = -Infinity; return; } // read anew when it shows again
        if (r.code !== 0) throw new Error(`exited ${r.code}`);
        const reading = parseReading(r.stdout, recent);
        own.sample = reading.sample;
        own.sampledAt = Date.now();
        // A machine's own terminals have bare addresses there: "server/t4" here is "t4".
        const prefix = name === null ? "" : `${name}/`;
        const open = openSessions(agents(), terminals(), name);
        const addresses = open.map((s) => s.address.slice(prefix.length));
        const origins = await this.origins(name, unplaced(reading, addresses));
        if (!wanted()) return;
        own.usage = new Map([...measure(reading, addresses, origins)].map(([address, use]) => [prefix + address, use]));
        const models = reading.models && new Map([...reading.models].map(([address, m]) => [prefix + address, m]));
        own.models = models && keepModels(models, own.models, open);
        own.memory = reading.memory;
        own.failed = false;
      } catch {
        if (wanted()) own.failed = true;
      } finally {
        if (wanted()) {
          own.run = null;
          cx.notify();
        }
      }
    });
  }

  // When this fails, the figures are of what the parents place.
  async origins(name, pids) {
    if (!pids.length) return new Map();
    try {
      const { command, args } = lookUp(pids);
      const r = await exec(command, args, { on: name, timeout: LOOK_TIMEOUT_MS });
      return r.code === 0 ? parseOrigins(r.stdout) : new Map();
    } catch { return new Map(); }
  }
}

// Changes when a machine is added, goes away or comes back.
const seen = () => machines().map((m) => `${m.name} ${m.layout}`).join("\n");
