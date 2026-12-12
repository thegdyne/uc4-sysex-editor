'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const CFG = require('../lib/uc4-config.js');
const MIDI = require('../lib/uc4-midi.js');
const FROMMAP = require('../lib/uc4-frommap.js');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const UC4CTL = path.join(ROOT, 'bin', 'uc4ctl');
const MAP = JSON.parse(fs.readFileSync(path.join(FIX, 'time-looper-midi-map.json'), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'uc4ctl-'));

const PORTS = 'IO  hw:0,0,0  M6 MIDI 1\nIO  hw:2,0,0  Faderfox UC4 MIDI 1\n';
function fakeEnv(extra = {}) {
    return { ...process.env, UC4CTL_AMIDI: `${process.execPath} ${path.join(ROOT, 'scripts', 'fake-amidi.js')}`, FAKE_AMIDI_PORTS: PORTS, ...extra };
}
const run = (args, env) => spawnSync(process.execPath, [UC4CTL, ...args], { encoding: 'utf8', cwd: ROOT, env });

// ---------- from-map ----------

test('from-map: Time Looper layout follows the placement rules', () => {
    const { config, rows, skipped } = FROMMAP.fromMap(MAP, { setup: 17, channel: 16 });
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    const nonTuning = MAP.parameters.filter(p => !p.tuning);
    assert.equal(rows.length, nonTuning.length);
    assert.equal(skipped.length, MAP.parameters.length - nonTuning.length);

    for (const p of nonTuning) {
        const r = byId[p.id];
        assert.equal(r.cc, p.cc, p.id);
        if (p.kind === 'continuous' || p.reaction === 'continuous') assert.match(r.control, /^enc /, p.id);
        if (p.kind === 'choice' && p.options.length === 3) assert.equal(r.mode, 'Momentary (steps)', p.id);
        if (p.kind === 'toggle') assert.equal(r.mode, p.id === 'proto_loop_overdub' ? 'Momentary' : 'Toggle', p.id);
    }
    assert.equal(byId.proto_clock.control, 'enc 7');

    const encOrder = rows.filter(r => r.control.startsWith('enc')).map(r => r.id);
    const mapOrder = nonTuning.filter(p => FROMMAP.placement(p) === 'enc').map(p => p.id);
    assert.deepEqual(encOrder, mapOrder);

    const g1 = config.groups[1];
    assert.deepEqual(g1.encoders[1], { channel: 16, type: 'CCAb', cc: MAP.parameters[0].cc, min: 0, max: 127 });
    assert.deepEqual(g1.push[5], { channel: 16, type: 'CC', cc: 33, lower: 0, upper: 127, mode: 'Toggle' });
    assert.equal(config.setup, 17);
    assert.equal(config.label, 'Time Looper');
    CFG.parseConfig(config, 'x');
});

test('from-map: tuning entries only with includeTuning; other choices go on encoders', () => {
    const { rows } = FROMMAP.fromMap(MAP, { setup: 17, channel: 16, includeTuning: true });
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    assert.match(byId.proto_tune_reverb.control, /^enc /);
    assert.match(byId.proto_tune_rv_type.control, /^enc /);
    assert.equal(byId.proto_tune_rv_reset.mode, 'Momentary');
    assert.equal(rows.length, MAP.parameters.length);
});

test('from-map: fails on CC collision, CC out of range, unknown kind', () => {
    const bad = (mutate, expect) => {
        const m = JSON.parse(JSON.stringify(MAP));
        mutate(m.parameters);
        assert.throws(() => FROMMAP.fromMap(m, { setup: 17, channel: 16, file: 'm.json' }), (e) => e.errors.some(x => x.includes(expect)));
    };
    bad(p => { p[1].cc = p[0].cc; }, `collides with ${MAP.parameters[0].id}`);
    bad(p => { p[0].cc = 128; }, 'cc 128 is outside 0-127');
    bad(p => { p[0].cc = -1; }, 'cc -1 is outside 0-127');
    bad(p => { p[0].kind = 'knob'; }, 'unknown kind "knob"');
});

test('from-map: too many controls for 8 groups fails; bad group names fail', () => {
    const many = { plugin: 'X', parameters: Array.from({ length: 65 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, kind: 'continuous', cc: i })) };
    assert.throws(() => FROMMAP.fromMap(many, { setup: 1, channel: 1 }), /needs 9 groups/);
    assert.throws(() => FROMMAP.fromMap(MAP, { setup: 17, channel: 16, names: ['LooP', 'MIX', 'X'] }), /group 2 name/);
});

