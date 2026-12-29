'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const UC4 = require('../lib/uc4-sysex.js');

const FACTORY = new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'factory_default.syx')));
const copy = () => new Uint8Array(FACTORY);

const KINDS = {
    encoder: [UC4.readEncoder, UC4.writeEncoder],
    push: [UC4.readPush, UC4.writePush],
    green: [UC4.readGreen, UC4.writeGreen],
    fader: [UC4.readFader, UC4.writeFader]
};

function diffPositions(a, b) {
    const out = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) out.push(i);
    return out;
}

function allLocations() {
    const locs = [];
    for (let s = 0; s < UC4.SETUPS; s++) {
        for (const kind of ['encoder', 'push', 'green', 'fader']) {
            for (const [field, [sec, bank]] of Object.entries(UC4.LAYOUT[kind])) {
                for (let i = 0; i < 64; i++) locs.push({ s, what: `${kind}.${field}[${i}]`, sec, bank, idx: i });
            }
        }
        for (let i = 0; i < 40; i++) locs.push({ s, what: `fader9[${i}]`, sec: UC4.SECTIONS.FADER9, bank: UC4.BANKS.FADER9, idx: i });
        for (let i = 0; i < 32; i++) locs.push({ s, what: `groupName[${i}]`, sec: UC4.SECTIONS.GROUP_NAMES, bank: UC4.BANKS.GROUP_NAMES, idx: i });
    }
    return locs;
}

test('factory dump is valid and every checksum matches', () => {
    assert.equal(UC4.validateSyx(FACTORY).valid, true);
    const r = UC4.checkDump(FACTORY);
    assert.deepEqual(r.errors, []);
    assert.equal(r.bankCount, 430);
});

test('1. factory round trip: recalculating every checksum gives identical bytes', () => {
    const buf = copy();
    UC4.recalcAllChecksums(buf);
    assert.deepEqual(diffPositions(buf, FACTORY), []);
});

test('2. full decode/encode: all 4,752 controls and 144 group names into a blank buffer', () => {
    const src = UC4.accessor(FACTORY);
    const config = [];
    let controls = 0;
    let names = 0;
    for (let s = 0; s < UC4.SETUPS; s++) {
        for (let g = 0; g < UC4.GROUPS; g++) {
            const grp = { name: UC4.readGroupName(src.get, s, g) };
            names++;
            for (const [kind, [read]] of Object.entries(KINDS)) {
                grp[kind] = [];
                for (let c = 0; c < 8; c++) { grp[kind].push(read(src.get, s, g, c)); controls++; }
            }
            grp.fader9 = UC4.readFader9(src.get, s, g);
            controls++;
            config.push({ s, g, grp });
        }
    }
    assert.equal(controls, 4752);
    assert.equal(names, 144);

    const buf = copy();
    const dst = UC4.accessor(buf);
    for (const l of allLocations()) {
        if (l.what.startsWith('fader9[') && l.idx % 5 === 4) continue;
        assert.ok(dst.set(l.s, l.sec, l.bank, l.idx, 0), `blank ${l.what} setup ${l.s + 1}`);
    }
    for (const { s, g, grp } of config) {
        assert.ok(UC4.writeGroupName(dst.set, s, g, grp.name.values));
        for (const [kind, [, write]] of Object.entries(KINDS)) {
            for (let c = 0; c < 8; c++) write(dst.set, s, g, c, grp[kind][c]);
        }
        UC4.writeFader9(dst.set, s, g, grp.fader9);
    }
    UC4.recalcAllChecksums(buf, dst.index);
    assert.deepEqual(diffPositions(buf, FACTORY), []);
});

test('3. one edit changes only that value and its bank checksum', () => {
    const buf = copy();
    const acc = UC4.accessor(buf);
    const s = 4, g = 0, e = 2;
    const enc = UC4.readEncoder(acc.get, s, g, e);
    assert.notEqual(enc.cc, 30);
    UC4.writeEncoder(acc.set, s, g, e, { ...enc, cc: 30 });
    UC4.recalcAllChecksums(buf, acc.index);

    const loc = UC4.locate(acc.index, s, ...UC4.LAYOUT.encoder.cc, g * 8 + e);
    const allowed = new Set([loc.pos, loc.pos + 1, loc.pos + 2]);
    for (let k = 0; k < 6; k++) allowed.add(loc.checksumOffset + k);
    const changed = diffPositions(buf, FACTORY);
    assert.ok(changed.length > 0);
    for (const p of changed) assert.ok(allowed.has(p), `unexpected change at ${p}`);
    assert.equal(UC4.readEncoder(acc.get, s, g, e).cc, 30);
    assert.deepEqual(UC4.verifyChecksums(buf, acc.index), []);
});

