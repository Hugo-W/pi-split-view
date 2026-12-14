# pi-split-view

A [pi coding agent](https://github.com/earendil-works/pi-coding-agent) TUI extension that
owns the whole "split the main window" surface: a top band of live panels (thinking | tool
usage), an optional right files dock with an edit-diff subpanel, and a response-only
transcript mode — composed as one clean layout layer over pi's native transcript and editor.

```
╭ Thinking ──────────────────────────────────────╮ ╭ Tool Usage ───────────╮
│ …live reasoning stream…                        │ │ ✓ bash {"command":…   │
│                                                │ │ ✓ read  path/file.ts  │
╰────────────────────────────────────────────────╯ ╰───────────────────────╯
╭──────────────────────────────────────────────────────────────────────────╮
 transcript (or response-only view)                     ╭ Files (3) ──────╮│
 >                                                      │ w src/panel.ts  ││
─────────────────────────────────────────────────────── │ ✎ diff preview  ││
 model · context · status                               ╰─────────────────╯
```

## Example

![split-view: thinking/tool band, transcript, files dock with edit-diff subpanel](assets/screenshot-band-files.png)

## Features

- **Thinking panel** — live reasoning stream (coalesced flushes, bounded buffers) that
  accumulates across turns by default; `/split-thinking-scope turn` (config `thinkingScope`)
  scopes it to the current turn instead, so a new user message clears it. The full text
  always stays in the transcript. Scrolling the panel away from the end holds its position
  while new reasoning streams in.
- **Tool Usage panel** — every tool call with status/output preview, compact or full detail,
  and its duration (a live elapsed counter while it runs); history is rebuilt from the
  session branch on resume/branch switch. In full detail the output preview is head+tail
  (the output's true first line, `+N more`, last 2 lines), so a running command's fresh
  output is visible.
  While a tool that streams partial output runs (e.g. `bash`), a `[▶]` button appears at
  the right end of the panel's bottom frame: it pins the panel to that tool's raw output
  stream (last 300 lines, indentation kept, tail-following). The pinned tool never changes
  on its own — a newer streaming tool is only announced in the status line — and live mode
  stays on after the tool ends, so you can keep reading; `[◼]` leaves it, and
  `/split-tools-live` picks among several streaming tools.
  Zooming the panel (`[↗]`) expands every tool to its full stored output, and tool
  results that contain images (e.g. `read` on an image file) render inline in full detail /
  zoomed views on terminals with image support (Kitty/iTerm2), with pi's text fallback
  otherwise — the same behaviour as pi's native
  transcript.
- **Files panel** — right dock in fullscreen (or a passive overlay in regular mode) listing
  read/written/seen files newest-first, with a live edit-diff subpanel (hide the subpanel
  with `/split-diff` and keep just the list); a compact status widget below the editor.
- **Response-only mode** — swaps the transcript for a response-only ScrollView (user +
  assistant text, pi's own components) with a dim dashed rule between successive
  assistant answers (`/split-divider`, config `answerDivider`), reusing pi's editor
  dock verbatim; native parity for scrollback and scroll-offset semantics.
- **Measurement-safe composition** — one layout layer owns the whole frame; discarded
  intrinsic-measure passes are O(1); panels cache on (version, width) with LRU bounding;
  theme changes recompose; startup composes before the first paint.
- Resize-aware geometry (the band hides itself on terminals too short for it),
  display-column-correct truncation everywhere (CJK/emoji safe), bounded storage caps,
  and honest per-command feedback.

## Mouse

| Where | Action |
| --- | --- |
| `[↗]` / `[↙]` in a panel header | expand the panel over the whole area above the editor / restore (a zoomed Tool Usage panel always shows full detail) |
| `[▶]` / `[◼]` on the Tool Usage bottom frame | pin the panel to the raw live output of the newest streaming tool (`[▶]` appears while one streams; `[◼]` while live mode is on) / back to all tools |
| `[×]` in a panel header | hide the panel (its command brings it back) |
| band's bottom border, or the line under the band | drag to change the band height |
| left edge of the Tool Usage panel | drag to change the thinking ↔ tools split |
| left edge of the files dock | drag to change the dock width |
| wheel over a panel (frame included) | scroll that panel |

Releasing a drag on the band height or the Thinking–Tool Usage divider saves that size.
Returning the divider to its original column keeps the original percentage, even if the
terminal rounded or constrained the displayed width. Use `/split-save` to keep a resized files dock.

## Commands

| Command | Effect |
| --- | --- |
| `/split` | full toggle pair: OFF = all panels off (bare pi layout), ON = the panel flags saved as startup defaults (falls back to thinking + tools if the saved layout has nothing on) |
| `/split-thinking` | toggle the thinking panel within the band |
| `/split-thinking-scope [turn\|session]` | thinking panel buffer: `session` = keep every turn (default), `turn` = current turn only, cleared on each new user message |
| `/split-tools` | toggle the tool panel within the band |
| `/split-tools-view` | compact ↔ full tool detail (full detail shows a head+tail output preview and inline image results; zoom implies full detail) |
| `/split-tools-live [off]` | live output of a streaming tool in the tool panel: pins the newest one, or opens a picker when there is a choice (several streaming tools, or switching away from the pinned one); `off` returns to all tools |
| `/split-tools-width <pct>` | set and save the tools panel's share of the band (20–60%, default 35) |
| `/files` | toggle the files panel (dock in fullscreen, overlay in regular mode) |
| `/split-diff` | toggle the files panel's edit-diff subpanel (keep the file list only) |
| `/split-trim-response` | full transcript ↔ response-only view |
| `/split-divider [rule\|space]` | response-only separator between successive answers: `rule` = dim dashed line (default), `space` = blank line |
| `/split-height <n>` | set and save the band height in rows (6–40) |
| `/split-save` | save the full layout as startup defaults |

For `/split-height` and `/split-tools-width`, omit the argument to check the current value.
Use decimal digits only (e.g. `35`, not `35%`). Values outside the range are clamped;
invalid arguments leave both the display and the saved layout unchanged.

### Persisting your layout

Band height and tool width are saved in `~/.pi/agent/ui-panels.json` after a resize and
restored on `/reload` and when starting or resuming a session. Each resize saves its own
dimension to the shared defaults. Writes from this extension are serialized across Pi windows.
If the lock stays busy for about 250 ms, the resize still applies to the current window;
retry the resize to save it. If a crash leaves `ui-panels.json.lock`, stop every Pi process
sharing this config before removing that stale lock.

Run **`/split-save`** to store the full layout, including panel toggles, files dock width,
tool detail mode, thinking scope, diff subpanel, and answer divider. `/split` then toggles
between bare pi and the saved panel flags.

The band and the dock need pi's fullscreen mode
(`"tuiMode": "fullscreen"` in settings); the files panel falls back to an overlay in
regular mode.

## Install

The three files are plain TypeScript loaded by pi's extension discovery — no build step.

```sh
# install as a pi package (npm or git)
pi install npm:pi-split-view
pi install git:github.com/Hugo-W/pi-split-view
# try it once without installing
pi -e npm:pi-split-view

# or copy the sources into your pi agent extensions dir
cp split-view.ts layout-manager.ts ui-panels-config.ts ~/.pi/agent/extensions/
# (restart pi, or /reload if already running)
```

Or load it once without installing:

```sh
pi --tui-mode fullscreen -e /path/to/split-view.ts
```

Requires the `pi` coding agent (full screen TUI mode recommended).

Not compatible with other extensions that replace pi's fullscreen layout root
(e.g. pi-stereo-view): only one of them can own the layout.

## Development

```sh
npm install
npm run typecheck   # tsc --noEmit, checked against pi 1.2.0
npm test            # node:test unit tests for the pure helpers
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## Files

- `split-view.ts` — the whole extension: panels, buffers, commands, composition
- `layout-manager.ts` — shared single-layer layout ownership around pi's base root
- `helpers.ts` — pure helpers (truncation, caps, geometry, durations, stream tail)
- `ui-panels-config.ts` — validated startup-default config (`~/.pi/agent/ui-panels.json`)

## License

[MIT](LICENSE)
