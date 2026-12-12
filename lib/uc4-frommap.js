/*
 * uc4-frommap.js: generate a setup config from a plugin MIDI map (e.g. time-looper/midi/midi-map.json).
 *
 *   continuous, and choice with "reaction": "continuous"  -> encoders, CCAb, map order
 *   choice with 3 options (pedal 3-way switches)           -> push, CC, Momentary (each press steps)
 *   other choice                                           -> encoders, CCAb
 *   toggle                                                 -> push, CC, Toggle, 127/0 (Overdub: Momentary, hold)
 *   trigger                                                -> push, CC, Momentary
 *   "tuning": true                                         -> skipped unless includeTuning
 *
 * Encoders and push buttons each fill group 1, then spill into group 2, and so on.
 * Node only.
 */
'use strict';

const CFG = require('./uc4-config.js');

const KINDS = ['continuous', 'toggle', 'trigger', 'choice'];
const MOMENTARY_TOGGLES = new Set(['proto_loop_overdub']);
const PER_GROUP = 8;
const GROUPS = 8;

class MapError extends Error {
    constructor(errors) {
        super(errors.join('\n'));
        this.errors = errors;
    }
}

function validateMap(map, file) {
    const errors = [];
    if (!map || !Array.isArray(map.parameters)) throw new MapError([`${file}: no "parameters" array`]);
    const byCc = new Map();
    map.parameters.forEach((p, i) => {
        const at = `${file}: parameter ${i + 1} (${p && p.id})`;
        if (!p || typeof p.id !== 'string' || typeof p.name !== 'string') { errors.push(`${at}: needs string id and name`); return; }
        if (!KINDS.includes(p.kind)) errors.push(`${at}: unknown kind ${JSON.stringify(p.kind)} (known: ${KINDS.join(', ')})`);
        if (p.kind === 'choice' && (!Array.isArray(p.options) || p.options.length < 2)) errors.push(`${at}: choice needs an options array`);
        if (!Number.isInteger(p.cc) || p.cc < 0 || p.cc > 127) errors.push(`${at}: cc ${JSON.stringify(p.cc)} is outside 0-127`);
        else if (byCc.has(p.cc)) errors.push(`${at}: cc ${p.cc} collides with ${byCc.get(p.cc)}`);
        else byCc.set(p.cc, p.id);
    });
    if (errors.length) throw new MapError(errors);
}

function placement(p) {
    if (p.kind === 'continuous') return 'enc';
    if (p.kind === 'choice') {
        if (p.reaction === 'continuous') return 'enc';
        return p.options.length === 3 ? 'push' : 'enc';
    }
    return 'push';
}

