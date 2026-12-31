# Plan Watch

Keep a terminal in the middle, one list of spaces with their agents on
the left, and plan limits one click away on the right. A closed space
still shows whether an agent in it needs you. Open local folders in
Finder from the space list or Files.

![Plan Watch](preview.png)

## What you see

- A 380 px sidebar has a 46 px title area, the space list and a 69 px
  footer. A space row is 30 px: arrow, colored initial, name, session
  count, then the repo or branch when it adds something. Worktree rows are
  28 px and sit under their repo.
- An open space has its agents under it, 30 px each. A thin line runs
  down from the middle of the space's initial and branches to every agent,
  with a rounded corner at the last one. Each row has a program icon, name,
  time since the last change and status. A measured context line makes the
  row 42 px. Sub-agents follow their agent on 26 px rows, joined
  to it by the same line.
- A closed space shows marks at the right edge: a red "!" for needs you, a
  dot for done and a spinner for working, each with a count above one.
  Idle agents add no mark. The tooltip spells out the totals.
- A 42 px tab strip sits above the active terminal. The terminal has
  8 px around it and a 28 px status strip below. Files, Changes and
  Usage share a hidden 368 px right panel.
- Usage ends with a memory and CPU block, above its footer and never
  scrolled. One or two machines get two lines each: name, open and working
  sessions, then a RAM and a CPU bar with their totals. Three or more get
  one line each under RAM and CPU headings. This computer is first. Below
  are the three heaviest sessions of all machines, with the machine's name
  on those from another. A session is yellow from 10 GB, or a quarter of its
  machine's memory when that is less, in the bar too, with a second line for
  the program that holds most of its memory. A row adds its space in gray
  when its title is only the program's name or is shared with another row.
  When another machine is added, the sidebar row of this computer and of every
  connected machine shows its own session count.
- Under each machine, count what works right now by model: a 12 px icon of the
  program, the model's family name in muted text and the number, at 11 px in
  18 px rows that wrap. Count sessions with or without a pane, and sub-agents
  inside a session, also when the session itself is done. Leave out background
  shells and all that is done, idle or blocked. Order: Opus, Sonnet, Fable,
  other Claude models, Claude for an unknown one, Astra, Neon, then other
  programs by name. A machine where nothing works has no such row. With two
  lines for a machine, the spinner stays and the count of working sessions
  goes, unless there are no models to show.
- Take Claude's model from the last answer in the session's transcript, by its
  place in the JSON, since a transcript can quote anything. Read the last
  128 KB, and the last 1 MB only when those hold no answer, as one line can be
  longer than 128 KB. The arguments are only a fallback, as the model can
  change. A working session whose model can't be read keeps the last one known
  for the same program in that terminal.
- Take Codex's model the same way from the last `turn_context` record in the
  session's log. The Codex process keeps its log open, so find it with `lsof`
  on macOS and in `/proc/<pid>/fd` on Linux, and only while Codex works. Limit
  the time `lsof` gets. Internal reviewer sessions are open there too: use only
  a log whose first record has the source `cli` and, where given, the thread
  source `user`. Read only regular files, and of the first record at most
  256 KB. Drop a list that was cut short. Without a log, use the argument.
- Let nothing but a model name that fits a strict pattern out of the script.
  The whole value has to fit: never cut a name out of a path or other text.
- Use Herdr's theme, muted secondary text and the terminal font for
  limit tags. Full shows a six-pixel bar, percent, countdown and local
  reset time per window. Remaining capacity is green, yellow or red.
  Print a projected run-out time in red and free resets in green.
  Dim stale readings. Compact puts each account on one row.
- Each provider in Full, and the memory and CPU block in both views, opens and
  closes from its title row, with an arrow at the right. A closed provider
  shows its name, a mark when an account runs out early or needs a login, and
  small bars for the account closest to its limit. The closed block shows each
  machine's open count and memory. With three or more, or two that do not fit,
  it shows the totals and how many are off or not read, and names a machine
  that has a heavy session in yellow.

## How it behaves

- Click a space or agent to focus it. Right-click a space for its menu.
  The arrow opens and closes a space without selecting it. On the first
  run only the active space is open. Later the saved choice counts.
- Working agents spin, blocked agents show Needs you, done agents show a
  dot and idle agents a ring. By state, list pinned agents first, then needs
  you, done, working and idle, newest first. Pin an agent from its hover button.
- The header has a button that opens all spaces, or closes them when all
  are open. Another sorts by activity within each machine: spaces that need
  you, then working ones together with done ones you haven't looked at,
  then quiet ones. The group follows the marks the row shows. In each group
  the latest to start working or to need you goes first. Finishing leaves
  that time alone, so by itself it moves nothing. Looking at a finished one
  makes it idle, and it drops. Agents inside a space follow the same rule,
  pinned ones first. The start times are saved. The button starts on, in
  the accent color. Turn it off to drag spaces and list agents by state. A
  repo moves together with its worktrees, in the group of its most urgent
  row.
