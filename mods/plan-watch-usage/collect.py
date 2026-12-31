"""Run usagebar and supplement its v1 report from local CLI snapshots."""
import copy
import fcntl
import hashlib
import json
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

try:
    import tomllib
except ImportError:  # Python 3.9 and 3.10
    tomllib = None

HOME = Path.home()
CACHE = HOME / ".cache/plan-watch"
FOLDERS = [HOME / p for p in (".local/bin", "bin", ".npm-global/bin", ".volta/bin",
                             ".bun/bin", ".codex/bin", ".antigravity/bin")]
FOLDERS += [Path(p) for p in ("/opt/homebrew/bin", "/usr/local/bin",
                              "/Applications/Codex.app/Contents/Resources",
                              "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin")]
INTERVAL = {"codex": 180, "agy": 600}
LABEL = {"claude": "Claude", "codex": "Codex", "agy": "Antigravity"}
WINDOWS = {"5h": (300, "primary"), "7d": (10080, "secondary")}


def find(name):
    return shutil.which(name) or shutil.which(name, path=os.pathsep.join(map(str, FOLDERS)))


@contextmanager
def cli(argv, **options):
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, start_new_session=True, **options)
    try:
        yield proc
    finally:
        # A wrapper may exit while a worker still owns its pipes.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait()
        for pipe in (proc.stdout, proc.stdin):
            if pipe:
                try:
                    pipe.close()
                except OSError:
                    pass


def run_cli(argv, timeout):
    with cli(argv) as proc:
        output, _ = proc.communicate(timeout=timeout)
        return subprocess.CompletedProcess(argv, proc.returncode, output)


