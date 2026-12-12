'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const UC4 = require('../lib/uc4-sysex.js');
const CFG = require('../lib/uc4-config.js');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const FACTORY = new Uint8Array(fs.readFileSync(path.join(ROOT, 'factory_default.syx')));
const UC4CTL = path.join(ROOT, 'bin', 'uc4ctl');
const run = (...args) => spawnSync(process.execPath, [UC4CTL, ...args], { encoding: 'utf8', cwd: ROOT });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'uc4ctl-'));

test('5. validation: every config rule has a failing fixture', async (t) => {
    const cases = JSON.parse(fs.readFileSync(path.join(FIX, 'invalid-configs.json'), 'utf8'));
    for (const c of cases) {
        await t.test(c.rule, () => {
            const attempt = () => {
                const parsed = CFG.parseConfigs([{ obj: c.config, file: 'bad.json' }]);
                if (c.apply) CFG.applyConfigs(new Uint8Array(FACTORY), parsed);
            };
            assert.throws(attempt, (e) => {
                assert.ok(e instanceof CFG.ConfigError, `expected ConfigError, got ${e}`);
                assert.ok(e.errors.some(m => m.startsWith('bad.json') && m.includes(c.expect)), `"${c.expect}" not in:\n${e.errors.join('\n')}`);
                return true;
            });
        });
    }
});

test('5. validation: two files for the same setup', () => {
    assert.throws(() => CFG.parseConfigs([{ obj: { setup: 3 }, file: 'a.json' }, { obj: { setup: 3 }, file: 'b.json' }]),
        (e) => e.errors.some(m => m === 'b.json: setup 3 is also configured in a.json'));
});

test('5. validation: every problem is reported, not just the first', () => {
    const bad = { setup: 5, groups: { 1: { encoders: { 1: { cc: 200, channel: 0 } }, name: 'MMMM' } } };
    assert.throws(() => CFG.parseConfig(bad, 'x.json'), (e) => e.errors.length === 3);
});

test('6. editor parity: uc4ctl build matches the browser editor export of the same edit', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(FIX, 'editor-parity-s5.json'), 'utf8'));
    const buf = new Uint8Array(FACTORY);
    CFG.applyConfigs(buf, CFG.parseConfigs([{ obj: cfg, file: 'editor-parity-s5.json' }]));
    const editor = new Uint8Array(fs.readFileSync(path.join(FIX, 'editor-export-s5.syx')));
    assert.deepEqual(Buffer.from(buf), Buffer.from(editor));
});

test('6. editor parity (wide): 8 setups, every addressing scheme, zero and inverted values', () => {
    const dir = path.join(FIX, 'editor-parity-wide');
    const list = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()
        .map(f => ({ obj: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), file: f }));
    assert.equal(list.length, 8);
    const buf = new Uint8Array(FACTORY);
    CFG.applyConfigs(buf, CFG.parseConfigs(list));
    const editor = new Uint8Array(fs.readFileSync(path.join(FIX, 'editor-export-wide.syx')));
    assert.deepEqual(Buffer.from(buf), Buffer.from(editor));
});

test('dump round trip: every factory setup as a full config rebuilds the same bytes', () => {
    const buf = new Uint8Array(FACTORY);
    const list = [];
    for (let s = 1; s <= 18; s++) list.push({ obj: CFG.readSetup(FACTORY, s, { full: true }), file: `s${s}.json` });
    const acc = UC4.accessor(buf);
    for (let s = 0; s < 18; s++) for (let i = 0; i < 64; i++) acc.set(s, 0x1C, 0x40, i, 0);
    CFG.applyConfigs(buf, CFG.parseConfigs(list));
    assert.deepEqual(Buffer.from(buf), Buffer.from(FACTORY));
});

test('sparse dump of an edited dump gives back the config', () => {
    const editor = new Uint8Array(fs.readFileSync(path.join(FIX, 'editor-export-s5.syx')));
    const cfg = JSON.parse(fs.readFileSync(path.join(FIX, 'editor-parity-s5.json'), 'utf8'));
    delete cfg.label;
    assert.deepEqual(JSON.parse(JSON.stringify(CFG.readSetup(editor, 5, { ref: FACTORY }))), cfg);
});

