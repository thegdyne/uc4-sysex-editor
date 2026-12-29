/*
 * uc4-config.js: sparse UC4 setup configs (validate, apply to a dump, read from a dump, diff).
 *
 * Config file (numbers 1-based, as on the hardware; anything left out keeps the base dump):
 *   { "setup": 5, "label": "Bitwig",
 *     "groups": { "1": { "name": "bItG",
 *       "encoders": { "1": { "channel": 16, "type": "CCAb", "cc": 20 } },
 *       "push": {}, "green": {}, "faders": {}, "fader9": { "cc": 11 } } } }
 *
 * Node (bin/uc4ctl, tests) and the browser editor, which uses it for the change list.
 */
(function (root) {
'use strict';

const UC4 = typeof require === 'function' ? require('./uc4-sysex.js') : root.UC4;

// ============================================================
// Field tables
// ============================================================

const enumFrom = (names) => names.map((n, i) => [i, n]);
const BUTTON_TYPE_ENUM = UC4.BUTTON_TYPE_VALUES.map(v => [v, UC4.BUTTON_TYPES[v]]);

const RANGE_7BIT = { range: [0, 127] };
const CHANNEL = { range: [1, 16] };

// key: config key; label: diff/get name; src: field name in the UC4.read* object
const KINDS = {
    encoders: {
        label: 'enc', count: 8, read: UC4.readEncoder, write: UC4.writeEncoder,
        fields: {
            channel: CHANNEL,
            type: { enum: enumFrom(UC4.ENCODER_TYPES) },
            cc: RANGE_7BIT,
            min: RANGE_7BIT,
            max: RANGE_7BIT,
            acc: { enum: enumFrom(UC4.ACC_MODES) },
            display: { enum: enumFrom(UC4.DISPLAY_MODES) }
        }
    },
    push: {
        label: 'push', count: 8, read: UC4.readPush, write: UC4.writePush,
        fields: {
            channel: CHANNEL,
            type: { enum: BUTTON_TYPE_ENUM, src: 'typeNibble' },
            cc: RANGE_7BIT,
            lower: RANGE_7BIT,
            upper: RANGE_7BIT,
            mode: { enum: enumFrom(UC4.BUTTON_MODES) },
            display: { enum: enumFrom(UC4.BUTTON_DISPLAY_MODES) }
        }
    },
    green: {
        label: 'green', count: 8, read: UC4.readGreen, write: UC4.writeGreen,
        fields: {
            channel: CHANNEL,
            type: { enum: BUTTON_TYPE_ENUM, src: 'typeNibble' },
            cc: RANGE_7BIT,
            lower: RANGE_7BIT,
            upper: RANGE_7BIT,
            mode: { enum: enumFrom(UC4.BUTTON_MODES) },
            display: { enum: enumFrom(UC4.GREEN_DISPLAY_MODES) }
        }
    },
    faders: {
        label: 'fader', count: 8, read: UC4.readFader, write: UC4.writeFader,
        fields: {
            channel: CHANNEL,
            type: { enum: enumFrom(UC4.FADER_TYPES) },
            cc: RANGE_7BIT,
            min: RANGE_7BIT,
            max: RANGE_7BIT,
            mode: { enum: enumFrom(UC4.FADER_MODES) },
            display: { enum: enumFrom(UC4.DISPLAY_MODES) }
        }
    },
    fader9: {
        label: 'fader9', count: 1, single: true,
        read: (get, s, g) => UC4.readFader9(get, s, g),
        write: (set, s, g, i, d) => UC4.writeFader9(set, s, g, d),
        fields: {
            channel: CHANNEL,
            cc: RANGE_7BIT,
            min: RANGE_7BIT,
            max: RANGE_7BIT,
            mode: { enum: enumFrom(UC4.FADER_MODES) }
        }
    }
};

const KIND_KEYS = Object.keys(KINDS);
const LABEL_TO_KIND = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v.label, k]));
const GROUP_KEYS = ['name', ...KIND_KEYS];
const TOP_KEYS = ['setup', 'label', 'groups'];
const CCAH = UC4.ENCODER_TYPES.indexOf('CCAh');
const LABEL_RE = /^[a-zA-Z0-9 _-]{0,12}$/;

class ConfigError extends Error {
    constructor(errors) {
        super(errors.join('\n'));
        this.errors = errors;
    }
}

// ============================================================
// Value conversion
// ============================================================

