import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "mods/plan-watch-usage/collect.py"
spec = importlib.util.spec_from_file_location("collect", SCRIPT)
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)
BASE = '{"version":1, "filter":"all", "providers":[], "displayGroups":[]}\n'


class CollectorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.cache = self.home / ".cache/plan-watch"
        self.config = self.home / "config.toml"
        env = patch.dict(os.environ, HERDR_PLUGIN_CONFIG_DIR=str(self.home),
                         CODEX_HOME=str(self.home / ".codex"))
        env.start()
        self.addCleanup(env.stop)
        # Claude's limits have their own tests. Here its CLI must never be reached.
        claude = patch.dict(sys.modules, claude_limits=None)
        claude.start()
        self.addCleanup(claude.stop)
        cache = patch.object(collect, "CACHE", self.cache)
        cache.start()
        self.addCleanup(cache.stop)
        self.env = dict(os.environ, PATH=str(self.home), HOME=str(self.home))
        self.fake("usagebar", """import os, sys
assert sys.argv[1:] == ['collect','--format','v1','--panes','[]']
sys.stdout.write(os.environ['REPORT'])
sys.exit(int(os.getenv('STATUS', '0')))
""")

    def fake(self, name, body):
        path = self.home / name
        path.write_text("#!" + sys.executable + "\n" + body)
        path.chmod(0o700)
        return path

    def run_panel(self, raw=BASE, status=0):
        # Disable all machine-wide fallbacks so missing CLIs really are missing.
        runner = """import sys
sys.path.insert(0, sys.argv.pop(1))
import collect
collect.FOLDERS = []
sys.exit(collect.main(sys.argv[1:]))
"""
        res = subprocess.run([sys.executable, "-B", "-c", runner, str(SCRIPT.parent),
                              "collect", "--format", "v1", "--panes", "[]"],
                             env=dict(self.env, REPORT=raw, STATUS=str(status)),
                             capture_output=True, text=True, timeout=4)
        self.assertEqual(res.returncode, status, res.stderr)
        self.assertEqual(res.stderr, "")
        return res.stdout

    def test_missing_and_invalid(self):
        self.assertEqual(self.run_panel(), BASE)
        self.assertEqual(self.run_panel("broken\n"), "broken\n")
        self.assertEqual(self.run_panel("error", 7), "error")
        self.assertEqual(self.run_panel('{"version":1,"providers":[null]}'),
                         '{"version":1,"providers":[null]}')

    def test_live(self):
        self.fake("codex", """import time, json, sys
assert sys.argv[1:] == ['app-server']
assert [json.loads(sys.stdin.readline())['method'] for _ in range(3)] == [
    'initialize', 'initialized', 'account/rateLimits/read']
end = int(time.time()) + 9000
print(json.dumps(dict(id=1, result=dict(
    rateLimits=dict(primary=dict(usedPercent=75, windowDurationMins=300, resetsAt=end)),
    rateLimitResetCredits=dict(credits=[dict(title='Reset (Weekly)', expiresAt=end,
    status='available'), dict(status='used')])))), flush=True)
time.sleep(10)
""")
        self.fake("agy", """import sys,datetime
assert sys.argv[-1]=='usage'
end=datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(days=5)
print('Gemini Models', 'Weekly Limit Remaining', '15%', end.isoformat(), sep=chr(9))
""")
        self.assertEqual(self.run_panel(), BASE)
        deadline = time.monotonic() + 4
        while len(list(self.cache.glob("*.json"))) < 2 and time.monotonic() < deadline:
            time.sleep(.05)
        result = json.loads(self.run_panel())
        self.assertEqual(self.cache.stat().st_mode & 0o777, 0o700)
        self.assertEqual(len(result["displayGroups"]), 2)
        codex, agy = result["providers"]
        self.assertIn("1 free reset (Weekly)", codex["freeResets"])
        self.assertEqual(codex["windows"][0]["displayPercent"], 25)
        self.assertIsNone(codex["windows"][0]["runOut"])
        self.assertEqual(agy["windows"][0]["displayPercent"], 15)
        self.assertRegex(agy["windows"][0]["runOut"]["text"], r"\| (?:.+ )?\d\d:\d\d")

    def test_codex_week_is_found_in_either_slot(self):
        short = dict(usedPercent=75, windowDurationMins=300, resetsAt=9)
        week = dict(usedPercent=35, windowDurationMins=10080, resetsAt=8)
        for first, second, expected in ((short, week, {"5h": [75, 9], "7d": [35, 8]}),
                                        (week, None, {"7d": [35, 8]}), (short, None, {"5h": [75, 9]})):
            reply = dict(rateLimits=dict(primary=first, secondary=second))
            with patch.object(collect, "codex_reply", return_value=reply):
                self.assertEqual(collect.codex_limits("codex")[0], expected)

    def test_hung_partial_reply_is_reaped(self):
        pid = self.home / "pid"
        program = self.fake("codex", f"""import os, time
with open({str(pid)!r}, 'w') as f: f.write(str(os.getpid()))
print('{{',end='',flush=True)
time.sleep(20)
""")
        with self.assertRaises(TimeoutError):
            collect.codex_reply(str(program), timeout=2)
        with self.assertRaises(ProcessLookupError):
            os.kill(int(pid.read_text()), 0)

    def test_stale_refresh_and_newer_original(self):
        self.fake("codex", "print('invalid')\n")
        self.cache.mkdir(parents=True)
        data = dict(at=time.time()-1900, windows={"5h": [60, time.time()+5000]})
        (collect.cache_file("codex", "json")).write_text(json.dumps(data))
        self.assertEqual(json.loads(self.run_panel())["providers"][0]["status"], "stale")
        self.assertTrue((collect.cache_file("codex", "attempt")).exists())
        original = dict(family="codex", windows=[dict(tag="5h", displayPercent=37)], fetchedAtMs=time.time()*1000)
        result = json.loads(self.run_panel(json.dumps(dict(version=1, filter="all", providers=[original]))))
        self.assertEqual(result["providers"][0]["windows"], original["windows"])

    def test_rate(self):
        now = 5000
        def warn(samples):
            return collect.forecast("5h", 75, 240, samples, now, "codex")
        self.assertIsNone(warn([[4500, 1], [5000, 75]]))
        self.assertIsNone(warn([[3000, 1], [4900, 2], [5000, 75]]))
        self.assertIsNone(warn([[4600, 75], [4800, 75], [5000, 75]]))
        self.assertAlmostEqual(warn([[4400, 65], [4700, 70], [5000, 75]])["minutesToEmpty"], 25)
        self.assertIsNone(collect.forecast("7d", 10, 3000, [], now, "codex"))
        self.assertEqual(collect.forecast("7d", 80, 5040, [], now, "codex")["minutesToEmpty"], 1260)

    def test_sample_reset(self):
        with patch.object(collect, "CACHE", self.home), patch.object(collect, "codex_limits") as read:
            for used, reset in [(60, 1), (70, 1), (5, 2)]:
                read.return_value = ({"5h": [used, reset]}, [])
                collect.refresh("codex", "fake")
            self.assertEqual(len(collect.cached("codex")["samples"]), 1)

    def test_implicit_profile_and_hidden_group(self):
        other = dict(family="codex", profileId="work", home="/profiles/work")
        default = dict(family="codex", profileId="codex", home=str(self.home), inUse=False)
        report = dict(providers=[other, default], displayGroups=[])
        data = dict(at=1000, windows={"5h": [45, 6000]})
        with patch.dict(os.environ, CODEX_HOME=str(self.home)):
            collect.add_provider(report, "codex", data, 1010)
        self.assertNotIn("windows", other)
        self.assertEqual(default["windows"][0]["displayPercent"], 55)
        self.assertEqual(report["displayGroups"][0]["members"][0]["index"], 1)

    def test_failed_addition_returns_exact_bytes(self):
        raw = BASE.encode()
        with patch.object(collect, "snapshot", side_effect=OSError("unavailable")), \
             patch.object(collect, "find", return_value="fake"), \
             patch.object(collect, "run_cli", return_value=subprocess.CompletedProcess([], 0, raw)), \
             patch.object(sys, "stdout") as stream:
            self.assertEqual(collect.main(["collect"]), 0)
            stream.buffer.write.assert_called_once_with(raw)

    def test_policy_before_snapshot(self):
        data = dict(at=time.time(), windows={"5h": [10, 0]})
        raw = BASE.encode()
        for parser in (None, collect.tomllib):
            with patch.object(collect, "tomllib", parser), patch.object(
                    collect, "snapshot", return_value=data) as read:
                for settings in ('providers=[]', 'providers=["claude"]',
                                 'providers=["agy","unknown"]', 'providers=2', 'providers=["agy"'):
                    self.config.write_text("[ui]\n" + settings)
                    self.assertEqual(collect.enrich(raw, []), raw)
                self.config.write_text('[notify]\ndelivery = "external"\n')
                disabled = json.dumps(dict(json.loads(raw), emptyMessage="(subscription quotas disabled)")).encode()
                self.assertEqual(collect.enrich(disabled, []), disabled)
                opened = raw.replace(b'"all"', b'"open-panes"')
                self.assertEqual(collect.enrich(opened, ["--panes", "[]"]), opened)
                read.assert_not_called()
                result = collect.enrich(opened, ["--panes", '[{"agent":"CODEX"}]'])
                self.assertEqual([p["family"] for p in json.loads(result)["providers"]], ["codex"])
                self.assertEqual(read.call_args.args[0], "codex")
                read.reset_mock()
                self.config.write_text("[ui]\nproviders = [\n ' AGY ', # only this\n]\n")
                result = json.loads(collect.enrich(raw, []))
                self.assertEqual(result["providers"][0]["family"], "agy")
                self.assertEqual([c.args[0] for c in read.call_args_list], ["agy"])
                self.config.unlink()
                read.reset_mock()
                self.assertEqual(len(json.loads(collect.enrich(raw, []))["providers"]), 2)

    def test_home_isolation(self):
        self.cache.mkdir(parents=True)
        now = time.time()
        with patch.object(collect, "find", return_value="fake"), patch.object(
                subprocess, "Popen") as spawn, patch.object(collect, "codex_limits") as read:
            for i, name in enumerate(("first", "second")):
                os.environ["CODEX_HOME"] = str(self.home / name)
                self.assertFalse(collect.snapshot("codex", now))
                self.assertEqual(spawn.call_count, i+1)
                read.return_value = ({"5h": [10+i, now+5000]}, [[name, now+5000]])
                collect.refresh("codex", "fake")
                result = collect.cached("codex")
                self.assertEqual(len(result["samples"]), 1)
                self.assertEqual(result["credits"][0][0], name)
            self.assertEqual(len(list(self.cache.iterdir())), 4)
            self.assertTrue(all("first" not in p.name and "second" not in p.name for p in self.cache.iterdir()))
            alias = self.home / "alias"
            (self.home / "first").mkdir()
            alias.symlink_to(self.home / "first")
            os.environ["CODEX_HOME"] = str(alias)
            self.assertEqual(collect.snapshot("codex", now)["credits"][0][0], "first")
            self.assertEqual(spawn.call_count, 2)

    def test_expired_window(self):
        upstream = dict(family="codex", windows=[dict(tag="5h", displayPercent=90)])
        report = dict(providers=[upstream])
        data = dict(at=990, windows={"5h": [100, 1000]})
        collect.add_provider(report, "codex", data, 1001)
        self.assertEqual(upstream["windows"], [dict(tag="5h", displayPercent=90)])
        collect.add_provider(report, "agy", data, 1001)
        self.assertEqual(len(report["providers"]), 1)
        data["windows"]["7d"] = [5, 2000]
        collect.add_provider(report, "codex", data, 1001)
        self.assertEqual([w["displayPercent"] for w in upstream["windows"]], [90, 95])

    def test_corrupt_cache_and_provider_isolation(self):
        self.cache.mkdir(parents=True)
        data = dict(at=time.time(), windows={"5h": [25, 0]})
        path = collect.cache_file("codex", "json")
        for bad in ([], dict(data, windows={"5h": [101, 0]}), dict(data, credits=[1]),
                    dict(data, at=float("nan")), dict(data, samples=[[1, "bad"]]), {}):
            path.write_text(json.dumps(bad))
            self.assertFalse(collect.cached("codex"))
        collect.cache_file("agy", "json").write_text(json.dumps(data))
        with patch.object(collect, "find", return_value="fake"), patch.object(
                subprocess, "Popen", side_effect=OSError("unavailable")) as spawn:
            for bad in ("broken", "NaN", "1e99"):
                collect.cache_file("codex", "attempt").write_text(bad)
                report = json.loads(collect.enrich(BASE.encode(), []))
                self.assertEqual([p["family"] for p in report["providers"]], ["agy"])
            self.assertEqual(spawn.call_count, 3)

    def test_process_groups(self):
        # The worker keeps writing after its wrapper exits unless the group dies.
        beat = self.home / "beat"
        wrapper = self.fake("wrapper", f"""import os, sys, time
if not os.fork():
    with open({str(beat)!r}, 'ab', buffering=0) as f:
        for i in range(250):
            f.write(b'x')
            time.sleep(0.02)
    os._exit(0)
while not os.path.exists({str(beat)!r}): time.sleep(0.01)
if sys.argv[1] == 'app-server':
    for _ in range(3): sys.stdin.readline()
    print('invalid' if os.getenv('BAD_REPLY') else '{{"id":1,"result":{{}}}}', flush=True)
time.sleep(5)
""")
        for mode in ("reply", "error", "timeout"):
            beat.unlink(missing_ok=True)
            if mode == "reply":
                self.assertEqual(collect.codex_reply(str(wrapper), 2), {})
            elif mode == "error":
                with patch.dict(os.environ, BAD_REPLY="1"), self.assertRaises(ValueError):
                    collect.codex_reply(str(wrapper), 2)
            else:
                with self.assertRaises(subprocess.TimeoutExpired):
                    collect.run_cli([str(wrapper), "usage"], 1)
            size = beat.stat().st_size
            time.sleep(.12)
            self.assertEqual(beat.stat().st_size, size)
        with patch.object(collect, "find", return_value="fake"), patch.object(
                collect, "run_cli", side_effect=subprocess.TimeoutExpired("fake", 25)) as run, \
                patch.object(sys, "stderr"):
            self.assertEqual(collect.main(["collect"]), 124)
            run.assert_called_once_with(["fake", "collect"], 25)

    def test_window_merge(self):
        gemini = dict(id="gemini-weekly", scope={"id": "gemini"}, tag="Gemini 7d", displayPercent=22)
        other = dict(id="3p-weekly", scope={"id": "3p"}, windowMinutes=10080, displayPercent=88)
        agy = dict(family="agy", windows=[gemini, other], fetchedAtMs=900000)
        report = dict(providers=[agy])
        data = dict(at=800, windows={"5h": [45, 5000], "7d": [20, 99999]})
        collect.add_provider(report, "agy", data, 1000)
        self.assertEqual([w["displayPercent"] for w in agy["windows"]], [55, 22, 88])
        data["at"] = 950
        collect.add_provider(report, "agy", data, 1000)
        self.assertEqual([w["displayPercent"] for w in agy["windows"]], [55, 80, 88])
        self.assertEqual(agy["windows"][1]["scope"], gemini["scope"])
        self.assertEqual(agy["windows"][2], other)

    def test_chatgpt_cli_path(self):
        with patch.object(collect.shutil, "which", side_effect=[None, "fake"]) as lookup:
            self.assertEqual(collect.find("codex"), "fake")
            self.assertIn("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin",
                          lookup.call_args.kwargs["path"].split(os.pathsep))

    def test_moment(self):
        from datetime import datetime
        self.assertEqual(collect.moment(time.time()), time.strftime("%H:%M"))
        self.assertEqual(collect.moment(datetime(2020, 12, 5, 19, 51).timestamp()), "Sat 5 Dec 19:51")

    def test_setup_and_readme_policy(self):
        # Active settings from usagebar v0.5.33 DefaultPluginConfigTOML and README.
        notify = """[notify]
enabled = true
remaining_thresholds = [50, 20, 10, 5]

[ui]
"""
        setup = notify + """limit_percent = "remaining"
cache_display = true
sidebar_windows = "shortest"
sidebar_bars = false
# providers = ["claude", "codex"]
"""
        readme = notify + """limit_percent = "remaining"  # or "used"
cache_display = true         # false hides sidebar and pane cache displays
# providers = ["claude", "codex"]  # optional subscription quota allowlist
"""
        for example in (setup, readme):
            for enabled in (False, True):
                text = example.replace("# providers", "providers") if enabled else example
                expected = {"claude", "codex"} if enabled else collect.FAMILIES
                self.assertEqual(set(collect.legacy_providers(text)), expected)
                if collect.tomllib:
                    ui = collect.tomllib.loads(text)["ui"]
                    self.assertEqual(set(ui.get("providers", collect.FAMILIES)), expected)

    def test_legacy_scan(self):
        unrelated = """[other]
providers = [1, 2]
color = "#ffee00"
custom = { amount = 2.5, day = 2026-12-23 }
note = '''
[ui]
providers = []
'''
"""
        for text, expected in (
            (unrelated, collect.FAMILIES),
            (unrelated + "[ui]\nproviders = [\n'codex', # 'claude'\n\"agy\",\n] # end", {"codex", "agy"}),
            ('ui.providers = ["a#b"] # ignored', {"a#b"}),
            ("ui . providers = []", set()),
        ):
            self.assertEqual(set(collect.legacy_providers(text)), expected)
            if collect.tomllib:
                ui = collect.tomllib.loads(text).get("ui", {})
                self.assertEqual(set(ui.get("providers", collect.FAMILIES)), expected)
        for value in ('"codex"', '[1]', '["agy", 2]', '["agy"] extra', '["codex"'):
            self.assertEqual(collect.legacy_providers("[ui]\nproviders = " + value), [])

    def test_stale_supplement(self):
        now = 10000
        weekly = dict(id="gemini-weekly", displayPercent=12)
        for minutes in (30, 120):
            cached = dict(at=now - minutes*60, windows={"5h": [5, now+3600]})
            fresh = dict(family="agy", windows=[weekly], status="ok", fetchedAtMs=now*1000)
            report = dict(providers=[fresh])
            collect.add_provider(report, "agy", cached, now)
            self.assertEqual(fresh["windows"], [weekly])
            self.assertEqual(fresh["status"], "ok")
            fresh["windows"] = []
            collect.add_provider(report, "agy", cached, now)
            self.assertEqual(fresh["windows"][0]["displayPercent"], 95)
            self.assertEqual(fresh["status"], "stale")
            self.assertEqual(fresh["staleMinutes"], minutes)
