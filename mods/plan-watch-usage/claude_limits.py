"""Let Claude Code refresh its own plan limits, also where no session runs.

`claude -p /usage` renews the usage figure Claude Code saves in its settings
file, without a model or tokens. What it prints doesn't say how old the figure
is: offline it repeats the last one. So the printed text only confirms the
reading. The figures, resets and time come from the file, and nothing else of
it is kept or passed on.

collect.py imports this for the panel, and starts it for a refresh:
    python3 claude_limits.py --refresh /path/to/claude
"""
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True  # a new file here would make Herdr reload the panel
import collect  # noqa: E402
import statusline  # noqa: E402

INTERVAL = 300
TIMEOUT = 30  # seconds for a run that takes about four
GRACE = 3  # seconds to remove its session file when it is stopped
DAY = 86400  # the pause after a model answered, which costs tokens
HANG = 1800  # the pause after a run without an end, which may have been a model too
STALE = 1800
SAME = 300  # seconds between two resets of one window
WINDOWS = {"5h": ("five_hour", 300), "7d": ("seven_day", 10080)}
ASK = ["-p", "/usage", "--setting-sources", "", "--strict-mcp-config",
       "--no-session-persistence", "--output-format", "json"]
SOURCE = "claude /usage"
FILE_SOURCE = "claude.json cachedUsageUtilization"  # usagebar's name for the saved figure
WEEK = re.compile(r"^Current week \(all models\): (\d{1,3}(?:\.\d+)?)% used\b", re.MULTILINE | re.ASCII)
RESET = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d)", re.ASCII)


def signed_in(settings):
    login = settings.get("oauthAccount")
    if isinstance(login, dict) and login.get("accountUuid") and isinstance(login["accountUuid"], str):
        return login
    return None


def live_file(login):
    """Where this config folder and account's reading is kept, beside the status line's.
    That file goes by address and organization, which two accounts can share or lack."""
    path = statusline.account_file(login)
    key = json.dumps([path.name, login["accountUuid"]])
    return path.with_name(f"claude-live-{hashlib.sha256(key.encode()).hexdigest()[:16]}.json")


# The refresh, in its own process.

def environment():
    """Without what ties the run to a terminal or a session, or it would count as theirs."""
    env = {k: v for k, v in os.environ.items() if not k.startswith(("HC_", "CLAUDECODE"))}
    env["DISABLE_AUTOUPDATER"] = "1"
    return env


