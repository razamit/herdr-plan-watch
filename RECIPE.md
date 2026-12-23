# Plan Watch

Keep a terminal in the middle, spaces and agents on the left, and plan
limits one click away on the right. Open local folders in Finder from
either list.

![Plan Watch](preview.png)

## What you see

- A 268 px sidebar has a 46 px title area, equal space and agent lists,
  and a 69 px footer. Agents can show measured context usage.
- A 42 px tab strip sits above the active terminal. The terminal has
  8 px around it and a 28 px status strip below. Files, Changes and
  Usage share a hidden 368 px right panel.
- Use Herdr's theme, muted secondary text and the terminal font for
  limit tags. Full shows a six-pixel bar, percent, countdown and local
  reset time per window. Remaining capacity is green, yellow or red.
  Print a projected run-out time in red and free resets in green.
  Dim stale readings. Compact puts each account on one row.

## How it behaves

- Click a space or agent to focus it. Right-click a space for its menu.
  Working agents spin, blocked agents show Needs you or an exclamation
  mark, done agents show a dot and idle agents a ring. Pin or sort the list.
- Scroll over tabs to switch. Follow the selected tab as labels change.
  Use a shell's folder or an agent's live title. Keep custom names.
  Double-click to rename, drag to reorder and click the plus to add a tab.
- Panel buttons toggle the selected view. Remember it per space.
  Ctrl+Shift+U opens Usage and leaves it open on repeat. Switch between
  Open panes and All, or Full and Compact. Press R there to refresh.
  Clicking a limit notification opens Usage.
- Hover a local space or Files row for its open button. Open folders
  in Finder, reveal app bundles and open files in their default apps.
  The Files header opens the current folder. Clicking a row expands
  a folder or previews text.

## Built from

Use a root row with a sidebar column and a work column. Place shipped
`workspace-chrome` above and below `sidebar-lists` with `footer: true`
below. Stack `plan-watch-spaces` over `plan-watch-agents`. Use the latter
with `sortMenu: true` for its popup. Put `plan-watch-tabs` over a row with
the active tab, shipped `pane` headers and `panel`. End with
`workspace-status`. In the `panel-body` stack use `plan-watch-files`,
shipped `changes` and focusable `plan-watch-usage`. Start on Files.

Use Herdr's spaces, panes, agents, terminals, layout, theme and shared
state. Use run for pane focus, tab actions and layout.select/show/hide,
openOverlay for menus, nextCommand for open-usage and notify for toasts.
Use exec, hc, readTextFile and watchFolder. Keep each mod's SVGs local,
including the Lucide open buttons. Use Herdr's shared chrome icons.

Run usagebar collect in v1 format via Python, with direct fallback.
Run usagebar notify and pane-context directly. Use Codex app-server's
account/rateLimits/read and Antigravity's agy usage for live data.
Use Git, sh, PowerShell on Windows hosts, hc machine and macOS open
as described in the [README](README.md).

For OpenCode Go without `OPENCODE_GO_COOKIE`, usagebar may import a
Chromium session and run macOS `security` to read a Keychain password.
With `USAGEBAR_ENABLE_GROK_RPC=1`, it can run `grok agent stdio` as a
billing fallback.

## Watch out

- Target macOS. Keep Finder actions off remote rows. Bound Files to
  500 entries per folder, 5,000 overall and 400,000 preview characters.
  Keep the panel between 280 and 900 px.
- Bundle a real model.js in each consuming mod. Keep layout-visibility.js
  and match the panel's mod name. Merge the keymap. Preserve unrelated keys.
- Refresh Usage every 15 seconds while visible and every minute while
  hidden after first use. Poll notifications every 15 seconds. Provider
  tools can use the network. Hide account email unless explicitly enabled.
- Respect the usagebar provider list and the open-pane filter before
  invoking either optional CLI. Keep Codex snapshots separate by home.
- Refresh Codex every three minutes and Antigravity every ten in detached
  processes. Use at least three recent samples for five-hour projections.
  Use average pace for weekly limits. Discard predictions beyond reset.

## Done when

- Herdr check accepts all five folders. The shortcut works from Files,
  Changes and the terminal. Repeating it keeps Usage visible.
- A missing optional CLI leaves usagebar usable. Reset times, warnings
  and free resets appear with matching data. Account email stays hidden
  by default. Scrolling keeps the active tab visible.
- Local open buttons reach the right folders and files. A remote row has
  no Finder action.
