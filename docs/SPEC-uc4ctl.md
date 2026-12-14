# SPEC: uc4ctl (Claude Code-driven UC4 configuration)

> send, receive, setups and dumps/current.syx moved to thegdyne/rig-ctl (`rig uc4`). Below, those parts are history.

Gareth, 2026-12-05. Tier: Medium (spec only). Lives in the existing repo thegdyne/uc4-sysex-editor. The browser editor stays as it is; this adds a command-line tool and a config format that Claude Code can drive.

## What it is

You describe a UC4 layout in plain English to Claude Code. Claude edits a short config file in git, runs `uc4ctl build`, shows you a readable diff, and sends the result to the UC4.

```
"Setup 5: Bitwig remote controls on encoder group 1, channel 16, CC 20 to 27.
 Push buttons as notes 36 to 43. Name the group bItG."
  -> Claude edits setups/05-bitwig.json
  -> uc4ctl build -> out/uc4.syx
  -> uc4ctl diff dumps/current.syx out/uc4.syx
  -> you approve -> uc4ctl send out/uc4.syx
```

Not in v1: a new GUI, WebMIDI in the browser editor, live per-control MIDI edits (the UC4 only takes a full dump), or restructuring the UI part of index.html.

## Taken from the browser editor

| Kept | From index.html |
|---|---|
| Value encoding 4D 2x 1x (decodeValue, encodeValue) | lines ~3838-3850 |
| Section and bank index scan (buildIndex) | ~3852 |
| Setup addressing: stride 5, Fader 9 4-per-section, group-name map (computeActualLocation) | ~3875 |
| Bank checksum, 16-bit sum in 4B..4C (recalcBankChecksum) | ~3916 |
| SECTIONS and BANKS tables | ~3562 |
| Field packing per control (channel/type nibbles, acc/display, button typeNibble) | Control Value Helpers, ~3971 |
| Group name 7-segment charset and normalisation | ~3610 |
| Dump validation: single F0..F7 message, 100,640 bytes | validateSyx, ~3434 |
| factory_default.syx as the reference dump | repo root |

Changed on purpose:

| Browser editor | uc4ctl | Why |
|---|---|---|
| Core logic inline in a 12.7k-line HTML file | lib/uc4-sysex.js, loaded by both the editor and the CLI | One definition of the dump format (SSOT); the two cannot drift |
| Full 18x8 JSON export (44k lines) | Sparse config: only what differs from the base dump | One setup fits on a screen; diffs in git mean something |
| Checksums recalculated for dirty banks only | Recalculate every bank on build | Cheap (100 KB), removes a whole class of bug |
| No tests | node --test, golden round trip on the factory dump, CI | The safety net that lets Claude edit without you checking bytes |
| Send via a SysEx librarian by hand | uc4ctl send via amidi | One command from Claude |

## Repo layout

```
uc4-sysex-editor/
  index.html              loads lib/uc4-sysex.js instead of inline core
  lib/uc4-sysex.js        parse, encode, address, checksum, field packing, validation
  lib/uc4-config.js       sparse config: validate, apply to buffer, read from buffer
  bin/uc4ctl              CLI entry (Node, no dependencies)
  setups/                 sparse configs, one file per setup you care about
  dumps/                  captured dumps from the hardware (current.syx, dated copies)
  out/                    build output (gitignored)
  test/                   node:test suites + fixtures  (remove test/ from .gitignore)
  CLAUDE.md               how Claude works in this repo
  .github/workflows/ci.yml
```

lib/uc4-sysex.js is a plain script that sets `globalThis.UC4` and also does `module.exports` when present, so it works from `<script src>` on file:// and from Node with no build step.

## Config format

One JSON file per setup. Numbers are 1-based, as shown on the hardware. Anything left out keeps the value from the base dump.

