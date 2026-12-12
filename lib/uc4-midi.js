/*
 * uc4-midi.js: talk to the UC4 through ALSA amidi, locally or over SSH (Node only).
 *
 * The UC4's port is found by name, never by number. UC4CTL_AMIDI replaces the
 * amidi command (tests use a fake); it is split on spaces.
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const UC4 = require('./uc4-sysex.js');

const PORT_RE = /^hw:\d+,\d+(,\d+)?$/;
const REMOTE_PID = '/tmp/uc4ctl-receive.pid';

function amidiCommand() {
    return (process.env.UC4CTL_AMIDI || 'amidi').split(' ').filter(Boolean);
}

function shellQuote(s) {
    return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Run amidi once, locally or on host. Returns { status, stdout, stderr }.
function runAmidi(args, { host, input } = {}) {
    let r;
    if (host) {
        const remote = [...amidiCommand(), ...args].map(shellQuote).join(' ');
        r = spawnSync('ssh', ['-o', 'BatchMode=yes', host, remote], { input, encoding: 'utf8' });
    } else {
        const [cmd, ...pre] = amidiCommand();
        r = spawnSync(cmd, [...pre, ...args], { input, encoding: 'utf8' });
    }
    if (r.error) throw new Error(`cannot run ${host ? 'ssh' : 'amidi'}: ${r.error.message}`);
    return r;
}

// Parse `amidi -l` output into [{ dir, port, name }]
function parsePorts(text) {
    const ports = [];
    for (const line of text.split('\n')) {
        const m = /^\s*(\S+)\s+(hw:\S+)\s+(.*?)\s*$/.exec(line);
        if (m) ports.push({ dir: m[1], port: m[2], name: m[3] });
    }
    return ports;
}

function listPorts({ host } = {}) {
    const r = runAmidi(['-l'], { host });
    if (r.status !== 0) throw new Error(`amidi -l failed${host ? ' on ' + host : ''}: ${(r.stderr || r.stdout).trim()}`);
    return { ports: parsePorts(r.stdout), raw: r.stdout + r.stderr };
}

function matchesName(p, portName) {
    return p.name.toLowerCase().includes(portName.toLowerCase());
}

// Resolve the UC4 port: explicit, else the single port whose name matches.
function findPort({ host, port, portName }) {
    if (port) {
        if (!PORT_RE.test(port)) throw new Error(`port "${port}" must look like hw:1,0,0`);
        return port;
    }
    const { ports, raw } = listPorts({ host });
    const hits = ports.filter(p => matchesName(p, portName));
    if (hits.length === 1) return hits[0].port;
    const where = host ? ` on ${host}` : '';
    if (!hits.length) throw new Error(`no MIDI port named "${portName}"${where}. Is the UC4 plugged into that machine's USB?\n${raw.trim() || '(amidi -l listed nothing)'}`);
    throw new Error(`${hits.length} ports match "${portName}"${where}: ${hits.map(p => p.port).join(', ')}. Pass --port.`);
}

function sendDump(bytes, { host, port }) {
    if (!PORT_RE.test(port)) throw new Error(`port "${port}" must look like hw:1,0,0`);
    let r;
    if (host) {
        const amidi = amidiCommand().map(shellQuote).join(' ');
        const script = `f=$(mktemp /tmp/uc4ctl-send.XXXXXX) && cat > "$f" && ${amidi} -p ${shellQuote(port)} -s "$f"; rc=$?; rm -f "$f"; exit $rc`;
        r = spawnSync('ssh', ['-o', 'BatchMode=yes', host, script], { input: Buffer.from(bytes), encoding: 'utf8' });
        if (r.error) throw new Error(`cannot run ssh: ${r.error.message}`);
    } else {
        const os = require('node:os');
        const fs = require('node:fs');
        const path = require('node:path');
        const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'uc4ctl-')), 'send.syx');
        fs.writeFileSync(tmp, bytes);
        try { r = runAmidi(['-p', port, '-s', tmp]); } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
    if (r.status !== 0) throw new Error(`amidi send failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim()}`);
}

// Collect SysEx messages from `amidi -d` hex text. onMessage(Uint8Array) returns true to stop.
function sysexCollector(onMessage, onByte = () => {}) {
    let cur = null;
    let partial = '';
    return (chunk) => {
        const text = partial + chunk;
        const cut = text.search(/[0-9A-Fa-f]*$/);
        partial = text.slice(cut);
        for (const tok of text.slice(0, cut).match(/[0-9A-Fa-f]{2}/g) || []) {
            const b = parseInt(tok, 16);
            if (b >= 0xF8) continue;
            onByte(b, cur ? cur.length : 0);
            if (b === 0xF0) { cur = [b]; continue; }
            if (!cur) continue;
            cur.push(b);
            if (b === 0xF7) {
                const msg = Uint8Array.from(cur);
                cur = null;
                if (onMessage(msg)) return true;
            } else if (b & 0x80) {
                cur = null;
            }
        }
        return false;
    };
}

// Wait for one full UC4 dump. Resolves Uint8Array; rejects on timeout or amidi failure.
function receiveDump({ host, port, timeoutSec = 120, onOther = () => {}, onProgress = () => {} }) {
    if (!PORT_RE.test(port)) return Promise.reject(new Error(`port "${port}" must look like hw:1,0,0`));
    return new Promise((resolve, reject) => {
        let child;
        if (host) {
            const amidi = amidiCommand().map(shellQuote).join(' ');
            const script = `echo $$ > ${REMOTE_PID}; if command -v stdbuf >/dev/null; then exec stdbuf -o0 ${amidi} -p ${shellQuote(port)} -d; else exec ${amidi} -p ${shellQuote(port)} -d; fi`;
            child = spawn('ssh', ['-o', 'BatchMode=yes', host, script], { stdio: ['ignore', 'pipe', 'pipe'] });
        } else {
            const [cmd, ...pre] = amidiCommand();
            child = spawn(cmd, [...pre, '-p', port, '-d'], { stdio: ['ignore', 'pipe', 'pipe'] });
        }
        let done = false;
        let stderr = '';
        const finish = (err, msg) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            child.kill('SIGTERM');
            if (host) spawnSync('ssh', ['-o', 'BatchMode=yes', host, `kill $(cat ${REMOTE_PID} 2>/dev/null) 2>/dev/null; rm -f ${REMOTE_PID}`]);
            if (err) reject(err); else resolve(msg);
        };
        let bytes = 0;
        let lastReport = 0;
        let inMessage = 0;
        const feed = sysexCollector((msg) => {
            if (msg.length === UC4.DUMP_LENGTH) { finish(null, msg); return true; }
            onOther(msg);
            return false;
        }, (b, len) => {
            bytes++;
            inMessage = b === 0xF0 ? 1 : len + 1;
            if (bytes - lastReport >= 10000) { lastReport = bytes; onProgress(bytes, inMessage); }
        });
        const timeoutMessage = () => bytes
            ? `no full dump within ${timeoutSec}s (${bytes} bytes arrived; the last message stopped at ${inMessage} of ${UC4.DUMP_LENGTH} bytes)`
            : `no full dump within ${timeoutSec}s (no MIDI bytes arrived at all)`;
        const timer = setTimeout(() => finish(new Error(timeoutMessage())), timeoutSec * 1000);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (d) => feed(d));
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('error', (e) => finish(new Error(`cannot run ${host ? 'ssh' : 'amidi'}: ${e.message}`)));
        child.on('close', (code) => finish(new Error(`amidi stopped before a full dump arrived (exit ${code}, ${bytes} bytes seen): ${stderr.trim()}`)));
    });
}

module.exports = { PORT_RE, parsePorts, listPorts, findPort, matchesName, sendDump, receiveDump, sysexCollector };
