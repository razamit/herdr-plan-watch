"""Status bar for Claude Code: session, context, cost and plan limits.

    [Opus high] weather-app | main | Hourly forecast
    [####------] 42% 84k/200k | Σ 134k (1a) | $1.5000
    Claude      7d 42% pace: -20% 4d 7h   |  5h 66% pace: +16% 2h 30m
    Antigravity 7d 17% pace: -19% 2d 12h  |  5h 88% pace: +20% 3h 22m
    Codex       7d 54% pace: -16% 4d 20h

Reads Claude Code's status line JSON on stdin. The Codex and Antigravity
rows come from the readings collect.py keeps, which refresh in the
background, so the bar never waits for the network. It can't see which
panes are open, so it covers every provider in usagebar's list. The Claude
row shows the account's newest limits, whichever session they came from,
and the bar passes those on to usagebar, both through statusline.py. Every
part is optional: what is missing is left out.
"""
import glob
import json
import os
import re
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True  # a new file here would make Herdr reload the panel
import collect  # noqa: E402
import statusline  # noqa: E402

CYAN, GREEN, YELLOW, RED, DIM, RESET = (
    f"\033[{code}m" for code in (36, 32, 33, 31, 2, 0))
ANSI = re.compile(r"\033\[[0-9;]*m")
# In the order shown. 5h is last because not every plan has one.
WINDOWS = {"7d": ("seven_day", 10080), "5h": ("five_hour", 300)}
# What a request sent: fresh input, the cached prefix and what it added to the
# cache. Its output is part of the next request's input.
CONTEXT_KEYS = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")


def part(data, name):
    value = data.get(name)
    return value if isinstance(value, dict) else {}


def number(value):
    return value if isinstance(value, (int, float)) else 0


def tokens(count):
    if count >= 1_000_000:
        return f"{count / 1_000_000:.1f}M"
    return f"{count / 1_000:.0f}k" if count >= 1_000 else str(int(count))


