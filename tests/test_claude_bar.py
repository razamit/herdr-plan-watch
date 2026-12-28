import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

MOD = Path(__file__).resolve().parents[1] / "mods/plan-watch-usage"


class ClaudeBarTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.mod = self.home / "mod"
        self.bin = self.home / "bin"
        self.folder = self.home / "weather-app"
        for path in (self.mod, self.bin, self.folder):
            path.mkdir()
        # The machine's own CLIs must never be found, so only these folders are searched.
        source = (MOD / "collect.py").read_text()
        source = re.sub(r"^FOLDERS \+= .*?\]\n", "", source, flags=re.M | re.S)
        self.assertNotIn("/opt/homebrew", source)
        (self.mod / "collect.py").write_text(source)
        for name in ("statusline.py", "claude_bar.py"):
            shutil.copy(MOD / name, self.mod)
        self.now = int(time.time())

    def fake(self, name, body="import time; time.sleep(15)"):
        path = self.bin / name
        path.write_text("#!" + sys.executable + "\n" + body)
        path.chmod(0o700)

    def reading(self, name, at, windows):
        """What collect.py keeps for a provider."""
        script = ("import sys, json; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]);"
                  "import collect; collect.CACHE.mkdir(mode=0o700, parents=True, exist_ok=True);"
                  "collect.cache_file(sys.argv[2], 'json').write_text(sys.argv[3])")
        data = json.dumps({"at": at, "windows": windows, "credits": [], "samples": []})
        subprocess.run([sys.executable, "-c", script, str(self.mod), name, data],
                       env=self.env(), check=True)

    def env(self):
        return {"HOME": str(self.home), "TMPDIR": str(self.home),
                "PATH": f"{self.bin}:/usr/bin:/bin",
                # Background refreshes must not write here while the test cleans up.
                "PYTHONDONTWRITEBYTECODE": "1"}

    def bar(self, status):
        raw = status if isinstance(status, bytes) else json.dumps(status).encode()
        done = subprocess.run([sys.executable, str(self.mod / "claude_bar.py")], env=self.env(),
                              input=raw, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              cwd=str(self.folder), timeout=20)
        self.assertEqual((done.returncode, done.stderr), (0, b""))
        return re.sub(r"\033\[[0-9;]*m", "", done.stdout.decode()).splitlines()

    def full(self):
        agents = self.home / "session/subagents"
        agents.mkdir(parents=True)
        (agents / "agent-1.jsonl").write_text(json.dumps(
            {"message": {"usage": {"input_tokens": 1000, "cache_read_input_tokens": 49000}}}) + "\n")
        return {
            "model": {"display_name": "Opus"}, "effort": {"level": "high"}, "session_id": "s1",
            "session_name": "Hourly forecast", "workspace": {"current_dir": str(self.folder)},
            "transcript_path": str(self.home / "session.jsonl"), "cost": {"total_cost_usd": 1.5},
            "context_window": {"used_percentage": 42, "total_input_tokens": 80000,
                               "total_output_tokens": 4000, "context_window_size": 200000},
            "rate_limits": {"five_hour": {"used_percentage": 34, "resets_at": self.now + 9030},
                            "seven_day": {"used_percentage": 58, "resets_at": self.now + 370830}},
        }

    def test_full_input_shows_every_part(self):
        subprocess.run(["git", "init", "-q", str(self.folder)], check=True)
        subprocess.run(["git", "-C", str(self.folder), "symbolic-ref", "HEAD", "refs/heads/main"], check=True)
        self.fake("codex")
        self.fake("agy")
        self.fake("usagebar", "import os, sys\nopen(os.environ['HOME'] + '/got', 'w').write(sys.stdin.read())")
        self.reading("codex", self.now - 10, {"5h": [71, self.now + 8130], "7d": [0, self.now + 600000]})
        self.reading("agy", self.now - 2700, {"7d": [83, self.now + 216030]})
        started = time.time()
        lines = self.bar(self.full())
        self.assertLess(time.time() - started, 10, "it never waits for a provider's CLI")
        self.assertEqual(lines[0], "[Opus high] weather-app | main | Hourly forecast")
        self.assertEqual(lines[1], "[####------] 42% 84k/200k | Σ 134k (1a) | $1.5000")
        self.assertRegex(lines[2], r"^Claude      7d  42% pace: -20% 4d 7h   \|  5h 66% pace: \+16% 2h 30m$")
        self.assertRegex(lines[3], r"^Antigravity 7d  17% pace: -19% 2d 12h \(as of 45m ago\)$")
        self.assertRegex(lines[4], r"^Codex       7d 100%\s+\|  5h 29% pace: -16% 2h 15m$")
        self.assertEqual(len({line.index("7d") for line in lines[2:]}), 1, "columns line up")
        self.assertEqual(lines[2].index("5h"), lines[4].index("5h"), "columns line up")
        deadline = time.time() + 10
        while not (self.home / "got").exists() and time.time() < deadline:
            time.sleep(0.05)
        self.assertTrue((self.home / "got").exists(), "the limits also reach usagebar")

    def test_the_total_keeps_the_fullest_context_after_a_compaction(self):
        status = self.full()
        self.bar(status)
        status["context_window"].update(used_percentage=5, total_input_tokens=10000, total_output_tokens=0)
        self.assertIn("5% 10k/200k | Σ 134k (1a)", self.bar(status)[1])

    def test_missing_tools_leave_only_the_claude_row(self):
        self.assertEqual([line.split()[0] for line in self.bar(self.full())[2:]], ["Claude"])

    def test_the_provider_list_and_passed_resets_are_respected(self):
        self.fake("codex")
        self.fake("agy")
        self.reading("codex", self.now - 10, {"5h": [71, self.now + 8000]})
        self.reading("agy", self.now - 10, {"5h": [20, self.now - 60]})
        self.assertEqual([line.split()[0] for line in self.bar({})[2:]], ["Codex"])
        config = self.home / ".config/plan-watch-usage"
        config.mkdir(parents=True)
        (config / "config.toml").write_text('[ui]\nproviders = ["claude"]\n')
        self.assertEqual(self.bar({})[2:], [])

    def test_expired_claude_limits_are_left_out(self):
        status = self.full()
        week, status["rate_limits"]["seven_day"]["resets_at"] = self.now + 370830, self.now - 60
        status["rate_limits"]["five_hour"]["resets_at"] = self.now - 60
        self.assertEqual(self.bar(status)[2:], [])
        status["rate_limits"]["seven_day"]["resets_at"] = week
        self.assertRegex(self.bar(status)[2], r"^Claude 7d 42% pace: -20% 4d 7h$")

    def test_the_claude_row_shows_the_newest_limits_and_their_age(self):
        def reply(status, name, minutes):
            at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(self.now - minutes * 60))
            status["transcript_path"] = str(self.home / name)
            (self.home / name).write_text(json.dumps(
                {"type": "assistant", "timestamp": at, "message": {"model": "claude"}}) + "\n")

        idle = self.full()
        reply(idle, "idle.jsonl", 45)
        self.assertRegex(self.bar(idle)[2], r"^Claude 7d .* 4d 7h  \|  5h 66% .* \(as of 45m ago\)$")
        busy = json.loads(json.dumps(idle))
        busy["rate_limits"]["five_hour"]["used_percentage"] = 50
        reply(busy, "busy.jsonl", 5)
        for status in (busy, idle, {}):
            self.assertRegex(self.bar(status)[2], r"^Claude 7d .* 4d 7h  \|  5h 50% ")

    def test_a_pipe_as_transcript_does_not_hang_the_bar(self):
        status = self.full()
        os.mkfifo(status["transcript_path"])
        started = time.time()
        self.assertEqual(len(self.bar(status)), 3)
        self.assertLess(time.time() - started, 5)

    def test_a_claude_only_provider_list_starts_no_other_cli(self):
        for name in ("codex", "agy"):
            self.fake(name, f"import os; open(os.environ['HOME'] + '/ran-{name}', 'w')")
        config = self.home / ".config/plan-watch-usage"
        config.mkdir(parents=True)
        (config / "config.toml").write_text('[ui]\nproviders = ["claude"]\n')
        status = self.full()
        self.bar(status)
        time.sleep(1)
        self.assertEqual(list(self.home.glob("ran-*")), [])
        (config / "config.toml").unlink()
        self.bar(status)
        deadline = time.time() + 10
        while len(list(self.home.glob("ran-*"))) < 2 and time.time() < deadline:
            time.sleep(0.05)
        self.assertEqual(len(list(self.home.glob("ran-*"))), 2, "without a list, both refresh")

    def test_minimal_input(self):
        self.assertEqual(self.bar({}), ["[Claude] weather-app", "[----------] 0% | $0.0000"])
        nulls = dict.fromkeys(("model", "effort", "cost", "context_window", "rate_limits",
                               "workspace", "transcript_path", "session_id"))
        self.assertEqual(self.bar(nulls), self.bar({}))

    def test_broken_input_prints_nothing_or_what_it_can(self):
        for raw in (b"", b"{oops", b"[]", b"\xff"):
            self.assertEqual(self.bar(raw), [])
        odd = {"model": "x", "rate_limits": {"five_hour": {"used_percentage": "a"}}, "cost": 3,
               "context_window": {"used_percentage": "b"}, "transcript_path": 7}
        self.assertEqual(self.bar(odd), ["[Claude] weather-app", "[----------] 0% | $0.0000"])


if __name__ == "__main__":
    unittest.main()
