// Drives the editor's Read and Send dialogs in Chromium against a pretend UC4.
// Dev only, not part of node --test. Needs playwright and its Chromium.
//   node scripts/check-device-ui.js [folder for screenshots]
'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const UC4 = require('../lib/uc4-sysex.js');

const ROOT = path.resolve(__dirname, '..');
const HARDWARE = fs.readFileSync(path.join(ROOT, 'test/fixtures/hardware-2026-12-12.syx'));
const shots = process.argv[2];

const FAKE = () => {
    const port = { name: 'Faderfox UC4', state: 'connected', open: async () => { if (window.uc4Busy) throw new Error('port busy'); } };
    const input = { ...port };
    window.uc4Sent = [];
    const access = {
        inputs: new Map(), outputs: new Map(),
        plug() { this.inputs.set('i', input); this.outputs.set('o', { ...port, send: (b) => window.uc4Sent.push(Array.from(b)) }); if (this.onstatechange) this.onstatechange(); }
    };
    window.uc4Access = access;
    window.uc4Says = (bytes) => input.onmidimessage({ data: Uint8Array.from(bytes) });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access, configurable: true });
};

async function main() {
    const server = http.createServer((req, res) => {
        const file = path.join(ROOT, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
        if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
        res.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' }[path.extname(file)] || 'application/octet-stream');
        res.end(fs.readFileSync(file));
    }).listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const url = `http://127.0.0.1:${server.address().port}/`;
    const browser = await chromium.launch();
    const errors = [];

    const start = async (fake) => {
        const page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } })).newPage();
        page.on('pageerror', e => errors.push(String(e)));
        if (fake) await page.addInitScript(FAKE);
        else await page.addInitScript(() => { delete Navigator.prototype.requestMIDIAccess; });
        await page.goto(url);
        await page.waitForSelector('#exportBtn:not([disabled])');
        return page;
    };
    const dialog = (page) => page.locator('#uc4Dialog');
    const says = (page, bytes) => page.evaluate(b => window.uc4Says(b), Array.from(bytes));
    const press = (page, label) => dialog(page).getByRole('button', { name: label, exact: true }).click();
    const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
    const text = (page) => dialog(page).innerText();
    const sent = (page) => page.evaluate(() => window.uc4Sent);

    try {
        const page = await start(true);
        await shot(page, '1-header');
        // Before any read: one setup may be sent, with a warning; all 18 may not
        await page.click('#uc4SendBtn');
        assert.match(await text(page), /No UC4 found/);
        await page.evaluate(() => window.uc4Access.plug());
        assert.match(await text(page), /hasn't been read/);
        await press(page, 'Send all 18...');
        assert.match(await text(page), /would wipe/);
        // Read all 18: damaged first, then good
        await press(page, 'Read from UC4');
        await shot(page, '2-read');
        const bad = Uint8Array.from(HARDWARE); bad[24] ^= 1;
        await says(page, bad);
        assert.match(await text(page), /Nothing has changed/);
        const [backup] = await Promise.all([page.waitForEvent('download'), says(page, HARDWARE)]);
        assert.deepEqual(fs.readFileSync(await backup.path()), HARDWARE);
        await press(page, 'Done');
        assert.equal(await page.evaluate(() => rawBuffer.length), HARDWARE.length);
        // Reset to factory still means factory after a read
        assert.equal(await page.evaluate(() => differsFromFactory(0)), true);
        // A dump nobody asked for is ignored
        await says(page, UC4.buildSetupDump(HARDWARE, 3));
        assert.equal(await dialog(page).count(), 0);

        // Edit setup 14 and send only that
        await page.evaluate(() => {
            selectSetup('13'); document.getElementById('setupSelect').value = '13';
            updateEncoder(2, 'cc', '30'); updateGreen(3, 'display', '2');
        });
        await page.click('#uc4SendBtn');
        assert.match(await text(page), /2 changes/);
        assert.match(await text(page), /SE14/);
        await shot(page, '3-send');
        await page.evaluate(() => { window.uc4Busy = true; });
        await press(page, 'Send setup 14');
        await dialog(page).getByText('Nothing was sent').waitFor();
        await page.evaluate(() => { window.uc4Busy = false; });
        await press(page, 'Try again');
        await press(page, 'Send setup 14');
        await dialog(page).getByText('Now look at the UC4').waitFor();
        await shot(page, '4-sent');
        const [one] = await sent(page);
        const unit = Uint8Array.from(HARDWARE);
        assert.equal(UC4.applySetupDump(unit, Uint8Array.from(one)), 13);
        assert.equal(UC4.readEncoder(UC4.accessor(unit).get, 13, 0, 2).cc, 30);
        await press(page, 'Send it again');
        assert.match(await text(page), /wasn't confirmed/);
        await press(page, 'Send setup 14');
        await press(page, 'It shows SE');
        assert.equal(await page.evaluate(() => isModified), false);
        await page.click('#uc4SendBtn');
        assert.match(await text(page), /No changes/);
        // All 18
        await press(page, 'Send all 18...');
        await press(page, 'Send all 18');
        await dialog(page).getByText('Now look at the UC4').waitFor();
        const all = await sent(page);
        assert.equal(all.length, 3);
        assert.equal(UC4.checkDump(Uint8Array.from(all[2])).valid, true);
        assert.deepEqual(Uint8Array.from(all[2]), unit);
        await press(page, 'It shows SE');

        // Read one setup; undo puts the old one back
        await page.click('#uc4ReadBtn');
        const [oneBackup] = await Promise.all([page.waitForEvent('download'), says(page, UC4.buildSetupDump(HARDWARE, 13))]);
        await press(page, 'Done');
        const cc = () => page.evaluate(() => getEncoderData(13, 0, 2).cc);
        const old = await cc();
        assert.notEqual(old, 30);
        await page.evaluate(() => undo());
        assert.equal(await cc(), 30);
        // Import that backup as a file
        await page.setInputFiles('#sysexInput', await oneBackup.path());
        await page.waitForFunction(v => getEncoderData(13, 0, 2).cc === v, old);

        // Read with unsaved edits: keep them
        await page.evaluate(() => { updateEncoder(2, 'cc', '55'); });
        await page.click('#uc4ReadBtn');
        await Promise.all([page.waitForEvent('download'), says(page, HARDWARE)]);
        await shot(page, '5-unsaved');
        await press(page, 'Keep my edits');
        assert.equal(await cc(), 55);

        // Every library entry imports without a warning
        for (const id of ['elektron-digitakt2', 'generic-cc-sequential', 'generic-channel-per-group']) {
            const ok = await page.evaluate(async (entryId) => {
                const index = await fetchLibraryIndex();
                const entry = (index.entries || index.data.entries).find(e => e.id === entryId);
                const got = await fetchLibraryConfig(entry);
                return JSON.stringify(got).slice(0, 200);
            }, id);
            assert.doesNotMatch(ok, /error/i, `${id}: ${ok}`);
            console.log(id, ok.slice(0, 90));
        }

        // A browser with no Web MIDI
        const plain = await start(false);
        await plain.click('#uc4SendBtn');
        assert.match(await text(plain), /Chrome or Edge/);
        await plain.keyboard.press('Escape');
        assert.equal(await dialog(plain).count(), 0);

        assert.deepEqual(errors, []);
        console.log('device dialogs: all checks passed');
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch(e => { console.error(e, ); process.exit(1); });
