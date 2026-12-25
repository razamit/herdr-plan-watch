import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

MOD = Path(__file__).resolve().parents[1] / "mods/plan-watch-usage"
OLD, NEW = "2026-01-02T10:00:00.000Z", "2026-01-02T11:00:00.000Z"


class StatusLineTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.addCleanup(self.settle)  # before the folder goes
        self.mod = self.home / "mod"
        self.mod.mkdir()
        for name in ("statusline.py", "collect.py"):
            shutil.copy(MOD / name, self.mod)
        self.cache = self.home / ".cache/plan-watch"
        self.reset = int(time.time()) + 3600
        # Keeps each status it gets, and prints the figure like usagebar does.
        # A file named after a session makes it slow; "hang" and "fail" are for all.
        self.fake("usagebar", """import json, os, sys, time
assert sys.argv[1:] == ['statusline']
home = os.environ['HOME']
if os.path.exists(home + '/hang'):
    time.sleep(60)
status = json.load(sys.stdin)
if os.path.exists(home + '/slow-' + str(status.get('session_id'))):
    time.sleep(1.5)
with open(home + '/got', 'a') as f:
    f.write(json.dumps([status, os.environ['HERDR_PLUGIN_CONFIG_DIR']]) + '\\n')
window = status.get('rate_limits', {}).get('five_hour')
if window:
    print('5h:%d%%' % (100 - window['used_percentage']))
sys.exit(os.path.exists(home + '/fail'))
""")

    def fake(self, name, body):
        path = self.home / name
        path.write_text("#!" + sys.executable + "\n" + body)
        path.chmod(0o700)

    def session(self, name, reply_at, extra=""):
        path = self.home / (name + ".jsonl")
        path.write_text(json.dumps({"type": "assistant", "timestamp": reply_at,
                                    "message": {"model": "claude"}}) + "\n" + extra)
        return str(path)

    def status(self, used, transcript=None, reset=None, session="s"):
        return {"session_id": session, "transcript_path": transcript, "rate_limits": {
            "five_hour": {"used_percentage": used, "resets_at": reset or self.reset}}}

    def settle(self):
        """Wait until nothing of the filter runs in the background."""
        deadline = time.time() + 15
        while True:
            listed = subprocess.run(["ps", "-axo", "command="], stdout=subprocess.PIPE).stdout.decode()
            if not [c for c in listed.splitlines() if str(self.home) in c and "statusline" in c]:
                return
            self.assertLess(time.time(), deadline, "something keeps running")
            time.sleep(0.05)

    def run_line(self, status, *args, **env):
        raw = status if isinstance(status, bytes) else json.dumps(status).encode()
        env = {"HOME": str(self.home), "PATH": str(self.home) + ":/usr/bin:/bin", **env}
        done = subprocess.run([sys.executable, str(self.mod / "statusline.py"), *args], env=env,
                              input=raw, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        self.assertEqual((done.returncode, done.stderr), (0, b""))
        return done.stdout.decode().strip()

    def got(self):
        path = self.home / "got"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def sent(self):
        """The five hour figure usagebar got each time, None without one."""
        return [s.get("rate_limits", {}).get("five_hour", {}).get("used_percentage")
                for s, _ in self.got()]

    def login(self, address, folder=None):
        path = (folder or self.home) / ".claude.json"
        path.write_text(json.dumps({"oauthAccount": {"emailAddress": address}}))

    def test_an_idle_session_sends_and_shows_the_newest_limits(self):
        self.assertEqual(self.run_line(self.status(60, self.session("busy", NEW))), "5h:40%")
        self.assertEqual(self.run_line(self.status(20, self.session("idle", OLD), session="i")), "5h:40%")
        self.assertEqual(self.sent(), [60, 60])
        self.assertEqual(self.got()[1][0]["session_id"], "i", "the rest of its status is its own")

    def test_a_call_without_limits_sends_the_newest_ones(self):
        self.assertEqual(self.run_line({"session_id": "new"}), "")
        self.run_line(self.status(60, self.session("busy", NEW)))
        self.assertEqual(self.run_line({"session_id": "new"}), "5h:40%")
        self.assertEqual(self.sent(), [None, 60, 60])

    def test_a_reset_in_the_middle_of_a_window_gets_through(self):
        self.run_line(self.status(80, self.session("a", OLD)))
        self.assertEqual(self.run_line(self.status(0, self.session("a", NEW))), "5h:100%")
        self.assertEqual(self.run_line(self.status(80, self.session("b", OLD))), "5h:100%")

    def test_limits_without_a_reply_time_cannot_undo_a_reset(self):
        self.run_line(self.status(0, self.session("a", NEW)))
        self.assertEqual(self.run_line(self.status(80, session="cleared")), "5h:100%")
        self.assertEqual(self.sent(), [0, 0])

    def test_a_reply_to_a_subagent_counts_for_its_session(self):
        path = self.session("waiting", OLD)
        (self.home / "waiting/subagents").mkdir(parents=True)
        self.session("waiting/subagents/agent-1", "2026-01-02T12:00:00.000Z")
        self.run_line(self.status(40, self.session("other", NEW)))
        self.assertEqual(self.run_line(self.status(90, path)), "5h:10%")

    def test_a_program_behind_a_wrapper_is_stopped_too(self):
        self.fake("usagebar", """import os, subprocess
child = subprocess.Popen(['/bin/sleep', '60'])
open(os.environ['HOME'] + '/child', 'w').write(str(child.pid))
child.wait()
""")
        self.assertEqual(self.run_line(self.status(5)), "")
        child, deadline = int((self.home / "child").read_text()), time.time() + 3
        with self.assertRaises(ProcessLookupError):
            while time.time() < deadline:
                os.kill(child, 0)
                time.sleep(0.05)

    def test_the_same_reply_is_accepted_again(self):
        path = self.session("a", NEW)
        for used in (30, 31):
            self.run_line(self.status(used, path))
        self.assertEqual(self.sent(), [30, 31])

    def test_only_real_replies_count(self):
        later = "2026-01-02T12:00:00.000Z"
        noise = "\n".join([
            json.dumps({"type": "assistant", "timestamp": later, "message": {"model": "<synthetic>"}}),
            json.dumps({"type": "user", "timestamp": later, "message": {"content": '"assistant"'}}),
            '{"type":"assistant", cut off'])
        self.run_line(self.status(60, self.session("busy", NEW)))
        self.run_line(self.status(20, self.session("idle", OLD, noise)))
        self.assertEqual(self.sent(), [60, 60])

    def test_without_a_reply_time_usage_may_only_climb(self):
        self.login("a@example.test")
        for used in (50, 40, 50, 55):
            self.run_line(self.status(used))
        self.run_line(self.status(70, str(self.home / "missing.jsonl"), self.reset - 1000))
        self.run_line(self.status(10, None, self.reset + 18000))
        self.assertEqual(self.sent(), [50, 50, 50, 55, 55, 10])
        self.login("b@example.test")
        self.run_line(self.status(5))
        self.assertEqual(self.sent()[-1], 5, "another account starts over")

    def test_an_expired_window_is_never_sent(self):
        past = int(time.time()) - 5
        status = self.status(60, self.session("a", NEW), past)
        self.assertEqual(self.run_line(status), "")
        status["rate_limits"]["seven_day"] = {"used_percentage": 30, "resets_at": self.reset}
        self.run_line(status)
        self.assertEqual(self.got()[-1][0]["rate_limits"], {"seven_day": status["rate_limits"]["seven_day"]})
        path, = self.cache.glob("claude-*.json")
        path.write_text(json.dumps({"reply_at": time.time(), "rate_limits": self.status(60, None, past)["rate_limits"]}))
        self.assertEqual(self.run_line({}), "", "one that expired while it was kept")
        self.assertEqual(self.run_line(self.status(10, self.session("b", OLD))), "5h:90%")

    def test_simultaneous_sessions_keep_the_newest_limits(self):
        self.run_line(self.status(1, self.session("first", OLD)))
        calls = []
        for n in range(20):
            at = f"2026-01-02T10:{n * 7 % 20 + 10}:00Z"
            calls.append(subprocess.Popen(
                [sys.executable, str(self.mod / "statusline.py"), "--quiet"], stdin=subprocess.PIPE,
                env={"HOME": str(self.home), "PATH": str(self.home) + ":/usr/bin:/bin"}))
            calls[-1].stdin.write(json.dumps(self.status(n * 7 % 20 + 10, self.session(f"s{n}", at))).encode())
            calls[-1].stdin.close()
        for call in calls:
            self.assertEqual(call.wait(20), 0)
        self.settle()
        self.assertEqual(self.run_line({}), "5h:71%")
        self.assertEqual([p.name for p in self.cache.iterdir() if p.suffix != ".json"], [])

    def test_the_next_redraw_corrects_a_wrong_order(self):
        (self.home / "slow-a").touch()
        self.run_line(self.status(20, self.session("a", OLD), session="a"), "--quiet")
        self.run_line(self.status(60, self.session("b", NEW), session="b"), "--quiet")
        self.settle()
        self.assertEqual(self.sent(), [60, 20], "the older one finished last")
        self.run_line(self.status(20, self.session("a", OLD), session="c"), "--quiet")
        self.settle()
        self.assertEqual(self.sent()[-1], 60)

    def test_a_held_lock_only_skips_remembering(self):
        self.run_line(self.status(20, self.session("a", OLD)))
        path, = self.cache.glob("claude-*.json")
        with open(path) as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            self.assertEqual(self.run_line(self.status(60, self.session("b", NEW))), "5h:40%")
            self.assertEqual(self.run_line({}), "5h:80%")
        self.assertEqual(self.run_line(self.status(60, self.session("b", NEW))), "5h:40%")
        self.assertEqual(self.run_line({}), "5h:40%")

    def test_a_failing_usagebar_shows_nothing_and_loses_nothing(self):
        (self.home / "fail").touch()
        self.assertEqual(self.run_line(self.status(60, self.session("a", NEW))), "")
        (self.home / "fail").unlink()
        self.assertEqual(self.run_line(self.status(20, self.session("b", OLD))), "5h:40%")

    def test_a_stalled_usagebar_is_stopped(self):
        path = self.mod / "statusline.py"
        text = path.read_text()
        self.assertIn("\nTIMEOUT = 5 ", text)
        path.write_text(text.replace("\nTIMEOUT = 5 ", "\nTIMEOUT = 2 "))
        (self.home / "hang").touch()
        status = self.status(60, self.session("a", NEW))
        status["padding"] = "x" * 1_000_000  # more than a pipe holds
        started = time.time()
        self.run_line(status, "--quiet")
        self.assertLess(time.time() - started, 1.5, "quiet doesn't wait")
        self.assertEqual(self.run_line(status), "")
        self.settle()
        self.assertLess(time.time() - started, 10)
        (self.home / "hang").unlink()
        self.assertEqual(self.run_line({}), "5h:40%")

    def test_each_config_folder_and_account_has_its_own_limits(self):
        folders = [self.home / name for name in ("one", "two")]
        for folder in folders:
            folder.mkdir()
            self.login(folder.name + "@example.test", folder)
        one, two = ({"CLAUDE_CONFIG_DIR": str(folder)} for folder in folders)
        self.assertEqual(self.run_line(self.status(60, self.session("a", NEW)), **one), "5h:40%")
        self.assertEqual(self.run_line(self.status(20, self.session("b", OLD)), **two), "5h:80%")
        self.assertEqual(self.run_line({}, **one), "5h:40%")
        self.assertEqual(self.run_line({}), "", "the default folder is a third")
        for path in self.cache.iterdir():
            self.assertNotIn("example.test", path.name + path.read_text())
        self.login("other@example.test", folders[0])
        self.assertEqual(self.run_line(self.status(5, self.session("c", OLD)), **one), "5h:95%")

    def test_bad_stored_values_are_ignored_and_replaced(self):
        idle, busy = self.status(20, self.session("idle", OLD)), self.status(60, self.session("busy", NEW))
        self.run_line(busy)
        self.assertEqual(self.cache.stat().st_mode & 0o777, 0o700)
        path, = self.cache.glob("claude-*.json")
        good = json.loads(path.read_text())
        limits = [{"rate_limits": bad} for bad in (
            "x", {"five_hour": 3}, {"five_hour": {"used_percentage": "x", "resets_at": self.reset}},
            {"five_hour": {"used_percentage": 99, "resets_at": "x"}})]
        times = [{"reply_at": bad} for bad in (
            "unknown", "9999-01-01T00:00:00Z", None, True, [], -1, 1e300, float("nan"))]
        for broken in ["", "{oops", "[]"] + [json.dumps({**good, **bad}) for bad in limits + times]:
            path.write_text(broken)
            self.assertEqual(self.run_line(idle), "5h:80%", broken)
            self.assertEqual(self.run_line({}), "5h:80%", broken)

    def test_a_malformed_reply_time_cannot_block_later_limits(self):
        for at in ("unknown", "2026-13-45T99:00:00Z", "9999-01-01T00:00:00.000Z", 1767351600):
            self.run_line(self.status(20, self.session("odd", at)))
        self.assertEqual(self.run_line(self.status(60, self.session("busy", NEW))), "5h:40%")

    def test_a_pipe_as_transcript_does_not_hang(self):
        os.mkfifo(self.home / "pipe.jsonl")
        started = time.time()
        self.assertEqual(self.run_line(self.status(60, str(self.home / "pipe.jsonl"))), "5h:40%")
        self.assertLess(time.time() - started, 4)

    def test_broken_input_is_silent_and_never_reaches_usagebar(self):
        for raw in (b"", b"{oops", b"[]", b"null", b"\xff\xfe"):
            self.assertEqual(self.run_line(raw), "")
        self.assertEqual(self.got(), [])
        self.assertEqual(self.run_line({"rate_limits": "odd", "transcript_path": 7}), "")

    def test_without_a_usable_cache_folder_its_own_limits_are_sent(self):
        (self.home / ".cache").write_text("in the way")
        self.assertEqual(self.run_line(self.status(60, self.session("a", NEW))), "5h:40%")

    def test_quiet_prints_nothing_and_still_feeds_usagebar(self):
        self.assertEqual(self.run_line(self.status(30, self.session("a", NEW)), "--quiet"), "")
        self.settle()
        self.assertEqual(self.sent(), [30])

    def test_local_json_picks_the_binary_and_config(self):
        os.rename(self.home / "usagebar", self.home / "other")
        (self.mod / "local.json").write_text(json.dumps(
            {"binary": str(self.home / "other"), "configDir": "/sample/config"}))
        self.assertEqual(self.run_line(self.status(30)), "5h:70%")
        self.assertEqual(self.got()[0][1], "/sample/config")
        self.assertEqual(sorted(p.name for p in self.mod.iterdir()),
                         ["collect.py", "local.json", "statusline.py"], "no bytecode is left")


if __name__ == "__main__":
    unittest.main()
