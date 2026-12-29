'use strict';
// factory-Sndc-SE*.syx: a real UC4's own one-setup dumps (factory data, firmware 02.05),
// from github.com/MarvinHauke/UC4_Editor (MIT, Copyright (c) 2026 PfoRsten).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const UC4 = require('../lib/uc4-sysex.js');
const CFG = require('../lib/uc4-config.js');
const { createLink } = require('../lib/uc4-webmidi.js');

const read = (...p) => new Uint8Array(fs.readFileSync(path.join(__dirname, ...p)));
const FACTORY = read('..', 'factory_default.syx');
const HARDWARE = read('fixtures', 'hardware-2026-12-12.syx');

test('a one-setup dump cut from the full dump is byte-identical to the UC4\'s own', () => {
    for (const n of [9, 17, 18]) {
        const own = read('fixtures', `factory-Sndc-SE${String(n).padStart(2, '0')}.syx`);
        assert.deepEqual(UC4.buildSetupDump(FACTORY, n - 1), own);
        assert.deepEqual(UC4.inspectDump(own), { kind: 'one', setup: n - 1, firmware: '02.05' });
    }
});

test('applying one setup changes that setup only, for all 18', () => {
    for (let s = 0; s < 18; s++) {
        const buf = new Uint8Array(FACTORY);
        assert.equal(UC4.applySetupDump(buf, UC4.buildSetupDump(HARDWARE, s)), s);
        assert.equal(UC4.checkDump(buf).valid, true);
        assert.deepEqual(UC4.buildSetupDump(buf, s), UC4.buildSetupDump(HARDWARE, s));
        for (let o = 0; o < 18; o++) if (o !== s) assert.deepEqual(UC4.buildSetupDump(buf, o), UC4.buildSetupDump(FACTORY, o));
        assert.ok(CFG.diffDumps(FACTORY, buf).every(line => line.startsWith(`S${s + 1} `)));
    }
});

test('inspectDump refuses damaged, foreign and firmware messages', () => {
    assert.equal(UC4.inspectDump(FACTORY).kind, 'all');
    const one = UC4.buildSetupDump(FACTORY, 4);
    const change = (i, v) => { const b = new Uint8Array(one); b[i] = v; return b; };
    assert.match(UC4.inspectDump(change(24, 0x1F)).error, /checksum/);
    assert.match(UC4.inspectDump(change(9, 0x11)).error, /not a setup dump/);
    assert.match(UC4.inspectDump(change(6, 0x17)).error, /not a UC4/);
    assert.ok(UC4.inspectDump(one.slice(0, 4000)).error);
    assert.ok(UC4.inspectDump(Uint8Array.of(0xF0, 1, 0xF7)).error);
});

test('every library entry has its file, with the right hash', () => {
    const dir = path.join(__dirname, '..', 'library');
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    for (const e of index.entries) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, e.file))).digest('hex');
        assert.equal(e.contentHash, `sha256-${hash}`, e.id);
    }
});

function fakeAccess(names = ['Faderfox UC4']) {
    const sent = [];
    const ports = () => new Map(names.map((name, i) => [String(i), {
        name, state: 'connected', async open() {}, send(b) { sent.push(b); }
    }]));
    return { inputs: ports(), outputs: ports(), sent };
}

test('link: connects by name, sends, and joins split SysEx', async () => {
    const access = fakeAccess(['MOTU M6', 'Faderfox UC4']);
    const got = [];
    let asked;
    const link = createLink({ requestAccess: async (o) => { asked = o; return access; }, onSysex: m => got.push([...m]) });
    await assert.rejects(link.send([0xF0, 0xF7]), /not connected/);
    assert.equal(await link.connect(), 'connected');
    assert.deepEqual(asked, { sysex: true });
    await link.send([0xF0, 0xF7]);
    assert.equal(access.sent.length, 1);
    const input = access.inputs.get('1');
    for (const data of [[0xB0, 1, 2], [0xF0, 1], [0xF8], [2, 0xF7], [0xF0, 9], [0xB0, 1, 2], [3, 0xF7], [0xF0, 5, 0xF7]]) input.onmidimessage({ data });
    assert.deepEqual(got, [[0xF0, 1, 2, 0xF7], [0xF0, 5, 0xF7]]);
});

test('link: unplug, two UC4s, refusal, no Web MIDI, busy port', async () => {
    const access = fakeAccess();
    const link = createLink({ requestAccess: async () => access });
    await link.connect();
    access.outputs.get('0').open = async () => { throw new Error('busy'); };
    await assert.rejects(link.send([0xF0, 0xF7]), /busy/);
    access.inputs.get('0').state = 'disconnected';
    access.onstatechange();
    assert.equal(link.state, 'missing');
    assert.equal(await createLink({ requestAccess: async () => fakeAccess(['UC4', 'UC4']) }).connect(), 'several');
    assert.equal(await createLink({ requestAccess: async () => { throw new Error('no'); } }).connect(), 'denied');
    assert.equal(await createLink({}).connect(), 'unsupported');
});