test('cli from-map: writes the setup file and prints the table', () => {
    const out = path.join(tmp(), '17.json');
    const r = run(['from-map', path.join(FIX, 'time-looper-midi-map.json'), '--setup', '17', '--channel', '16', '-o', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /group\s+control\s+name\s+CC\s+mode/);
    assert.match(r.stdout, /G3\s+push 1\s+Overdub\s+106\s+Momentary/);
    assert.match(r.stdout, /Modify \(proto_wet_modify\)/);
    const cfg = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(cfg.setup, 17);
    const b = run(['build', '--base', 'factory_default.syx', '-o', path.join(path.dirname(out), 'b.syx'), out]);
    assert.equal(b.status, 0, b.stderr);
});

// ---------- ports, send, receive (fake amidi) ----------

test('ports: finds the UC4 by name', () => {
    const r = run(['ports', '--local'], fakeEnv());
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\* IO  hw:2,0,0 +Faderfox UC4 MIDI 1/);
    assert.match(r.stdout, /UC4: hw:2,0,0 locally/);
    const none = run(['ports', '--local'], fakeEnv({ FAKE_AMIDI_PORTS: 'IO  hw:0,0,0  M6 MIDI 1\n' }));
    assert.equal(none.status, 1);
    assert.equal(MIDI.parsePorts(PORTS).length, 2);
});

test('send: without --yes shows the diff and sends nothing; with --yes sends the exact bytes', () => {
    const dir = tmp();
    const sent = path.join(dir, 'sent.syx');
    const file = path.join(FIX, 'editor-export-s5.syx');
    let r = run(['send', file, '--local'], fakeEnv({ FAKE_AMIDI_SENT: sent }));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /S5 G1 enc 3: cc 10 -> 30/);
    assert.match(r.stdout, /not sent/);
    assert.equal(fs.existsSync(sent), false);

    r = run(['send', file, '--local', '--yes'], fakeEnv({ FAKE_AMIDI_SENT: sent }));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readFileSync(sent), fs.readFileSync(file));

    const broken = path.join(dir, 'broken.syx');
    const b = fs.readFileSync(file); b[200] ^= 1; fs.writeFileSync(broken, b);
    r = run(['send', broken, '--local', '--yes'], fakeEnv({ FAKE_AMIDI_SENT: sent + '2' }));
    assert.equal(r.status, 2);
    assert.equal(fs.existsSync(sent + '2'), false);
});

test('receive: skips other SysEx, saves the dump and a dated copy, stops amidi', async () => {
    const dir = tmp();
    const out = path.join(dir, 'current.syx');
    const src = path.join(FIX, 'editor-export-wide.syx');
    const child = spawn(process.execPath, [UC4CTL, 'receive', '--local', '-o', out, '--timeout', '20'], { cwd: ROOT, env: fakeEnv({ FAKE_AMIDI_DUMP: src }) });
    let stdout = '';
    child.stdout.on('data', d => { stdout += d; });
    const code = await new Promise(res => child.on('close', res));
    assert.equal(code, 0, stdout);
    assert.match(stdout, /ignored a 6-byte SysEx message/);
    assert.deepEqual(fs.readFileSync(out), fs.readFileSync(src));
    const dated = fs.readdirSync(dir).filter(f => /^uc4-\d{4}-\d\d-\d\d-\d{6}\.syx$/.test(f));
    assert.equal(dated.length, 1);
});

test('sysexCollector handles messages split across chunks', () => {
    const got = [];
    const feed = MIDI.sysexCollector(m => { got.push(Array.from(m)); return false; });
    feed('F0 0'); feed('1 F8 02 '); feed('F7 F0 03 F7');
    feed('\n');
    assert.deepEqual(got, [[0xF0, 0x01, 0x02, 0xF7], [0xF0, 0x03, 0xF7]]);
});

// ---------- from-map --layout ----------

const LAYOUT = JSON.parse(fs.readFileSync(path.join(ROOT, 'layouts', 'time-looper.json'), 'utf8'));
const withLayout = (layout) => FROMMAP.fromMap(MAP, { setup: 17, channel: 16, layout, layoutFile: 'l.json', file: 'm.json' });

