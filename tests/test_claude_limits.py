import json
import os
from datetime import datetime, timezone
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

MOD = Path(__file__).resolve().parents[1] / "mods/plan-watch-usage"
WEEK, SHORT = 10080 * 60, 300 * 60
LOGIN = {"accountUuid": "uuid-1", "emailAddress": "user@example.com", "organizationUuid": "org-1"}
ACCOUNT = "16:user@example.com\n5:org-1"
# Writes down how it was run, saves the figure like Claude Code does and prints its result.
CLAUDE = """import json, os, signal, sys, time
home = os.environ['HOME']
plan = json.load(open(home + '/plan'))
with open(home + '/runs', 'a') as f:
    f.write(json.dumps([sys.argv[1:], os.getcwd(), dict(os.environ), sys.stdin.read(), os.getpid()]) + '\\n')
folder = os.environ.get('CLAUDE_CONFIG_DIR', home)
if plan.get('ignore'):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
if plan.get('hang'):
    def stop(*_):
        open(home + '/stopped', 'w').close()
        sys.exit(0)
    if not plan.get('ignore'):
        signal.signal(signal.SIGTERM, stop)
    if not os.fork():
        time.sleep(60)
    time.sleep(60)
time.sleep(plan.get('sleep', 0))
if plan.get('settings') is not None:
    with open(folder + '/.claude.json', 'w') as f:
        f.write(plan['settings'])
sys.stderr.write('not for the panel')
sys.stdout.write(plan['output'])
sys.exit(plan.get('code', 0))
"""


def iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat()


class ClaudeLimitsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.addCleanup(self.settle)  # before the folder goes
        self.mod, self.bin = self.home / "mod", self.home / "bin"
        self.mod.mkdir()
        self.bin.mkdir()
        # The machine's own CLIs must never be found, so only these folders are searched.
        source = (MOD / "collect.py").read_text()
        source = re.sub(r"^FOLDERS \+= .*?\]\n", "", source, flags=re.M | re.S)
        self.assertNotIn("/opt/homebrew", source)
        (self.mod / "collect.py").write_text(source)
        source = (MOD / "claude_limits.py").read_text()
        quick = source.replace("TIMEOUT = 30 ", "TIMEOUT = 2 ").replace("GRACE = 3 ", "GRACE = 1 ")
        self.assertNotEqual(source, quick)
        (self.mod / "claude_limits.py").write_text(quick)
        shutil.copy(MOD / "statusline.py", self.mod)
        self.files = sorted(p.name for p in self.mod.iterdir())
        self.cache = self.home / ".cache/plan-watch"
        self.now = int(time.time())
        self.week, self.short = self.now + 3 * 86400, self.now + 9000
        self.env = {"HOME": str(self.home), "PATH": str(self.bin),
                    "HERDR_PLUGIN_CONFIG_DIR": str(self.home / "config")}
        self.fake("usagebar", "import os, sys\nsys.stdout.write(open(os.environ['HOME'] + '/report').read())\n")
        self.fake("claude", CLAUDE)
        self.write(self.settings(at=self.now - 7200))

    def fake(self, name, body):
        path = self.bin / name
        path.write_text("#!" + sys.executable + "\n" + body)
        path.chmod(0o700)

    def settle(self):
        """Wait until nothing of this test runs in the background."""
        deadline = time.time() + 15
        while self.running():
            self.assertLess(time.time(), deadline, "something keeps running")
            time.sleep(0.05)

    def running(self):
        listed = subprocess.run(["ps", "-axo", "command="], stdout=subprocess.PIPE).stdout.decode("utf8", "replace")
        return [c for c in listed.splitlines() if str(self.home) in c]

    # What Claude Code has and says.

    def settings(self, used=49, at=None, reset=None, five=None, login=LOGIN, **saved):
        """Its settings file, with more in it than the panel may read."""
        week = {"utilization": used, "resets_at": iso(reset or self.week), "limit_dollars": "secret"}
        return {"oauthAccount": login, "projects": {"secret": 1}, "cachedUsageUtilization": {
            "fetchedAtMs": (self.now - 10 if at is None else at) * 1000, "accountUuid": LOGIN["accountUuid"],
            "utilization": {"five_hour": five, "seven_day": week, "extra_usage": {"secret": 1}}, **saved}}

    def result(self, used=49, text=None, **more):
        text = text or ("You are using your subscription\n\n"
                        f"Current week (all models): {used}% used · day 3 of 7 · resets soon\n"
                        "Current week (Fable): 7% used · resets soon\n")
        return json.dumps({"type": "result", "subtype": "success", "is_error": False,
                           "num_turns": 0, "result": text, **more})

    def plan(self, before=None, after=None, output=None, **more):
        self.write(before or self.settings(at=self.now - 7200))
        (self.home / "plan").write_text(json.dumps(dict(
            output=self.result() if output is None else output,
            settings=after if after is None or isinstance(after, str) else json.dumps(after), **more)))

    def write(self, settings, folder=None):
        path = (folder or self.home) / ".claude.json"
        path.write_text(json.dumps(settings))

    # What is run.

    def collect(self, report=None, check=True, **env):
        raw = json.dumps(report if report is not None else self.report()) + "\n"
        (self.home / "report").write_text(raw)
        done = subprocess.run([sys.executable, str(self.mod / "collect.py"), "collect", "--format", "v1"],
                              env={**self.env, **env}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        self.assertEqual((done.returncode, done.stderr), (0, b""))
        self.same = done.stdout.decode() == raw
        return json.loads(done.stdout)

    def refreshed(self, **env):
        """The kept reading after one background refresh, None without one."""
        self.collect(**env)
        self.settle()
        return self.reading()

    def reading(self):
        found = list(self.cache.glob("claude-live-*.json"))
        self.assertLess(len(found), 2)
        return json.loads(found[0].read_text()) if found else None

    def runs(self):
        path = self.home / "runs"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def in_module(self, code, *args, **env):
        code = ("import sys, json; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv.pop(1));"
                "import claude_limits as c, statusline; login = c.signed_in(statusline.claude_settings());" + code)
        done = subprocess.run([sys.executable, "-c", code, str(self.mod), *args], check=True,
                              env={**self.env, **env}, stdout=subprocess.PIPE)
        return done.stdout.decode().strip()

    def keep(self, age, week=None, five=None, **env):
        """A kept reading of so many seconds ago, with no refresh due."""
        windows = {tag: pair for tag, pair in (("7d", week), ("5h", five)) if pair}
        self.write(self.settings(at=self.now - age),
                   Path(env["CLAUDE_CONFIG_DIR"]) if env else None)
        self.in_module("p = c.live_file(login); p.write_text(sys.argv[1]);"
                       "p.with_suffix('.attempt').write_text(sys.argv[2])",
                       json.dumps({"at": self.now - age, "windows": windows, "samples": []}),
                       str(self.now), **env)

    def replied(self, age, week, reset=None, five=None):
        """What statusline.py keeps: the limits of a reply of so many seconds ago."""
        limits = {"seven_day": {"used_percentage": week, "resets_at": reset or self.week}}
        if five is not None:
            limits["five_hour"] = {"used_percentage": five, "resets_at": self.short}
        self.in_module("statusline.account_file().write_text(sys.argv[1])", json.dumps(
            {"reply_at": None if age is None else self.now - age, "rate_limits": limits}))

    # usagebar's report.

    def window(self, tag, used, reset):
        minutes = {"5h": 300, "7d": 10080}[tag]
        return {"id": "anthropic:" + tag, "slot": "primary", "tag": tag, "windowMinutes": minutes,
                "usedPercentage": used, "remainingPercent": round(100 - used), "displayPercent": round(100 - used),
                "barFill": round(100 - used) / 100, "band": "high", "resetsAt": reset, "resetIn": "soon",
                "runOut": None}

    def card(self, *windows, age=0, home=None, **more):
        """A Claude card. `age` is when usagebar got its figures, not when they were right."""
        return {"providerId": "claude", "family": "claude", "label": "Claude", "profileId": "claude",
                "account": ACCOUNT, "sameAccountAs": "", "home": str(home or self.home / ".claude"),
                "inUse": True, "source": "claude statusLine cache", "fetchedAtMs": (self.now - age) * 1000,
                "note": None, "status": "ok", "staleMinutes": None, "windows": list(windows), **more}

    def report(self, *cards):
        return {"version": 1, "filter": "all", "limitPercent": "remaining", "providers": list(cards),
                "displayGroups": [{"family": "claude", "label": "Claude", "members": [
                    {"index": i, "alsoIn": []} for i in range(len(cards))]}] if cards else []}

    def shown(self, *cards, **env):
        return self.collect(self.report(*cards), **env)["providers"]

    def used(self, card):
        return [(w["tag"], w["usedPercentage"]) for w in card["windows"]]

    def minutes(self, card):
        return round((self.now - card["fetchedAtMs"] / 1000) / 60)

    # The refresh.

    def test_a_refresh_is_kept_and_shown(self):
        self.plan(after=self.settings(at=self.now - 10))
        self.collect()
        self.assertTrue(self.same)  # the panel didn't wait
        self.settle()
        reading = self.reading()
        self.assertEqual(reading, {"at": self.now - 10, "windows": {"7d": [49, self.week]}, "samples": []})
        kept = "".join(p.name + p.read_text() for p in self.cache.iterdir())
        for private in ("secret", "example.com", "uuid", "org-1"):
            self.assertNotIn(private, kept)
        self.assertEqual(self.cache.stat().st_mode & 0o777, 0o700)
        report = self.collect(self.report())
        [card] = report["providers"]
        self.assertEqual(self.used(card), [("7d", 49)])
        self.assertEqual((card["status"], card["source"], card["fetchedAtMs"]),
                         ("ok", "claude /usage", (self.now - 10) * 1000))
        self.assertEqual(card["windows"][0]["resetsAt"], self.week)
        self.assertEqual(report["displayGroups"], [
            {"family": "claude", "label": "Claude", "members": [{"index": 0, "alsoIn": []}]}])
        self.assertNotIn("example.com", json.dumps(report))
        self.assertEqual(len(self.runs()), 1)
        self.assertEqual(sorted(p.name for p in self.mod.iterdir()), self.files)  # no __pycache__

    def test_the_panel_does_not_wait_for_the_run(self):
        self.plan(after=self.settings(), sleep=1.5)
        self.collect()
        self.assertIsNone(self.reading())  # the run is still busy
        self.settle()
        self.assertIsNotNone(self.reading())

    def test_five_hours_only_when_the_file_has_them(self):
        five = {"utilization": 20, "resets_at": iso(self.short + 0.4)}
        self.plan(after=self.settings(five=five))
        self.assertEqual(self.refreshed()["windows"], {"7d": [49, self.week], "5h": [20, self.short]})
        self.assertEqual(self.used(self.shown()[0]), [("5h", 20), ("7d", 49)])

    def test_an_untouched_five_hours_has_no_reset(self):
        self.plan(after=self.settings(five={"utilization": 0, "resets_at": None}))
        self.assertEqual(self.refreshed()["windows"]["5h"], [0, 0])
        self.assertIsNone(self.shown()[0]["windows"][0]["resetsAt"])

    def test_offline_the_figure_keeps_its_own_age(self):
        old = self.settings(at=self.now - 7200)
        self.plan(before=old, after=old)
        self.assertEqual(self.refreshed()["at"], self.now - 7200)
        [card] = self.shown()
        self.assertEqual((card["status"], card["staleMinutes"]), ("stale", 120))

    def test_what_is_no_reading(self):
        good, login = self.settings(), LOGIN
        at = self.now - 10
        cases = {
            "signed out": dict(output=self.result(text="Estimated cost: $0\n")),
            "exit code": dict(code=1),
            "error": dict(output=self.result(is_error=True)),
            "no success": dict(output=self.result(subtype="error_during_execution")),
            "no turns": dict(output=self.result(num_turns=None)),
            "garbage": dict(output="usage\n"),
            "partial": dict(output=self.result()[:60]),
            "a list": dict(output="[]"),
            "empty": dict(output=""),
            "other figure": dict(output=self.result(used=52)),
            "only another model": dict(output=self.result(text="Current week (Fable): 49% used")),
            "partial file": dict(after=json.dumps(good)[:-9]),
            "other account": dict(after=self.settings(accountUuid="uuid-2")),
            "switched account": dict(after=self.settings(
                login=dict(login, accountUuid="uuid-2", emailAddress="b@example.com"), accountUuid="uuid-2")),
            "signed out since": dict(after=self.settings(login=None)),
            "future time": dict(after=self.settings(at=self.now + 600)),
            "time as text": dict(after=self.settings(fetchedAtMs=str(at * 1000))),
            "nothing saved": dict(after={"oauthAccount": login}),
            "saved list": dict(after={"oauthAccount": login, "cachedUsageUtilization": []}),
            "no week": dict(after=self.settings(utilization={"five_hour": None, "seven_day": None})),
            "reset too late": dict(after=self.settings(reset=at + WEEK + 900)),
            "reset before": dict(after=self.settings(reset=at - 60)),
            "over a hundred": dict(after=self.settings(used=101), output=self.result(used=101)),
            "true as figure": dict(after=self.settings(used=True), output=self.result(used=1)),
            "not a number": dict(after=self.settings(used=float("nan"))),
            "wrong five hours": dict(after=self.settings(five={"utilization": 5, "resets_at": iso(at + SHORT + 900)})),
            "used without reset": dict(after=self.settings(five={"utilization": 5, "resets_at": None})),
            "five hours as list": dict(after=self.settings(five=[5])),
        }
        for name, case in cases.items():
            with self.subTest(name):
                shutil.rmtree(self.cache, ignore_errors=True)
                (self.home / "runs").unlink(missing_ok=True)
                self.plan(**{"after": good, **case})
                self.assertIsNone(self.refreshed())
                self.assertEqual(len(self.runs()), 1)
                self.write(good)
                self.collect(self.report(self.card(self.window("7d", 12, self.week))))
                self.assertTrue(self.same)

    def test_a_failure_keeps_the_last_reading(self):
        for case in (dict(output="broken"), dict(after=self.settings(used=20, at=self.now - 900),
                                                 output=self.result(used=20))):
            self.keep(600, week=[40, self.week])
            for marker in self.cache.glob("*.attempt"):
                marker.write_text("0")
            self.plan(**case)
            reading = self.reading()
            self.assertEqual(self.refreshed(), reading)
        self.assertEqual(len(self.runs()), 2)

    def test_missing_program_and_signed_out(self):
        self.keep(60, week=[40, self.week])
        (self.bin / "claude").rename(self.home / "away")
        self.collect()
        self.assertTrue(self.same)
        (self.home / "away").rename(self.bin / "claude")
        for settings in ({}, {"oauthAccount": None}, {"oauthAccount": {"emailAddress": "user@example.com"}}):
            self.write(settings)
            self.collect()
            self.assertTrue(self.same)
        self.settle()
        self.assertEqual(self.runs(), [])

    def test_a_hanging_run_is_ended_in_two_steps(self):
        for ignore in (False, True):
            shutil.rmtree(self.cache, ignore_errors=True)
            self.plan(hang=True, ignore=ignore)
            self.assertIsNone(self.refreshed())  # waits until no process is left
            self.assertEqual((self.home / "stopped").exists(), not ignore)
            (self.home / "stopped").unlink(missing_ok=True)
            pid = self.runs()[-1][-1]
            with self.assertRaises(ProcessLookupError):
                os.kill(pid, 0)
            for marker in self.cache.glob("*.attempt"):
                marker.write_text("0")
            self.refreshed()  # it may have been a model at work, so not again so soon
            self.assertEqual(self.runs()[-1][-1], pid)

    def test_a_model_answer_stops_it_for_a_day(self):
        self.plan(after=self.settings(), output=self.result(num_turns=1))
        self.assertIsNone(self.refreshed())
        [marker] = self.cache.glob("*.attempt")
        [wait] = self.cache.glob("*.wait")
        self.assertAlmostEqual(float(wait.read_text()), self.now + 86400, delta=30)
        marker.write_text(str(self.now - 3600))
        self.refreshed()
        self.assertEqual(len(self.runs()), 1)
        for over in (str(self.now - 1), str(self.now + 10 * 86400), "broken"):
            wait.write_text(over)
            marker.write_text("0")
            runs = len(self.runs())
            self.refreshed()
            self.assertEqual(len(self.runs()), runs + 1)

    def test_the_refresh_itself_keeps_to_the_pause(self):
        self.plan(after=self.settings())
        self.in_module("c.pause(c.live_file(login), 3600); c.refresh(sys.argv[1])", str(self.bin / "claude"))
        self.assertEqual(self.runs(), [])

    def test_one_run_at_a_time_and_every_five_minutes(self):
        self.plan(after=self.settings(at=self.now - 400), sleep=1)
        (self.home / "report").write_text(json.dumps(self.report()))
        many = [subprocess.Popen([sys.executable, str(self.mod / "collect.py"), "collect"], env=self.env,
                                 stdout=subprocess.DEVNULL) for _ in range(8)]
        self.assertEqual([p.wait(20) for p in many], [0] * 8)
        self.settle()
        self.assertEqual(len(self.runs()), 1)
        [marker] = self.cache.glob("*.attempt")
        for ago, runs in ((290, 1), (310, 2)):
            marker.write_text(str(time.time() - ago))
            self.refreshed()
            self.assertEqual(len(self.runs()), runs)

    def test_the_child_runs_apart(self):
        self.plan(after=self.settings())
        self.refreshed(HC_TERMINAL_ID="t1", HC_X="1", CLAUDECODE="1", CLAUDECODE_X="1", KEPT="yes")
        [[args, folder, env, given, _]] = self.runs()
        self.assertEqual(args, ["-p", "/usage", "--setting-sources", "", "--strict-mcp-config",
                                "--no-session-persistence", "--output-format", "json"])
        self.assertEqual(Path(folder).resolve(), self.cache.resolve())
        self.assertEqual(given, "")
        self.assertEqual([k for k in env if k.startswith(("HC_", "CLAUDECODE"))], [])
        self.assertEqual((env["DISABLE_AUTOUPDATER"], env["KEPT"]), ("1", "yes"))
        self.assertEqual([k for k in env if re.search("TOKEN|KEY|SECRET", k)], [])

    def test_a_provider_left_out_is_never_asked(self):
        self.plan(after=self.settings())
        config = self.home / "config"
        config.mkdir()
        (config / "config.toml").write_text('[ui]\nproviders = ["codex"]\n')
        self.collect()
        self.assertTrue(self.same)
        (config / "config.toml").unlink()
        self.collect(dict(self.report(), filter="open-panes"))
        self.assertTrue(self.same)
        self.settle()
        self.assertEqual(self.runs(), [])
        self.assertFalse(self.cache.exists())

    # Which figure wins, and the age beside it.

    def test_against_a_known_reply(self):
        card = self.card(self.window("7d", 40, self.week))
        self.replied(3600, 40)
        for used in (30, 45):  # lower too: a limit can start over within its window
            self.keep(120, week=[used, self.week])
            [shown] = self.shown(card)
            self.assertEqual((self.used(shown), self.minutes(shown), shown["status"], shown["source"]),
                             ([("7d", used)], 2, "ok", "claude /usage"))
        self.keep(7200, week=[45, self.week])
        [shown] = self.shown(card)
        self.assertEqual((self.used(shown), shown["status"], shown["staleMinutes"], shown["source"]),
                         ([("7d", 40)], "stale", 60, "claude statusLine cache"))

    def test_a_reply_time_counts_only_for_its_own_figures(self):
        self.replied(3600, 38)
        self.keep(120, week=[30, self.week])
        [shown] = self.shown(self.card(self.window("7d", 40, self.week)))
        self.assertEqual(self.used(shown), [("7d", 40)])

    def test_a_reply_after_usagebar_got_the_figure_is_another_one(self):
        self.keep(120, week=[50, self.week])
        self.replied(60, 40)
        [shown] = self.shown(self.card(self.window("7d", 40, self.week), age=600))
        self.assertEqual((self.used(shown), self.minutes(shown)), ([("7d", 50)], 2))

    def test_accounts_without_a_name_share_no_reply_time(self):
        self.keep(120, week=[50, self.week])
        self.write(self.settings(login={"accountUuid": "uuid-1"}))
        self.in_module("p = c.live_file(login); p.write_text(sys.argv[1]);"
                       "p.with_suffix('.attempt').write_text(sys.argv[2])",
                       json.dumps({"at": self.now - 120, "windows": {"7d": [50, self.week]}, "samples": []}),
                       str(self.now))
        self.replied(60, 40)
        [shown] = self.shown(self.card(self.window("7d", 40, self.week), account=""))
        self.assertEqual(self.used(shown), [("7d", 50)])

    def test_without_a_reply_time(self):
        later, near = self.week + 86400, self.week + 200
        for state in (False, True):
            if state:
                self.replied(None, 40)
            for used, reset, expected in ((45, self.week, 45), (30, self.week, 40), (5, later, 5),
                                          (45, near, 45), (30, near, 40), (90, self.week - 86400, 40)):
                self.keep(120, week=[used, reset])
                [shown] = self.shown(self.card(self.window("7d", 40, self.week)))
                self.assertEqual((self.used(shown), self.minutes(shown), shown["status"]),
                                 ([("7d", expected)], 2, "ok"))

    def test_figures_received_before_the_reading_are_older(self):
        self.keep(120, week=[5, self.week])
        [shown] = self.shown(self.card(self.window("7d", 80, self.week), age=86400))
        self.assertEqual((self.used(shown), self.minutes(shown)), ([("7d", 5)], 2))

    def test_an_old_reading_does_not_date_newer_figures(self):
        self.keep(7200, week=[30, self.week])
        self.shown(self.card(self.window("7d", 40, self.week)))
        self.assertTrue(self.same)
        self.keep(7200, week=[50, self.week])  # higher, so still the newer one
        [shown] = self.shown(self.card(self.window("7d", 40, self.week)))
        self.assertEqual((self.used(shown), shown["status"], shown["staleMinutes"]), ([("7d", 50)], "stale", 120))

    def test_the_same_figure_keeps_its_warning(self):
        warning = {"text": "empty in ~1h", "minutesToEmpty": 0}
        self.keep(120, week=[40, self.week])
        [shown] = self.shown(self.card(dict(self.window("7d", 40.3, self.week), runOut=warning), age=300))
        self.assertEqual(shown["windows"][0]["runOut"], warning)
        self.assertEqual(self.minutes(shown), 2)

    def test_usagebars_own_reading_of_the_file(self):
        source = "claude.json cachedUsageUtilization"
        self.keep(600, week=[40, self.week])
        self.shown(self.card(self.window("7d", 40, self.week), age=600, source=source))
        self.assertTrue(self.same)
        self.shown(self.card(self.window("7d", 35, self.week), age=60, source=source))
        self.assertTrue(self.same)

    def test_each_window_on_its_own(self):
        card = self.card(self.window("5h", 30, self.short), self.window("7d", 40, self.week))
        self.keep(120, five=[50, self.short], week=[35, self.week])
        [shown] = self.shown(card)
        self.assertEqual((self.used(shown), self.minutes(shown)), ([("5h", 50), ("7d", 40)], 2))
        self.assertEqual([w["id"] for w in shown["windows"]], ["anthropic:5h", "anthropic:7d"])

    def test_five_hours_the_account_no_longer_has(self):
        card = self.card(self.window("5h", 30, self.short), self.window("7d", 40, self.week))
        self.keep(120, week=[45, self.week])
        self.assertEqual(self.used(self.shown(card)[0]), [("5h", 30), ("7d", 45)])  # it may be newer
        self.replied(600, 40, five=30)
        self.assertEqual(self.used(self.shown(card)[0]), [("7d", 45)])
        self.keep(1200, five=[20, self.short], week=[35, self.week])
        self.replied(600, 40)
        self.assertEqual(self.used(self.shown(self.card(self.window("7d", 40, self.week)))[0]), [("7d", 40)])

    def test_a_window_that_started_over_is_left_out(self):
        self.keep(120, five=[50, self.now - 60], week=[40, self.week])
        self.assertEqual(self.used(self.shown()[0]), [("7d", 40)])
        self.keep(120, week=[50, self.now - 60])
        self.collect()
        self.assertTrue(self.same)

    # Whose card it is.

    def test_only_this_folders_card_changes(self):
        work = self.home / "work"
        work.mkdir()
        other = self.card(self.window("7d", 10, self.week), home=work, providerId="work", profileId="work",
                          account="13:b@example.com\n5:org-2", age=86400)
        own = self.card(age=0, status="no-data", source="none", note="nothing yet")
        self.keep(120, week=[45, self.week])
        for cards in ((own, other), (other, own)):
            shown = self.shown(*cards)
            self.assertEqual(shown[cards.index(other)], other)
            mine = shown[cards.index(own)]
            self.assertEqual((self.used(mine), mine["status"], mine["note"]), ([("7d", 45)], "ok", None))
        # A profile's own folder, with its own reading.
        self.keep(120, week=[60, self.week], CLAUDE_CONFIG_DIR=str(work))
        shown = self.shown(own, dict(other, account=ACCOUNT), CLAUDE_CONFIG_DIR=str(work))
        self.assertEqual((shown[0], self.used(shown[1])), (own, [("7d", 60)]))
        self.assertEqual(len(list(self.cache.glob("claude-live-*.json"))), 2)

    def test_an_account_not_listed_gets_a_card(self):
        self.keep(120, week=[45, self.week])
        other = self.card(self.window("7d", 10, self.week), home=self.home / "work",
                          profileId="work", account="13:b@example.com\n5:org-2")
        report = self.collect(self.report(other))
        self.assertEqual(report["providers"][0], other)
        self.assertEqual(self.used(report["providers"][1]), [("7d", 45)])
        self.assertNotEqual(report["providers"][1]["providerId"], other["providerId"])
        self.assertEqual([m["index"] for m in report["displayGroups"][0]["members"]], [0, 1])

    def test_a_new_card_comes_before_the_other_providers(self):
        self.keep(120, week=[45, self.week])
        codex = {"providerId": "codex", "family": "codex", "label": "Codex", "windows": []}
        group = {"family": "codex", "label": "Codex", "members": [{"index": 0, "alsoIn": []}]}
        report = self.collect(dict(self.report(), limitPercent="used", providers=[codex], displayGroups=[group]))
        self.assertEqual(report["displayGroups"], [
            {"family": "claude", "label": "Claude", "members": [{"index": 1, "alsoIn": []}]}, group])
        self.assertEqual(report["providers"][1]["windows"][0]["displayPercent"], 45)

    def test_never_another_accounts_card(self):
        self.keep(120, week=[45, self.week])
        window = self.window("7d", 10, self.week)
        for card in (self.card(window, account="13:b@example.com\n5:org-2"),
                     self.card(window, sameAccountAs="work"),
                     self.card(window, home=self.home / "work", profileId="work")):
            self.collect(self.report(card))
            self.assertTrue(self.same)
        self.assertEqual(self.used(self.shown(self.card(window, account="", age=600))[0]), [("7d", 45)])

    def test_other_accounts_have_other_readings(self):
        self.keep(120, week=[45, self.week])
        self.write(self.settings(login=dict(LOGIN, accountUuid="uuid-2", emailAddress="b@example.com")))
        self.plan_only_fails()
        self.collect()
        self.assertTrue(self.same)

    def test_accounts_that_differ_only_in_their_id(self):
        for shared in ({"emailAddress": "user@example.com", "organizationUuid": "org-1"}, {}):
            with self.subTest(shared):
                self.settle()
                shutil.rmtree(self.cache, ignore_errors=True)
                (self.home / "runs").unlink(missing_ok=True)
                first, second = (dict(shared, accountUuid=i) for i in ("uuid-1", "uuid-2"))
                self.plan_only_fails()
                self.write(self.settings(login=first))
                self.in_module("p = c.live_file(login); p.write_text(sys.argv[1]);"
                               "p.with_suffix('.attempt').write_text(sys.argv[2]); c.pause(p, 3600)",
                               json.dumps({"at": self.now - 120, "windows": {"7d": [45, self.week]}}), str(self.now))
                self.write(self.settings(login=second))
                self.collect()
                self.assertTrue(self.same)  # not the first one's reading
                self.settle()
                self.assertEqual(len(self.runs()), 1)  # nor its attempt or pause
                self.write(self.settings(login=first))
                self.assertEqual(self.used(self.shown()[0]), [("7d", 45)])
                self.settle()
                self.assertEqual(len(self.runs()), 1)

    def plan_only_fails(self):
        (self.home / "plan").write_text(json.dumps({"output": "", "settings": None}))


if __name__ == "__main__":
    unittest.main()