- In a narrow row the Finder button goes first, then the branch, then the
  session count. After that the marks become one, for the most urgent state.
  Below 160 px the list is a rail of initials with that state on the corner.
- Scroll over tabs to switch. Follow the selected tab as labels change.
  Use a shell's folder or an agent's live title. Keep custom names.
  Double-click to rename, drag to reorder and click the plus to add a tab.
- Panel buttons toggle the selected view. Remember it per space.
  Ctrl+Shift+U opens Usage and leaves it open on repeat. Switch between
  Open panes and All, or Full and Compact. Press R there to refresh.
  Clicking a limit notification opens Usage. Everything in it starts open;
  save which parts are closed, by provider and not by position.
- Count live terminals that run an agent, with a pane or without one. Leave
  out plain shells. Each machine says for itself when it has no session open,
  is not connected, is being read for the first time or could not be read.
  Click a session to focus its pane, or to open its terminal when it has none.
- Below 320 px the block drops the word "working" and the sessions' CPU, and
  the models get letters for names. Below 360 px the one-line machines drop
  their bars. In a low panel the limits come first: the sessions go, then each
  machine gets one line, then the models go, then only the closed row is left, without an arrow, and at last it goes too.
- Hover a local space or Files row for its open button. Open folders
  in Finder, reveal app bundles and open files in their default apps.
  The Files header opens the current folder. Clicking a row expands
  a folder or previews text.

## Built from

Use a root row with a sidebar column and a work column. Place shipped
`workspace-chrome` above and below `sidebar-lists` with `footer: true`
below. Put `plan-watch-tree` between them as one block with the id
`spaces`. Its model.js holds the order, the marks and the open spaces
without any Herdr import, so Node can test it. Put `plan-watch-tabs` over
a row with the active tab, shipped `pane` headers and `panel`. End with
`workspace-status`. In the `panel-body` stack use `plan-watch-files`,
shipped `changes` and focusable `plan-watch-usage`. Start on Files.

Use Herdr's spaces, panes, agents, terminals, layout, theme and shared
state. Use run for pane focus, tab actions and layout.select/show/hide,
openOverlay for menus, nextCommand for open-usage and notify for toasts.
Use exec, hc, readTextFile and watchFolder. Keep each mod's SVGs local,
including the Lucide open buttons. Use Herdr's shared chrome icons.

For the block, run one POSIX sh and awk script (reading.js) on each machine
with exec's `on`, and list the machines with `hc machine ls`. It gets each
terminal's first process from `hc connect` (terminal.list) and all processes
from `ps`, on Linux from `/proc`. There CPU is the time used between two
readings; the first takes two samples a second apart. A process belongs to
the nearest session above it. For those without one, take `HC_TERMINAL_ID`
from the process's environment, or from the nearest parent that has it.
load.js does the sums, origin.js the second look and readings.js the runs.

Run usagebar collect in v1 format via Python, with direct fallback.
Run usagebar notify and pane-context directly. Use Codex app-server's
account/rateLimits/read and Antigravity's agy usage for live data.
For Claude run `claude -p "/usage"` (claude_limits.py) with no setting
sources, no MCP servers, no saved session and JSON output. It uses no tokens
and needs Claude Code signed in on that computer. Offline it prints the last
figure without saying so. Take the figures, resets and time from
`cachedUsageUtilization` in Claude Code's `.claude.json`, and only when the
printed week agrees with it.
Use Git, sh, PowerShell on Windows hosts, hc machine and macOS open
as described in the [README](README.md).

For OpenCode Go without `OPENCODE_GO_COOKIE`, usagebar may import a
Chromium session and run macOS `security` to read a Keychain password.
With `USAGEBAR_ENABLE_GROK_RPC=1`, it can run `grok agent stdio` as a
billing fallback.

Optionally put `plan-watch-usage/statusline.py` between Claude Code's
status line and `usagebar statusline`. It takes the JSON on stdin and finds
the time of the last reply in the transcript. Keep the `rate_limits` of the
newest reply in a small file per Claude config folder and account, and
always send those, without windows that have reset since. Print usagebar's
line, or with `--quiet` nothing, and run usagebar in a detached process.
Find usagebar the way collect.py does.

Optionally add `plan-watch-usage/claude_bar.py`, a Claude Code status line.
Line one has model, effort, folder, branch and session name. Line two has a
ten-step context bar, tokens, the session total with subagents and cost.
Then one row per provider with what is left, pace and time to reset for 7d
and then 5h, in aligned columns. 5h is last because not every plan has one,
so a row without it leaves no gap. Turn yellow at 70% used and red at 90%. Read
Codex and Antigravity from collect.py's cache and pass the JSON to the
filter, so one command does both.

## File links

