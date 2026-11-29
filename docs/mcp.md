# MCP bridge

Noctua can expose an authenticated loopback bridge for the companion
`noctua-mcp` server. The bridge
reads notes from the running plugin and writes only through Noctua's own storage
path (`storage.save` or the open editor's save), which updates the Zotero
attachment and queues Zotero's native file sync. It never edits the Zotero
database or WebDAV files directly.

The bridge is **disabled by default**. When disabled, no endpoint is registered
and `POST /noctua-mcp/v1` returns 404.

## Enable

1. In Zotero, open **Settings → Advanced → Config Editor** and set
   `extensions.noctua-notes.mcp.enabled` to `true` (Boolean).
2. Make sure Zotero's local HTTP server is on (`extensions.zotero.httpServer.enabled`,
   on by default). It listens on 127.0.0.1, normally port 23119.
3. Restart Zotero. Noctua creates `<Zotero data directory>/noctua-mcp-token`
   (mode 0600). Never copy the token into Dropbox, chat, or command arguments.
4. Point the MCP server at `http://127.0.0.1:23119/noctua-mcp/v1` with
   `NOCTUA_MCP_BRIDGE_URL`; it reads the token file on every call.

To disable, set the preference back to `false` and restart Zotero. To rotate the
token, quit Zotero, delete the token file, and start Zotero again.

## Protocol

`POST /noctua-mcp/v1` with `Authorization: Bearer <token>` and a JSON body
`{"operation": "...", "args": {...}}`. Requests are refused with 403 when the
token is missing or wrong, when an `Origin` header is present (browser pages),
or when the `Host` header is not a loopback address. Errors are returned as
`{"error": {"code", "message"}}`.

| Operation | Access | Notes |
| --- | --- | --- |
| `status` | Read | `bridge_version: 1` |
| `list_notes`, `read_note`, `list_tags`, `get_paper` | Read | `read_note` returns the open editor's text, the saved `revision`, and `editor_dirty`/`editor_busy`/`draft_available` |
| `create_note` | Write | Standalone, under a paper, or in a collection |
| `append_text_block` | Write | Requires `expected_revision` |
| `update_text_block` | Write | Replaces one text block; requires `expected_revision` and the exact current `expected_text` |

Only My Library is supported. Image/ink edits, deletion, and full-document
replacement are not offered.

## Safety rules

- A stale `expected_revision` or a changed `expected_text` fails with `NOCTUA_CONFLICT`.
- Unsaved editor changes, an active save, an opening editor, multiple editors for
  the same note, or a recovery draft fail with `EDITOR_BUSY`. Save or resolve the
  note in Noctua, then read it again.
- Every write needs a UUID `request_id`. Retrying the identical request returns
  the stored receipt without writing again; reusing the ID with other arguments
  fails with `REQUEST_ID_REUSED`. A receipt left pending by a crash returns
  `OUTCOME_UNKNOWN`. Read the note before trying anything new, and never delete
  the receipt to force a retry.
- Before an existing note changes, its previous source is backed up under
  `<data dir>/noctua-mcp/backups/<key>/`. Receipts live in
  `<data dir>/noctua-mcp/requests/`. Both contain note text, so keep them private.
  Clean them up by hand.
- `sync: "queued_not_verified"` confirms the local save only, not a completed
  WebDAV upload.

## Tests

`npm test` covers the bridge with a mocked Zotero. For a real Zotero run, use the
separate test app and an isolated temporary profile. The normal library is never
touched:

```sh
python3 scripts/build.py
python3 scripts/test-zotero.py --mcp
```

The script prints the test directory and a random bridge port. The test writes
`integration-result.json` there and leaves the test Zotero running so external
clients can call the port. Quit it when finished.

`scripts/build.py --development` builds a variant with the bridge enabled and
automatic updates turned off. Use it only for test machines.
