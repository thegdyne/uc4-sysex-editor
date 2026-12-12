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

// Returns { config, rows, skipped } or throws MapError.
function fromMap(map, { setup, channel, includeTuning = false, names = null, file = 'midi-map.json', label = null }) {
    validateMap(map, file);
    const errors = [];
    if (!Number.isInteger(setup) || setup < 1 || setup > 18) errors.push(`--setup must be 1-18`);
    if (!Number.isInteger(channel) || channel < 1 || channel > 16) errors.push(`--channel must be 1-16`);
    if (errors.length) throw new MapError(errors);

    const params = map.parameters.filter(p => includeTuning || !p.tuning);
    const skipped = map.parameters.filter(p => !includeTuning && p.tuning);
    const enc = params.filter(p => placement(p) === 'enc');
    const push = params.filter(p => placement(p) === 'push');
    const groupCount = Math.max(Math.ceil(enc.length / PER_GROUP), Math.ceil(push.length / PER_GROUP), 1);
    if (groupCount > GROUPS) throw new MapError([`${file}: needs ${groupCount} groups (${enc.length} encoders, ${push.length} push buttons); the UC4 has ${GROUPS}`]);

    const groupNames = names || Array.from({ length: groupCount }, (_, g) => `tL ${g + 1}`);
    if (groupNames.length < groupCount) throw new MapError([`--names gives ${groupNames.length} names, layout needs ${groupCount}`]);
    groupNames.slice(0, groupCount).forEach((n, g) => {
        const r = CFG.groupNameToValues(n);
        if (r.error) errors.push(`group ${g + 1} name: ${r.error}`);
    });
    if (errors.length) throw new MapError(errors);

    const groups = {};
    const rows = [];
    for (let g = 0; g < groupCount; g++) groups[g + 1] = { name: groupNames[g] };

    enc.forEach((p, i) => {
        const g = Math.floor(i / PER_GROUP) + 1, c = (i % PER_GROUP) + 1;
        (groups[g].encoders = groups[g].encoders || {})[c] = { channel, type: 'CCAb', cc: p.cc, min: 0, max: 127 };
        rows.push({ group: g, control: `enc ${c}`, name: p.name, id: p.id, cc: p.cc, mode: 'CCAb' });
    });
    push.forEach((p, i) => {
        const g = Math.floor(i / PER_GROUP) + 1, c = (i % PER_GROUP) + 1;
        const mode = p.kind === 'toggle' && !MOMENTARY_TOGGLES.has(p.id) ? 'Toggle' : 'Momentary';
        (groups[g].push = groups[g].push || {})[c] = { channel, type: 'CC', cc: p.cc, lower: 0, upper: 127, mode };
        rows.push({ group: g, control: `push ${c}`, name: p.name, id: p.id, cc: p.cc, mode: p.kind === 'choice' ? `${mode} (steps)` : mode });
    });
    rows.sort((a, b) => a.group - b.group || a.control.localeCompare(b.control, 'en', { numeric: true }));
    const count = new Map();
    for (const r of rows) count.set(r.name, (count.get(r.name) || 0) + 1);
    for (const r of rows) if (count.get(r.name) > 1) r.name = `${r.name} (${r.id})`;

    const config = { setup, label: label || (map.plugin || '').slice(0, 12) || undefined, groups };
    if (config.label === undefined) delete config.label;
    CFG.parseConfig(JSON.parse(JSON.stringify(config)), 'generated config');
    return { config, rows, skipped, groupCount, spilled: groupCount > 1 };
}

function formatTable(rows) {
    const head = ['group', 'control', 'name', 'CC', 'mode'];
    const data = rows.map(r => [`G${r.group}`, r.control, r.name, String(r.cc), r.mode]);
    const w = head.map((h, i) => Math.max(h.length, ...data.map(d => d[i].length)));
    const line = (cells) => cells.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd();
    return [line(head), line(w.map(n => '-'.repeat(n))), ...data.map(line)].join('\n');
}

module.exports = { fromMap, formatTable, MapError, placement };