// Placement from a layout file:
//   { "groups": { "1": { "name": "LooP", "encoders": { "1": "<id>", ... }, "push": { "1": "<id>", ... } } } }
// Every non-tuning map id must be placed exactly once; ids must exist in the map; encoder-only and
// push-only parameters must sit on the right control. CCs and modes still come from the map.
function placeFromLayout(map, layout, { includeTuning, file, layoutFile }) {
    const errors = [];
    const byId = new Map(map.parameters.map(p => [p.id, p]));
    const placed = new Map();
    const slots = [];
    const names = {};
    const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
    if (!isObj(layout) || !isObj(layout.groups)) throw new MapError([`${layoutFile}: needs a "groups" object keyed "1"-"8"`]);
    for (const k of Object.keys(layout)) if (k !== 'groups' && k !== 'map') errors.push(`${layoutFile}: unknown key "${k}" (allowed: map, groups)`);
    for (const [gk, gv] of Object.entries(layout.groups)) {
        const g = Number(gk);
        if (!/^[1-8]$/.test(gk) || !isObj(gv)) { errors.push(`${layoutFile}: group "${gk}" must be "1"-"8" with an object`); continue; }
        for (const [key, val] of Object.entries(gv)) {
            if (key === 'name') { names[g] = val; continue; }
            if (key !== 'encoders' && key !== 'push') { errors.push(`${layoutFile}: group ${g}: unknown key "${key}" (allowed: name, encoders, push)`); continue; }
            if (!isObj(val)) { errors.push(`${layoutFile}: group ${g} ${key}: must be an object`); continue; }
            const kind = key === 'encoders' ? 'enc' : 'push';
            for (const [ck, id] of Object.entries(val)) {
                const at = `${layoutFile}: group ${g} ${kind} ${ck}`;
                if (!/^[1-8]$/.test(ck)) { errors.push(`${at}: control must be "1"-"8"`); continue; }
                const p = byId.get(id);
                if (!p) { errors.push(`${at}: "${id}" is not a parameter id in ${file}`); continue; }
                if (placed.has(id)) { errors.push(`${at}: "${id}" is already placed at ${placed.get(id)}`); continue; }
                if (p.tuning && !includeTuning) { errors.push(`${at}: "${id}" is a tuning parameter (pass --include-tuning)`); continue; }
                if (placement(p) !== kind) { errors.push(`${at}: "${id}" (${p.kind}${p.options ? ', ' + p.options.length + ' options' : ''}) belongs on ${placement(p) === 'enc' ? 'an encoder' : 'a push button'}`); continue; }
                placed.set(id, `group ${g} ${kind} ${ck}`);
                slots.push({ group: g, kind, control: Number(ck), param: p });
            }
        }
    }
    for (const p of map.parameters) {
        if (placed.has(p.id)) continue;
        if (!p.tuning || includeTuning) errors.push(`${layoutFile}: "${p.id}" (${p.name}) from ${file} is not placed`);
    }
    if (errors.length) throw new MapError(errors);
    return { slots, names };
}

// Automatic placement: map order, encoders and push buttons each fill group 1, then spill.
function placeAuto(map, { includeTuning, file }) {
    const params = map.parameters.filter(p => includeTuning || !p.tuning);
    const slots = [];
    for (const kind of ['enc', 'push']) {
        params.filter(p => placement(p) === kind).forEach((p, i) => {
            slots.push({ group: Math.floor(i / PER_GROUP) + 1, kind, control: (i % PER_GROUP) + 1, param: p });
        });
    }
    const groupCount = Math.max(1, ...slots.map(s => s.group));
    if (groupCount > GROUPS) {
        const n = (k) => slots.filter(s => s.kind === k).length;
        throw new MapError([`${file}: needs ${groupCount} groups (${n('enc')} encoders, ${n('push')} push buttons); the UC4 has ${GROUPS}`]);
    }
    return { slots, names: {} };
}