def codex_reply(binary, timeout=8):
    requests = [
        {"id": 0, "method": "initialize",
         "params": {"clientInfo": {"name": "plan-watch", "version": "1"}}},
        {"method": "initialized"},
        {"id": 1, "method": "account/rateLimits/read"},
    ]
    with cli([binary, "app-server"], stdin=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        deadline = time.monotonic() + timeout
        proc.stdin.write(b"".join(json.dumps(r).encode() + b"\n" for r in requests))
        proc.stdin.flush()
        buf = b""
        while (left := deadline - time.monotonic()) > 0:
            if not select.select([proc.stdout], [], [], left)[0]:
                break
            chunk = os.read(proc.stdout.fileno(), 65536)
            if not chunk:
                break
            *lines, buf = (buf + chunk).split(b"\n")
            for line in lines:
                reply = json.loads(line)
                if reply.get("id") == 1:
                    return reply["result"]
        raise TimeoutError("Codex did not return limits")


def codex_limits(binary):
    reply = codex_reply(binary)
    windows = {}
    # Go by length, not slot: a plan with only a weekly limit sends it as primary.
    sent = [reply["rateLimits"].get(slot) or {} for slot in ("primary", "secondary")]
    for tag, (duration, _) in WINDOWS.items():
        for w in sent:
            if w.get("windowDurationMins") == duration and w.get("usedPercent") is not None:
                windows[tag] = [round(w["usedPercent"]), int(w.get("resetsAt") or 0)]
    credits = (reply.get("rateLimitResetCredits") or {}).get("credits") or []
    return windows, [[c.get("title") or "", int(c.get("expiresAt") or 0)]
                     for c in credits if c.get("status") == "available"]


def agy_limits(binary):
    result = run_cli([binary, "--log-file", os.devnull, "usage"], 30)
    result.check_returncode()
    output = result.stdout.decode()
    tags = {"Five Hour Limit Remaining": "5h", "Weekly Limit Remaining": "7d"}
    windows = {}
    for line in output.splitlines():
        fields = [f.strip() for f in line.split("\t")]
        if len(fields) < 3 or fields[0] != "Gemini Models" or fields[1] not in tags:
            continue
        try:
            reset = int(datetime.fromisoformat(fields[3].replace("Z", "+00:00")).timestamp())
        except (IndexError, ValueError):
            reset = 0
        windows[tags[fields[1]]] = [100 - round(float(fields[2].rstrip("%"))), reset]
    return windows, []


def codex_home():
    return Path(os.environ.get("CODEX_HOME") or HOME / ".codex").expanduser().resolve()


def cache_file(name, suffix):
    if name == "codex":
        name += "-" + hashlib.sha256(os.fsencode(codex_home())).hexdigest()[:16]
    return CACHE / (name + "." + suffix)


def number(value, limit):
    return type(value) in (int, float) and 0 <= value <= limit


def valid_cache(data):
    if not isinstance(data, dict) or not number(data.get("at"), time.time()):
        return False
    windows = data.get("windows")
    if not isinstance(windows, dict) or not windows or not windows.keys() <= WINDOWS.keys():
        return False
    for key, values in (("windows", windows.values()), ("samples", data.get("samples", [])),
                        ("credits", data.get("credits", []))):
        if key != "windows" and not isinstance(values, list):
            return False
        for pair in values:
            if not isinstance(pair, list) or len(pair) != 2:
                return False
            a, b = pair
            if key == "samples":
                if not number(a, data["at"]) or not number(b, 100):
                    return False
            elif not number(b, 253402214400) or not (
                    isinstance(a, str) if key == "credits" else number(a, 100)):
                return False
    return True


def cached(name):
    return kept(cache_file(name, "json"))


def kept(path):
    """The reading in this file, {} without a sound one."""
    try:
        data = json.loads(path.read_bytes())
        return data if valid_cache(data) else {}
    except (OSError, ValueError):
        return {}


def keep(path, at, windows, **extra):
    """Save a reading, with the five-hour figures before it for the forecast."""
    old = kept(path)
    samples = []
    if "5h" in windows:
        used, reset = windows["5h"]
        prev, end = old.get("windows", {}).get("5h", [0, None])
        if reset == end and used >= prev:
            samples = [s for s in old.get("samples", []) if at - 1320 <= s[0] < at]
        samples.append([at, used])
    snapshot = dict(at=at, windows=windows, samples=samples[-9:], **extra)
    if not valid_cache(snapshot):
        return
    with tempfile.NamedTemporaryFile("w", dir=CACHE, delete=False) as tmp:
        json.dump(snapshot, tmp)
    os.replace(tmp.name, path)


def refresh(name, binary):
    windows, credits = (codex_limits if name == "codex" else agy_limits)(binary)
    if not windows or any(not 0 <= used <= 100 for used, _ in windows.values()):
        return
    keep(cache_file(name, "json"), time.time(), windows, credits=credits)


def snapshot(name, now):
    binary = find(name)
    if not binary:
        return None
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if CACHE.is_symlink() or CACHE.stat().st_uid != os.getuid():
        raise OSError("Unsafe cache directory")
    CACHE.chmod(0o700)
    data = cached(name)
    refresh_when_due(cache_file(name, "attempt"), INTERVAL[name], data.get("at", 0),
                     [__file__, "--refresh", name, binary])
    return data


def refresh_when_due(marker, interval, at, script):
    """Start this script in the background, unless the last reading or attempt is recent."""
    with marker.open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = time.time()  # after the wait, or another's attempt would lie in the future
        lock.seek(0)
        try:
            last = float(lock.read())
            if not 0 <= last <= now:
                last = 0
        except ValueError:
            last = 0
        if now - max(last, at) < interval:
            return
        lock.seek(0)
        lock.truncate()
        lock.write(str(now))
        lock.flush()
        subprocess.Popen([sys.executable, *script], stdin=subprocess.DEVNULL, start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def countdown(minutes):
    m = int(minutes)
    if m >= 1440:
        return f"{m // 1440}d {m % 1440 // 60}h"
    return f"{m // 60}h {m % 60}m" if m >= 60 else f"{m}m"


def forecast(tag, used, left, samples, now, family):
    if not 0 < used < 100 or left <= 0:
        return None
    if tag == "5h":
        # Allow scheduling jitter for three ten-minute Antigravity readings.
        horizon = 1320 if family == "agy" else 1200
        points = [((t - now) / 60, y) for t, y in samples if now - horizon <= t <= now]
        if len(points) < 3 or points[-1][0] - points[0][0] < 3:
            return None
        mean = sum(x for x, _ in points) / len(points)
        rate = sum((x - mean) * y for x, y in points) / sum((x - mean)**2 for x, _ in points)
    else:
        rate = used / max(720, 10080 - left)
    if rate <= 0 or (100 - used) / rate >= left:
        return None
    minutes = (100 - used) / rate
    return dict(minutesToEmpty=minutes, emptyBeforeReset=True, text="empty in ~" + countdown(minutes))


def row(family, tag, data, show_used, now):
    used, reset = data["windows"][tag]
    duration, slot = WINDOWS[tag]
    remaining = 100 - used
    shown = used if show_used else remaining
    reset = reset if used and reset > now else None
    left = (reset - now) / 60 if reset else 0
    return dict(id=family + ":" + tag, slot=slot, tag=tag, windowMinutes=duration,
                usedPercentage=used, remainingPercent=remaining, displayPercent=shown,
                barFill=shown / 100, band="high" if remaining >= 50 else "mid" if remaining >= 20 else "low",
                resetsAt=reset, resetIn=countdown(left) if reset else "",
                runOut=forecast(tag, used, left, data.get("samples", []), now, family))


def moment(epoch):
    at = time.localtime(epoch)
    clock = time.strftime("%H:%M", at)
    if at[:3] == time.localtime()[:3]:
        return clock
    return f"{time.strftime('%a', at)} {at.tm_mday} {time.strftime('%b', at)} {clock}"


def free_resets(credits, now):
    active = [(title, end) for title, end in credits if not end or end > now]
    if not active:
        return None
    text = f"{len(active)} free reset" + ("s" if len(active) > 1 else "")
    scopes = {m.group() for title, _ in active if (m := re.search(r"\(.+\)", title))}
    if len(scopes) == 1:
        text += " " + scopes.pop()
    dates = [end for _, end in active if end]
    if dates:
        text += (" | first expires " if len(active) > 1 else " | expires ") + moment(min(dates))
    return text


def window_tag(family, w):
    scope = (w.get("scope") or {}).get("id")
    if scope and scope != "gemini":
        return None
    if w.get("id") == "3p-weekly":
        return None
    for tag, (minutes, _) in WINDOWS.items():
        ids = {f"{family}:{tag}", f"{family}:{minutes}m"}
        if family == "agy" and tag == "7d":
            ids.add("gemini-weekly")
        if w.get("id") in ids or (not w.get("id") and
                                  (w.get("tag") == tag or w.get("windowMinutes") == minutes)):
            return tag
    return None


def merge_windows(card, family, rows, stamp):
    original = card.get("windows") or []
    newer = stamp > (card.get("fetchedAtMs") or 0)
    merged = []
    for w in original:
        tag = window_tag(family, w)
        candidate = rows.pop(tag, None)
        if candidate and stamp > (w.get("fetchedAtMs") or card.get("fetchedAtMs") or 0):
            merged.append({**w, **candidate, "id": w.get("id") or candidate["id"],
                           "tag": w.get("tag") or tag})
        else:
            merged.append(w)
    if "5h" in rows:
        merged.insert(0, rows.pop("5h"))
    merged.extend(rows.values())
    card["windows"] = merged
    return newer or not original


def display(report, family, index, place=None):
    """List the card in its family's group. A new group goes to `place`, or last."""
    groups = report.get("displayGroups")
    if isinstance(groups, list) and not any(
            member["index"] == index for group in groups for member in group["members"]):
        group = next((g for g in groups if g["family"] == family), None)
        if group is None:
            group = dict(family=family, label=LABEL[family], members=[])
            groups.insert(len(groups) if place is None else place, group)
        group["members"].append(dict(index=index, alsoIn=[]))


def add_provider(report, family, data, now):
    rows = {}
    for tag, (_, reset) in data["windows"].items():
        if not reset or reset > now:
            rows[tag] = row(family, tag, data, report.get("limitPercent") == "used", now)
    if not rows:
        return
    providers = report["providers"]
    # The implicit Codex profile also has an ID. Match the CLI's home first.
    default_home = codex_home() if family == "codex" else None
    matches = [(i, p) for i, p in enumerate(providers) if p.get("family") == family]
    for index, card in matches:
        if card.get("sameAccountAs"):
            continue
        if family == "agy":
            break
        if card.get("home"):
            if Path(card["home"]).expanduser().resolve() == default_home:
                break
        elif card.get("profileId") in (None, "", "codex"):
            break
    else:
        if matches:
            return
        index = len(providers)
        card = dict(providerId=family, family=family, label=LABEL[family], inUse=True,
                    identity="Gemini models" if family == "agy" else "")
        providers.append(card)
    stamp = int(data["at"] * 1000)
    age = int((now - data["at"]) / 60)
    if age >= 30 and any((w.get("fetchedAtMs") or card.get("fetchedAtMs") or 0) > stamp
                         for w in card.get("windows") or []):
        return
    display(report, family, index)
    if family == "codex":
        card["freeResets"] = free_resets(data.get("credits", []), now)
    if not merge_windows(card, family, rows, stamp):
        return
    card.update(fetchedAtMs=stamp, note=None, inUse=True,
                source="agy usage" if family == "agy" else "codex app-server",
                status="stale" if age >= 30 else "ok", staleMinutes=age if age >= 30 else None)


FAMILIES = {"claude", "codex", "opencode", "grok", "agy", "kilo", "kimi", "devin"}


def legacy_providers(text):
    """Scan just the quota setting on Python versions without tomllib."""
    string = r"""(?:"(?:\\.|[^"\\\n])*"|'[^'\n]*')"""
    # Skip quoted text before looking for comments, tables or assignments.
    multiline = r"""(?:["]{3}.*?["]{3}|[']{3}.*?[']{3})"""
    header = r"\[\[?([^\]\n]+)\]\]?"
    assignment = r"((?:ui[ \t]*\.[ \t]*)?providers)[ \t]*="
    tokens = rf"{multiline}|{string}|#[^\n]*|^[ \t]*(?:{header}|{assignment})"
    section, result = "", None
    gap = r"(?:\s|#[^\n]*)*"
    array = rf"[ \t]*\[{gap}(?:{string}{gap},{gap})*(?:{string}{gap})?\][ \t]*(?:#[^\n]*)?(?:\n|$)"
    for token in re.finditer(tokens, text, re.MULTILINE | re.DOTALL):
        table, key = token.groups()
        if table:
            section = table.strip()
            if section == "ui.providers":
                return []
        elif key and ((section == "ui" and key == "providers") or (not section and "." in key)):
            match = re.compile(array).match(text, token.end())
            if result is not None or not match:
                return []
            result = [m[0][1:-1] for m in re.finditer(string + r"|#[^\n]*", match[0])
                      if not m[0].startswith("#")]
    return list(FAMILIES) if result is None else result


def allowed(report, args):
    if "quotas disabled" in report.get("emptyMessage", ""):
        return set()
    folder = os.environ.get("HERDR_PLUGIN_CONFIG_DIR") or HOME / ".config/plan-watch-usage"
    try:
        text = (Path(folder) / "config.toml").read_text(encoding="utf8")
    except FileNotFoundError:
        text = ""
    ids = (tomllib.loads(text).get("ui", {}).get("providers", list(FAMILIES))
           if tomllib else legacy_providers(text))
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        return set()
    policy = {i.strip().lower() for i in ids}
    if not policy <= FAMILIES:
        return set()
    if report.get("filter") == "all":
        return policy
    if report.get("filter") != "open-panes" or "--panes" not in args:
        return set()
    panes = json.loads(args[args.index("--panes") + 1])
    return policy & {p["agent"].lower() for p in panes}


def enrich(raw, args):
    report = json.loads(raw)
    if report.get("version") != 1 or not isinstance(report.get("providers"), list):
        return raw
    try:
        policy = allowed(report, args)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError):
        return raw
    if not policy:
        return raw
    now = time.time()
    changed = False
    for family in (*INTERVAL, "claude"):
        if family not in policy:
            continue
        try:
            candidate = copy.deepcopy(report)
            if family == "claude":
                sys.dont_write_bytecode = True  # a new file here would make Herdr reload the panel
                import claude_limits
                claude_limits.add(candidate, now)
            elif data := snapshot(family, now):
                add_provider(candidate, family, data, now)
            if candidate != report:
                report, changed = candidate, True
        except Exception:
            continue
    for card in report["providers"]:
        for w in card.get("windows") or []:
            warning = w.get("runOut") or {}
            minutes = warning.get("minutesToEmpty")
            if warning.get("text") and minutes and minutes > 0:
                warning["text"] += " | " + moment(now + minutes * 60)
                changed = True
    return json.dumps(report, allow_nan=False).encode() if changed else raw


def main(args):
    if args[0] == "--refresh":
        refresh(*args[1:])
        return 0
    binary = "usagebar"
    if args[0] == "--binary":
        binary, args = args[1], args[2:]
    program = find(binary)
    if not program:
        print("usagebar not found. Check PATH or local.json.", file=sys.stderr)
        return 127
    try:
        result = run_cli([program, *args], 25)
    except subprocess.TimeoutExpired:
        print("usagebar timed out after 25 seconds", file=sys.stderr)
        return 124
    output = result.stdout
    if not result.returncode and args[0] == "collect":
        try:
            output = enrich(output, args)
        except Exception:
            # An optional provider must never break the original report.
            pass
    sys.stdout.buffer.write(output)
    return result.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
