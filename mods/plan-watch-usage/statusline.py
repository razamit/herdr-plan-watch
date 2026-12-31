"""Feed usagebar from Claude Code's status line, without letting old limits win.

Claude Code hands its status line the plan limits. An idle session keeps
sending the ones from its last reply, and usagebar keeps whatever arrives
last. Here the limits of the newest reply are remembered, and every session
sends those. A limit reset in the middle of a window still gets through, and
if two sessions finish in the wrong order, the next redraw puts it right.

As the whole status line command, it prints usagebar's own line:
    python3 statusline.py
From another status line script, which passes on the JSON it got, it prints
nothing and doesn't wait for usagebar:
    python3 statusline.py --quiet
"""
import fcntl
import glob
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

sys.dont_write_bytecode = True  # a new file here would make Herdr reload the panel
from collect import CACHE, HOME, cli, find, number  # noqa: E402

TAIL = 2_000_000  # enough of a transcript to hold its last reply
TIMEOUT = 5  # seconds for usagebar
STAMP = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,9})?Z", re.ASCII)


def load(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def epoch(stamp):
    """Seconds for a transcript's timestamp, None when it isn't one."""
    match = STAMP.fullmatch(stamp) if isinstance(stamp, str) else None
    try:
        at = datetime.strptime(match[1], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
        return at.timestamp() + float(match[2] or 0)
    except (TypeError, ValueError):
        return None


def last_reply_time(transcript, now):
    """When this session or a subagent of it last got a reply from Claude, or
    None. Limits arrive with each reply, so this is their age."""
    if not isinstance(transcript, str):
        return None
    base = transcript[:-6] if transcript.endswith(".jsonl") else transcript
    agents = []
    for path in glob.glob(os.path.join(glob.escape(base), "subagents", "*.jsonl")):
        try:
            agents.append((os.stat(path).st_mtime, path))
        except OSError:
            pass
    found = [last_reply_in(path, now) for path in [transcript] + [p for _, p in sorted(agents)[-1:]]]
    return max((at for at in found if at is not None), default=None)


def last_reply_in(transcript, now):
    try:
        # Opening a pipe would wait for its writer.
        with open(transcript, "rb", opener=lambda path, flags: os.open(
                path, flags | os.O_NONBLOCK)) as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode):
                return None
            handle.seek(max(0, info.st_size - TAIL))
            lines = handle.read(TAIL).splitlines()
    except (OSError, ValueError):
        return None
    for line in reversed(lines):
        if b'"assistant"' not in line:
            continue
        try:
            entry = json.loads(line)
            if (entry.get("type") != "assistant"
                    or (entry.get("message") or {}).get("model") == "<synthetic>"):
                continue
        except (ValueError, AttributeError):
            continue
        at = epoch(entry.get("timestamp"))
        if at is None or at <= now:
            return at
    return None


def usable(limits, now):
    """The well-formed windows that haven't started over since."""
    return {name: w for name, w in (limits.items() if isinstance(limits, dict) else ())
            if isinstance(w, dict) and number(w.get("used_percentage"), 1000)
            and (w.get("resets_at") is None or number(w["resets_at"], 253402214400))
            and not 0 < (w.get("resets_at") or 0) <= now}


def is_old(limits, replied, known, newest):
    """Whether these limits are older than the known ones.

    Limits without a reply time never replace ones that have it. When neither
    has, a missing or earlier window, or a lower figure for the same one,
    counts as old, since usage normally only climbs."""
    if newest is not None:
        return replied is None or replied < newest
    if replied is not None:
        return False
    for name, old in known.items():
        if name not in limits:
            return True
        new = limits[name]
        later = (new.get("resets_at") or 0) - (old.get("resets_at") or 0)
        if later < -300 or (later <= 300 and new["used_percentage"] <= old["used_percentage"] - 1):
            return True
    return False


def claude_settings():
    """Claude Code's own file for this config folder: who is signed in, and more."""
    return load(Path(os.environ.get("CLAUDE_CONFIG_DIR") or HOME).expanduser() / ".claude.json")


def config_folder():
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or HOME / ".claude").expanduser().resolve()


def account_file(login=None):
    """Where the newest limits of this Claude config folder and account are kept."""
    login = claude_settings().get("oauthAccount") if login is None else login
    login = login if isinstance(login, dict) else {}
    account = json.dumps([str(config_folder()), login.get("emailAddress"),
                          login.get("organizationUuid")])
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if CACHE.is_symlink() or CACHE.stat().st_uid != os.getuid():
        raise OSError("Unsafe cache directory")
    CACHE.chmod(0o700)
    return CACHE / f"claude-{hashlib.sha256(account.encode()).hexdigest()[:16]}.json"


def locked(handle):
    for _ in range(10):
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            time.sleep(0.02)
    return False


def use_newest(status, now):
    """Put the account's newest limits in the status, and remember them when they
    are this session's. Returns when their reply came in, None when unknown."""
    limits = usable(status.pop("rate_limits", None), now)
    replied = last_reply_time(status.get("transcript_path"), now)
    try:
        with open(account_file(), "a+", encoding="utf8") as handle:
            mine = locked(handle)
            # Written in place: a file cut short is unreadable, and replaced by the next call.
            state = load(handle.name)
            known, newest = usable(state.get("rate_limits"), now), state.get("reply_at")
            newest = newest if known and number(newest, now) else None
            if not limits or is_old(limits, replied, known, newest):
                limits, replied = known, newest
            elif mine:
                handle.truncate(0)
                json.dump({"reply_at": replied, "rate_limits": limits}, handle)
    except (OSError, RuntimeError, ValueError):
        pass  # without the file, this session's own limits have to do
    if limits:
        status["rate_limits"] = limits
    return replied


def settings():
    """(usagebar program or None, its config folder), as the panel picks them."""
    local = load(Path(__file__).with_name("local.json"))
    config = (os.environ.get("HERDR_PLUGIN_CONFIG_DIR") or local.get("configDir")
              or str(HOME / ".config/plan-watch-usage"))
    return find(local.get("binary") or "usagebar"), config


def run(program, data):
    """What usagebar prints for the status in this file, nothing when it fails."""
    with cli([program, "statusline"], stdin=data, stderr=subprocess.DEVNULL) as proc:
        shown, _ = proc.communicate(timeout=TIMEOUT)
        return b"" if proc.returncode else shown


def send(status, quiet=False):
    """Pass the status on to usagebar. Quiet leaves that to a detached process."""
    program, config = settings()
    if not program:
        return b""
    os.environ["HERDR_PLUGIN_CONFIG_DIR"] = config
    with tempfile.TemporaryFile() as data:
        data.write(json.dumps(status).encode())
        data.seek(0)
        if not quiet:
            return run(program, data)
        subprocess.Popen([sys.executable, __file__, "--run", program], stdin=data,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
    return b""


def main(args):
    # A status line has nowhere to report a failure, so every one is silent.
    try:
        if args[:1] == ["--run"]:
            run(args[1], sys.stdin)
            return 0
        status = json.loads(sys.stdin.buffer.read())
        if isinstance(status, dict):
            use_newest(status, time.time())
            sys.stdout.buffer.write(send(status, "--quiet" in args))
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
