// Regenerates the editor parity fixtures by driving the real browser editor.
// Dev only, not part of node --test. Needs playwright (npm i playwright) and its Chromium.
//   node scripts/editor-harness.js [outDir]    default outDir: test/fixtures
// Writes editor-export-<scenario>.syx for each scenario. The matching configs
// (test/fixtures/editor-parity-s5.json, test/fixtures/editor-parity-wide/*.json)
// are written by hand from the edits below; test 6 checks uc4ctl build against them.
'use strict';
const { chromium } = require('playwright');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// Edits use the editor's own functions; setup/group/control indexes here are 0-based.
const SCENARIOS = {
    s5: `
        currentSetup = 4; encoderGroup = 0; faderGroup = 0;
        updateEncoder(2, 'cc', '30');
        updateEncoder(3, 'type', '0');
        updateEncoder(3, 'channel', '1');
        updatePush(0, 'mode', '1');
        updatePush(0, 'typeNibble', '32');
        updateGreen(3, 'display', '2');
        updateFader(1, 'max', '100');
        updateFader9('cc', '11');
        updateFader9('mode', '1');
        changeGroupNameWithUndo(4, 0, stringToGroupNameValues('bItG').values);
    `,
    wide: `
        const e = getEncoderData(4, 2, 5);
        Object.assign(e, { type: 0, channel: 1, cc: 0, acc: 0, display: 2, min: 3, max: 100 });
        setEncoderData(4, 2, 5, e);
        const g = getGreenData(8, 7, 7);
        Object.assign(g, { channel: 9, typeNibble: 0x40, cc: 0, mode: 1, display: 2, lower: 5, upper: 0 });
        setGreenData(8, 7, 7, g);
        const f = getFaderData(11, 3, 2);
        Object.assign(f, { type: 2, channel: 3, cc: 1, mode: 1, display: 2, min: 127, max: 0 });
        setFaderData(11, 3, 2, f);
        const f9 = getFader9Data(17, 6);
        Object.assign(f9, { channel: 16, cc: 11, min: 10, max: 120, mode: 1 });
        setFader9Data(17, 6, f9);
        const p = getPushData(16, 4, 0);
        p.cc = 99;
        setPushData(16, 4, 0, p);
        setGroupName(0, 0, stringToGroupNameValues('h-_q').values);
        setGroupName(2, 4, stringToGroupNameValues('AbCd').values);
        setGroupName(12, 7, stringToGroupNameValues('StOP').values);
    `
};

async function run(outDir) {
    const browser = await chromium.launch();
    try {
        for (const [name, code] of Object.entries(SCENARIOS)) {
            const ctx = await browser.newContext({ acceptDownloads: true });
            const page = await ctx.newPage();
            const errors = [];
            page.on('pageerror', e => errors.push(String(e)));
            await page.goto('file://' + path.join(ROOT, 'index.html'));
            await page.click('#factorySkipBtn');
            await page.setInputFiles('#sysexInput', path.join(ROOT, 'factory_default.syx'));
            await page.waitForSelector('#exportBtn:not([disabled])');
            await page.evaluate(`(() => { ${code} })()`);
            const [dl] = await Promise.all([
                page.waitForEvent('download'),
                (async () => { await page.click('#exportBtn'); await page.click('#filenameConfirmBtn'); })()
            ]);
            const out = path.join(outDir, `editor-export-${name}.syx`);
            await dl.saveAs(out);
            await ctx.close();
            if (errors.length) throw new Error(`${name}: page errors: ${errors.join('; ')}`);
            console.log(`wrote ${path.relative(process.cwd(), out)}`);
        }
    } finally {
        await browser.close();
    }
}

run(path.resolve(process.argv[2] || path.join(ROOT, 'test', 'fixtures'))).catch(e => { console.error(e); process.exit(1); });