// Returns { config, rows, skipped, groupCount, spilled } or throws MapError.
// clearRest: every control in all 8 groups that is not placed becomes inert: push and green
// buttons OFF; encoders, faders and Fader 9 send CC clearCc (absolute) on the setup's channel,
// which must not be a CC in the map.
function fromMap(map, { setup, channel, includeTuning = false, names = null, file = 'midi-map.json', label = null, layout = null, layoutFile = 'layout.json', clearRest = false, clearCc = 3 }) {
    validateMap(map, file);
    const errors = [];
    if (!Number.isInteger(setup) || setup < 1 || setup > 18) errors.push(`--setup must be 1-18`);
    if (!Number.isInteger(channel) || channel < 1 || channel > 16) errors.push(`--channel must be 1-16`);
    if (clearRest) {
        if (!Number.isInteger(clearCc) || clearCc < 0 || clearCc > 127) errors.push(`--clear-cc must be 0-127`);
        else {
            const clash = map.parameters.find(p => p.cc === clearCc);
            if (clash) errors.push(`--clear-cc ${clearCc} is used by "${clash.id}" in ${file}`);
        }
    }
    if (errors.length) throw new MapError(errors);

    const skipped = map.parameters.filter(p => !includeTuning && p.tuning);
    const placed = layout ? placeFromLayout(map, layout, { includeTuning, file, layoutFile }) : placeAuto(map, { includeTuning, file });
    const { slots } = placed;
    const groupCount = Math.max(1, ...slots.map(s => s.group));

    // Group names: --names, else the layout's, else "tL N" for automatic layouts.
    const groupNames = {};
    for (let g = 1; g <= groupCount; g++) {
        const n = names ? names[g - 1] : layout ? placed.names[g] : `tL ${g}`;
        if (names && n === undefined) { errors.push(`--names gives ${names.length} names, layout needs ${groupCount}`); break; }
        if (n === undefined) continue;
        const r = CFG.groupNameToValues(n);
        if (r.error) errors.push(`group ${g} name: ${r.error}`);
        else groupNames[g] = n;
    }
    if (errors.length) throw new MapError(errors);

    const groups = {};
    const rows = [];
    for (let g = 1; g <= groupCount; g++) groups[g] = groupNames[g] !== undefined ? { name: groupNames[g] } : {};
    for (const { group: g, kind, control: c, param: p } of slots) {
        if (kind === 'enc') {
            (groups[g].encoders = groups[g].encoders || {})[c] = { channel, type: 'CCAb', cc: p.cc, min: 0, max: 127 };
            rows.push({ group: g, control: `enc ${c}`, name: p.name, id: p.id, cc: p.cc, mode: 'CCAb' });
        } else {
            const mode = p.kind === 'toggle' && !MOMENTARY_TOGGLES.has(p.id) ? 'Toggle' : 'Momentary';
            (groups[g].push = groups[g].push || {})[c] = { channel, type: 'CC', cc: p.cc, lower: 0, upper: 127, mode };
            rows.push({ group: g, control: `push ${c}`, name: p.name, id: p.id, cc: p.cc, mode: p.kind === 'choice' ? `${mode} (steps)` : mode });
        }
    }
    let cleared = 0;
    if (clearRest) {
        for (let g = 1; g <= GROUPS; g++) {
            const grp = groups[g] = groups[g] || {};
            for (const key of ['encoders', 'faders', 'push', 'green']) {
                for (let c = 1; c <= PER_GROUP; c++) {
                    if (grp[key] && grp[key][c]) continue;
                    const off = key === 'push' || key === 'green';
                    (grp[key] = grp[key] || {})[c] = off ? { type: 'OFF' } : { channel, type: 'CCAb', cc: clearCc };
                    cleared++;
                }
            }
            grp.fader9 = { channel, cc: clearCc };
            cleared++;
        }
    }
    for (const g of Object.keys(groups)) {
        for (const key of ['encoders', 'faders', 'push', 'green']) {
            if (groups[g][key]) groups[g][key] = Object.fromEntries(Object.entries(groups[g][key]).sort((x, y) => Number(x[0]) - Number(y[0])));
        }
        if (!Object.keys(groups[g]).length) delete groups[g];
    }
    rows.sort((a, b) => a.group - b.group || a.control.localeCompare(b.control, 'en', { numeric: true }));
    const count = new Map();
    for (const r of rows) count.set(r.name, (count.get(r.name) || 0) + 1);
    for (const r of rows) if (count.get(r.name) > 1) r.name = `${r.name} (${r.id})`;

    const config = { setup, label: label || (map.plugin || '').slice(0, 12) || undefined, groups };
    if (config.label === undefined) delete config.label;
    CFG.parseConfig(JSON.parse(JSON.stringify(config)), 'generated config');
    const unnamed = Object.keys(groups).map(Number).filter(g => g <= groupCount && groupNames[g] === undefined);
    return { config, rows, skipped, groupCount, spilled: !layout && groupCount > 1, unnamed, cleared };
}

function formatTable(rows) {
    const head = ['group', 'control', 'name', 'CC', 'mode'];
    const data = rows.map(r => [`G${r.group}`, r.control, r.name, String(r.cc), r.mode]);
    const w = head.map((h, i) => Math.max(h.length, ...data.map(d => d[i].length)));
    const line = (cells) => cells.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd();
    return [line(head), line(w.map(n => '-'.repeat(n))), ...data.map(line)].join('\n');
}

module.exports = { fromMap, formatTable, MapError, placement };
