# Noctua Notes for Zotero

LaTeX, handwriting and image notes for papers in Zotero, plus an AI assistant that reads the paper.

## Download, install, update

1. Download **`noctua-notes-<version>.xpi`** from the
   [latest release](https://github.com/takahashi-seiryu/noctua-zotero/releases/latest).
2. In Zotero: **Tools → Plugins → ⚙ → Install Plugin From File…** and pick the `.xpi`.
3. Updates are automatic: Zotero checks the latest release's `updates.json` and installs newer versions itself
   (**Tools → Plugins → ⚙ → Check for Updates** to force it).

Requires Zotero 8–10 on desktop (tested on 10.0.7). Zotero mobile cannot run plugins.
The assistant needs the [Claude](https://docs.claude.com/en/docs/claude-code) or Codex CLI installed and signed in.

## Use

- **Create**: right-click a paper → **New Item Noctua Note**, or **New Standalone Noctua Note** (in the selected collection).
  Open an existing one by double-clicking it or from the 🦉 **Noctua Notes** section in the right pane.
- **Edit**: click a block to edit its source with a live preview (beside or below, see Settings). `Esc` or `Cmd/Ctrl+Enter` finishes.
  Text blocks support LaTeX (equations, theorems, labels/references, `\cite{…}` with autocomplete, `\noteref{NOTEKEY}` links to other notes) and basic Markdown
  (headings, lists, quotes, code, bold/italic). Drawings are pressure-sensitive vector ink; images (PNG/JPEG/WebP/GIF/SVG),
  tables and YouTube links work too. Press **Guide** in the editor for shortcuts and syntax.
- **Save**: automatic; the top bar shows the status and last-saved time. `Cmd/Ctrl+S` flushes at once.
- **Split view**: the columns button left of the assistant button puts a PDF reader beside the note. **⌘\\** (Ctrl+\\) toggles it. A note under a paper
  opens that paper (pick one if it has several PDFs); a standalone note opens a library picker. Use the title bar above the PDF
  to switch to any paper in your library, and drag the divider to resize.
- **Filtering**: every Noctua note is tagged `noctua` (existing notes are tagged on startup). Click the tag in Zotero's tag selector, or make a saved search for `Tag is noctua`.
- **Text settings** (Settings → Noctua Notes): note font, text size (the references use it too), title size, line spacing and note width.
  Paragraph and block gaps follow the line spacing.
- **Reading mode**: the eye button (or ⌘E / Ctrl+E) makes the note read-only and hides the editing controls; press it again to edit.
  Clicking a citation shows the cited paper's PDF in the split view, or jumps to its entry in the reference list when it has no PDF.
- **Assistant**: the note editor has a Claude/Codex chat that edits the note and can read the paper as reference.
  In the PDF reader, the **✨ Noctua Chat** button (below Zotero's yellow Notes button) opens a chat about the
  paper: full text with page markers, metadata and your highlights. It also reads the paper's notes, both Noctua notes
  and Zotero's own notes, and can edit them or add new ones when you ask. Its edits appear as a proposal; nothing
  changes until you press Apply. A note edited since the assistant read it is skipped, and notes are never deleted.
  A PDF without a parent item has no notes, so its chat stays read-only. Model, reasoning level, Codex Fast mode, attachments,
  `/` commands and `$` skills are supported. Replies stream in as they are written and render Markdown (headings, bold, lists, code, tables) and `$math$`.
  Next to it, the **ChatGPT** button opens chatgpt.com in its own side-pane view. It is the regular website: sign in once, and the
  conversation stays while you switch papers. It cannot see your library by itself; **Attach paper** puts the open paper's file
  into ChatGPT's message box (like choosing it in the file dialog; files over 50 MB are refused). Links that leave ChatGPT (such as citations) open in your computer's default browser. For notes and edits, use the Claude/Codex chat.
- **iPhone photos**: the 📱 button in the chat shows a QR code; scan it with the iPhone camera and every photo you take
  lands in the chat as an attachment (works with Claude and Codex). It runs over [Tailscale](https://tailscale.com),
  so both devices need Tailscale on the same tailnet; only tailnet devices can reach the temporary server, which needs the
  QR's one-time token and stops when you close the popover or 10 minutes after the QR code appears. JPEG only, 10 MB per photo.
- **Import/Export**: **Tools → Import / Export Noctua Source** (also in the item menu) reads original Noctua v1 JSON
  (keep its `images/` folder beside it) or writes a portable `.noctua.json` with inline images.

## Settings

Zotero Settings → **Noctua Notes**: theme (Auto by default, which follows your device; Light; Dark), note width (50–100%), preview position,
drawing colours, author name, and the Claude/Codex provider paths. Settings survive updates.

## Storage and sync

Each note is one ordinary stored attachment `*.noctua.json` (text, preamble, strokes, inline images) under its paper,
or in a collection for standalone notes. Zotero's own file sync and WebDAV carry it; the plugin never contacts a server
except the AI CLIs you run. Saves check revisions so a stale copy cannot overwrite newer edits; unsaved work is kept in
`<Zotero data dir>/noctua-notes-drafts/`. Removing the plugin keeps the attachments. Group libraries are not supported.
Limits: 8 MB per image, 32 MB and 500 blocks per note.

## Development

```
npm test                          # unit tests
python3 scripts/build.py          # dist/noctua-notes-<version>.xpi
python3 scripts/test-zotero.py    # integration test in an isolated Zotero (never your library)
```

The integration test needs a separate copy of the Zotero app named `Noctua Notes Test.app` (recorded in `.test-app-path`).
Releases are built by GitHub Actions from `main`: **Actions → Release → Run workflow** publishes the next patch version
(`0.1.0` → `0.1.1`; choose minor or major if needed), or push a tag `vX.Y.Z` on a `main` commit. The version comes from
the latest release/tag and is stamped into the build, so `version` in `manifest.json` only labels local builds.
Vendored KaTeX and the LaTeX/ink code keep their upstream licences ([third-party notices](THIRD_PARTY_NOTICES.md)).
Not yet included: PDF-annotation drag-in, note-link search, handwriting recognition.

## MCP integration (development)

An opt-in authenticated loopback bridge connects the companion `noctua-mcp` server to the live editor and native saves. It supports read, create, append and text-block updates, private pre-edit backups, mutation receipts and conflict checks. The bridge is disabled by default. See [MCP bridge](docs/mcp.md). Run `python3 scripts/test-zotero.py --mcp` against the isolated test app before deployment.
