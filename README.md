# Plan Watch

A [Herdr](https://herdr.dev) layout for macOS. Open **Usage** with
**Ctrl+Shift+U** to see plan limits, reset times and a red warning when
a limit may run out early. Codex also shows available free resets.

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
- Optional signed-in Codex and Antigravity CLIs for live readings.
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

## Programs and data

- Herdr supplies spaces, tabs, agents, foreground process IDs, working
  folders and pane labels. The mods save panel choices locally.
- A shell starts `usagebar collect`, `notify` and `pane-context`. Usagebar
  reads its configuration, local agent state, session logs and caches.
  It can contact providers with existing logins. Usage watches the cache
  files and session folders usagebar reports. Pane context uses local data.
- For OpenCode Go without `OPENCODE_GO_COOKIE`, usagebar may import a
  Chromium session and run macOS `security` to read a Keychain password.
  With `USAGEBAR_ENABLE_GROK_RPC=1`, it can run `grok agent stdio` as a
  billing fallback.
- For collection only, Python runs usagebar and refreshes `codex app-server`
  and `agy usage` in the background. Those CLIs may contact their providers.
  Python checks the provider list in usagebar’s config first. It makes
  no network requests and reads no credentials or session logs.
  It caches limits, recent samples and reset details in the owner-only
  `~/.cache/plan-watch` folder.
- Spaces uses Herdr's `hc` to list machines and to remove and re-add a
  connection when you choose to reconnect. Spaces and Files run Git to
  read repository status. Files lists folders with `sh` or PowerShell on
  Windows hosts and reads files you preview. These operations can run on
  the space's machine. The local buttons run macOS `open`.

## Credits and license

Based on Herdr's built-in panels and senna-lang's Agent Usage v0.5.33.
[Apache 2.0](LICENSE) applies to Plan Watch. See [NOTICE](NOTICE) for
Herdr and MIT credits and [Lucide's license](LICENSE-Lucide.txt) for icons.
