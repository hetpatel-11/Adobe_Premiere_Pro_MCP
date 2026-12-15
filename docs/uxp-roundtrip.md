# Read-only UXP bridge round-trip check

This is the first bridge milestone for #130. It sends a named request from the
Node server bridge to the native `premierepro` module and returns the active
project and sequence names. It does not add an MCP tool, edit the project, call
transcription APIs, or replace the production CEP bridge.

## Setup

1. Build this checkout with `npm ci` and `npm run build`.
2. Run `node scripts/check-uxp-bridge.mjs --prepare`. It creates and prints the
   UXP queue directory: `<PREMIERE_TEMP_DIR>/uxp`, defaulting to
   `/tmp/premiere-mcp-bridge/uxp` on macOS. Use the same `PREMIERE_TEMP_DIR` for
   preparation and the check if overriding it. The existing CEP installation
   and client configuration need no changes.
3. In Premiere Pro 26.5.3, use a disposable, non-sensitive project and activate
   a sequence whose name you can recognize.
4. With Premiere's UXP development support enabled, load this checkout's
   `uxp-plugin/manifest.json` through Adobe UXP Developer Tool. Open **MCP
   Transcripts**. Loading a development panel is a manual setup step; this
   script does not install the panel or change developer-mode settings.
5. Click **Connect bridge folder**. Select the exact directory printed in step
   2. On macOS the folder picker can navigate to the printed path using
   Cmd+Shift+G. The panel displays its connected path. This uses the existing
   `localFileSystem: request` permission, not unrestricted filesystem access.
6. Keep the panel visible and run `node scripts/check-uxp-bridge.mjs`.

A successful response contains the actual host version, project name and active
sequence name, for example:

```json
{
  "hostVersion": "26.5.3",
  "projectName": "UXP scratch project",
  "sequenceName": "Round-trip test"
}
```

The example above is illustrative, not a captured Premiere result. Record the
actual output, OS, Premiere version and UXP Developer Tool version when testing.

## Manual acceptance checks

- Change the active sequence, rerun the check, and confirm the new name returns.
- An open project with no active sequence returns `sequenceName: null`.
- No open project returns `NO_PROJECT`, not a fake success.
- Click **Disconnect**, then run again: it must time out without CEP answering.
- Hiding or closing the panel disconnects it. Reopen and reconnect explicitly.
- Existing CEP requests must still work independently. No CEP heartbeat is
  written by this panel, and it never consumes `command-*.json` files.
- The original manual transcription/export buttons remain available, but are
  outside this bridge milestone and require separate native-host validation.

## Protocol and limits

Only `get_active_sequence` is allowlisted. The wire envelope is version 1, with
UUID request IDs, an expiry time and no script field. Requests and responses use
`uxp-command-<id>.json` and `uxp-response-<id>.json` in the selected folder. CEP's
queue and heartbeat are not reused. Requests are atomically published by Node;
Node tolerates partial response JSON while UXP finishes writing it. The panel
checks filename/payload ID agreement, rejects extra fields and unknown methods,
and discards expired commands. The client removes its files on success or
failure. Timeouts are bounded to 100–60000 ms; the diagnostic uses 30 seconds.
The queue is a local, same-user development transport, not an authentication
boundary against other processes running as that user.

## Validation status

Automated tests exercise the actual Node client and UXP queue module together
using a filesystem adapter and a stub native host. They cover success, no active
sequence/project, rejected scripts and operations, mismatched IDs, malformed
requests, expired commands, CEP isolation, timeout cleanup and disconnects.
These tests do not establish that the UXP panel loads or runs in Premiere.
A real Premiere 26.5.3 round trip is still required before marking this milestone
complete. Native transcription, status checks and transcript export are follow-up
work, not capabilities of this queue.