```json
{
  "setup": 5,
  "label": "Bitwig",
  "groups": {
    "1": {
      "name": "bItG",
      "encoders": {
        "1": { "channel": 16, "type": "CCAb", "cc": 20 },
        "2": { "channel": 16, "type": "CCAb", "cc": 21 }
      },
      "push": {
        "1": { "channel": 16, "type": "Note", "cc": 36, "mode": "Momentary" }
      },
      "green": {},
      "faders": {
        "1": { "channel": 16, "type": "CCAb", "cc": 7, "mode": "Snap" }
      },
      "fader9": { "channel": 16, "cc": 11 }
    }
  }
}
```

Rules:

- Field names and ranges follow specs/UC4_JSON_SCHEMA.md. Enum fields take the UC4's own mnemonics as strings (CCAb, CCr1, Note, Snap, Acc3, bPoL); integers are also accepted.
- Unknown keys, out-of-range values and invalid group-name characters fail the build with the file, setup, group, control and field named. Nothing is silently clamped.
- CCAh encoders: cc must be 0-31.
- No shorthand (no ranges, no auto-increment). Claude writes each control out; the file stays obvious to read.
- label is editor metadata only (not stored on the UC4). It is written into the editor's setup labels when the browser editor imports.

Base dump: dumps/current.syx if present, else factory_default.syx. This keeps any edits you made on the hardware itself, as long as you dumped them first.

## CLI

| Command | Does |
|---|---|
| `uc4ctl dump <in.syx> [--setup N] [--full]` | Print the dump as config JSON. Default: only what differs from factory. --full prints every field. |
| `uc4ctl build [-o out/uc4.syx] [--base file.syx] [setups/*.json]` | Apply configs to the base dump, recalculate all checksums, validate, write. |
| `uc4ctl diff <a.syx> <b.syx>` | Semantic diff: `S5 G1 enc 3: cc 22 -> 30`. Exit 1 if different. |
| `uc4ctl get <file.syx> S5 G1 enc 3 [field]` | Read one control. |
| `uc4ctl check <file.syx>` | Validate framing, length and every bank checksum. |
| `uc4ctl send <file.syx> [--port hw:X,0,0] [--host synth]` | check, then `amidi -p <port> -s <file>`, over SSH when --host is given. |
| `uc4ctl receive [-o dumps/current.syx] [--port] [--host]` | Run `amidi -d` until one full dump arrives (you trigger the dump on the UC4), check it, save it, and keep a dated copy. |
| `uc4ctl ports [--host]` | List MIDI ports and highlight the one matching Faderfox UC4. |

Port is found by name (Faderfox UC4) when --port is not given. Default host and port are in uc4ctl.json at the repo root.

The synth box only needs amidi (alsa-utils), not Node. Building happens wherever the repo is checked out; send --host copies the file over and runs amidi remotely.

## CLAUDE.md (contents)