def branch_of(folder):
    try:
        done = subprocess.run(["git", "-C", folder, "branch", "--show-current"], timeout=2,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        return done.stdout.decode("utf8", "replace").strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def peak_context(chunk):
    """The largest context in a slice of a transcript."""
    peak = 0
    for line in chunk.splitlines():
        if b'"usage"' not in line:
            continue
        try:
            usage = json.loads(line)["message"]["usage"]
            peak = max(peak, sum(usage.get(k) or 0 for k in CONTEXT_KEYS))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    return peak


def session_total(transcript, session, current):
    """(tokens, agents) for the whole session: the main context at its fullest,
    plus every subagent's. Reads only what was added since the last redraw."""
    transcript = transcript if isinstance(transcript, str) else ""
    base = transcript[:-6] if transcript.endswith(".jsonl") else transcript
    paths = sorted(glob.glob(os.path.join(glob.escape(base), "subagents", "*.jsonl"))) if base else []
    key = "".join(c for c in str(session or os.path.basename(base)) if c.isalnum() or c == "-")
    store = os.path.join(tempfile.gettempdir(), f"plan-watch-tokens-{key}.json") if key else None
    before = statusline.load(store) if store else {}
    agents = dict(part(before, "agents"))
    main = max(number(before.get("main")), current)
    total = main
    for path in paths:
        offset, peak = agents.get(path) or (0, 0)
        try:
            with open(path, "rb") as handle:
                if handle.seek(0, os.SEEK_END) < offset:  # rewritten: start over
                    offset, peak = 0, 0
                handle.seek(offset)
                chunk = handle.read()
            whole = chunk[:chunk.rfind(b"\n") + 1]  # the last line may still be growing
            offset, peak = offset + len(whole), max(peak, peak_context(whole))
        except OSError:
            pass
        agents[path] = [offset, peak]
        total += peak
    now = {"main": main, "agents": agents}
    if store and now != before:
        try:
            with tempfile.NamedTemporaryFile("w", dir=os.path.dirname(store), delete=False) as tmp:
                json.dump(now, tmp)
            os.replace(tmp.name, store)
        except OSError:
            pass
    return total, len(paths)


def limit_cells(used, reset, minutes, now):
    """Remaining, pace against an even spend, and time to the reset."""
    used = int(used)
    color = RED if used >= 90 else YELLOW if used >= 70 else GREEN
    cells = [f"{color}{100 - used}%{RESET}", "", ""]
    if reset and reset > now:
        left = int(reset - now) // 60
        if left <= minutes:
            pace = (minutes - left) * 100 // minutes - used
            cells[1] = f"pace: {GREEN if pace >= 0 else RED}{pace:+d}%{RESET}"
        cells[2] = f"{DIM}{collect.countdown(left)}{RESET}"
    return cells


def age_note(at, now):
    age = int(now - at) // 60
    return f" {DIM}(as of {collect.countdown(age)} ago){RESET}" if age >= 30 else ""


def claude_row(status, replied, now):
    cells = {}
    for tag, (name, minutes) in WINDOWS.items():
        window = part(part(status, "rate_limits"), name)
        if window:
            cells[tag] = limit_cells(window["used_percentage"], window.get("resets_at"), minutes, now)
    return ("Claude", cells, age_note(now if replied is None else replied, now)) if cells else None


def cached_row(family, now):
    data = collect.snapshot(family, now)  # starts a refresh in the background when due
    cells = {}
    for tag, (used, reset) in ((data or {}).get("windows") or {}).items():
        if tag in WINDOWS and (not reset or reset > now):
            # An untouched window has no real countdown yet.
            cells[tag] = limit_cells(used, reset if used else 0, WINDOWS[tag][1], now)
    if not cells:
        return None
    return collect.LABEL[family], cells, age_note(data["at"], now)


def limit_rows(status, replied, now):
    rows = [claude_row(status, replied, now)]
    try:
        # The provider list in usagebar's config also decides here.
        os.environ["HERDR_PLUGIN_CONFIG_DIR"] = statusline.settings()[1]
        wanted = collect.allowed({"filter": "all"}, [])
    except Exception:
        wanted = set()
    for family in ("agy", "codex"):
        try:
            rows.append(cached_row(family, now) if family in wanted else None)
        except Exception:
            continue
    return [row for row in rows if row]


def table(rows):
    """The rows lined up. Each row's limits close up, so a missing one leaves no gap."""
    def width(text):
        return len(ANSI.sub("", text))

    name_width = max((width(name) for name, _, _ in rows), default=0)
    lines = [name.ljust(name_width) for name, _, _ in rows]
    slots = [[] for _ in rows]
    for tag in WINDOWS:
        used = [cells[tag] for _, cells, _ in rows if tag in cells]
        widths = [max(map(width, column)) for column in zip(*used)]
        for slot, (_, cells, _) in zip(slots, rows):
            if tag not in cells:
                continue
            gaps = [" " * (w - width(cell)) for cell, w in zip(cells[tag], widths)]
            slot.append(" ".join([tag] + [
                gap + cell if n == 0 else cell + gap
                for n, (cell, gap, w) in enumerate(zip(cells[tag], gaps, widths)) if w]))
    for n in range(max(map(len, slots), default=0)):
        slot_width = max(width(slot[n]) for slot in slots if n < len(slot))
        for i, slot in enumerate(slots):
            if n < len(slot):
                lines[i] += ("  |  " if n else " ") + slot[n] + " " * (slot_width - width(slot[n]))
    return [line.rstrip() + note for line, (_, _, note) in zip(lines, rows)]


def head(status):
    model = part(status, "model")
    badge = " ".join(str(t) for t in (model.get("display_name") or model.get("id") or "Claude",
                                      part(status, "effort").get("level")) if t)
    folder = str(part(status, "workspace").get("current_dir") or status.get("cwd") or os.getcwd())
    line = f"{CYAN}[{badge}]{RESET} {os.path.basename(folder)}"
    branch = branch_of(folder)
    if branch:
        line += f" | {GREEN}{branch}{RESET}"
    if status.get("session_name"):
        line += f" | {DIM}{status['session_name']}{RESET}"
    return line


def context(status):
    window = part(status, "context_window")
    used = int(number(window.get("used_percentage")))
    count = number(window.get("total_input_tokens")) + number(window.get("total_output_tokens"))
    size = number(window.get("context_window_size"))
    color = RED if used >= 90 else YELLOW if used >= 70 else GREEN
    filled = min(10, max(0, used // 10))
    line = f"{color}[{'#' * filled}{'-' * (10 - filled)}]{RESET} {used}%"
    if count:
        line += f" {DIM}{tokens(count)}{'/' + tokens(size) if size else ''}{RESET}"
    total, agents = session_total(status.get("transcript_path"), status.get("session_id"), count)
    if total:
        line += f" | {DIM}Σ {tokens(total)}{f' ({agents}a)' if agents else ''}{RESET}"
    return line + f" | {YELLOW}${number(part(status, 'cost').get('total_cost_usd')):.4f}{RESET}"


def main():
    try:
        status = json.loads(sys.stdin.buffer.read())
    except ValueError:
        return 0
    if not isinstance(status, dict):
        return 0
    now = time.time()
    # The limits are the account's, so an idle session shows the newest ones too.
    replied = statusline.use_newest(status, now)
    lines = []
    for block in (lambda: [head(status)], lambda: [context(status)],
                  lambda: table(limit_rows(status, replied, now))):
        try:
            lines += block()
        except Exception:  # a part that fails must not take the others with it
            continue
    sys.stdout.buffer.write("".join(line + "\n" for line in lines).encode("utf8", "replace"))
    sys.stdout.flush()
    try:
        statusline.send(status, quiet=True)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
