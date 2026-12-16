# Read-only UXP bridge round-trip check

This page records the original #138 milestone. The separate transcript follow-up
extends the queue and MCP catalog; see [native transcripts](uxp-transcripts.md)
for the current feature-branch behavior and pending live checks.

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
3. In Premiere Pro 26.5.4 (the tested version), use a disposable, non-sensitive project and activate
   a sequence whose name you can recognize.
4. Enable **Premiere Pro > Settings > Plugins > Enable developer mode**, save
   your project, and restart Premiere. Enable UXP Developer Tool's own developer
   mode through its normal setup prompt. Confirm Premiere appears under
   **Connected Apps** in UXP Developer Tool, then load this checkout's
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
The panel was also loaded and tested manually in **Premiere Pro 26.5.4** on
macOS 26.7.3 using UXP Developer Tool 2.4.0 on 2026-12-15. The Node diagnostic
received the actual project `Test.prproj` and active sequence `Test`. An earlier
request with no active sequence returned `sequenceName: null`. The build and all
35 test suites / 688 tests passed. See the [captured host results](validation/uxp-roundtrip-premiere-26.5.4.json).

**26.5.3 has not been tested**: Premiere updated during setup, so the original
requested version is still unverified. This evidence is a read-only smoke test,
not production validation of every lifecycle/error path or another OS/version.
The remaining manual acceptance checks above are still a checklist, not claims
of completed testing. Native transcription, status checks and transcript export
remain separate follow-up work; the existing manual transcript buttons were not
exercised in this smoke test.