// Stored value -> config value (mnemonic when known, else the integer)
function toConfigValue(spec, raw) {
    if (spec.enum) {
        const hit = spec.enum.find(([v]) => v === raw);
        return hit ? hit[1] : raw;
    }
    return raw;
}

function describeAllowed(spec) {
    if (spec.enum) return spec.enum.map(([v, n]) => `${n} (${v})`).join(', ');
    return `${spec.range[0]}-${spec.range[1]}`;
}

// Config value -> stored value, or { error }
function fromConfigValue(spec, value) {
    if (spec.enum) {
        if (typeof value === 'string') {
            const hit = spec.enum.find(([, n]) => n === value);
            if (hit) return { value: hit[0] };
            return { error: `"${value}" is not one of ${describeAllowed(spec)}` };
        }
        if (Number.isInteger(value)) {
            if (spec.enum.some(([v]) => v === value)) return { value };
            return { error: `${value} is not one of ${describeAllowed(spec)}` };
        }
        return { error: `${JSON.stringify(value)} must be a mnemonic string or an integer` };
    }
    if (!Number.isInteger(value)) return { error: `${JSON.stringify(value)} must be an integer ${describeAllowed(spec)}` };
    if (value < spec.range[0] || value > spec.range[1]) return { error: `${value} is out of range ${describeAllowed(spec)}` };
    return { value };
}

// Group name: string (7-segment charset, case folding only) or array of 4 bytes
function groupNameToValues(name) {
    if (Array.isArray(name)) {
        if (name.length === 4 && name.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) return { values: name.slice() };
        return { error: `${JSON.stringify(name)} must be a string or an array of 4 integers 0-255` };
    }
    if (typeof name !== 'string') return { error: `${JSON.stringify(name)} must be a string` };
    if (name.length > 4) return { error: `"${name}" is longer than 4 characters` };
    for (const ch of name) {
        const norm = UC4.normalizeInputChar(ch);
        if (norm === null || norm.toLowerCase() !== ch.toLowerCase()) {
            return { error: `"${name}": character "${ch}" is not in the 7-segment charset (${Object.values(UC4.GLYPH_TABLE).slice(0, 31).join('')}-_ and space); nearest: "${nearestGroupName(name)}"` };
        }
    }
    const r = UC4.stringToGroupNameValues(name);
    return r.error ? { error: `"${name}": ${r.error}` } : { values: r.values };
}

// Closest valid name: case folding, then the editor's look-alikes (K/X to H, M to n, V/W to U, Z to 2), else "-"
function nearestGroupName(name) {
    let out = '';
    for (const ch of String(name).slice(0, 4)) out += UC4.normalizeInputChar(ch) ?? '-';
    return out;
}

function groupNameFromValues(values) {
    const display = values.map(v => UC4.decodeGroupNameByte(v).glyph).join('');
    const back = display.length === 4 && UC4.stringToGroupNameValues(display);
    if (back && !back.error && back.values.every((v, i) => v === values[i])) return display;
    return values.slice();
}

// ============================================================
// Parse and validate
// ============================================================