def ask(binary):
    with collect.cli([binary, *ASK], cwd=collect.CACHE, env=environment(),
                     stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
        try:
            output, _ = proc.communicate(timeout=TIMEOUT)
        except subprocess.TimeoutExpired:
            # Killed at once, it would leave its session file behind.
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.communicate(timeout=GRACE)
            except (OSError, subprocess.TimeoutExpired):
                pass
            raise
        return proc.returncode, output


def reset_time(value):
    match = RESET.fullmatch(value)
    at = datetime.fromisoformat(match[1] + match[3].replace("Z", "+00:00"))
    return round(at.timestamp() + float(match[2] or 0))


def window(saved, at, minutes):
    """[used, reset] of a saved window. Raises when it can't be right."""
    used = saved["utilization"]
    if not collect.number(used, 100):
        raise ValueError("not a percentage")
    if saved["resets_at"] is None and used == 0:  # not started yet
        return [0, 0]
    reset = reset_time(saved["resets_at"])
    if not at < reset <= at + minutes * 60 + SAME:
        raise ValueError("not a reset of this window")
    return [round(used), reset]


def reading(result, settings, now):
    """(time, windows) when the run and the saved figure agree. Raises otherwise."""
    if (result["type"], result["subtype"], result["is_error"]) != ("result", "success", False):
        raise ValueError("the run failed")
    if type(result["num_turns"]) is not int or result["num_turns"]:
        raise ValueError("not a local answer")
    saved = settings["cachedUsageUtilization"]
    if saved["accountUuid"] != settings["oauthAccount"]["accountUuid"]:
        raise ValueError("another account")
    if not collect.number(saved["fetchedAtMs"], now * 1000):
        raise ValueError("not a past time")
    at, limits = saved["fetchedAtMs"] / 1000, saved["utilization"]
    windows = {"7d": window(limits["seven_day"], at, WINDOWS["7d"][1])}
    if limits.get("five_hour") is not None:
        windows["5h"] = window(limits["five_hour"], at, WINDOWS["5h"][1])
    printed = float(WEEK.search(result["result"])[1])
    if abs(printed - limits["seven_day"]["utilization"]) > 1:
        raise ValueError("the text and the file disagree")
    return at, windows


def pause(store, seconds):
    store.with_suffix(".wait").write_text(str(time.time() + seconds))


def paused(store, now):
    try:
        return now < float(store.with_suffix(".wait").read_text()) <= now + DAY
    except (OSError, ValueError):
        return False


def refresh(binary):
    login = signed_in(statusline.claude_settings())
    if not login:
        return
    store = live_file(login)
    if paused(store, time.time()):  # the account can have changed since the panel looked
        return
    try:
        code, output = ask(binary)
    except subprocess.TimeoutExpired:
        pause(store, HANG)
        return
    result = json.loads(output)
    turns = result.get("num_turns")
    if type(turns) in (int, float) and turns > 0:
        pause(store, DAY)
        return
    settings = statusline.claude_settings()
    after = signed_in(settings)
    if code or not after or after["accountUuid"] != login["accountUuid"] or live_file(after) != store:
        return
    at, windows = reading(result, settings, time.time())
    if at > collect.kept(store).get("at", 0):
        collect.keep(store, at, windows)


# The panel's report.

def add(report, now):
    """Put the account's last reading in the report, and start a refresh when one is due."""
    login = signed_in(statusline.claude_settings())
    binary = collect.find("claude")
    if not login or not binary:
        return
    store = live_file(login)
    data = collect.kept(store)
    if not paused(store, now):
        collect.refresh_when_due(store.with_suffix(".attempt"), INTERVAL, data.get("at", 0),
                                 [__file__, "--refresh", binary])
    if data:
        merge(report, data, login, now)


def account_name(login):
    """The account as usagebar writes it, "" when it can't tell."""
    parts = [login.get("emailAddress"), login.get("organizationUuid")]
    if not all(isinstance(p, str) and p for p in parts):
        return ""
    return "\n".join(f"{len(p.encode())}:{p}" for p in parts)


def own_card(report, login):
    """(index, card) for this config folder and account, a new card when neither is
    listed. None when the folder's card is another account's or folded into another,
    or when the account is already listed under another folder."""
    providers, home, account = report["providers"], statusline.config_folder(), account_name(login)
    cards = [(i, p) for i, p in enumerate(providers) if p.get("family") == "claude"]
    for index, card in cards:
        if (Path(card["home"]).expanduser().resolve() == home if card.get("home")
                else card.get("profileId") in (None, "", "claude")):
            if card.get("sameAccountAs") or card.get("account") not in (None, "", account):
                return None
            return index, card
    if account and any(card.get("account") == account for _, card in cards):
        return None
    taken = {p.get("providerId") for p in providers}
    card = dict(providerId="claude-live" if "claude" in taken else "claude", family="claude",
                label=collect.LABEL["claude"], identity=str(home), home=str(home), windows=[])
    providers.append(card)
    return len(providers) - 1, card


def status_line_state(login, now):
    """The limits statusline.py sends for this account and their reply time, or ({}, None)."""
    if not account_name(login):  # accounts without a name share that file
        return {}, None
    try:
        with open(statusline.account_file(login), encoding="utf8") as handle:
            statusline.locked(handle)  # it writes in place
            state = json.loads(handle.read())
        if collect.number(state["reply_at"], now):
            return statusline.usable(state["rate_limits"], now), state["reply_at"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {}, None


def time_of(shown, tag, card, state):
    """When the figure in this window was right, None when nobody knows. The card's own
    time only says when usagebar got it, and idle sessions keep sending old ones."""
    if card.get("source") == FILE_SOURCE:
        return card["fetchedAtMs"] / 1000
    limits, replied = state
    sent = limits.get(WINDOWS[tag][0])
    if (sent and abs(sent["used_percentage"] - shown["usedPercentage"]) < 0.01
            and abs((sent.get("resets_at") or 0) - (shown.get("resetsAt") or 0)) <= 1
            # A reply after usagebar got the figure can't be where it came from.
            and replied <= (card.get("fetchedAtMs") or replied * 1000) / 1000):
        return replied
    return None


def merge(report, data, login, now):
    """Use each window of the reading that is newer than the card's, and give the card
    the time of the oldest figure it then shows."""
    show_used, at = report.get("limitPercent") == "used", data["at"]
    rows = {tag: collect.row("anthropic", tag, data, show_used, now)
            for tag, (_, reset) in data["windows"].items() if not reset or reset > now}
    found = own_card(report, login) if rows else None
    if not found:
        return
    index, card = found
    state = status_line_state(login, now)
    received = (card.get("fetchedAtMs") or 0) / 1000
    windows, times, ours = [], [], False
    for shown in card.get("windows") or []:
        tag = collect.window_tag("anthropic", shown)
        if not tag:  # a limit the reading doesn't cover
            windows.append(shown)
            times.append(min(at, received))
            continue
        known = time_of(shown, tag, card, state)
        # Without a reply time, it is still no newer than when usagebar got it.
        newer = at > (received if known is None else known)
        row = rows.pop(tag, None)
        if not row:
            if newer and tag not in data["windows"]:
                continue  # the account no longer has this limit
        else:
            used, reset = data["windows"][tag]
            later = reset - (shown.get("resetsAt") or 0)
            if known is None and not newer:
                # Usage only climbs within a window.
                newer = later > SAME or (later >= -SAME and used >= shown["usedPercentage"])
            if newer:
                same = used == round(shown["usedPercentage"]) and (abs(later) <= SAME or not used)
                # The same figure keeps usagebar's row, with its run-out warning.
                windows.append(shown if same else {**shown, **row, "id": shown.get("id") or row["id"],
                                                   "tag": shown.get("tag") or tag})
                times.append(at)
                ours = True
                continue
        if known is None and now - at >= STALE:
            return  # refreshes have been failing: such a reading can't date newer figures
        windows.append(shown)
        # Not older than the reading, or the reading would have replaced it.
        times.append(at if known is None else known)
    if all(moment <= at for moment in times):
        for tag, row in rows.items():
            windows.insert(0 if tag == "5h" else len(windows), row)
            times.append(at)
            ours = True
    if not times:
        return
    stamp = min(times)
    age = int((now - stamp) / 60)
    card.update(windows=windows, fetchedAtMs=round(stamp * 1000),
                status="stale" if age >= STALE / 60 else "ok",
                staleMinutes=age if age >= STALE / 60 else None)
    if ours:
        card.update(note=None, inUse=True, source=SOURCE)
        collect.display(report, "claude", index, 0)


if __name__ == "__main__":
    try:
        refresh(sys.argv[2])
    except Exception:
        pass  # no reading: the panel shows what it had