- What the UC4 has: 18 setups x 8 groups; per group 8 encoders, 8 push buttons, 8 green buttons, 8 faders, Fader 9. Parameter meanings: a short table drawn from UC4_JSON_SCHEMA.md.
- Gear map: which MIDI channel and CCs each instrument uses (Hapax, Digitakt 2, Bitwig, drum-engine CC 20-27 per slot). Single place for this; Claude reads it before assigning anything.
- Workflow, every time:
  1. `uc4ctl receive` first if you have changed anything on the hardware since the last dump.
  2. Edit setups/*.json only. Never edit .syx files or index.html core logic to make a layout.
  3. `uc4ctl build` then `uc4ctl diff dumps/current.syx out/uc4.syx`, and show the diff.
  4. `uc4ctl send` only after you say yes.
  5. Commit the setup JSON with a message naming the setups changed, then git push.
- Run `node --test` after any change under lib/.

## Tests and CI

`node --test` on every push (GitHub Actions, Node LTS, no dependencies):

1. Factory round trip: parse factory_default.syx, recalculate every checksum, and the bytes are identical. This proves the checksum code against hardware-made data.
2. Full decode/encode: read all 4,752 controls and 144 group names into config, write them into a blank copy of the buffer, and the bytes are identical.
3. One edit: change one field; only that value's 3 bytes and its bank's checksum bytes differ from factory.
4. Addressing: for every setup, group and control type, the computed location is inside a real bank and within its valueCount. No two (setup, control, field) map to the same bytes.
5. Validation: each rule in Config format has a failing fixture.
6. Editor parity: a dump exported by the browser editor after an edit matches `uc4ctl build` of the same edit (fixture captured once from the editor).
7. Hardware fixture: one real dump from your UC4 with known non-factory edits, checked with `uc4ctl dump`. Added when you capture it.

## Phases

0. Fix known bugs in index.html (Small): duplicate refreshMainEditorIfNeeded (conflict map stale after Setup Manager actions), triple escapeHtml (the winning one doesn't escape `"`), inconsistent label regex `\\-_`, no bounds check in setValue.
1. Extract core: lib/uc4-sysex.js, index.html loads it, tests 1-4 green, editor still works by hand (load factory, edit, export, diff against the pre-extraction export).
2. CLI and config: dump, build, diff, get, check, tests 5-6, CLAUDE.md.
3. Hardware: ports, send, receive against the UC4 on the synth box; test 7; first real setup (drum-engine edit layout) built and sent by Claude.

## Done when

All met 2026-12-12.

- [x] Factory round trip and full decode/encode are byte-identical in CI.
  Tests 1 and 2 in `test/uc4-sysex.test.js`; GitHub Actions CI green on every push.
- [x] Claude, from one sentence, writes a setup file, builds it, shows a diff naming every changed control, and you approve it.
  `setups/16-bitwig.json` (CC 40-55) and `setups/17-time-looper.json` (from-map with `layouts/time-looper.json`), each diff approved before sending.
- [x] `uc4ctl send` loads it on the UC4, and the encoders send what the diff said (checked in a MIDI monitor).
  Setup 17, channel 16: enc 1 CC 14; fader 1 CC 112, 0-127; green 2 Overdub CC 106, 127 on press, 0 on release, in fader groups 3 and 4; green 5 Spread CC 73 and green 1 Loop CC 103 toggling 127/0.
- [x] `uc4ctl receive` straight after gives a dump with no diff against what was sent.
  `dumps/uc4-2026-12-12-174240.syx` (setups 16 and 17) and `dumps/uc4-2026-12-12-174739.syx` (Time Looper layout v2): byte-identical to `out/last-sent.syx`.
- [x] The browser editor opens the built .syx and shows the same values.
  Headless Chromium, `dumps/current.syx` on file://: the editor's readers match `uc4ctl dump --full` for all 4,752 controls and 144 group names (32,976 fields), and the rendered inputs for setup 17 (encoder groups 1-2, fader groups 3-4, 442 values) match too. No page errors.
- [x] CI fails on a deliberately broken checksum and on an out-of-range config value.
  A dump with one flipped byte in `dumps/` fails "repo: every committed dump passes check" (E205); `setups/*.json` with cc 200 fails "repo: setups/*.json build cleanly". Both shown with `node --test`, which is what CI runs.

## Open questions

- Does the UC4 accept a full dump at full USB speed through amidi, or does it need a slower send? Test in phase 3 with the factory dump first.
  Answered: yes, plain `amidi -s` works (about 32 s for 100,640 bytes). Tested with the captured dump, not factory, to keep the hand edits.
- Does receiving a dump change the active setup or group on the UC4? Still open.
- Can a dump be requested over MIDI, or only started from the UC4's menu? Assumed menu only.
  Used from the menu (SndA). The UC4 holds back the last bytes of a dump until the next send, so SndA usually needs doing twice.
- Where do the setup files live: this repo (assumed) or alongside synth-payload so a rig state is versioned together?
- Sending from the Mac: amidi is Linux only. v1 sends via the synth box; a Mac path (e.g. sendmidi) only if needed.
