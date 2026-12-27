// Cmd-click on a file link: what is taken, what is passed on, and what each
// menu row runs. `open` is a stand-in that prints its arguments, so nothing
// opens for real.
// Run with: node --experimental-vm-modules --test 'mods/**/*.test.js'
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { exists, fileName, open, reveal, takes, unresolved } from "./model.js";

const dir = mkdtempSync(join(tmpdir(), "plan-watch-links-"));
const bin = join(dir, "bin");
const log = join(dir, "open.log");
const NAMES = ["plan.md", "two words.md", "it's \"new\" $HOME `x`;.md", "תוכנית.md", "-dash.md", "line\nbreak.md"];
let host, handleLink, Menu;

// Any call returns the element itself; children and handlers are kept.
function element() {
  const node = { kids: [], attrs: {} };
  const proxy = new Proxy(node, {
    get: (target, name) => name in target ? target[name] : (...args) => {
      if (name === "when") { if (args[0]) args[1](proxy); }
      else if (name === "child") node.kids.push(args[0]);
      else if (name === "children") node.kids.push(...args[0]);
      else node.attrs[name] = args[0];
      return proxy;
    },
  });
  return proxy;
}

function exec(program, args) {
  host.calls.push([program, args]);
  return new Promise((resolve, reject) => {
    execFile(program === "open" ? join(bin, "open") : program, args, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") reject(error);
      else resolve({ code: error?.code ?? 0, stdout, stderr });
    });
  });
}

const stubs = {
  "gpui-kit": { View: class {}, div: element, svg: element },
  "gpui-base": { v_flex: element, h_flex: element },
  herdr: {
    exec,
    home: () => dir,
    closeOverlay: (id) => host.closed.push(id),
    notify: (n) => host.toasts.push(n),
    openOverlay: (spec) => { host.overlays.push(spec); return "o1"; },
    props: () => host.props,
    theme: () => ({}),
  },
};

