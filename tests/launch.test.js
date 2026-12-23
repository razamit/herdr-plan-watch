import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, displayData, resetText } from "../mods/plan-watch-usage/model.js";

test("shell forwards literal arguments and falls back when Python is unavailable", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "plan-watch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = (name, source) => writeFileSync(join(dir, name), "#!/bin/sh\n" + source, { mode: 0o700 });
  program("usagebar", 'printf "%s\\n" "$HERDR_PLUGIN_CONFIG_DIR" "$@"');
  program("python3", 'exit 127');
  const paths = { binary: "usagebar", configDir: "/sample/config with spaces" };
  const args = ["collect", "--panes", '[{"label":"$HOME *"}]'];
  const invoke = (argv, script) => {
    const { command, args } = launch(paths, argv, script);
    return execFileSync(command, args, { env: { HOME: dir, PATH: dir }, encoding: "utf8" }).trim().split("\n");
  };
  assert.deepEqual(invoke(args, "/collector path"), [paths.configDir, ...args]);
  program("python3", 'if [ "$1" = "-c" ]; then exit 0; fi\nprintf "%s\\n" "$@"');
  assert.deepEqual(invoke(args, "/collector path"), ["/collector path", "--binary", "usagebar", ...args]);
  assert.deepEqual(invoke(["notify"]), [paths.configDir, "notify"]);
  assert.deepEqual(invoke(["pane-context"]), [paths.configDir, "pane-context"]);
});

test("addresses in nested labels and tooltips require explicit opt-in", () => {
  const data = [{ tooltip: "name@example.test", accountLabel: "login name@example.test" }];
  assert.ok(!JSON.stringify(displayData(data, {})).includes("@"));
  assert.deepEqual(displayData(data, { showAccount: true }), data);
  assert.equal(resetText(null, Date.now()), "");
  assert.match(resetText(1800000000, 0), /^resets .+ \d\d:\d\d$/);
});
