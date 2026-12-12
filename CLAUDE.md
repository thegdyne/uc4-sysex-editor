# CLAUDE.md: uc4-sysex-editor

Faderfox UC4 configuration. Two front ends share one dump-format core:

- `index.html`: browser editor (do not restructure its UI).
- `bin/uc4ctl`: CLI that Claude drives. Spec: `docs/SPEC-uc4ctl.md` (source of truth; if code disagrees, say so).
- `lib/uc4-sysex.js`: dump format (addressing, encoding, checksums, field packing, charset). Loaded by both.
- `lib/uc4-config.js`: sparse setup configs (validate, apply, read, diff).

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
| group | name | up to 4 chars from `0-9 A b C d E F G H h I J L n O P q r S t U Y - _` and space. Case folds (a to A, B to b); other letters (K M V W X Z) are rejected |

Integers are accepted for enum fields too (array index, or the nibble value for button type).
Full reference: `specs/UC4_JSON_SCHEMA.md` (its glyph table mirrors `GLYPH_TABLE` in `lib/uc4-sysex.js`; a test keeps them equal).

## Gear map

Read this before assigning any channel or CC. It is the only place this lives, and it lists only what is mapped today.
Anything not listed here is unassigned: ask Gareth before using it.

| Instrument | UC4 setup | Channel | Controls | Source |
|---|---|---|---|---|
| Bitwig (synth box) | 16 | 16 | G1 encoders CC 40-47, G2 encoders CC 48-55, absolute (CCAb). Polymer cutoff = CC 40, resonance = CC 41 | `setups/16-bitwig.json`; Bitwig host mappings |
| Time Looper (plugin) | 17 | 16 | CCs from the map only (14-33, 63-106 today); placement in `layouts/time-looper.json` | thegdyne/time-looper `midi/midi-map.json` |

Setup 16 moved to CC 40-55 on 2026-12-12 so it no longer overlaps Time Looper, which listens on all channels:
any CC used by both would drive both, whichever UC4 setup is active. Keep CC 40-55 out of the Time Looper map,
and check any new assignment on channel 16 against both rows.

Regenerate setup 17 after a map or layout change: `scripts/uc4-update.sh` (from-map, build, diff; nothing sent), which runs
`uc4ctl from-map ../time-looper/midi/midi-map.json --setup 17 --channel 16 --include-tuning --layout layouts/time-looper.json --clear-rest`
(it fails if the layout names an id that is not in the map, or misses one). `--clear-rest` makes every other control in
setup 17 inert: buttons OFF, encoders, faders and Fader 9 send CC 3 on channel 16 (CC 3 is in neither the map nor setup 16).

Only setup 17 is used with Time Looper. Setups 1-15 and 18 are not cleaned and may send CCs that Time Looper
reacts to (it listens on all channels); that is accepted. Do not rely on a host channel filter (Logic has none).

## Rig

Normal use: UC4 on the Hapax USB host, reaching Bitwig through Hapax MIDI thru into the MOTU M6 DIN. Never send a dump that way.
Send or receive a dump: UC4 plugged straight into the synth box USB, Bitwig stopped (it holds the MIDI ports).
uc4ctl runs amidi there over SSH as user `synth` (`uc4ctl.json`: host `synth@synth`), because only the seat user `synth` can open the ALSA MIDI devices.
The port is found by name (`Faderfox UC4`), never by number. `--local` runs amidi on this machine instead.

## Workflow, every time

1. `uc4ctl receive` first, only when Gareth says he has edited the UC4 by hand. Gareth starts the dump from the UC4 menu (SndA, usually twice: the UC4 holds back the last bytes until the next send). `receive` prints progress every 10,000 bytes; if it stalls just under 100,640, ask for a second SndA.
2. Edit `setups/*.json` only. One file per setup, named `NN-name.json`. Write every control out; no ranges or shorthand. Never edit `.syx` files or `index.html` core logic to make a layout.
   Plugin layouts come from the plugin's MIDI map: `uc4ctl from-map <map.json> --setup N --channel N`, never hand-copied CCs. Show the printed table before building.
3. `node bin/uc4ctl build`, then `node bin/uc4ctl diff dumps/current.syx out/uc4.syx`, and show the whole diff. For setup 17, `scripts/uc4-update.sh` does from-map, build and diff.
4. Only after Gareth says yes to that diff: `uc4ctl send out/uc4.syx --yes` (setup 17: `scripts/uc4-update.sh --send`). Without `--yes` it only prints the diff.
   The UC4 takes about 32 s to receive a full dump; Gareth puts it in receive mode first (encoder 7 until rc00).
5. Straight after a send: copy `out/last-sent.syx` to `dumps/current.syx`, commit the setup JSON, layout and `dumps/current.syx` with a message naming the setups changed, then `git push`. `scripts/uc4-update.sh --send` does all of this.
   No routine round trip: the send process is proven (2026-12-12). Receive only when Gareth says he has edited the UC4 by hand.

No Node on the dev machine: uc4ctl runs in the `localhost/uc4ctl-node` container, as `scripts/uc4-update.sh` does (SSH keys mounted read-only, SELinux labelling off for that container so `~/.ssh` is never relabelled).

Run `node --test` after any change under `lib/`. Useful reads: `uc4ctl dump <file> --setup N`, `uc4ctl get <file> S5 G1 enc 3 [field]`, `uc4ctl check <file>`, `uc4ctl ports`.

## House rules

- No em dashes in anything written.
- Every commit ends with `git push`.
- Targeted edits to `index.html`; never rewrite it.
