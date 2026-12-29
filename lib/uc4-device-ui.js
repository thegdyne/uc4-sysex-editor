/*
 * uc4-device-ui.js: the editor's Connect, Read and Send dialogs for a UC4 on USB.
 *
 * Browser only, loaded after the editor's own script, whose state and helpers it uses
 * (rawBuffer, currentSetup, loadSysexBytes, finalizeChecksums...).
 * The UC4 never answers, so nothing here says that a send worked: the user reads it off the display.
 */
const uc4Device = (() => {
    'use strict';

    const SETUPS = UC4.SETUPS;
    const SLOW_READ_MS = 45000;   // a full dump takes about 32 s

    const known = Array(SETUPS).fill(null);   // per setup: its one-setup dump, as last read or sent
    const unsure = new Set();                 // sent, but nobody has said what the display showed
    let overlay = null;
    let view = null;          // what the dialog shows; redrawn when the connection changes
    let listening = false;
    let slowTimer = null;

    const link = UC4WebMidi.createLink({
        requestAccess: navigator.requestMIDIAccess ? (o) => navigator.requestMIDIAccess(o) : null,
        onState: () => { updateButton(); if (view && view.needsLink) draw(); },
        onSysex: received
    });

    // ---------- dialog ----------

    function close() {
        listening = false;
        clearTimeout(slowTimer);
        if (overlay) overlay.remove();
        overlay = null;
        view = null;
    }

    // view: { needsLink, content: () => ({ title, body (HTML), buttons: [{ label, primary, run }] }) }
    function open(next) {
        close();
        view = next;
        overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.id = 'uc4Dialog';
        document.body.appendChild(overlay);
        draw();
    }

    function draw() {
        const { title, body, buttons } = view.needsLink && link.state !== 'connected' ? trouble() : view.content();
        overlay.innerHTML = `<div class="modal-dialog uc4-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
            <h3>${escapeHtml(title)}</h3>${body}<div class="modal-actions"></div></div>`;
        const row = overlay.querySelector('.modal-actions');
        for (const b of buttons) {
            const el = document.createElement('button');
            el.className = b.primary ? 'btn btn-primary' : 'btn';
            el.textContent = b.label;
            el.onclick = b.run;
            row.appendChild(el);
        }
        const main = row.querySelector('.btn-primary') || row.lastElementChild;
        if (main) main.focus();
    }

    const steps = (list) => `<ol class="uc4-steps">${list.map(s => `<li>${s}</li>`).join('')}</ol>`;
    const SETUP_MODE = 'On the UC4, hold <b>Shift</b> and press <b>Edit</b> twice. The red Setup light comes on.';
    const RESET_WARNING = '<p class="uc4-warn">Don\'t hold encoder 5 or 6 down: they reset the UC4 to factory.</p>';

    function trouble() {
        const cancel = { label: 'Close', run: close };
        const text = {
            unsupported: ['This browser can\'t reach the UC4', 'Open the editor in Chrome or Edge. You can still use Import and Export SysEx here, with a separate SysEx app.', [cancel]],
            denied: ['MIDI access is blocked', 'Allow MIDI for this page in the browser\'s site settings (the icon beside the address), then reload the page. Export first if you have edits to keep.', [cancel]],
            missing: ['No UC4 found', 'Plug the UC4 straight into this computer by USB, not through another MIDI box. This carries on by itself when it appears.', [cancel]],
            several: ['More than one UC4 found', 'Unplug the others, so the right one is used. This carries on by itself.', [cancel]],
            idle: ['Connecting to the UC4', 'If the browser asks, allow MIDI access.', [cancel]]
        }[link.state];
        return { title: text[0], body: `<p>${text[1]}</p>`, buttons: text[2] };
    }

    function updateButton() {
        const btn = document.getElementById('uc4ConnectBtn');
        btn.textContent = { connected: 'UC4 connected', missing: 'UC4 not found', several: 'Two UC4s found', denied: 'MIDI blocked' }[link.state] || 'Connect UC4';
        btn.classList.toggle('uc4-on', link.state === 'connected');
    }

    async function show(next) {
        if (previewMode) { showToast('Close the preview first', 'info'); return; }
        open(next);
        if (link.state !== 'connected') {
            await link.connect();
            if (view === next) draw();
        }
    }

    function connect() {
        show({
            needsLink: true,
            content: () => ({
                title: 'UC4 connected',
                body: '<p>Read from the UC4 first: that saves a backup and brings your own setups into the editor.</p>',
                buttons: [{ label: 'Close', run: close }, { label: 'Read from UC4', primary: true, run: readDialog }]
            })
        });
    }

    // ---------- read ----------

    function readDialog(problem = '') {
        const note = typeof problem === 'string' ? problem : '';
        show({
            needsLink: true,
            content: () => {
                if (!listening) {
                    listening = true;
                    clearTimeout(slowTimer);
                    slowTimer = setTimeout(() => {
                        const el = document.getElementById('uc4Waiting');
                        if (el) el.textContent = 'Nothing complete has arrived yet. The UC4 sometimes holds back the last bytes: hold the same encoder down again.';
                    }, SLOW_READ_MS);
                }
                return {
                    title: 'Read from the UC4',
                    body: (note ? `<p class="uc4-warn">${escapeHtml(note)}</p>` : '') + steps([
                        SETUP_MODE,
                        'Hold <b>encoder 8</b> down until the bars finish. All 18 setups are sent, in about half a minute.<br>For only the setup the UC4 is on, hold <b>encoder 4</b> instead.'
                    ]) + RESET_WARNING + '<p id="uc4Waiting" class="uc4-wait">Listening. Nothing changes here until a whole dump has arrived.</p>',
                    buttons: [{ label: 'Cancel', run: close }]
                };
            }
        });
    }

    function saveFile(bytes, name) {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function stamp() {
        const d = new Date();
        const two = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    }

    function received(bytes) {
        if (!listening) return;
        const info = UC4.inspectDump(bytes);
        if (info.error) {
            readDialog(`That dump can't be used (${info.error}). Nothing has changed. Hold the encoder down again.`);
            return;
        }
        listening = false;
        if (info.kind === 'one') {
            const file = `uc4-setup-${String(info.setup + 1).padStart(2, '0')}-backup-${stamp()}.syx`;
            saveFile(bytes, file);
            known[info.setup] = bytes;
            unsure.delete(info.setup);
            if (loadOneSetup(bytes, 'Read from the UC4')) {
                done(`Setup ${info.setup + 1} read`, `Setup ${info.setup + 1} is now in the editor. Undo puts back what was there before.`, file);
            }
            return;
        }
        const file = `uc4-backup-${stamp()}.syx`;
        saveFile(bytes, file);
        const index = UC4.buildIndex(bytes);
        for (let s = 0; s < SETUPS; s++) known[s] = UC4.buildSetupDump(bytes, s, index);
        unsure.clear();
        const load = () => {
            if (loadSysexBytes(new Uint8Array(bytes), 'Read from the UC4', 'device')) {
                done('All 18 setups read', 'The editor now shows what is on your UC4.', file);
            }
        };
        if (!isModified) { load(); return; }
        open({
            content: () => ({
                title: 'You have unsaved edits',
                body: `<p>All 18 setups arrived, and a backup went to your downloads (<b>${file}</b>).</p>
                    <p><b>Keep my edits</b> leaves the editor as it is, and compares it with the UC4 when you send.</p>
                    <p><b>Use the UC4's setups</b> replaces everything in the editor. That can't be undone.</p>`,
                buttons: [
                    { label: 'Use the UC4\'s setups', run: load },
                    { label: 'Keep my edits', primary: true, run: close }
                ]
            })
        });
    }

    function done(title, text, file) {
        open({
            content: () => ({
                title,
                body: `<p>${text}</p><p>A backup went to your downloads: <b>${file}</b>. Import SysEx opens it again.</p>
                    <p>Press <b>Edit</b> on the UC4 to leave setup mode.</p>`,
                buttons: [{ label: 'Done', primary: true, run: close }]
            })
        });
    }

    // Put a one-setup dump in its own slot, as one undo step. Also used by Import SysEx.
    function loadOneSetup(bytes, description, edited = false) {
        if (!rawBuffer) { showToast('Load a full dump first', 'warning'); return false; }
        const { setup } = UC4.inspectDump(bytes);
        const beforeSnapshot = captureSetupSnapshot(setup);
        const labelBefore = setupLabels.get(setup) || null;
        UC4.applySetupDump(rawBuffer, bytes, sectionIndex);
        if (edited) dirtyBanks.add(`${setup}-${UC4.SECTIONS.ENCODER_CHAN_TYPE + setup * 5}-0`);   // so a reload offers it back
        setupLabels.delete(setup);
        librarySourceMap.delete(setup);
        dirtySinceLoad = true;
        invalidateDiffCache([setup]);
        selectSetup(String(setup));
        document.getElementById('setupSelect').value = String(setup);
        afterSetupStateMutation([setup]);
        rebuildConflictMap();
        renderCurrentView();
        recordUndo({
            type: 'setup-import', description, targetIdx: setup, beforeSnapshot,
            afterSnapshot: captureSetupSnapshot(setup), labelBefore, labelAfter: setupLabels.get(setup) || null
        });
        return true;
    }

    // ---------- send ----------

    // Plain lines for what a send would change on one setup, or null if it was never read.
    function changes(setup) {
        if (!known[setup]) return null;
        const before = new Uint8Array(rawBuffer);
        UC4.applySetupDump(before, known[setup], sectionIndex);
        return UC4Config.diffDumps(before, rawBuffer).map(line => line
            .replace(/^S\d+ G(\d+) /, 'Group $1, ')
            .replace(', enc ', ', encoder ').replace(', push ', ', push button ').replace(', green ', ', green button ')
            .replace(', fader9', ', fader 9').replace(' -> ', ' \u2192 '));
    }

    const listHtml = (lines) => `<ul class="uc4-changes">${lines.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`;
    const count = (n) => `${n} change${n === 1 ? '' : 's'}`;

    function ready() {
        if (!rawBuffer) { showToast('Nothing to send yet: read from the UC4 or import a file', 'warning'); return false; }
        finalizeChecksums();
        return true;
    }

    function sendOneDialog() {
        if (previewMode) { showToast('Close the preview first', 'info'); return; }
        if (!ready()) return;
        const setup = currentSetup;
        const n = setup + 1;
        const slot = `SE${String(n).padStart(2, '0')}`;
        const lines = changes(setup);
        const what = unsure.has(setup)
            ? '<p class="uc4-warn">The last send of this setup wasn\'t confirmed, so the editor isn\'t sure what the UC4 has now. Sending it again is safe.</p>'
            : lines === null
            ? '<p class="uc4-warn">This setup hasn\'t been read from the UC4, so the editor can\'t show what will change and there is no backup of it. Read first if you want either.</p>'
            : lines.length ? `<p>${count(lines.length)} to setup ${n}, from what the editor last knew was on the UC4:</p>${listHtml(lines)}`
                : '<p>No changes: as far as the editor knows, the UC4 already has this.</p>';
        const buttons = [
            { label: 'Send all 18...', run: sendAllDialog },
            { label: 'Cancel', run: close },
            { label: `Send setup ${n}`, primary: true, run: () => send(UC4.buildSetupDump(rawBuffer, setup, sectionIndex), [setup], sendOneDialog) }
        ];
        if (lines === null && !unsure.has(setup)) buttons.splice(1, 0, { label: 'Read first', run: readDialog });
        show({
            needsLink: true,
            content: () => ({
                title: `Send setup ${n} to the UC4`,
                body: `<p class="uc4-warn">Make sure your UC4 shows <b>${slot}</b> first (step 2). It may save this into whichever setup it's on, and overwrite a different one.</p>${what}` + steps([
                    SETUP_MODE,
                    `Turn <b>encoder 1</b> until the display shows <b>${slot}</b>. Don't skip this one.`,
                    'Hold <b>encoder 7</b> down until the display shows <b>rc00</b>.',
                    `Press <b>Send setup ${n}</b> here.`
                ]) + RESET_WARNING,
                buttons
            })
        });
    }

    function sendAllDialog() {
        if (!ready()) return;
        if (dataOrigin === 'factory') {
            open({
                content: () => ({
                    title: 'Read or import first',
                    body: '<p>The editor started from factory settings, so sending all 18 would wipe every setup you haven\'t edited here. Read from the UC4 or import a file first.</p><p>Sending one setup is fine.</p>',
                    buttons: [{ label: 'Back', run: sendOneDialog }, { label: 'Read from UC4', primary: true, run: readDialog }]
                })
            });
            return;
        }
        const all = Array.from({ length: SETUPS }, (_, s) => changes(s));
        const unknown = all.filter(c => c === null).length;
        const lines = all.flatMap((c, s) => (c && c.length ? [`Setup ${s + 1}: ${count(c.length)}`] : []));
        const what = (unsure.size ? '<p class="uc4-warn">The last send wasn\'t confirmed, so the changes below may be out of date.</p>' : '') + (unknown ? `<p class="uc4-warn">${unknown === SETUPS ? 'The UC4 hasn\'t been read' : `${unknown} setups haven't been read`}, so the editor can't show everything that will change, and there is no backup of it.</p>` : '')
            + (lines.length ? listHtml(lines) : unknown ? '' : '<p>No changes: as far as the editor knows, the UC4 already has all of this.</p>');
        const every = Array.from({ length: SETUPS }, (_, s) => s);
        show({
            needsLink: true,
            content: () => ({
                title: 'Send all 18 setups to the UC4',
                body: `<p>This replaces everything on the UC4. It takes about half a minute.</p>${what}` + steps([
                    SETUP_MODE,
                    'Hold <b>encoder 7</b> down until the display shows <b>rc00</b>.',
                    'Press <b>Send all 18</b> here.'
                ]) + RESET_WARNING,
                buttons: [
                    { label: 'Cancel', run: close },
                    ...(unknown ? [{ label: 'Read first', run: readDialog }] : []),
                    { label: 'Send all 18', primary: true, run: () => send(new Uint8Array(rawBuffer), every, sendAllDialog) }
                ]
            })
        });
    }

    async function send(bytes, setups, again) {
        const sent = setups.map(s => UC4.buildSetupDump(rawBuffer, s, sectionIndex));
        const check = UC4.inspectDump(bytes);
        const current = view;
        // A second click while the port opens must not send twice.
        overlay.querySelectorAll('button').forEach(b => { b.disabled = true; });
        try {
            if (check.error) throw new Error(check.error);
            await link.send(bytes);
        } catch (err) {
            if (view !== current) return;
            open({
                content: () => ({
                    title: 'Nothing was sent',
                    body: `<p>Another program may be using the UC4. Quit your DAW and any other MIDI app, check the USB cable, then try again.</p><p class="uc4-wait">${escapeHtml(err.message)}</p>`,
                    buttons: [{ label: 'Close', run: close }, { label: 'Try again', primary: true, run: again }]
                })
            });
            return;
        }
        for (const s of setups) unsure.add(s);
        const whole = setups.length > 1;
        open({
            content: () => ({
                title: 'Now look at the UC4',
                body: `${whole ? '<p>It counts up from <b>rc00</b> for about half a minute. Leave it plugged in and this page open until it stops.</p>' : `<p>One setup goes straight to <b>SE${String(setups[0] + 1).padStart(2, '0')}</b>, with no count.</p>`}
                    <p><b>SE</b> and a number: it's stored.</p>
                    <p><b>Err</b>: it didn't all arrive, and a setup may be half written. Send it again.</p>
                    <p>Still <b>rc</b>, and not moving: press Shift on the UC4 and send it again.</p>`,
                buttons: [
                    { label: 'Send it again', run: again },
                    { label: 'It shows SE', primary: true, run: () => { stored(setups, sent); close(); } }
                ]
            })
        });
    }

    function stored(setups, sent) {
        setups.forEach((s, i) => { known[s] = sent[i]; unsure.delete(s); });
        const same = (a, b) => Boolean(a && b) && a.every((v, i) => v === b[i]);
        const loadedIndex = loadedBuffer && UC4.buildIndex(loadedBuffer);
        const kept = known.every((dump, s) => {
            const now = UC4.buildSetupDump(rawBuffer, s, sectionIndex);
            return same(now, dump) || (loadedBuffer && same(now, UC4.buildSetupDump(loadedBuffer, s, loadedIndex)));
        });
        const name = setups.length > 1 ? 'All 18 setups' : `Setup ${setups[0] + 1}`;
        if (kept) {
            isModified = false;
            dirtyBanks.clear();
            clearSession();
            updateStatus('loaded', `${name} on the UC4`);
        } else {
            updateStatus('modified', `${name} on the UC4. Other edits not sent yet`);
        }
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlay) { e.stopPropagation(); close(); }
    }, true);

    updateButton();
    return { connect, read: () => readDialog(), send: sendOneDialog, loadOneSetup };
})();
