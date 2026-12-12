'use strict';
// Stand-in for ALSA amidi in tests. Env: FAKE_AMIDI_PORTS (amidi -l body),
// FAKE_AMIDI_DUMP (file whose bytes -d prints as hex, after a short SysEx),
// FAKE_AMIDI_SENT (where -s copies the sent file).
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-l')) {
    process.stdout.write('Dir Device    Name\n' + (process.env.FAKE_AMIDI_PORTS || ''));
    process.exit(0);
}
const p = args.indexOf('-p');
if (p < 0 || !/^hw:/.test(args[p + 1])) { console.error('fake amidi: no port'); process.exit(1); }
const s = args.indexOf('-s');
if (s >= 0) { fs.copyFileSync(args[s + 1], process.env.FAKE_AMIDI_SENT); process.exit(0); }
if (args.includes('-d')) {
    const hex = (b) => Array.from(b, x => x.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    process.stdout.write('F0 7E 7F 06 01 F7\n');
    const bytes = fs.readFileSync(process.env.FAKE_AMIDI_DUMP);
    for (let i = 0; i < bytes.length; i += 4096) process.stdout.write(hex(bytes.subarray(i, i + 4096)) + (i + 4096 >= bytes.length ? '\n' : ' '));
    setInterval(() => {}, 1000);
}
