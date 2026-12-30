/*
  Sound registers of the ST (YM2149) and of the STE (DMA sound, LMC1992).
  The sound itself is made in SoundChips.js. This file decodes the writes, and simulates what the program can read:
  the YM2149 registers, and the position of the DMA in the sample.
*/
const PSG_SELECT			= 0xFF8800;	// register number. Read: value of this register
const PSG_WRITE				= 0xFF8802;
const SND_MICROWIRE_DATA	= 0xFF8922;
const SND_MICROWIRE_MASK	= 0xFF8924;
const ST_DMA_RATES			= [6258.25, 12516.5, 25033, 50066];

const ST_SOUND = { psgIndex: 0, psg: new Uint8Array(16), ctrl: 0, run: false, base: 0, end: 0, date: 0, warned: false };

function ST_soundReg(_adrs) { return ST_customregs[_adrs - ST_CUSTOM_START]; }

// Address made of 3 bytes, at _adrs+1, _adrs+3 and _adrs+5
function ST_soundAddress(_adrs) {
	return (ST_soundReg(_adrs + 1) & 0x3f) << 16 | ST_soundReg(_adrs + 3) << 8 | ST_soundReg(_adrs + 5) & 0xfe;
}

function ST_sound_onReset() {
	const s = ST_SOUND;
	s.psg.fill(0);
	s.psg[7] = 0x3f;
	s.psgIndex = 0;
	s.run = false;
	s.ctrl = 0;
	ST_customregs[SND_DMACTRL + 1 - ST_CUSTOM_START] = 0;
	ST_customregs[SND_MODECTRL + 1 - ST_CUSTOM_START] = 0;
	ST_customregs[SND_MICROWIRE_MASK - ST_CUSTOM_START] = 0x07;
	ST_customregs[SND_MICROWIRE_MASK + 1 - ST_CUSTOM_START] = 0xff;
}

// Bytes read by the DMA in one CPU cycle
function ST_sound_speed() {
	const mode = ST_soundReg(SND_MODECTRL + 1);
	return ST_DMA_RATES[mode & 3] * (mode & 128 ? 1 : 2) / (M68K_TICKS_PER_FRAME * 50);
}

// Updates what the program can read: position in the sample, and end of the sample
function ST_sound_sync() {
	const s = ST_SOUND, now = SOUND.now();
	let position = 0;
	if (s.run) {
		const speed = ST_sound_speed();
		while (true) {
			position = Math.max(0, Math.floor((now - s.date) * speed));
			if (position < s.end - s.base) break;
			s.date += (s.end - s.base) / speed; // end of the sample: the registers are read again
			s.base = ST_soundAddress(SND_FRMBASEADRS_HI);
			s.end = ST_soundAddress(SND_FRMENDADRS_HI);
			if (!(s.ctrl & 2) || s.end <= s.base) {
				s.run = false;
				s.ctrl &= 0xfc;
				ST_customregs[SND_DMACTRL + 1 - ST_CUSTOM_START] &= 0xfc;
				break;
			}
		}
	}
	const at = s.run ? s.base + (position & ~1) : ST_soundAddress(SND_FRMBASEADRS_HI);
	ST_customregs[SND_FRMADRSCNT_HI + 1 - ST_CUSTOM_START] = at >> 16;
	ST_customregs[SND_FRMADRSCNT_MID + 1 - ST_CUSTOM_START] = at >> 8;
	ST_customregs[SND_FRMADRSCNT_LOW + 1 - ST_CUSTOM_START] = at;
}

// Command sent to the LMC1992: 2 bits of address (%10), 3 bits of command, 6 bits of value. Only the bits set in the mask are sent
function ST_sound_microwire() {
	const data = ST_getCustomFromPtr_W(SND_MICROWIRE_DATA), mask = ST_getCustomFromPtr_W(SND_MICROWIRE_MASK);
	let v = 0, count = 0;
	for (let i = 15; i >= 0; i--) if (mask >> i & 1) { v = v << 1 | data >> i & 1; count++; }
	const command = v >> 6 & 7;
	if (count < 11 || (v >> 9 & 3) != 2 || command > 5) return;
	SOUND.write(0x210 + command, v & [3, 15, 15, 63, 31, 31][command]);
}

// The byte _value was written at _adrs, and all the bytes of the same instruction are already in ST_customregs
function ST_sound_onWrite(_adrs, _value) {
	const s = ST_SOUND;
	if (_adrs == PSG_SELECT || _adrs == PSG_WRITE) {
		if (_adrs == PSG_SELECT) s.psgIndex = _value & 15;
		else {
			s.psg[s.psgIndex] = _value;
			if (s.psgIndex < 14) SOUND.write(0x100 + s.psgIndex, _value);
		}
		ST_customregs[PSG_SELECT - ST_CUSTOM_START] = s.psg[s.psgIndex];
		return;
	}
	if (!(_adrs & 1) || _adrs < SND_DMACTRL || _adrs > SND_MICROWIRE_MASK + 1) return;
	if (FX_INFO.platform != "STE") {
		if (!s.warned) console.warn("The DMA sound ($FF89xx) only exists on the STE. Set platform : \"STE\" in user_fx.js");
		s.warned = true;
		return;
	}
	const now = SOUND.now();
	switch (_adrs - 1) {
		case SND_DMACTRL:
			s.ctrl = ST_customregs[SND_DMACTRL + 1 - ST_CUSTOM_START] = _value;
			if (!(_value & 1)) s.run = false;
			else if (!s.run) {
				s.base = ST_soundAddress(SND_FRMBASEADRS_HI);
				s.end = ST_soundAddress(SND_FRMENDADRS_HI);
				s.date = now;
				s.run = true;
			}
			if (_value & 1) {
				SOUND.stale[0] = now;
				SOUND.refreshZone(0);
			}
			SOUND.write(0x200, _value & 3);
		break;
		case SND_FRMBASEADRS_HI: case SND_FRMBASEADRS_MID: case SND_FRMBASEADRS_LOW:
			SOUND.write(0x201, ST_soundAddress(SND_FRMBASEADRS_HI));
			if (s.run) SOUND.stale[0] = now;
		break;
		case SND_FRMENDADRS_HI: case SND_FRMENDADRS_MID: case SND_FRMENDADRS_LOW:
			SOUND.write(0x202, ST_soundAddress(SND_FRMENDADRS_HI));
			if (s.run) SOUND.stale[0] = now;
		break;
		case SND_MODECTRL: SOUND.write(0x203, _value); break;
		case SND_MICROWIRE_DATA: ST_sound_microwire(); break;
	}
}
