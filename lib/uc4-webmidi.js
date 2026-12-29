/*
 * uc4-webmidi.js: find the UC4 over Web MIDI, collect its dumps and send to it.
 *
 * No page code and no dump format here. requestAccess is passed in, so tests use a fake.
 * Plain script: sets globalThis.UC4WebMidi, and module.exports under Node.
 */
(function (root) {
    'use strict';

    const PORT_NAME = /uc4/i;

    /*
     * states: 'unsupported' (no Web MIDI), 'idle' (not asked yet), 'denied',
     *         'missing' (allowed, no UC4 plugged in), 'several' (more than one), 'connected'
     * onState(state) on every change; onSysex(Uint8Array) for each complete message.
     */
    function createLink({ requestAccess, onState = () => {}, onSysex = () => {} }) {
        let access = null;
        let input = null;
        let output = null;
        let parts = null;
        let state = requestAccess ? 'idle' : 'unsupported';

        function setState(next) {
            if (next === state) return;
            state = next;
            onState(state);
        }

        const matching = (ports) => [...ports.values()].filter(p => PORT_NAME.test(p.name || '') && p.state !== 'disconnected');

        function findPorts() {
            const ins = matching(access.inputs);
            const outs = matching(access.outputs);
            const one = ins.length === 1 && outs.length === 1;
            const nextInput = one ? ins[0] : null;
            if (input !== nextInput) {
                if (input) input.onmidimessage = null;
                parts = null;
                input = nextInput;
                if (input) input.onmidimessage = receive;
            }
            output = one ? outs[0] : null;
            setState(one ? 'connected' : (ins.length > 1 || outs.length > 1 ? 'several' : 'missing'));
        }

        // Chrome hands over a SysEx message only when it is complete. Pieces are accepted too.
        function receive(event) {
            const data = event.data;
            if (!data || !data.length || data[0] >= 0xF8) return;
            if (data[0] === 0xF0) parts = [];
            else if (!parts) return;
            else if (data[0] >= 0x80 && data[0] !== 0xF7) { parts = null; return; }
            parts.push(Uint8Array.from(data));
            if (data[data.length - 1] !== 0xF7) return;
            const message = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
            let at = 0;
            for (const p of parts) { message.set(p, at); at += p.length; }
            parts = null;
            onSysex(message);
        }

        // Ask the browser, once. Must be called from a click.
        async function connect() {
            if (state === 'unsupported') return state;
            if (!access) {
                try {
                    access = await requestAccess({ sysex: true });
                } catch (err) {
                    setState('denied');
                    return state;
                }
                access.onstatechange = findPorts;
            }
            findPorts();
            return state;
        }

        // One complete message. Resolves when the browser has taken it, which says nothing
        // about what the UC4 did with it. Rejects if another program holds the port.
        async function send(bytes) {
            if (state !== 'connected') throw new Error('the UC4 is not connected');
            const port = output;
            await port.open();
            if (output !== port) throw new Error('the UC4 was unplugged');
            port.send(bytes);
        }

        return { connect, send, get state() { return state; } };
    }

    const UC4WebMidi = { createLink };
    root.UC4WebMidi = UC4WebMidi;
    if (typeof module !== 'undefined' && module.exports) module.exports = UC4WebMidi;
})(typeof globalThis !== 'undefined' ? globalThis : this);
