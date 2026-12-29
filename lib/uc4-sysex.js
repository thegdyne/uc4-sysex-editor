/*
 * uc4-sysex.js: Faderfox UC4 dump format (single source of truth).
 *
 * Plain script: sets globalThis.UC4, and module.exports under Node.
 * Loaded by index.html via <script src> (works on file://) and by bin/uc4ctl.
 *
 * Dump layout: one F0..F7 message of 100,640 bytes. Data lives in banks:
 *   49 2h 1l 4A 2h 1l   section id, bank id (nibble pairs)
 *   4D 2h 1l  x N       values (N = 64 in every factory bank)
 *   4B 2h 1l 4C 2h 1l   16-bit sum of the bank's values
 */
(function (root) {
    'use strict';

    // ============================================================
    // Constants
    // ============================================================

    const DUMP_LENGTH = 100640;
    const EXPECTED_LENGTHS = [DUMP_LENGTH];

    const SETUPS = 18;
    const GROUPS = 8;
    const CONTROLS_PER_GROUP = 8;

    // Error codes shared with the editor's ErrorCode table
    const ErrorCode = {
        FILE_TOO_SMALL: 'E103',
        SYSEX_MISSING_START: 'E201',
        SYSEX_MISSING_END: 'E202',
        SYSEX_WRONG_LENGTH: 'E203',
        SYSEX_CHECKSUM_FAILED: 'E205',
        SYSEX_NOT_SINGLE_MESSAGE: 'E206'
    };

    // Section IDs
    const SECTIONS = {
        ENCODER_CHAN_TYPE: 0x1C,
        ENCODER_ACC_DISP: 0x1D,
        PUSH_CHAN_TYPE: 0x1D,
        PUSH_CC: 0x1D,
        PUSH_LOWER: 0x1D,
        PUSH_UPPER: 0x1E,
        PUSH_MODE: 0x1E,
        GREEN_CHAN_TYPE: 0x1E,
        GREEN_CC: 0x1E,
        GREEN_LOWER: 0x1F,
        GREEN_UPPER: 0x1F,
        GREEN_MODE: 0x1F,
        FADER_CHAN_TYPE: 0x1F,
        FADER_CC: 0x20,
        FADER_MIN: 0x20,
        FADER_MAX: 0x20,
        FADER_MODE: 0x20,
        FADER9: 0x17,
        GROUP_NAMES: 0x14
    };

    const BANKS = {
        ENC_CHAN_TYPE: 0x00,
        ENC_CC: 0x40,
        ENC_MIN: 0x80,
        ENC_MAX: 0xC0,
        ENC_ACC_DISP: 0x00,
        PUSH_CHAN_TYPE: 0x40,
        PUSH_CC: 0x80,
        PUSH_LOWER: 0xC0,
        PUSH_UPPER: 0x00,
        PUSH_MODE: 0x40,
        GREEN_CHAN_TYPE: 0x80,
        GREEN_CC: 0xC0,
        GREEN_LOWER: 0x00,
        GREEN_UPPER: 0x40,
        GREEN_MODE: 0x80,
        FADER_CHAN_TYPE: 0xC0,
        FADER_CC: 0x00,
        FADER_MIN: 0x40,
        FADER_MAX: 0x80,
        FADER_MODE: 0xC0,
        FADER9: 0x00,
        GROUP_NAMES: 0x80
    };

    // Logical (setup 0) location of each stored byte, per control kind.
    // Index within the bank is group * 8 + control for encoder/push/green/fader,
    // group * 5 + slot for fader9, group * 4 + char for group names.
    const LAYOUT = {
        encoder: { chanType: [0x1C, 0x00], cc: [0x1C, 0x40], min: [0x1C, 0x80], max: [0x1C, 0xC0], accDisp: [0x1D, 0x00] },
        push:    { chanType: [0x1D, 0x40], cc: [0x1D, 0x80], lower: [0x1D, 0xC0], upper: [0x1E, 0x00], modeDisp: [0x1E, 0x40] },
        green:   { chanType: [0x1E, 0x80], cc: [0x1E, 0xC0], lower: [0x1F, 0x00], upper: [0x1F, 0x40], modeDisp: [0x1F, 0x80] },
        fader:   { chanType: [0x1F, 0xC0], cc: [0x20, 0x00], min: [0x20, 0x40], max: [0x20, 0x80], modeDisp: [0x20, 0xC0] },
        fader9:  { channel: 0, cc: 1, min: 2, max: 3, mode: 4 }
    };

    // Type definitions (UC4 mnemonics; array index or key = stored value)
    const ENCODER_TYPES = ['CCr1', 'CCr2', 'CCAb', 'PrGC', 'CCAh', 'Pbnd', 'AFtt'];
    const FADER_TYPES = ['CCAb', 'PrGC', 'Pbnd', 'AFtt'];
    const BUTTON_TYPES = { 0x00: 'OFF', 0x10: 'Note', 0x20: 'CC', 0x30: 'PrGC', 0x40: 'AFtt' };
    const BUTTON_TYPE_VALUES = [0x00, 0x10, 0x20, 0x30, 0x40];
    const ACC_MODES = ['Acc0', 'Acc1', 'Acc2', 'Acc3'];
    const DISPLAY_MODES = ['OFF', 'Std', 'bPoL'];
    const BUTTON_DISPLAY_MODES = ['OFF', 'Std'];
    const GREEN_DISPLAY_MODES = ['OFF', 'Std', 'EXt'];
    const BUTTON_MODES = ['Momentary', 'Toggle'];
    const FADER_MODES = ['Jump', 'Snap'];

    // ============================================================
    // Group name 7-segment charset
    // ============================================================

    // GLYPH_TABLE: hardware-verified via SysEx dumps (2024-01-14)
    // Factory Ableton: Snd1=[27,22,13,1], trAC=[28,26,10,12], GLOb=[16,20,23,11]
    // Hardware tests: H1=17, H2/h=30, n_small=22(n), Q_9like=25(q)
    // 21 is M (drawn like a wide n) and 29 is U: Gareth's UC4, 2026-12-29. Until then U was 21 and Y was 29.
    const GLYPH_TABLE = {
        0: '0', 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
        10: 'A', 11: 'b', 12: 'C', 13: 'd', 14: 'E', 15: 'F', 16: 'G', 17: 'H',
        18: 'I', 19: 'J', 20: 'L', 21: 'M', 22: 'n', 23: 'O', 24: 'P', 25: 'q',
        26: 'r', 27: 'S', 28: 't', 29: 'U', 30: 'h', 31: 'Y'
    };

    // The rest of the UC4's 39 characters. All can be typed, so every name survives copy, undo and JSON.
    const NON_CANONICAL_GLYPHS = {
        32: 'Z',   // drawn like a 2
        33: '-',   // dash (verified: glyph_dash.syx)
        34: '_',   // underscore (verified: glyph_lowbar.syx)
        35: "'",   // segment: top-left
        36: '"',   // segment: two top verticals
        37: '=',   // segment: two bottom horizontals
        38: ' '    // space (verified: glyph_blank.syx, Ableton RAC_/PAn_)
    };

    for (let i = 0; i < 32; i++) {
        if (!(i in GLYPH_TABLE)) throw new Error(`GLYPH_TABLE missing entry for value ${i}`);
    }

    // Glyph to value
    const VALUE_TABLE = {};
    for (const [val, glyph] of Object.entries(GLYPH_TABLE)) VALUE_TABLE[glyph] = parseInt(val, 10);
    for (const [val, glyph] of Object.entries(NON_CANONICAL_GLYPHS)) VALUE_TABLE[glyph] = parseInt(val, 10);

    // User input to display glyph
    const INPUT_NORMALIZE = {
        'B': 'b', 'b': 'b',
        'D': 'd', 'd': 'd',
        'N': 'n', 'n': 'n',
        'T': 't', 't': 't',
        'R': 'r', 'r': 'r',
        'Q': 'q', 'q': 'q',
        'h': 'h',
        'H': 'H',
        'a': 'A', 'A': 'A',
        'c': 'C', 'C': 'C',
        'e': 'E', 'E': 'E',
        'f': 'F', 'F': 'F',
        'g': 'G', 'G': 'G',
        'i': 'I', 'I': 'I',
        'j': 'J', 'J': 'J',
        'l': 'L', 'L': 'L',
        'o': 'O', 'O': 'O',
        'p': 'P', 'P': 'P',
        's': 'S', 'S': 'S',
        'u': 'U', 'U': 'U',
        'y': 'Y', 'Y': 'Y',
        'V': 'U', 'v': 'U',
        'W': 'U', 'w': 'U',
        'M': 'M', 'm': 'M',
        'K': 'H', 'k': 'H',
        'X': 'H', 'x': 'H',
        'Z': 'Z', 'z': 'Z',
        '0': '0', '1': '1', '2': '2', '3': '3', '4': '4',
        '5': '5', '6': '6', '7': '7', '8': '8', '9': '9',
        '-': '-', '_': '_', ' ': ' ',
        "'": "'", '"': '"', '=': '='
    };

    function normalizeInputChar(char) {
        return INPUT_NORMALIZE[char] ?? null;
    }

    function encodeGlyph(glyph) {
        return VALUE_TABLE[glyph] ?? null;
    }

    function decodeGroupNameByte(val) {
        if (val >= 0 && val <= 31) return { glyph: GLYPH_TABLE[val], canonical: true };
        if (val in NON_CANONICAL_GLYPHS) return { glyph: NON_CANONICAL_GLYPHS[val], canonical: true };
        return { glyph: '�', canonical: false };
    }

    // Convert user input string to 4 byte values: { values, display } or { error }
    function stringToGroupNameValues(input) {
        let normalized = '';
        for (const char of input.substring(0, 4)) {
            if (char.charCodeAt(0) > 127) return { error: `Invalid character: ${char} (non-ASCII)` };
            const norm = normalizeInputChar(char);
            if (norm === null) return { error: `Invalid character: ${char}` };
            normalized += norm;
        }
        while (normalized.length < 4) normalized += ' ';

        const values = [];
        for (const glyph of normalized) {
            const val = encodeGlyph(glyph);
            if (val === null) return { error: `Internal error: glyph not encodable: ${glyph}` };
            values.push(val);
        }
        return { values, display: normalized };
    }

    // ============================================================
    // Validation
    // ============================================================

    // Framing and length. Invariant: valid === false implies code and message.
    function validateSyx(bytes) {
        if (!bytes || bytes.length === 0) {
            return { valid: false, code: ErrorCode.FILE_TOO_SMALL, message: 'Empty file (0 bytes)' };
        }
        if (bytes.length < 16) {
            return { valid: false, code: ErrorCode.FILE_TOO_SMALL, message: `File too small (${bytes.length} bytes)` };
        }
        if (bytes[0] !== 0xF0) {
            return { valid: false, code: ErrorCode.SYSEX_MISSING_START, message: 'Invalid file: missing SysEx start byte (0xF0)' };
        }
        if (bytes[bytes.length - 1] !== 0xF7) {
            return { valid: false, code: ErrorCode.SYSEX_MISSING_END, message: 'Invalid file: missing SysEx end byte (0xF7)' };
        }
        if (!EXPECTED_LENGTHS.includes(bytes.length)) {
            return {
                valid: false,
                code: ErrorCode.SYSEX_WRONG_LENGTH,
                message: `Unexpected SysEx length (${bytes.length} bytes). Expected ${EXPECTED_LENGTHS.join(' or ')}`,
                detail: { actual: bytes.length, expected: EXPECTED_LENGTHS.slice() }
            };
        }
        for (let i = 1; i < bytes.length - 1; i++) {
            if (bytes[i] & 0x80) {
                return {
                    valid: false,
                    code: ErrorCode.SYSEX_NOT_SINGLE_MESSAGE,
                    message: `Not a single SysEx message: status byte 0x${bytes[i].toString(16).toUpperCase()} at offset ${i}`,
                    detail: { offset: i, byte: bytes[i] }
                };
            }
        }
        return { valid: true, detail: { size: bytes.length } };
    }

    // ============================================================
    // Values, index, addressing, checksums
    // ============================================================

    function decodeValue(buf, offset, idx) {
        const pos = offset + idx * 3;
        if (pos + 2 >= buf.length || buf[pos] !== 0x4D) return null;
        return ((buf[pos + 1] & 0x0F) << 4) | (buf[pos + 2] & 0x0F);
    }

    function encodeValue(buf, offset, idx, value) {
        const pos = offset + idx * 3;
        buf[pos] = 0x4D;
        buf[pos + 1] = 0x20 | ((value >> 4) & 0x0F);
        buf[pos + 2] = 0x10 | (value & 0x0F);
    }

    // Flat index: index[secId][bank] = { dataOffset, valueCount, checksumOffset }
    function buildIndex(buf) {
        const index = {};
        for (let i = 0; i < buf.length - 10; i++) {
            if (buf[i] === 0x49 && (i === 0 || buf[i - 1] !== 0x4D) && buf[i + 3] === 0x4A) {
                const secId = ((buf[i + 1] & 0x0F) << 4) | (buf[i + 2] & 0x0F);
                const bank = ((buf[i + 4] & 0x0F) << 4) | (buf[i + 5] & 0x0F);
                const dataOffset = i + 6;

                let pos = dataOffset;
                while (pos < buf.length && buf[pos] === 0x4D) pos += 3;
                const valueCount = (pos - dataOffset) / 3;
                const checksumOffset = pos;

                if (!index[secId]) index[secId] = {};
                index[secId][bank] = { dataOffset, valueCount, checksumOffset };
            }
        }
        return index;
    }

    // Logical (setup 0) location -> physical location for setupIdx.
    function computeActualLocation(setupIdx, secId, bank, valueIdx) {
        let actualSecId, actualBank, actualValueIdx;

        if (secId === 0x17) {
            // Fader 9: 4 setups per section, bank encodes setup within section
            actualSecId = 0x17 + Math.floor(setupIdx / 4);
            actualBank = (setupIdx % 4) * 0x40;
            actualValueIdx = valueIdx;
        } else if (secId === 0x14 && bank === 0x80) {
            // Group names (hardware verified): 2 setups per bank, 32 values each.
            // Setups 0-3: section 0x14 banks 0x80/0xC0. Setups 4+: sections 0x15+, all 4 banks.
            if (setupIdx < 4) {
                actualSecId = 0x14;
                actualBank = 0x80 + Math.floor(setupIdx / 2) * 0x40;
                actualValueIdx = valueIdx + (setupIdx % 2) * 32;
            } else {
                const localSetup = setupIdx - 4;
                actualSecId = 0x15 + Math.floor(localSetup / 8);
                const localInSection = localSetup % 8;
                actualBank = Math.floor(localInSection / 2) * 0x40;
                actualValueIdx = valueIdx + (localInSection % 2) * 32;
            }
        } else {
            // Encoder, push, green, fader: stride of 5 sections per setup
            actualSecId = secId + (setupIdx * 5);
            actualBank = bank;
            actualValueIdx = valueIdx;
        }

        return { actualSecId, actualBank, actualValueIdx };
    }

    // Physical location with bounds check, or null.
    function locate(index, setupIdx, secId, bank, valueIdx) {
        if (!index) return null;
        if (!Number.isInteger(setupIdx) || setupIdx < 0 || setupIdx >= SETUPS) return null;
        const loc = computeActualLocation(setupIdx, secId, bank, valueIdx);
        const bnk = index[loc.actualSecId] && index[loc.actualSecId][loc.actualBank];
        if (!bnk) return null;
        if (!Number.isInteger(loc.actualValueIdx) || loc.actualValueIdx < 0 || loc.actualValueIdx >= bnk.valueCount) return null;
        return {
            secId: loc.actualSecId,
            bank: loc.actualBank,
            valueIdx: loc.actualValueIdx,
            dataOffset: bnk.dataOffset,
            checksumOffset: bnk.checksumOffset,
            pos: bnk.dataOffset + loc.actualValueIdx * 3
        };
    }

    function bankSum(buf, dataStart) {
        let sum = 0;
        let pos = dataStart;
        while (pos < buf.length && buf[pos] === 0x4D) {
            sum += ((buf[pos + 1] & 0x0F) << 4) | (buf[pos + 2] & 0x0F);
            pos += 3;
        }
        return { sum: sum & 0xFFFF, end: pos };
    }

    function recalcBankChecksum(buf, dataStart) {
        const { sum, end: pos } = bankSum(buf, dataStart);
        if (pos + 5 < buf.length && buf[pos] === 0x4B && buf[pos + 3] === 0x4C) {
            buf[pos + 1] = 0x20 | ((sum >> 12) & 0x0F);
            buf[pos + 2] = 0x10 | ((sum >> 8) & 0x0F);
            buf[pos + 4] = 0x20 | ((sum >> 4) & 0x0F);
            buf[pos + 5] = 0x10 | (sum & 0x0F);
        }
    }

    // Stored checksum of a bank, or null if the 4B..4C frame is missing.
    function readBankChecksum(buf, checksumOffset) {
        const p = checksumOffset;
        if (p + 5 >= buf.length || buf[p] !== 0x4B || buf[p + 3] !== 0x4C) return null;
        return ((buf[p + 1] & 0x0F) << 12) | ((buf[p + 2] & 0x0F) << 8) | ((buf[p + 4] & 0x0F) << 4) | (buf[p + 5] & 0x0F);
    }

    function forEachBank(index, fn) {
        for (const secId of Object.keys(index).map(Number).sort((a, b) => a - b)) {
            for (const bank of Object.keys(index[secId]).map(Number).sort((a, b) => a - b)) {
                fn(secId, bank, index[secId][bank]);
            }
        }
    }

    function recalcAllChecksums(buf, index) {
        index = index || buildIndex(buf);
        forEachBank(index, (secId, bank, b) => recalcBankChecksum(buf, b.dataOffset));
        return index;
    }

    // List of banks whose stored checksum does not match their values.
    function verifyChecksums(buf, index) {
        index = index || buildIndex(buf);
        const bad = [];
        forEachBank(index, (secId, bank, b) => {
            const stored = readBankChecksum(buf, b.checksumOffset);
            const { sum } = bankSum(buf, b.dataOffset);
            if (stored === null || stored !== sum) bad.push({ secId, bank, stored, computed: sum, offset: b.checksumOffset });
        });
        return bad;
    }

    // Full structural check: framing, length, every control addressable, every checksum.
    function checkDump(bytes) {
        const errors = [];
        const v = validateSyx(bytes);
        if (!v.valid) return { valid: false, errors: [`${v.code}: ${v.message}`] };

        const index = buildIndex(bytes);
        let bankCount = 0;
        forEachBank(index, () => { bankCount++; });

        for (let s = 0; s < SETUPS; s++) {
            const probes = [];
            for (const kind of ['encoder', 'push', 'green', 'fader']) {
                for (const [field, [sec, bank]] of Object.entries(LAYOUT[kind])) {
                    probes.push([`${kind}.${field}`, sec, bank, GROUPS * CONTROLS_PER_GROUP - 1]);
                }
            }
            probes.push(['fader9', SECTIONS.FADER9, BANKS.FADER9, GROUPS * 5 - 1]);
            probes.push(['groupName', SECTIONS.GROUP_NAMES, BANKS.GROUP_NAMES, GROUPS * 4 - 1]);
            for (const [what, sec, bank, last] of probes) {
                if (!locate(index, s, sec, bank, 0) || !locate(index, s, sec, bank, last)) {
                    errors.push(`${ErrorCode.SYSEX_WRONG_LENGTH}: setup ${s + 1} ${what} bank missing or short`);
                }
            }
        }

        for (const b of verifyChecksums(bytes, index)) {
            const hex = n => (n === null ? 'missing' : '0x' + n.toString(16).toUpperCase().padStart(4, '0'));
            errors.push(`${ErrorCode.SYSEX_CHECKSUM_FAILED}: section 0x${b.secId.toString(16).toUpperCase()} bank 0x${b.bank.toString(16).toUpperCase()} checksum ${hex(b.stored)}, values sum to ${hex(b.computed)}`);
        }

        return { valid: errors.length === 0, errors, bankCount, index };
    }

    // ============================================================
    // Value accessors
    // ============================================================

    // get(setupIdx, secId, bank, valueIdx) -> number|null
    // set(setupIdx, secId, bank, valueIdx, value) -> boolean
    function accessor(buf, index) {
        index = index || buildIndex(buf);
        return {
            index,
            get(setupIdx, secId, bank, valueIdx) {
                const loc = locate(index, setupIdx, secId, bank, valueIdx);
                return loc ? decodeValue(buf, loc.dataOffset, loc.valueIdx) : null;
            },
            set(setupIdx, secId, bank, valueIdx, value) {
                const loc = locate(index, setupIdx, secId, bank, valueIdx);
                if (!loc || !Number.isInteger(value) || value < 0 || value > 255) return false;
                encodeValue(buf, loc.dataOffset, loc.valueIdx, value);
                return true;
            }
        };
    }

    // ============================================================
    // Field packing per control
    // Readers fall back to a default only when the value cannot be read (null);
    // a stored 0 is returned as 0.
    // ============================================================

    function readEncoder(get, setupIdx, group, enc) {
        const idx = group * 8 + enc;
        const L = LAYOUT.encoder;
        const chanType = get(setupIdx, ...L.chanType, idx) ?? 0x20;
        const accDisp = get(setupIdx, ...L.accDisp, idx) ?? 0x31;
        return {
            channel: (chanType & 0x0F) + 1,
            type: (chanType >> 4) & 0x0F,
            cc: get(setupIdx, ...L.cc, idx) ?? 0,
            min: get(setupIdx, ...L.min, idx) ?? 0,
            max: get(setupIdx, ...L.max, idx) ?? 127,
            acc: (accDisp >> 4) & 0x0F,
            display: accDisp & 0x0F
        };
    }

    function writeEncoder(set, setupIdx, group, enc, data) {
        const idx = group * 8 + enc;
        const L = LAYOUT.encoder;
        set(setupIdx, ...L.chanType, idx, ((data.type & 0x0F) << 4) | ((data.channel - 1) & 0x0F));
        set(setupIdx, ...L.cc, idx, data.cc);
        set(setupIdx, ...L.min, idx, data.min);
        set(setupIdx, ...L.max, idx, data.max);
        set(setupIdx, ...L.accDisp, idx, ((data.acc & 0x0F) << 4) | (data.display & 0x0F));
    }

    function readButton(L, defaults, get, setupIdx, group, btn) {
        const idx = group * 8 + btn;
        const chanType = get(setupIdx, ...L.chanType, idx) ?? defaults.chanType;
        const modeDisp = get(setupIdx, ...L.modeDisp, idx) ?? defaults.modeDisp;
        return {
            channel: (chanType & 0x0F) + 1,
            typeNibble: chanType & 0xF0,
            cc: get(setupIdx, ...L.cc, idx) ?? defaults.cc,
            lower: get(setupIdx, ...L.lower, idx) ?? 0,
            upper: get(setupIdx, ...L.upper, idx) ?? 127,
            mode: (modeDisp >> 4) & 0x0F,
            display: modeDisp & 0x0F
        };
    }

    function writeButton(L, set, setupIdx, group, btn, data) {
        const idx = group * 8 + btn;
        set(setupIdx, ...L.chanType, idx, (data.typeNibble & 0xF0) | ((data.channel - 1) & 0x0F));
        set(setupIdx, ...L.cc, idx, data.cc);
        set(setupIdx, ...L.lower, idx, data.lower);
        set(setupIdx, ...L.upper, idx, data.upper);
        set(setupIdx, ...L.modeDisp, idx, ((Number(data.mode) & 0x0F) << 4) | (data.display & 0x0F));
    }

    const readPush = (get, s, g, b) => readButton(LAYOUT.push, { chanType: 0x10, modeDisp: 0x00, cc: 0 }, get, s, g, b);
    const writePush = (set, s, g, b, d) => writeButton(LAYOUT.push, set, s, g, b, d);
    const readGreen = (get, s, g, b) => readButton(LAYOUT.green, { chanType: 0x10, modeDisp: 0x01, cc: 64 }, get, s, g, b);
    const writeGreen = (set, s, g, b, d) => writeButton(LAYOUT.green, set, s, g, b, d);

    function readFader(get, setupIdx, group, fader) {
        const idx = group * 8 + fader;
        const L = LAYOUT.fader;
        const chanType = get(setupIdx, ...L.chanType, idx) ?? 0x00;
        const modeDisp = get(setupIdx, ...L.modeDisp, idx) ?? 0x01;
        return {
            channel: (chanType & 0x0F) + 1,
            type: (chanType >> 4) & 0x0F,
            cc: get(setupIdx, ...L.cc, idx) ?? 32,
            min: get(setupIdx, ...L.min, idx) ?? 0,
            max: get(setupIdx, ...L.max, idx) ?? 127,
            mode: (modeDisp >> 4) & 0x0F,
            display: modeDisp & 0x0F
        };
    }

    function writeFader(set, setupIdx, group, fader, data) {
        const idx = group * 8 + fader;
        const L = LAYOUT.fader;
        set(setupIdx, ...L.chanType, idx, ((data.type & 0x0F) << 4) | ((data.channel - 1) & 0x0F));
        set(setupIdx, ...L.cc, idx, data.cc);
        set(setupIdx, ...L.min, idx, data.min);
        set(setupIdx, ...L.max, idx, data.max);
        set(setupIdx, ...L.modeDisp, idx, ((Number(data.mode) & 0x0F) << 4) | (data.display & 0x0F));
    }

    // Fader 9: 5 values per group in section 0x17 bank 0x00. Mode byte is 0x01 (Jump) or 0x11 (Snap).
    function readFader9(get, setupIdx, group) {
        const base = group * 5;
        const L = LAYOUT.fader9;
        const modeVal = get(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.mode) ?? 0x01;
        return {
            channel: (get(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.channel) ?? 0) + 1,
            cc: get(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.cc) ?? 112,
            min: get(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.min) ?? 0,
            max: get(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.max) ?? 127,
            mode: (modeVal >> 4) & 0x0F
        };
    }

    function writeFader9(set, setupIdx, group, data) {
        const base = group * 5;
        const L = LAYOUT.fader9;
        set(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.channel, (data.channel - 1) & 0x0F);
        set(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.cc, data.cc);
        set(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.min, data.min);
        set(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.max, data.max);
        set(setupIdx, SECTIONS.FADER9, BANKS.FADER9, base + L.mode, ((Number(data.mode) & 0x0F) << 4) | 0x01);
    }

    // { values: [4 bytes], display, hasNonCanonical } or null on read failure
    function readGroupName(get, setupIdx, group) {
        const base = group * 4;
        const values = [];
        const chars = [];
        let hasNonCanonical = false;
        for (let i = 0; i < 4; i++) {
            const val = get(setupIdx, SECTIONS.GROUP_NAMES, BANKS.GROUP_NAMES, base + i);
            if (val === null) return null;
            values.push(val);
            const decoded = decodeGroupNameByte(val);
            chars.push(decoded.glyph);
            if (!decoded.canonical) hasNonCanonical = true;
        }
        return { values, display: chars.join(''), hasNonCanonical };
    }

    function writeGroupName(set, setupIdx, group, values) {
        if (!Array.isArray(values) || values.length !== 4) return false;
        if (!values.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) return false;
        const base = group * 4;
        for (let i = 0; i < 4; i++) set(setupIdx, SECTIONS.GROUP_NAMES, BANKS.GROUP_NAMES, base + i, values[i]);
        return true;
    }

    // ============================================================
    // One-setup dumps (the UC4's own Sndc: 5,072 bytes, 22 banks)
    // ============================================================

    // Same framing as the full dump, with the header's type set to 2 and only one setup's
    // banks, each at its own address. The name bank holds 32 values, the rest 64.
    const ONE_SETUP_LENGTH = 5072;
    const DEVICE_ID = 6;
    const DUMP_TYPE = { ONE: 2, ALL: 3 };   // 1 is firmware: never read or sent

    const NAMES_ADDR = 0x1480;
    const FADER9_ADDR = 0x1700;
    const CONTROLS_ADDR = 0x1C00;

    function setupBanks(setupIdx) {
        const banks = [
            { addr: NAMES_ADDR + setupIdx * 0x20, count: 32 },
            { addr: FADER9_ADDR + setupIdx * 0x40, count: 64 }
        ];
        for (let k = 0; k < 20; k++) banks.push({ addr: CONTROLS_ADDR + setupIdx * 0x500 + k * 0x40, count: 64 });
        return banks;
    }

    // Where one address of the full dump is stored: banks there are 64 values.
    function locateAddress(index, addr) {
        const sec = index[addr >> 8];
        const bnk = sec && sec[addr & 0xC0];
        return bnk ? { dataOffset: bnk.dataOffset, idx: addr & 0x3F } : null;
    }

    // Read a message's header and check it end to end.
    // { kind: 'all' | 'one', setup (0-based, 'one' only), firmware } or { error }
    function inspectDump(bytes) {
        if (!bytes || bytes.length < 16 || bytes[0] !== 0xF0 || bytes[bytes.length - 1] !== 0xF7) return { error: 'not a complete SysEx message' };
        const head = [0x41, 0x42, 0x43, 0x44].map((marker, i) => (bytes[4 + i * 3] === marker
            ? ((bytes[5 + i * 3] & 0x0F) << 4) | (bytes[6 + i * 3] & 0x0F) : null));
        if (head[0] !== DEVICE_ID) return { error: 'not a UC4 dump' };
        if (head[1] !== DUMP_TYPE.ONE && head[1] !== DUMP_TYPE.ALL) return { error: 'not a setup dump' };
        const firmware = `${String(head[2]).padStart(2, '0')}.${String(head[3]).padStart(2, '0')}`;

        if (head[1] === DUMP_TYPE.ALL) {
            const r = checkDump(bytes);
            return r.valid ? { kind: 'all', firmware } : { error: r.errors[0] };
        }
        if (bytes.length !== ONE_SETUP_LENGTH) return { error: `one-setup dump is ${bytes.length} bytes, expected ${ONE_SETUP_LENGTH}` };
        for (let i = 1; i < bytes.length - 1; i++) if (bytes[i] & 0x80) return { error: `stray status byte at ${i}` };
        const index = buildIndex(bytes);
        for (let s = 0; s < SETUPS; s++) {
            const [names] = setupBanks(s);
            if (!(index[names.addr >> 8] && index[names.addr >> 8][names.addr & 0xFF])) continue;
            for (const { addr, count } of setupBanks(s)) {
                const b = index[addr >> 8] && index[addr >> 8][addr & 0xFF];
                if (!b || b.valueCount !== count) return { error: `setup ${s + 1}: part 0x${addr.toString(16)} is missing or short` };
            }
            if (verifyChecksums(bytes, index).length) return { error: `setup ${s + 1}: wrong checksum` };
            return { kind: 'one', setup: s, firmware };
        }
        return { error: 'no setup found in the dump' };
    }

    // Cut one setup out of a full dump, as the UC4 sends it with Sndc.
    function buildSetupDump(buf, setupIdx, index) {
        if (!Number.isInteger(setupIdx) || setupIdx < 0 || setupIdx >= SETUPS) throw new Error(`no setup ${setupIdx + 1}`);
        index = index || buildIndex(buf);
        const triplet = (marker, v) => [marker, 0x20 | ((v >> 4) & 0x0F), 0x10 | (v & 0x0F)];
        const out = Array.from(buf.subarray(0, 16));   // F0, device, type, firmware
        out.splice(7, 3, ...triplet(0x42, DUMP_TYPE.ONE));
        for (const { addr, count } of setupBanks(setupIdx)) {
            out.push(...triplet(0x49, addr >> 8), ...triplet(0x4A, addr & 0xFF));
            let sum = 0;
            for (let i = 0; i < count; i++) {
                const loc = locateAddress(index, addr + i);
                const v = loc && decodeValue(buf, loc.dataOffset, loc.idx);
                if (v === null) throw new Error(`setup ${setupIdx + 1}: nothing stored at 0x${(addr + i).toString(16)}`);
                out.push(...triplet(0x4D, v));
                sum += v;
            }
            out.push(...triplet(0x4B, (sum >> 8) & 0xFF), ...triplet(0x4C, sum & 0xFF));
            for (let i = 0; i < 30; i++) out.push(0);   // the UC4 needs these after every bank
        }
        out.push(...triplet(0x4F, DEVICE_ID), 0xF7);
        return Uint8Array.from(out);
    }

    // Write a one-setup dump into a full dump, at its own setup. Returns the setup (0-based).
    function applySetupDump(buf, dump, index) {
        const info = inspectDump(dump);
        if (info.error || info.kind !== 'one') throw new Error(info.error || 'not a one-setup dump');
        index = index || buildIndex(buf);
        const from = buildIndex(dump);
        const touched = new Set();
        for (const { addr, count } of setupBanks(info.setup)) {
            const src = from[addr >> 8][addr & 0xFF];
            for (let i = 0; i < count; i++) {
                const loc = locateAddress(index, addr + i);
                if (!loc) throw new Error(`nothing stored at 0x${(addr + i).toString(16)}`);
                encodeValue(buf, loc.dataOffset, loc.idx, decodeValue(dump, src.dataOffset, i));
                touched.add(loc.dataOffset);
            }
        }
        for (const offset of touched) recalcBankChecksum(buf, offset);
        return info.setup;
    }

    const UC4 = {
        ONE_SETUP_LENGTH, inspectDump, buildSetupDump, applySetupDump,
        DUMP_LENGTH, EXPECTED_LENGTHS, SETUPS, GROUPS, CONTROLS_PER_GROUP, ErrorCode,
        SECTIONS, BANKS, LAYOUT,
        ENCODER_TYPES, FADER_TYPES, BUTTON_TYPES, BUTTON_TYPE_VALUES, ACC_MODES,
        DISPLAY_MODES, BUTTON_DISPLAY_MODES, GREEN_DISPLAY_MODES, BUTTON_MODES, FADER_MODES,
        GLYPH_TABLE, NON_CANONICAL_GLYPHS, VALUE_TABLE, INPUT_NORMALIZE,
        normalizeInputChar, encodeGlyph, decodeGroupNameByte, stringToGroupNameValues,
        validateSyx, checkDump,
        decodeValue, encodeValue, buildIndex, computeActualLocation, locate,
        recalcBankChecksum, readBankChecksum, recalcAllChecksums, verifyChecksums,
        accessor,
        readEncoder, writeEncoder, readPush, writePush, readGreen, writeGreen,
        readFader, writeFader, readFader9, writeFader9, readGroupName, writeGroupName
    };

    root.UC4 = UC4;
    if (typeof module !== 'undefined' && module.exports) module.exports = UC4;
})(typeof globalThis !== 'undefined' ? globalThis : this);