async function load(name) {
  const modules = new Map(Object.entries(stubs).map(([key, values]) => [key,
    new vm.SyntheticModule(Object.keys(values), function () {
      for (const [k, v] of Object.entries(values)) this.setExport(k, v);
    })]));
  const read = (file) => {
    if (!modules.has(file)) modules.set(file, new vm.SourceTextModule(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8")));
    return modules.get(file);
  };
  const module = read(name);
  await module.link(read);
  await module.evaluate();
  return module.namespace;
}

const cx = {
  focus_handle: () => ({ focus() {} }),
  notify() {},
  spawn(run) { host.pending.push(run(cx)); },
  write_to_clipboard: (text) => host.copied.push(text),
};
const settle = async () => { while (host.pending.length) await Promise.all(host.pending.splice(0)); };

before(async () => {
  mkdirSync(bin);
  writeFileSync(join(bin, "open"), `#!/bin/sh\nfor last; do :; done\n[ -e "$last" ] || { echo "no such file" >&2; exit 1; }\nprintf '%s\\0' "$@" > '${log}'\n`, { mode: 0o700 });
  for (const name of NAMES) writeFileSync(join(dir, name), "");
  mkdirSync(join(dir, "a folder"));
  ({ handleLink } = await load("./link.js"));
  ({ default: Menu } = await load("./main.js"));
});
beforeEach(() => {
  host = { calls: [], closed: [], toasts: [], overlays: [], copied: [], pending: [], props: null };
  rmSync(log, { force: true });
});
after(() => rmSync(dir, { recursive: true, force: true }));

const click = (link = {}, source = {}) => ({
  link: { kind: "file", raw: "plan.md:12", path: "/work/plan.md", line: 12, ...link },
  source: { terminal: "t1", machine: null, cwd: "/work", pane: "p1", tab: "b1", space: "s1", ...source },
});

async function menu(path) {
  host.props = { path, overlay: "o1" };
  const view = new Menu();
  view.init({}, cx);
  await settle();
  return view;
}
const press = (view, key) => view.render().attrs.on_key_down({ key }, cx);
const rows = (view) => view.render().kids.filter((row) => row.attrs.on_click);
const labels = (view) => rows(view).map((row) => row.kids.at(-1).kids[0]);
const opened = () => readFileSync(log, "utf8").split("\0").slice(0, -1);

test("a local file link opens the menu at the pointer and is handled at once", async () => {
  const answer = handleLink(click());
  assert.equal(host.overlays.length, 1);
  assert.equal(await answer, "handled");
  const [spec] = host.overlays;
  assert.equal(spec.mod, "plan-watch-links");
  assert.equal(spec.kind, "popup");
  assert.equal(spec.at, undefined);
  assert.deepEqual({ ...spec.props }, { path: "/work/plan.md" });
  assert.deepEqual(host.calls, []);
});

test("web links, unresolved paths and other machines keep Herdr's own behavior", async () => {
  const passed = [
    { link: { kind: "url", raw: "https://example.test", url: "https://example.test" }, source: { machine: null } },
    click({ path: null, raw: dir }),
    click({}, { machine: "server" }),
    click({ path: null }, { machine: "server" }),
    click({ path: "relative.md" }),
  ];
  for (const one of passed) assert.equal(await handleLink(one), "pass", JSON.stringify(one));
  assert.equal(host.overlays.length, 0);
  assert.deepEqual(host.toasts, []);
  assert.equal(takes(undefined), false);
});

test("mod.json asks for every file and for no web link, and the layout lists the mod", () => {
  const json = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const rules = json("./mod.json").link_handlers;
  assert.deepEqual(rules.map((rule) => rule.kind), ["file"]);
  for (const name of NAMES) assert.match(`/work/${name}`, new RegExp(rules[0].pattern));
  assert.deepEqual(json("../../layouts/plan-watch.json").link_handlers, ["plan-watch-links"]);
});

test("each action is one program with the path as its own argument", () => {
  const path = "/work/-a 'b' \"c\"; $(d).md";
  assert.deepEqual(open(path), ["open", [path]]);
  assert.deepEqual(reveal(path), ["open", ["-R", path]]);
  assert.deepEqual(exists(path), ["/bin/test", ["-e", path]]);
  assert.equal(fileName("/work/a folder/"), "a folder");
  assert.equal(fileName("/"), "/");
});

for (const name of [...NAMES, "a folder"]) {
  test(`Open and Show in Finder pass ${JSON.stringify(name)} on unchanged`, async () => {
    const path = join(dir, name);
    let view = await menu(path);
    assert.deepEqual(labels(view), ["Open", "Show in Finder", "Copy path"]);
    press(view, "enter");
    assert.deepEqual(host.closed, [], "the menu stays until the program has answered");
    await settle();
    assert.deepEqual(opened(), [path]);
    assert.deepEqual(host.closed, ["o1"]);

    view = await menu(path);
    press(view, "down");
    press(view, "enter");
    await settle();
    assert.deepEqual(opened(), ["-R", path]);

    view = await menu(path);
    press(view, "up");
    press(view, "enter");
    assert.deepEqual(host.copied, [path]);
    assert.deepEqual(host.toasts, []);
  });
}

test("a click runs its row, a second one while it runs does nothing, and Esc closes", async () => {
  const path = join(dir, "plan.md");
  let view = await menu(path);
  rows(view)[1].attrs.on_click({}, cx);
  rows(view)[0].attrs.on_click({}, cx);
  await settle();
  assert.deepEqual(host.calls.filter(([program]) => program === "open"), [["open", ["-R", path]]]);
  view = await menu(path);
  press(view, "escape");
  assert.deepEqual(host.closed, ["o1", "o1"]);
});

test("a missing local file says so and still passes", async () => {
  const uri = (path) => `file://${encodeURI(path)}`;
  const missing = [
    [uri(`${dir}/old notes.md`), "old notes.md"],
    [`${dir}/gone.md:12`, "gone.md"],
    ["docs/תוכנית.md", "תוכנית.md"],
    ["~/-gone.md#L5-L12", "-gone.md"],
  ];
  for (const [raw, name] of missing) {
    host.toasts = [];
    assert.equal(await handleLink(click({ raw, path: null }, { cwd: dir })), "pass");
    assert.deepEqual(host.toasts.map((toast) => [toast.title, toast.body]), [["File not found", name]], raw);
  }
  assert.equal(host.overlays.length, 0);
});

test("no message when the file is there or the link can't be read for certain", async () => {
  const unsure = [
    [`file://${encodeURI(join(dir, "two words.md"))}`, {}],
    [`${dir}/plan.md:3:7`, {}],
    ["file://server/work/gone.md", {}],
    ["file:///work/%FF.md", {}],
    ["/work/\uFFFD.md", {}],
    ["gone/plan.md", { cwd: null }],
    ["/work/gone.md", { machine: "server" }],
  ];
  for (const [raw, source] of unsure) {
    assert.equal(await handleLink(click({ raw, path: null }, source)), "pass");
    assert.deepEqual(host.toasts, [], raw);
  }
  assert.deepEqual(unresolved(undefined), []);
});

test("a file that goes away while the menu is open gets a notification", async () => {
  const path = join(dir, "short-lived.md");
  writeFileSync(path, "");
  const view = await menu(path);
  rmSync(path);
  press(view, "enter");
  await settle();
  assert.equal(host.toasts.length, 1);
  assert.equal(host.toasts[0].title, "Couldn't open this file");
  assert.equal(host.toasts[0].body, "no such file");
  assert.deepEqual(host.closed, ["o1"]);
});