test('4. addressing: every location is inside a real bank, and no two share bytes', () => {
    const index = UC4.buildIndex(FACTORY);
    const seen = new Map();
    for (const l of allLocations()) {
        const loc = UC4.locate(index, l.s, l.sec, l.bank, l.idx);
        assert.ok(loc, `setup ${l.s + 1} ${l.what} has no location`);
        assert.ok(loc.valueIdx < index[loc.secId][loc.bank].valueCount);
        const key = loc.pos;
        assert.ok(!seen.has(key), `setup ${l.s + 1} ${l.what} overlaps ${seen.get(key)}`);
        seen.set(key, `setup ${l.s + 1} ${l.what}`);
    }
    assert.equal(seen.size, 18 * (20 * 64 + 40 + 32));
});

test('locate rejects out-of-range value indexes', () => {
    const index = UC4.buildIndex(FACTORY);
    assert.equal(UC4.locate(index, 0, 0x1C, 0x00, 64), null);
    assert.equal(UC4.locate(index, 0, 0x1C, 0x00, -1), null);
    assert.equal(UC4.locate(index, 18, 0x1C, 0x00, 0), null);
    const acc = UC4.accessor(copy(), index);
    assert.equal(acc.set(0, 0x1C, 0x40, 0, 256), false);
    assert.equal(acc.set(0, 0x1C, 0x40, 0, 1.5), false);
});

test('validateSyx and checkDump reject bad dumps', () => {
    assert.equal(UC4.validateSyx(new Uint8Array(0)).code, 'E103');
    assert.equal(UC4.validateSyx(FACTORY.slice(0, 1000)).code, 'E202');
    let buf = copy(); buf[0] = 0x00;
    assert.equal(UC4.validateSyx(buf).code, 'E201');
    buf = copy(); buf[500] = 0xF7;
    assert.equal(UC4.validateSyx(buf).code, 'E206');
    const short = new Uint8Array(FACTORY.length - 1); short.set(FACTORY.slice(0, short.length - 1)); short[short.length - 1] = 0xF7;
    assert.equal(UC4.validateSyx(short).code, 'E203');

    buf = copy();
    const loc = UC4.locate(UC4.buildIndex(buf), 0, 0x1C, 0x40, 0);
    buf[loc.checksumOffset + 5] ^= 0x01;
    const r = UC4.checkDump(buf);
    assert.equal(r.valid, false);
    assert.match(r.errors[0], /E205: section 0x1C bank 0x40/);
});

test('group name charset', () => {
    assert.deepEqual(UC4.stringToGroupNameValues('GrP1').values, [16, 26, 24, 1]);
    assert.deepEqual(UC4.stringToGroupNameValues('Hi').values, [17, 18, 38, 38]);
    assert.ok(UC4.stringToGroupNameValues('a!').error);
    const acc = UC4.accessor(FACTORY);
    assert.equal(UC4.readGroupName(acc.get, 0, 0).display, 'GrP1');
});

test('M, U and Y have the codes a real UC4 shows (21, 29, 31)', () => {
    // Gareth's UC4, 2026-12-29, photographed: codes 21,21,29,29 show two wide n shapes, then two U.
    // Y = 31 is from an earlier hardware note and the Faderfox list.
    assert.deepEqual(UC4.stringToGroupNameValues('MUYn').values, [21, 29, 31, 22]);
    assert.equal([21, 29, 31, 22].map(v => UC4.decodeGroupNameByte(v).glyph).join(''), 'MUYn');
});

test('every one of the UC4\'s 39 name characters survives being shown and typed back', () => {
    for (let v = 0; v <= 38; v++) {
        const { glyph } = UC4.decodeGroupNameByte(v);
        assert.equal(glyph.length, 1);
        assert.deepEqual(UC4.stringToGroupNameValues(glyph.repeat(4)).values, [v, v, v, v], `code ${v}`);
    }
});

test('specs/UC4_JSON_SCHEMA.md glyph table matches GLYPH_TABLE', () => {
    const md = fs.readFileSync(path.join(__dirname, '..', 'specs', 'UC4_JSON_SCHEMA.md'), 'utf8');
    const rows = [...md.matchAll(/^\| (\d+) \| `(.)` \|/gm)].map(m => [Number(m[1]), m[2]]);
    const doc = Object.fromEntries(rows.filter(([v]) => v <= 31));
    for (let v = 0; v <= 31; v++) assert.equal(doc[v], UC4.GLYPH_TABLE[v], `value ${v}`);
    const extra = Object.fromEntries(rows.filter(([v]) => v > 31));
    assert.deepEqual(extra, { 32: 'Z', 33: '-', 34: '_', 35: "'", 36: '"', 37: '=', 38: ' ' });
});