test('from-map --layout: places ids where the layout says; CCs and modes come from the map', () => {
    const { config, rows, unnamed } = withLayout(LAYOUT);
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    assert.equal(byId.proto_loop_overdub.control, 'push 2');
    assert.equal(byId.proto_loop_overdub.group, 1);
    assert.equal(byId.proto_loop_overdub.mode, 'Momentary');
    assert.equal(byId.proto_wet_mode.mode, 'Momentary (steps)');
    assert.equal(byId.proto_ramp_sweep_top.group, 3);
    for (const p of MAP.parameters.filter(q => !q.tuning)) assert.equal(byId[p.id].cc, p.cc, p.id);
    assert.equal(config.groups[1].name, 'LooP');
    assert.equal(config.groups[2].name, 'SEt');
    assert.equal(config.groups[2].encoders[8], undefined);
    assert.deepEqual(unnamed, []);
    assert.equal(config.groups[3].name, 'SEt2');
});

test('from-map --layout: fails on unknown id, missing id, duplicate, wrong control, tuning', () => {
    const bad = (mutate, expect) => {
        const l = JSON.parse(JSON.stringify(LAYOUT));
        mutate(l.groups);
        assert.throws(() => withLayout(l), (e) => e.errors.some(x => x.includes(expect)), expect);
    };
    bad(g => { g[1].encoders[1] = 'proto_nope'; }, 'group 1 enc 1: "proto_nope" is not a parameter id in m.json');
    bad(g => { delete g[3]; }, '"proto_ramp_sweep_top" (Sweep Top) from m.json is not placed');
    bad(g => { g[2].encoders[8] = 'proto_mix'; }, '"proto_mix" is already placed at group 1 enc 2');
    bad(g => { g[2].encoders[8] = g[1].push[6]; delete g[1].push[6]; }, 'belongs on a push button');
    bad(g => { g[3].push[2] = 'proto_tune_rv_size'; }, 'is a tuning parameter');
    bad(g => { g[1].knobs = {}; }, 'unknown key "knobs"');
});

// ---------- from-map --clear-rest ----------

test('from-map --clear-rest: setup 17 sends no map CC except from the placed controls', () => {
    const UC4 = require('../lib/uc4-sysex.js');
    const { config, rows, cleared } = FROMMAP.fromMap(MAP, { setup: 17, channel: 16, layout: LAYOUT, layoutFile: 'l.json', clearRest: true });
    assert.equal(cleared, 8 * 33 - rows.length);
    const hw = new Uint8Array(fs.readFileSync(path.join(FIX, 'hardware-2026-12-12.syx')));
    const buf = new Uint8Array(hw);
    CFG.applyConfigs(buf, CFG.parseConfigs([{ obj: JSON.parse(JSON.stringify(config)), file: '17.json' }]));
    assert.deepEqual(UC4.checkDump(buf).errors, []);

    const mapCcs = new Set(MAP.parameters.map(p => p.cc));
    const placed = new Map(rows.map(r => [`${r.group} ${r.control}`, r.cc]));
    const s = CFG.readSetup(buf, 17, { full: true });
    const label = { encoders: 'enc', push: 'push', green: 'green', faders: 'fader' };
    let sending = 0;
    for (const [g, grp] of Object.entries(s.groups)) {
        for (const [key, controls] of Object.entries(grp)) {
            if (key === 'name') continue;
            const list = key === 'fader9' ? { 1: controls } : controls;
            for (const [c, f] of Object.entries(list)) {
                if (f.type === 'OFF') continue;
                sending++;
                const where = `${g} ${key === 'fader9' ? 'fader9' : label[key] + ' ' + c}`;
                if (placed.has(where)) { assert.equal(f.cc, placed.get(where), where); continue; }
                assert.equal(f.channel, 16, where);
                assert.equal(f.cc, 3, where);
                assert.ok(!mapCcs.has(f.cc), where);
            }
        }
    }
    assert.equal(sending, 8 * (8 + 8 + 1) + 17);

    const s16 = CFG.readSetup(hw, 16, { full: true });
    for (const grp of Object.values(s16.groups)) {
        for (const key of ['encoders', 'faders']) for (const f of Object.values(grp[key])) assert.ok(!(f.channel === 16 && f.cc === 3), 'setup 16 sends CC 3 on ch 16');
        assert.ok(!(grp.fader9.channel === 16 && grp.fader9.cc === 3));
    }
});

test('from-map --clear-rest: fails if the clear CC is a map CC', () => {
    assert.throws(() => FROMMAP.fromMap(MAP, { setup: 17, channel: 16, layout: LAYOUT, clearRest: true, clearCc: 14 }), /--clear-cc 14 is used by "proto_wet_time"/);
});