Add `plan-watch-links` to the root `link_handlers`, with one rule for files
and none for web links. For a local file, `handleLink` opens a 200 px popup
at the pointer and returns "handled" at once: Open, Show in Finder and Copy
path, 31 px rows like Herdr's own menu, with up, down, Enter and Esc. Run
`open` with the path as its own argument, never through a shell, and close
the popup only after `open` answers, since closing cancels pending calls.
Return "pass" without a path or for another machine. Herdr gives no path for
a missing file, so check the link's own text and notify "File not found".
Done when a plain path and a named link both open the menu and a web link
still opens the browser.

## Watch out

- Target macOS. Keep Finder actions off remote rows. Bound Files to
  500 entries per folder, 5,000 overall and 400,000 preview characters.
  Keep the panel between 280 and 900 px.
- Bundle a real copy of the usage model.js in each consuming mod. In
  `plan-watch-tree` it is named usage-model.js. Keep layout-visibility.js
  and match the panel's mod name. Merge the keymap. Preserve unrelated keys.
- Keep sessions.js the same in `plan-watch-tree` and `plan-watch-usage`, so
  the sidebar and the block agree. Read processes only while Usage can be
  seen, one reading at a time for each machine. A slow or failed machine
  never holds up another, and one that goes away loses its figures.
- Environments and arguments hold secrets, and so do terminal lists. Filter
  them inside the pipe on their own machine, let only figures, process IDs,
  program names and valid addresses out, and never log or save the rest.
- Never count Herdr, its core or anything above a terminal's first process,
  even with the variable set. Skip an address that is no open session, and a
  process older than the terminal, since an address may be used again. If the
  second look fails, show what the parents give. macOS hides the environment
  of its own programs, so one of those counts only through a parent.
- Refresh Usage every 15 seconds while visible and every minute while
  hidden after first use. Poll notifications every 15 seconds. Provider
  tools can use the network. Hide account email unless explicitly enabled.
- Back up Claude Code's settings before adding a `statusLine`, and never
  replace one that is there. Call the filter from it instead. Fail without
  output, and write no files in the mod folder, since Herdr reloads on them.
- Many sessions call the filter at once. Lock the file only to compare and
  save, never while usagebar runs, and stop usagebar after five seconds.
  When two sessions finish in the wrong order, the next redraw corrects it.
- Never let the status bar wait for a provider. Leave out limits that have
  reset since the reading, and a row that has none left. Mark readings of
  30 minutes or more with their age.
- Anthropic does not document `/usage` for scripts. Take a reading only from a
  successful run with no turns, the signed-in account and a past time. On
  anything else keep the last good reading with its own time, and without one
  show what usagebar has. If a model answered, wait a day; if
  the run hung, half an hour. End it with SIGTERM first, so that it removes its
  session file. Run it in the cache folder, without `HC_*` and `CLAUDECODE*`.
- The time on usagebar's Claude card says when it got the figures, not how old
  they are, since idle sessions resend old ones. Compare a reading with the
  reply time the filter keeps. Without one, anything usagebar got before the
  reading is older, a later window wins, and within a window the higher
  figure. Date the card by the oldest figure it shows. Change only the card of
  the panel's own config folder and account.
- Respect the usagebar provider list before invoking any optional CLI.
  In the Usage panel also respect the open-pane filter. The status bar has
  no list of panes, so there the provider list alone decides. Keep Codex
  snapshots separate by home.
- Refresh Codex every three minutes, Claude every five and Antigravity every
  ten in detached processes. Use at least three recent samples for five-hour projections.
  Use average pace for weekly limits. Discard predictions beyond reset.
- Tell Codex limits apart by their length, not by primary or secondary. A plan
  with only a weekly limit sends it as primary, and then only 7d is shown.

## Done when

- Closing a space with a blocked agent shows its red mark and session
  count. With sorting by activity on, that space moves to the top
  when the agent becomes blocked. Once it works again or is done, it sits
  below the spaces that need you and above the quiet ones.
- Herdr check accepts all five folders. The shortcut works from Files,
  Changes and the terminal. Repeating it keeps Usage visible.
- With the status line filter on, an idle Claude session cannot replace
  newer limits and shows the newest ones itself. A drop after a limit reset
  still shows.
- With no Claude session open, the Claude bars still follow work on another
  computer within a few minutes. Offline their age grows, and a signed-out
  Claude Code changes nothing in the panel.
- The status bar prints its first two lines with no provider tool installed
  and nothing at all for broken input.
- A missing optional CLI leaves usagebar usable. Reset times, warnings
  and free resets appear with matching data. Account email stays hidden
  by default. Scrolling keeps the active tab visible.
- A server left running by a closed shell counts for its open session, and
  the block names it when it makes the session heavy. Hiding Usage stops the
  readings.
- Local open buttons reach the right folders and files. A remote row has
  no Finder action.
