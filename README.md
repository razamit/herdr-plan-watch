# Plan Watch

A [Herdr](https://herdr.dev) layout for macOS. Open **Usage** with
**Ctrl+Shift+U** to see plan limits, reset times and a red warning when
a limit may run out early. Codex also shows available free resets.

The sidebar is one list: each space with its agents under it, joined to
it by a line. Click the arrow to open or close a space. A closed space
still tells you what is going on inside: a red mark when an agent needs
you, a dot when one is done, a spinner when one is working, with a
number when there is more than one. The number after the name is how
many agent sessions it has.

Two buttons above the list act on all of it. One opens or closes every
space. The other sorts by activity: spaces that need you come first, then
the ones that are working or done but not looked at yet, then the quiet
ones. In each group the latest to start is on top. Finishing by itself
moves nothing. A finished space drops once you look at it. Sorting is on at
first. Turn it off to keep your own order and drag spaces around.

The bottom of Usage shows this computer and every machine added to Herdr:
how many agent sessions are open and working on each, how much memory and
CPU they use, and the three heaviest of all. A session turns yellow at
10 GB, or at a quarter of its machine's memory when that is less, and names
the program that holds most of it. Click a session to go to it. Its space
is shown when the title alone does not tell sessions apart. With another
machine added, each connected machine's row in the sidebar has its count too.

Under each computer is how many of each model are working right now, such as
Opus 15, Astra 2 and Neon 1. It counts sessions, helpers in a terminal of
their own and sub-agents inside a session. What is done, idle or waiting for
you does not count, and neither do background shells. A Claude session whose
model cannot be found shows as Claude, another program without a known model
by its own name.

Click a provider's title row in the Full view, or the memory and CPU title
in either view, to close that part. Its key figures stay on one row, and
Usage remembers what you closed.

A session includes all it started, also a server that kept running after
its shell ended. Such a program counts until its session closes. The
figures are estimates, since memory that programs share is counted in each.

Hover over a space or folder to open it in Finder. The button beside a
file opens it in its default app. The tab strip follows the active tab.

![Plan Watch](preview.png)

## Requirements

- Herdr desktop for macOS.
- [usagebar from senna-lang](https://github.com/senna-lang/herdr-agent-usage).
  To build just the binary, download the v0.5.33 source and run
  `bash bin/ensure-binary.sh --build "$HOME/.local/bin/usagebar"` from
  its root with Go 1.26 or later. Skip this if you already have usagebar.
- Python 3.9 or later for the extra readings. Without it, the panel
  uses usagebar directly.
- Optional signed-in Claude Code, Codex and Antigravity CLIs for live
  readings.
  The first refresh runs in the background. Open **All** to see configured
  accounts without open panes.

## Add the layout

1. Review the [recipe](RECIPE.md) and files. Copy [the layout](layouts/plan-watch.json)
   to `~/.config/herdr-app/layouts/` and the five folders in [mods](mods/)
   to `~/.config/herdr-app/mods/`. Use your Herdr app home if you moved it.
   Keep existing files if a name conflicts.
2. Merge [the shortcut](keys.json) into your Herdr app home's `keys.json`.
   Check terminal and global shortcuts for conflicts.
3. Press **Ctrl+Shift+L** and choose **Plan Watch**. Use the same picker
   to return to your previous layout.

### How the Claude limits stay current

The limits belong to your account, so work on another computer counts too.
While Usage refreshes, the panel has Claude Code renew them at most every
five minutes, in the background. It runs `claude -p "/usage"`, which uses no
tokens. This needs Claude Code signed in with a Claude plan on this
computer, but no open session. There is nothing to set up.

The figures and their time come from the usage figure that Claude Code
saves in its settings file, `.claude.json`. Offline, that figure stays the
same and the panel shows its real age. A five-hour bar appears only when
your plan has that limit. The panel never replaces a newer figure with an
older one, and never mixes accounts.

Anthropic does not document this command for scripts, so an update of Claude
Code may break it. The panel then keeps the last good reading, with its
age, until usagebar has a newer one or the limit resets. If a run ever reaches a model, the panel waits
a day before it tries again.

### Filter old figures from the status line (optional)

usagebar also learns the Claude limits from Claude Code's status line. Each
session sends them on every redraw, and an idle one sends old figures that
replace newer ones. `mods/plan-watch-usage/statusline.py` sits in between.
It remembers the limits of the newest reply and makes every session send
those. A limit reset in the middle of a window still gets through.

1. Back up `~/.claude/settings.json` and look for a `statusLine` entry.
2. If there is none, add one. It shows usagebar's short line, such as
   `5h:66% 7d:42%`. Change the path if you moved your Herdr app home.

   With no settings file yet, or an empty one, this is the whole file:

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "python3 ~/.config/herdr-app/mods/plan-watch-usage/statusline.py"
     }
   }
   ```

   With settings already in the file, add only the `statusLine` part inside
   the outer braces, and put a comma between it and its neighbor. The
   `model` line here stands for what you already have:

   ```json
   {
     "model": "opus",
     "statusLine": {
       "type": "command",
       "command": "python3 ~/.config/herdr-app/mods/plan-watch-usage/statusline.py"
     }
   }
   ```

3. If you already have a status line, leave the entry alone and feed the
   filter from your own script. With `--quiet` it prints nothing and does
   not wait. In a shell script that has read its input into `$input`:

   ```sh
   printf '%s' "$input" | python3 ~/.config/herdr-app/mods/plan-watch-usage/statusline.py --quiet
   ```

   If that script or your settings already run `usagebar statusline`,
   replace that call. Otherwise the old figures still get in.

To undo it, restore the backup. If there was no settings file before,
remove the `statusLine` part.

Each Claude config folder and account has its own newest limits. If you use
more than one folder (`CLAUDE_CONFIG_DIR`), also add a `[[claude.profiles]]`
entry for each, the default one included, to usagebar's `config.toml`.
Without them usagebar keeps a single Claude reading for all. The panel
renews only the folder it runs with itself, normally `~/.claude`.

### Status bar for Claude Code (optional)

`mods/plan-watch-usage/claude_bar.py` draws a fuller status line under
Claude Code. It shows the model and effort, folder, git branch, session
name, context use, cost, and what is left of each plan limit.

```text
[Opus high] weather-app | main | Hourly forecast
[####------] 42% 84k/200k | Σ 134k (1a) | $1.5000
Claude      7d 42% pace: -20% 4d 7h   |  5h 66% pace: +16% 2h 30m
Antigravity 7d 17% pace: -19% 2d 12h  |  5h 88% pace: +20% 3h 22m
Codex       7d 54% pace: -16% 4d 20h
```

`Σ` adds the context of the session's subagents, here one. Pace compares
what you used with spending the limit evenly: below zero means it may run
out early.

It already includes the filter above, so use one or the other. Back up
`~/.claude/settings.json` first. If it has no `statusLine`, add one. This
is the whole file when you have no settings yet:

```json
{
  "statusLine": {
    "type": "command",
    "command": "python3 ~/.config/herdr-app/mods/plan-watch-usage/claude_bar.py"
  }
}
```

In a file with other settings, add only the `statusLine` part, with a comma
between it and its neighbor, as in the second example above.

If it has one, keep it unless you decide to switch. Restoring the backup
brings the old one back. Rows for tools you don't have are left out, and
the bar works without usagebar. The Claude row shows the account's newest
limits, also in a session that has been idle. A limit that has reset since
the last reading is left out, and a reading of 30 minutes or more shows its
age. A ChatGPT plan with only a weekly limit shows only 7d for Codex.

The Codex and Antigravity figures are the ones the Usage panel keeps. The
bar can't tell which panes are open, so it refreshes both in the background
whenever their CLIs are installed, even if you only use Claude. To limit
it, list the providers you want in `~/.config/plan-watch-usage/config.toml`.
The Usage panel follows the same list:

```toml
[ui]
providers = ["claude"]
```

### Update from the first version

The first version had separate Spaces and Agents lists. To move to the
single list:

1. If you made a `local.json`, copy it aside. Replacing the folder in the
   next step would delete it:

   ```sh
   cp ~/.config/herdr-app/mods/plan-watch-usage/local.json ~/plan-watch-local.json
   ```

2. Copy `mods/plan-watch-tree` and `mods/plan-watch-links` to your Herdr
   app home's `mods` folder, and replace `plan-watch-tabs`,
   `plan-watch-files` and `plan-watch-usage` with the new copies. Then put
   your `local.json` back:

   ```sh
   cp ~/plan-watch-local.json ~/.config/herdr-app/mods/plan-watch-usage/local.json
   ```

3. Replace `layouts/plan-watch.json`. If you changed that file, edit it
   instead: point the `spaces` block at `plan-watch-tree`, remove the
   `agents` block and set the sidebar to 380 px.
4. Delete `mods/plan-watch-spaces` and `mods/plan-watch-agents`, unless
   another layout of yours uses them.

The shortcut has not changed. Pinned agents stay pinned. The old sort menu
is gone: agents are listed pinned first, then needs you, done, working and
idle, newest first. In the narrow sidebar the numbered agent buttons are
gone too: each space shows one mark for its most urgent agent, so widen the
sidebar and open the space to pick an agent.

The mods look on PATH and in common install folders, including
`~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`. To override the
defaults, create `mods/plan-watch-usage/local.json` in the app home.
All fields are optional. Use absolute paths for `binary` and `configDir`.

```json
{
  "binary": "/opt/homebrew/bin/usagebar",
  "configDir": "/path/to/usagebar/config",
  "showAccount": false,
  "showPaneShare": false
}
```

The default config folder is `~/.config/plan-watch-usage`. For desktop
notifications set `delivery = "external"` under `[notify]` in its
`config.toml`. Set `showAccount` to `true` to show email addresses in
Usage and its notifications when usagebar supplies them. For the Codex
login line, usagebar also requires `show_email = true` under `[codex]` in
its config. Keep local settings out of shared copies.

## File links in the terminal

Cmd-click a file link in a terminal for a small menu: **Open**, **Show in
Finder** and **Copy path**. Open does what the click did before, so a line
number in the link is not used. A link to a file that is gone shows a short
message. Web links and links from other machines work as they always did.

This is the `plan-watch-links` mod, so copy that folder along with the
others. In a layout of your own, add
`"link_handlers": ["plan-watch-links"]` at the root. Remove that line to
get the plain click back. The mod runs macOS `open`, and `test` for a link
that has no file.

## Programs and data

- Herdr supplies spaces, tabs, agents, foreground process IDs, working
  folders and pane labels. The mods save panel choices locally.
- A shell starts `usagebar collect`, `notify` and `pane-context`. Usagebar
  reads its configuration, local agent state, session logs and caches.
  It can contact providers with existing logins. Usage watches the cache
  files and session folders usagebar reports. Pane context uses local data.
- While Usage is visible, a shell script runs every 15 seconds for the
  memory and CPU of your sessions, here and, through Herdr's own connection,
  on each connected macOS or Linux machine with open sessions. It installs
  and writes nothing there. It asks `hc connect` for the terminals and reads
  the processes with `ps`, on Linux from `/proc`. A second script looks for
  `HC_TERMINAL_ID`, which Herdr sets in its terminals, in the environment of
  processes that no longer have a parent in one. For the models at work, the
  first script takes the `--model` argument of Codex and Antigravity. For
  Claude Code it reads the session's ID in `~/.claude/sessions` and the last
  128 KB of the transcripts of working sessions and sub-agents, for the
  model field of the last answer. For Codex it finds the session's log among
  the files that a working Codex has open, with `lsof` on macOS and in
  `/proc` on Linux. It reads the log's first line, to leave out Codex's
  internal reviewers, and its last 128 KB, for the model of the last turn,
  which counts before the argument. Where those 128 KB hold no model, it
  reads the last 1 MB. Terminal lists, environments, arguments,
  transcripts and logs can hold secrets, so they are filtered on the machine
  they are on, before anything is printed. Only figures, process IDs, program
  names, model names, terminal addresses and sub-agent IDs reach the mod,
  and it saves none of them.
- For OpenCode Go without `OPENCODE_GO_COOKIE`, usagebar may import a
  Chromium session and run macOS `security` to read a Keychain password.
  With `USAGEBAR_ENABLE_GROK_RPC=1`, it can run `grok agent stdio` as a
  billing fallback.
- For collection only, Python runs usagebar and refreshes `codex app-server`,
  `agy usage` and `claude -p "/usage"` in the background. Those CLIs may
  contact their providers. Python checks the provider list in usagebar’s
  config first. The collector makes no network requests itself and reads no
  credentials or session logs. It caches limits, recent samples and reset
  details in the owner-only `~/.cache/plan-watch` folder.
- For Claude, the collector reads two things in Claude Code's settings file,
  `.claude.json`: the saved usage figure with its time, and who is signed in,
  to keep accounts apart. It keeps only percentages, reset times and the time
  of the reading. The file name holds a hash of the config folder and
  account. The `claude` run is stopped after 30 seconds. The panel adds no
  keys or tokens to it. It starts in the cache folder, without your settings
  or MCP servers.
- The optional status line filter reads the end of the session's transcript
  to find the time of the last reply, and the signed-in address and
  organization in Claude Code's own `.claude.json` to keep accounts apart.
  In `~/.cache/plan-watch` it keeps the newest limits and their reply time
  for each config folder and account. The file name holds a hash of those
  two. The address and your messages are never written there. It runs
  `usagebar statusline` and stops it after five seconds.
- The optional status bar runs `git branch`, reads token counts from the
  session's subagent transcripts and keeps the totals in the temporary
  folder. It starts the same background refresh as the Usage panel, for
  every provider in usagebar's list and not only those with open panes.
- The space list uses Herdr's `hc` to list machines and to remove and re-add a
  connection when you choose to reconnect. The space list and Files run Git to
  read repository status. Files lists folders with `sh` or PowerShell on
  Windows hosts and reads files you preview. These operations can run on
  the space's machine. The local buttons run macOS `open`.

## Credits and license

Based on Herdr's built-in panels and senna-lang's Agent Usage v0.5.33.
[Apache 2.0](LICENSE) applies to Plan Watch. See [NOTICE](NOTICE) for
Herdr and MIT credits and [Lucide's license](LICENSE-Lucide.txt) for icons.
