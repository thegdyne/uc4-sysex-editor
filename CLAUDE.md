# CLAUDE.md: uc4-sysex-editor

Faderfox UC4 configuration. Two front ends share one dump-format core:

- `index.html`: browser editor (do not restructure its UI).
- `bin/uc4ctl`: CLI for dump, build, diff, get, check, ports and from-map. Spec: `docs/SPEC-uc4ctl.md` (source of truth; if code disagrees, say so).
- `lib/uc4-sysex.js`: dump format (addressing, encoding, checksums, field packing, charset). Loaded by both.
- `lib/uc4-config.js`: sparse setup configs (validate, apply, read, diff). Loaded by both; the editor uses the diff.
- `lib/uc4-webmidi.js`: the editor's Web MIDI connection. No page code, tested with a fake.
- `lib/uc4-device-ui.js`: the editor's Connect, Read and Send dialogs. Checked in Chromium by `scripts/check-device-ui.js`.

## Programming the UC4 happens in rig-ctl

Layouts, the record of what is on the UC4, the gear map, send and receive moved to thegdyne/rig-ctl,
which uses this repo as a submodule (`vendor/uc4-sysex-editor`). Work there:

- Setups: `layouts/uc4/`. Time Looper placement: `layouts/uc4/from-map/`.
- On the UC4 now: `dumps/uc4/current.syx`.
- Gear map: `docs/NOTE-phase3-gear-map.md`. Read it before assigning any channel or CC.
- Workflow and hardware notes: `devices/uc4/docs/README.md`.

`uc4ctl send` and `uc4ctl receive` only print where they moved. This repo keeps the dump format (`lib/`),
the browser editor, the tests and fixtures. A change here reaches rig-ctl when its submodule pin is bumped.

## The UC4

18 setups x 8 groups. Per group: 8 encoders (`encoders`), 8 push buttons under the encoders (`push`),
8 green buttons (`green`), 8 faders (`faders`), Fader 9 / expression input (`fader9`), a 4-character group `name`.
All numbers in configs are 1-based, as on the hardware.

| Control | Field | Values |
|---|---|---|
| all | channel | 1-16 |
| all | cc | 0-127 (CC or note number). CCAh encoders: 0-31 (LSB goes to cc+32) |
| encoders | type | CCr1 (rel 1/127), CCr2 (rel 63/65), CCAb (absolute), PrGC, CCAh (14-bit), Pbnd, AFtt |
| encoders | min, max | 0-127 (min > max inverts) |
| encoders | acc | Acc0 (none) to Acc3 (most) |
| encoders, faders | display | OFF, Std, bPoL (bipolar) |
| faders | type | CCAb, PrGC, Pbnd, AFtt |
| faders, fader9 | mode | Jump (sends at once), Snap (pickup) |
| faders, fader9 | min, max | 0-127 |
| push, green | type | OFF, Note, CC, PrGC, AFtt (integers: 0, 16, 32, 48, 64) |
| push, green | mode | Momentary (upper on press, lower on release), Toggle (upper on, lower off) |
| push, green | lower, upper | 0-127 |
| push | display | OFF, Std |
| green | display (LED) | OFF, Std (button and MIDI), EXt (MIDI only) |
| group | name | up to 4 chars from `0-9 A b C d E F G H h I J L M n O P q r S t U Y Z - _ ' " =` and space. Case folds (a to A, B to b); other letters (K V W X) are rejected |

Integers are accepted for enum fields too (array index, or the nibble value for button type).
Full reference: `specs/UC4_JSON_SCHEMA.md` (its glyph table mirrors `GLYPH_TABLE` in `lib/uc4-sysex.js`; a test keeps them equal).

## Tests

Run `node --test` after any change under `lib/`. Useful reads: `uc4ctl dump <file> --setup N`,
`uc4ctl get <file> S5 G1 enc 3 [field]`, `uc4ctl check <file>`, `uc4ctl ports`.

No Node on the dev machine: run it in the `localhost/uc4ctl-node` container.

## House rules

- No em dashes in anything written.
- Every commit ends with `git push`.
- Targeted edits to `index.html`; never rewrite it.
