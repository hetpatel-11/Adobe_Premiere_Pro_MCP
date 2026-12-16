# Native source-clip transcript workflow (preview)

This follow-up builds on the read-only UXP round-trip contribution (#138).
The code is on a separate branch. Its new native queue operations require a
matching panel reload and local server build; the installed production MCP
server is not changed by editing or building this checkout.

## Setup and live test

1. Build with `npm run build`. Use Premiere 26.3 or later for transcript status.
   Current testing targets Premiere 26.5.4; 26.5.3 remains untested.
2. In UXP Developer Tool, reload the plugin using this checkout's
   `uxp-plugin/manifest.json`. Show **MCP Transcripts** in Premiere and reconnect
   **Connect bridge folder** to `<PREMIERE_TEMP_DIR>/uxp` (default
   `/tmp/premiere-mcp-bridge/uxp` on macOS). Keep the panel visible.
3. Select exactly one **source clip in the Project panel**, not a timeline clip,
   bin, sequence or multiple items.
4. Run `node scripts/transcript-workflow.mjs status`. Confirm the project and clip
   names. Copy the returned **native clipId**; it is not a CEP project-item ID.
5. If it is already transcribed, run
   `node scripts/transcript-workflow.mjs transcribe --clip-id ID` and confirm
   `already_exists`: this must preserve the existing transcript and corrections.
6. Export to NEW paths in an existing folder:
   `node scripts/transcript-workflow.mjs export --clip-id ID --format txt --output /absolute/new.txt`
   and repeat with `--format json --output /absolute/new.json`.
7. For actual transcription, select a short, non-sensitive source that has no
   transcript. Run status again, verify its identity, then run transcribe with
   that ID. The immediate result is `requested`; poll status until `ready` or
   `failed`. Export and compare the text to the speech yourself.

## Captured live validation

On 2026-12-15 in Premiere 26.5.4, the reloaded panel returned `ready` with the
selected source's native ID. `transcribe_clip` returned `already_exists`; native
JSON before and after was byte-identical. JSON export matched the earlier manual
native export. The new TXT preserved all 14 segments, 299 words and three Premiere
speaker labels with source-relative millisecond timestamps. See the
[captured results](validation/uxp-transcripts-premiere-26.5.4.json).

A newly imported, non-sensitive synthetic AIFF then reported no transcript.
`transcribe_clip` returned `requested`; the first subsequent status check returned
`ready` with `hasTranscript: true`. Both native JSON and timed TXT exports
succeeded. The 11.1-second transcript contained 33 words, with one recognition
substitution (`Premiere` became `Premier`, ignoring case/punctuation). TXT
preserved the actual native words exactly; no spelling correction was invented.

Live failure/progress paths, long recordings and other host versions remain
untested. The build and all 36 test suites / 712 tests pass.

If new requests return `INVALID_REQUEST` or `UNSUPPORTED_OPERATION` after a
reload, confirm UXP Developer Tool points at this checkout's manifest. Save your
project, restart Premiere, load the matching panel and reconnect its folder. In
testing, the old queue continued answering until Premiere was restarted.

## MCP catalog tools

- `get_transcript_status({clipId?})` discovers the selected source identity and
  reads Premiere's `hasTranscript`. `clipId` optionally guards against selection
  changes. Status is `ready`, `requested`, `failed` or `not_available`.
- `transcribe_clip({clipId})` creates a transcript only if none exists. It does
  not delete or re-transcribe existing transcripts. The asynchronous native call
  is tracked in the panel so a long recording does not block the file queue.
- `export_transcript({clipId, format, outputPath})` exports native JSON or formatted
  text. Requires the source to remain selected and checks the native ID. The
  server writes the output using exclusive creation; existing destinations are
  never overwritten. The destination's parent directory must already exist.

These tools use UXP directly, without CEP readiness or ExtendScript execution.
Use catalog search/get_tool_schema/invoke_tool with a server built from this
branch. The CLI above uses the same handlers without replacing the installed
client/server configuration.

## Text format and speaker limitations

TXT uses one block per native segment:

```text
00:00:00.500 - 00:00:02.380
Host
Hello.
```

The clock is **source-relative HH:MM:SS.mmm**, not SMPTE frame timecode, media
start timecode or edited-sequence time. JSON preserves native seconds and word
metadata. Speaker IDs are mapped to Premiere's exported names. Unknown or extra
speaker assignments are preserved, not automatically corrected or merged.
Labels and wording still need an editorial review.

Adobe documents a language option for `transcribeClipProjectItem`, but no
speaker-separation option. This first tool uses Premiere's preferences and
makes no promise that speaker separation can be enabled through the API. For
speaker-separated results, check **Speaker labeling** in Premiere's native source
transcription dialog, then export that source through the panel/queue.

## Status and lifecycle limits

`hasTranscript: false` alone cannot distinguish an untouched clip from native
work started elsewhere. `requested` means this panel started a request and has
not observed a ready transcript; it is not percentage progress or a guarantee
that Premiere is still processing. Native request rejections are exposed as
`failed`. The panel does not persist job tracking through reloads. Recheck the
actual transcript after reconnecting; an unavailable status is not proof that a
previously started native operation has stopped. Disconnecting/hiding the panel
stops new queue processing but does not cancel an accepted Premiere transcription.

Only named operations are accepted. New transcript operations require strict
parameters and a matching selected source ID. Expired requests cannot start
transcription, arbitrary script payloads remain rejected, and CEP files and
heartbeats remain separate.
