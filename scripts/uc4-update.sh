#!/usr/bin/env bash
# Regenerate setup 17 (Time Looper) from the plugin's MIDI map and layout, build, and show the
# diff; after Gareth says yes to that diff, send it and record it.
#
#   scripts/uc4-update.sh           from-map, build, diff against dumps/current.syx (nothing sent)
#   scripts/uc4-update.sh --send    send out/uc4.syx, copy out/last-sent.syx to
#                                   dumps/current.syx, commit and push
#
# The UC4 must be on the synth box USB with Bitwig stopped, and in receive mode, for --send.
# No routine round trip: the send process is proven (2026-12-12). Receive only after the UC4
# has been edited by hand: run uc4ctl receive first.
#
# uc4ctl runs in the localhost/uc4ctl-node container (no Node on the host). It reaches the
# synth box over SSH with ~/.ssh mounted read-only; SELinux labelling is off for that
# container so ~/.ssh is never relabelled.
set -euo pipefail
cd "$(dirname "$0")/.."
MAP_DIR="$(cd ../time-looper/midi && pwd)"
uc4ctl() {
    podman run --rm --network=host --userns=keep-id --security-opt label=disable \
        -e HOME=/home/node -v "$HOME/.ssh":/home/node/.ssh:ro \
        -v "$PWD":/w/uc4-sysex-editor -v "$MAP_DIR":/w/time-looper/midi:ro \
        -w /w/uc4-sysex-editor localhost/uc4ctl-node node bin/uc4ctl "$@"
}
if [[ "${1:-}" == --send ]]; then
    test -f out/uc4.syx
    uc4ctl send out/uc4.syx --yes
    cp out/last-sent.syx dumps/current.syx
    git add setups/ layouts/ dumps/current.syx
    git commit -m "Setup 17 (Time Looper) sent: $(git diff --cached --name-only | tr '\n' ' ')"
    git push
    exit 0
fi
uc4ctl from-map ../time-looper/midi/midi-map.json --setup 17 --channel 16 --include-tuning --layout layouts/time-looper.json --clear-rest
uc4ctl build
uc4ctl diff dumps/current.syx out/uc4.syx || true
echo
echo "nothing sent. After a yes to this diff: scripts/uc4-update.sh --send"
