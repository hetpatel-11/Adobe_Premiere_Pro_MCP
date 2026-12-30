# UXP: letting an agent run Premiere code

Two tools give an agent Premiere's UXP API directly:

- `search_uxp_api` looks up classes, methods and signatures, with the version of Adobe's published definitions each one first appeared in.
- `run_uxp_code` runs JavaScript the agent writes in the open project.

The regular tools still use the CEP panel. Both can be open at once, and neither answers for the other.

## Install

Needs Premiere 25.6 or newer and the Creative Cloud desktop app, signed in.

1. Run `premiere-pro-mcp --install-uxp`, or double-click `PremiereProMCP-UXP-<version>.ccx` from the GitHub release.
2. Open a project, then **Window > UXP Plugins > Premiere Pro MCP (UXP)**. It connects by itself.

For development, load `uxp-plugin/manifest.json` with UXP Developer Tool instead.
`node scripts/check-uxp-bridge.mjs` prints the open project and sequence.

## Writing code

The code is the body of an async function. In scope: `ppro`, `project`, `sequence`, `log()`, and `edit()`.

```js
const track = await sequence.getVideoTrack(0);
const [clip] = await track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
edit('Disable first clip', () => [clip.createSetDisabledAction(true)]);
return { disabled: await clip.isDisabled() };
```

`edit(label, build)` runs the returned actions in one transaction, so they are one undo step. If `build` throws, nothing changes. Changes made outside `edit()`, such as importing files or creating sequences, are not covered by that.

UXP has no razor cut, clip speed, track add/delete/lock, audio/video linking or audio transitions. Use the regular tools for those.

## Safety

- The code can change or delete anything in the open project, and read or write files your account can.
- The plugin has no network permission, so the code cannot send anything out itself. Results do go back to your AI client.
- If Premiere takes a request but does not answer in time, the tool reports `unknown_outcome` and tells the agent to check the project before trying again. It never repeats an edit through CEP.
- Requests travel as files in `~/.premiere-mcp-bridge/uxp`. This is not a barrier against other programs running as you.

## What has been tested

- **Premiere 26.0.0, macOS, UXP Developer Tool 2.2.1 (2026-12-29):** import, create sequence, overwrite, trim, effect, keyframes, video transition, marker, frame export, one undo for two actions, a failing edit leaving the project unchanged, and blocked network access.
- **Premiere 26.5.4, macOS:** reading the open project and sequence ([captured result](validation/uxp-roundtrip-premiere-26.5.4.json)).
- **Not tested:** Windows, Premiere 27, and installing the `.ccx` through Creative Cloud.

For Premiere 27 we compared Adobe's published API definitions for 26.2 and 27.0. The editing methods tested above are all still there. The only editing methods removed are `ProjectConverter.importFromFinalCutProXML` and `importFromOpenTimelineIO`. Some methods changed between sync and async, which is why agents are told to await everything.

Run `node scripts/generate-uxp-api.mjs` to refresh the lookup table when Adobe publishes a version.