function isPlainObject(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function checkIndexKey(key, max) {
    return /^[1-9][0-9]*$/.test(key) && Number(key) <= max;
}

// Returns { setup, label, groups: { g0: { name, kinds: { kind: { i0: { field: raw } } } } } }
// (0-based indexes, raw stored values). Throws ConfigError listing every problem.
function parseConfig(obj, file) {
    const errors = [];
    const where = (...parts) => [file, ...parts].filter(Boolean).join(' ');

    if (!isPlainObject(obj)) throw new ConfigError([`${where()}: config must be a JSON object`]);

    for (const k of Object.keys(obj)) {
        if (!TOP_KEYS.includes(k)) errors.push(`${where()}: unknown key "${k}" (allowed: ${TOP_KEYS.join(', ')})`);
    }

    const setup = obj.setup;
    if (!Number.isInteger(setup) || setup < 1 || setup > UC4.SETUPS) {
        errors.push(`${where()}: setup ${JSON.stringify(setup)} must be an integer 1-${UC4.SETUPS}`);
    }
    const sname = `setup ${setup}`;

    if (obj.label !== undefined && (typeof obj.label !== 'string' || !LABEL_RE.test(obj.label))) {
        errors.push(`${where(sname)} label: ${JSON.stringify(obj.label)} must be up to 12 characters of a-z A-Z 0-9 space _ -`);
    }

    const out = { setup, label: obj.label, groups: {} };
    const groups = obj.groups === undefined ? {} : obj.groups;
    if (!isPlainObject(groups)) errors.push(`${where(sname)}: groups must be an object keyed "1"-"8"`);

    for (const [gk, gv] of Object.entries(isPlainObject(groups) ? groups : {})) {
        const gname = `group ${gk}`;
        if (!checkIndexKey(gk, UC4.GROUPS)) { errors.push(`${where(sname, gname)}: group must be "1"-"${UC4.GROUPS}"`); continue; }
        if (!isPlainObject(gv)) { errors.push(`${where(sname, gname)}: must be an object`); continue; }
        const g = { kinds: {} };
        out.groups[Number(gk) - 1] = g;

        for (const [key, val] of Object.entries(gv)) {
            if (!GROUP_KEYS.includes(key)) { errors.push(`${where(sname, gname)}: unknown key "${key}" (allowed: ${GROUP_KEYS.join(', ')})`); continue; }
            if (key === 'name') {
                const r = groupNameToValues(val);
                if (r.error) errors.push(`${where(sname, gname)} name: ${r.error}`);
                else g.name = r.values;
                continue;
            }
            const kind = KINDS[key];
            const controls = kind.single ? { 1: val } : val;
            if (!isPlainObject(controls)) { errors.push(`${where(sname, gname)} ${key}: must be an object`); continue; }
            g.kinds[key] = {};
            for (const [ck, cv] of Object.entries(controls)) {
                const cname = kind.single ? kind.label : `${kind.label} ${ck}`;
                if (!kind.single && !checkIndexKey(ck, kind.count)) { errors.push(`${where(sname, gname, kind.label)}: control "${ck}" must be "1"-"${kind.count}"`); continue; }
                if (!isPlainObject(cv)) { errors.push(`${where(sname, gname, cname)}: must be an object`); continue; }
                const fields = {};
                for (const [fk, fv] of Object.entries(cv)) {
                    const spec = kind.fields[fk];
                    if (!spec) { errors.push(`${where(sname, gname, cname)}: unknown field "${fk}" (allowed: ${Object.keys(kind.fields).join(', ')})`); continue; }
                    const r = fromConfigValue(spec, fv);
                    if (r.error) errors.push(`${where(sname, gname, cname)} ${fk}: ${r.error}`);
                    else fields[fk] = r.value;
                }
                g.kinds[key][Number(ck) - 1] = fields;
            }
        }
    }

    if (errors.length) throw new ConfigError(errors);
    out.file = file;
    return out;
}

// Parse several configs; also rejects two files for the same setup.
function parseConfigs(list) {
    const errors = [];
    const parsed = [];
    const seen = new Map();
    for (const { obj, file } of list) {
        try {
            const c = parseConfig(obj, file);
            if (seen.has(c.setup)) errors.push(`${file}: setup ${c.setup} is also configured in ${seen.get(c.setup)}`);
            else seen.set(c.setup, file);
            parsed.push(c);
        } catch (e) {
            if (e instanceof ConfigError) errors.push(...e.errors); else throw e;
        }
    }
    if (errors.length) throw new ConfigError(errors);
    return parsed;
}

// ============================================================
// Apply and read
// ============================================================

// Control object from UC4.read* -> { field: stored value } in config field names
function controlFields(kind, data) {
    const out = {};
    for (const [fk, spec] of Object.entries(kind.fields)) out[fk] = data[spec.src || fk];
    return out;
}

function fieldsToControl(kind, fields) {
    const out = {};
    for (const [fk, spec] of Object.entries(kind.fields)) out[spec.src || fk] = fields[fk];
    return out;
}

// Apply parsed configs to buf (in place). Recalculates every checksum. Throws ConfigError.
function applyConfigs(buf, parsed) {
    const acc = UC4.accessor(buf);
    const errors = [];
    for (const c of parsed) {
        const s = c.setup - 1;
        for (const [g, grp] of Object.entries(c.groups).map(([k, v]) => [Number(k), v])) {
            if (grp.name && !UC4.writeGroupName(acc.set, s, g, grp.name)) {
                errors.push(`${c.file} setup ${c.setup} group ${g + 1} name: could not be written`);
            }
            for (const [key, controls] of Object.entries(grp.kinds)) {
                const kind = KINDS[key];
                for (const [i, fields] of Object.entries(controls).map(([k, v]) => [Number(k), v])) {
                    const merged = { ...controlFields(kind, kind.read(acc.get, s, g, i)), ...fields };
                    const cname = kind.single ? kind.label : `${kind.label} ${i + 1}`;
                    if (key === 'encoders' && merged.type === CCAH && merged.cc > 31) {
                        errors.push(`${c.file} setup ${c.setup} group ${g + 1} ${cname} cc: ${merged.cc} is out of range 0-31 for CCAh`);
                        continue;
                    }
                    kind.write(acc.set, s, g, i, fieldsToControl(kind, merged));
                }
            }
        }
    }
    if (errors.length) throw new ConfigError(errors);
    UC4.recalcAllChecksums(buf, acc.index);
    return acc.index;
}

// Read one setup as config. With ref (a reference buffer), only fields that differ from it.
function readSetup(buf, setup, { ref = null, full = false } = {}) {
    const a = UC4.accessor(buf);
    const r = ref ? UC4.accessor(ref) : null;
    const s = setup - 1;
    const groups = {};
    for (let g = 0; g < UC4.GROUPS; g++) {
        const grp = {};
        const name = UC4.readGroupName(a.get, s, g);
        const refName = r && UC4.readGroupName(r.get, s, g);
        if (full || !refName || name.values.some((v, k) => v !== refName.values[k])) grp.name = groupNameFromValues(name.values);
        for (const [key, kind] of Object.entries(KINDS)) {
            const controls = {};
            for (let i = 0; i < kind.count; i++) {
                const cur = controlFields(kind, kind.read(a.get, s, g, i));
                const old = r && !full ? controlFields(kind, kind.read(r.get, s, g, i)) : null;
                const out = {};
                for (const [fk, spec] of Object.entries(kind.fields)) {
                    if (!old || old[fk] !== cur[fk]) out[fk] = toConfigValue(spec, cur[fk]);
                }
                if (Object.keys(out).length) controls[i + 1] = out;
            }
            if (Object.keys(controls).length) grp[key] = kind.single ? controls[1] : controls;
        }
        if (Object.keys(grp).length) groups[g + 1] = grp;
    }
    return { setup, groups };
}

// One control as config fields (with mnemonics), or a group name
function getControl(buf, setup, group, label, number) {
    const a = UC4.accessor(buf);
    const s = setup - 1, g = group - 1;
    if (label === 'name') return groupNameFromValues(UC4.readGroupName(a.get, s, g).values);
    const key = LABEL_TO_KIND[label];
    if (!key) throw new Error(`unknown control "${label}" (use ${Object.values(KINDS).map(k => k.label).join(', ')}, name)`);
    const kind = KINDS[key];
    const i = kind.single ? 0 : number - 1;
    if (!kind.single && !(Number.isInteger(number) && number >= 1 && number <= kind.count)) throw new Error(`${label} number must be 1-${kind.count}`);
    const f = controlFields(kind, kind.read(a.get, s, g, i));
    return Object.fromEntries(Object.entries(kind.fields).map(([fk, spec]) => [fk, toConfigValue(spec, f[fk])]));
}

// ============================================================
// Semantic diff
// ============================================================

const fmt = (v) => (Array.isArray(v) ? JSON.stringify(v) : String(v));

// Byte position of every stored value of one control
function controlPositions(index, s, g, key, i) {
    const L = UC4.LAYOUT;
    const out = [];
    const add = (sec, bank, idx) => { const loc = UC4.locate(index, s, sec, bank, idx); if (loc) out.push(loc.pos); };
    if (key === 'name') for (let k = 0; k < 4; k++) add(UC4.SECTIONS.GROUP_NAMES, UC4.BANKS.GROUP_NAMES, g * 4 + k);
    else if (key === 'fader9') for (let k = 0; k < 5; k++) add(UC4.SECTIONS.FADER9, UC4.BANKS.FADER9, g * 5 + k);
    else {
        const lay = { encoders: L.encoder, push: L.push, green: L.green, faders: L.fader }[key];
        for (const [sec, bank] of Object.values(lay)) add(sec, bank, g * 8 + i);
    }
    return out;
}

// Lines like "S5 G1 enc 3: cc 22 -> 30". Every differing byte is accounted for:
// control fields first, then any remaining value, checksum or framing byte.
function diffDumps(a, b) {
    const lines = [];
    if (a.length !== b.length) return [`length ${a.length} -> ${b.length}`];
    const ia = UC4.buildIndex(a);
    const ib = UC4.buildIndex(b);
    const A = UC4.accessor(a, ia);
    const B = UC4.accessor(b, ib);
    const explained = new Set();

    for (let s = 0; s < UC4.SETUPS; s++) {
        for (let g = 0; g < UC4.GROUPS; g++) {
            const prefix = `S${s + 1} G${g + 1}`;
            const na = UC4.readGroupName(A.get, s, g);
            const nb = UC4.readGroupName(B.get, s, g);
            if (na && nb && na.values.some((v, k) => v !== nb.values[k])) {
                lines.push(`${prefix} name: ${fmt(groupNameFromValues(na.values))} -> ${fmt(groupNameFromValues(nb.values))}`);
                controlPositions(ia, s, g, 'name').forEach(p => explained.add(p));
            }
            for (const [key, kind] of Object.entries(KINDS)) {
                for (let i = 0; i < kind.count; i++) {
                    const fa = controlFields(kind, kind.read(A.get, s, g, i));
                    const fb = controlFields(kind, kind.read(B.get, s, g, i));
                    const cname = kind.single ? kind.label : `${kind.label} ${i + 1}`;
                    let any = false;
                    for (const [fk, spec] of Object.entries(kind.fields)) {
                        if (fa[fk] !== fb[fk]) {
                            lines.push(`${prefix} ${cname}: ${fk} ${fmt(toConfigValue(spec, fa[fk]))} -> ${fmt(toConfigValue(spec, fb[fk]))}`);
                            any = true;
                        }
                    }
                    if (any) controlPositions(ia, s, g, key, i).forEach(p => explained.add(p));
                }
            }
        }
    }

    // Anything else: per value (with its 3 bytes), checksums, framing
    const checksumPos = new Map();
    for (const sec of Object.keys(ia)) {
        for (const bank of Object.keys(ia[sec])) {
            const bk = ia[sec][bank];
            for (let k = 0; k < bk.valueCount; k++) {
                const p = bk.dataOffset + k * 3;
                if (explained.has(p)) { explained.add(p + 1); explained.add(p + 2); continue; }
                const va = UC4.decodeValue(a, bk.dataOffset, k);
                const vb = UC4.decodeValue(b, bk.dataOffset, k);
                if (a[p] !== b[p] || a[p + 1] !== b[p + 1] || a[p + 2] !== b[p + 2]) {
                    lines.push(`section 0x${Number(sec).toString(16).toUpperCase()} bank 0x${Number(bank).toString(16).toUpperCase()} value ${k}: ${va} -> ${vb}`);
                }
                explained.add(p); explained.add(p + 1); explained.add(p + 2);
            }
            for (let k = 0; k < 6; k++) checksumPos.set(bk.checksumOffset + k, [sec, bank, bk.checksumOffset]);
        }
    }
    const badA = new Set(UC4.verifyChecksums(a, ia).map(x => x.offset));
    const badB = new Set(UC4.verifyChecksums(b, ib).map(x => x.offset));
    const reportedChecksums = new Set();
    for (let p = 0; p < a.length; p++) {
        if (a[p] === b[p] || explained.has(p)) continue;
        if (checksumPos.has(p)) {
            const [sec, bank, off] = checksumPos.get(p);
            if (reportedChecksums.has(off)) continue;
            reportedChecksums.add(off);
            if (!badA.has(off) && !badB.has(off)) continue;
            const ca = UC4.readBankChecksum(a, off), cb = UC4.readBankChecksum(b, off);
            const hx = (n) => (n === null ? 'missing' : '0x' + n.toString(16).toUpperCase().padStart(4, '0'));
            const bad = [badA.has(off) && 'wrong in first', badB.has(off) && 'wrong in second'].filter(Boolean).join(', ');
            lines.push(`section 0x${Number(sec).toString(16).toUpperCase()} bank 0x${Number(bank).toString(16).toUpperCase()} checksum: ${hx(ca)} -> ${hx(cb)} (${bad})`);
            continue;
        }
        lines.push(`byte ${p}: 0x${a[p].toString(16).toUpperCase().padStart(2, '0')} -> 0x${b[p].toString(16).toUpperCase().padStart(2, '0')}`);
    }
    return lines;
}

const UC4Config = {
    KINDS, LABEL_TO_KIND, ConfigError,
    parseConfig, parseConfigs, applyConfigs, readSetup, getControl,
    diffDumps, groupNameToValues, nearestGroupName, groupNameFromValues
};

root.UC4Config = UC4Config;
if (typeof module !== 'undefined' && module.exports) module.exports = UC4Config;
})(typeof globalThis !== 'undefined' ? globalThis : this);