test('diff names every changed control and reports bad checksums', () => {
    const editor = new Uint8Array(fs.readFileSync(path.join(FIX, 'editor-export-s5.syx')));
    const lines = CFG.diffDumps(FACTORY, editor);
    assert.equal(lines.length, 10);
    assert.ok(lines.includes('S5 G1 enc 3: cc 10 -> 30'));
    assert.ok(lines.includes('S5 G1 name: GrP1 -> bItG'));
    assert.deepEqual(CFG.diffDumps(FACTORY, FACTORY), []);

    const broken = new Uint8Array(FACTORY);
    const loc = UC4.locate(UC4.buildIndex(broken), 0, 0x1C, 0x40, 0);
    broken[loc.checksumOffset + 5] ^= 1;
    assert.deepEqual(CFG.diffDumps(FACTORY, broken), ['section 0x1C bank 0x40 checksum: 0x0DE0 -> 0x0DE1 (wrong in second)']);

    const global = new Uint8Array(FACTORY);
    const gi = UC4.buildIndex(global);
    UC4.encodeValue(global, gi[0x7F][0x00].dataOffset, 0, 5);
    UC4.recalcAllChecksums(global, gi);
    assert.match(CFG.diffDumps(FACTORY, global)[0], /^section 0x7F bank 0x0 value 0: \d+ -> 5$/);
});

test('cli: build, diff, get, check, dump exit codes', () => {
    const dir = tmp();
    const out = path.join(dir, 'out.syx');
    let r = run('build', '--base', 'factory_default.syx', '-o', out, 'test/fixtures/editor-parity-s5.json');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /10 changes vs base/);

    r = run('diff', 'factory_default.syx', out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /S5 G1 fader9: mode Jump -> Snap/);
    assert.equal(run('diff', out, out).status, 0);

    r = run('get', out, 'S5', 'G1', 'enc', '3', 'cc');
    assert.equal(r.stdout.trim(), '30');
    r = run('get', out, 'S5', 'G1', 'name');
    assert.equal(r.stdout.trim(), 'bItG');
    assert.equal(run('get', out, 'S19', 'G1', 'enc', '1').status, 2);

    assert.equal(run('check', out).status, 0);
    const broken = new Uint8Array(fs.readFileSync(out));
    broken[200] ^= 1;
    fs.writeFileSync(path.join(dir, 'broken.syx'), broken);
    r = run('check', path.join(dir, 'broken.syx'));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /E205/);

    r = run('dump', out, '--setup', '5');
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).groups['1'].encoders['3'].cc, 30);
});

test('cli: build with an invalid config fails and writes nothing', () => {
    const dir = tmp();
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, JSON.stringify({ setup: 5, groups: { 1: { encoders: { 3: { cc: 128 } } } } }));
    const out = path.join(dir, 'out.syx');
    const r = run('build', '--base', 'factory_default.syx', '-o', out, bad);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /setup 5 group 1 enc 3 cc: 128 is out of range 0-127/);
    assert.equal(fs.existsSync(out), false);
});

test('repo: every committed dump passes check', () => {
    const dumps = path.join(ROOT, 'dumps');
    const files = fs.existsSync(dumps) ? fs.readdirSync(dumps).filter(f => f.endsWith('.syx')) : [];
    for (const f of files) {
        const r = UC4.checkDump(new Uint8Array(fs.readFileSync(path.join(dumps, f))));
        assert.ok(r.valid, `dumps/${f}: ${r.errors.join('; ')}`);
    }
});

test('repo: setups/*.json build cleanly', () => {
    const out = path.join(tmp(), 'uc4.syx');
    const r = run('build', '-o', out);
    assert.equal(r.status, 0, r.stderr);
});

test('7. hardware fixture: real UC4 dump (2026-12-12) reads back its known edits', () => {
    const hw = new Uint8Array(fs.readFileSync(path.join(FIX, 'hardware-2026-12-12.syx')));
    assert.deepEqual(UC4.checkDump(hw).errors, []);
    const push = {}, green = {};
    for (let i = 1; i <= 8; i++) {
        push[i] = { type: 'CC', cc: 90 + i };
        green[i] = { type: 'CC', cc: 80 + i };
    }
    assert.deepEqual(JSON.parse(JSON.stringify(CFG.readSetup(hw, 1, { ref: FACTORY }))), { setup: 1, groups: { 1: { push }, 4: { green } } });
    for (let s = 2; s <= 18; s++) assert.deepEqual(CFG.readSetup(hw, s, { ref: FACTORY }).groups, {}, `setup ${s}`);
    assert.equal(CFG.diffDumps(FACTORY, hw).length, 32);
});
