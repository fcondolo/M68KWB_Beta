/*
Amiga: time that the 68000 loses because the display and the blitter use the memory. Switched off by OCS_CONFIG.count_dma : false

THE BUS
A raster line lasts 454 cycles of the 68000: 227 slots of 2 cycles. In each slot, only one user reads or writes 16 bits in chip memory.
An access of the 68000 lasts 4 cycles, and only needs the second of its two slots. When this slot is taken, the 68000 waits for the next free one.
- memory refresh, sound and sprites: odd slots, at fixed places
- bitplanes: from DDFSTRT to DDFSTOP, on the lines of the display window. In low resolution, each group of 8 slots reads one word of each bitplane:
  bitplanes 1 to 4 in the odd slots, 5 and 6 in even ones. That's why the 68000 is hardly slowed down by 4 bitplanes.
  In high resolution, a group has 4 slots: with 4 bitplanes nothing is left.
- copper: even slots, 2 for each instruction. Nothing while it waits
- blitter: any free slot. See blitterStep()

HOW IT WORKS HERE
M68KWB executes the program of a frame first, then draws the picture. So the slots used by a picture are recorded while it is drawn
(the "next..." fields), and slow down the program of the NEXT frame. During the first frame, only the refresh is counted.
The result of a blit is still available immediately, only its duration is simulated: bit 14 of DMACONR stays at 1 until the end
of the blit, so a loop that waits for the blitter lasts as long as on the real machine.
Not counted: blits started by javascript, disk.

Rules of the blitter and of the sharing of the bus: Amiga Hardware Reference Manual, and WinUAE (blitter.cpp, custom.cpp)
*/
const DMA_LINE_SLOTS = 227;
const DMA_FRAME_SLOTS = 70938;	// 312.5 lines
const DMA_REFRESH = 1, DMA_SOUND = 2, DMA_SPRITES = 3, DMA_BITPLANES = 4, DMA_COPPER = 5;
const DMA_USERS = ['', 'refresh', 'sound', 'sprites', 'bitplanes', 'copper'];
const DMA_LAST_FETCH = 0xd8;	// the bitplane DMA can't start a group after this position
const DMA_LOWRES = [0, 4, 6, 2, 0, 3, 5, 1];	// bitplane read in each slot of a group. 0: none
const DMA_HIRES = [4, 2, 3, 1];

class AMIGA_DMA {
	constructor() {
		let t = this;
		t.pos = 0;			// slot of the beam in the frame: line * 227 + horizontal position
		t.time = 0;			// slots elapsed since the beginning of the program
		t.lostToDisplay = 0;	// cycles waited by the 68000 since the beginning, because of the display (and of the refresh and sound)
		t.lostToBlitter = 0;	// same, because of the blitter
		t.inInstr = false;	// the 68000 is executing an instruction: what happens doesn't come from javascript
		t.blits = [];		// blits to execute. The first one is in progress
		t.started = [];		// blits started by the current instruction
		t.log = [];			// for the profiler
		t.slots = new Uint8Array(DMA_FRAME_SLOTS);	// who uses each slot in the current frame. 0: free
		t.copperBlits = [];	// blits started by the copper
		t.copperBlitIndex = 0;
		t.usage = null;		// cycles used by each kind of DMA in a frame
		t.warnedLines = new Set();
		t.nextSlots = new Uint8Array(DMA_FRAME_SLOTS);
		t.beginPicture();
		t.endPicture();
	}

	isOn() { return OCS_CONFIG.count_dma !== false; }

	// ------------------------------------------------------------ time of the 68000

	// Beginning of a frame: the beam goes back to the top of the screen.
	// The program of the previous frame was over, and the blitter had the end of the frame to finish
	onNewFrame() {
		let t = this;
		const time = t.time;
		while (t.pos < DMA_FRAME_SLOTS && t.blits.length + t.copperBlits.length - t.copperBlitIndex > 0) {
			t.startCopperBlits();
			t.blitterStep(0);
			t.pos++;
			t.time++;	// only to give the right date to the end of the blit
		}
		t.time = time;
		t.inInstr = false;
		t.restartBeam();
	}

	// Vertical blank interrupt
	restartBeam() {
		this.pos = 0;
		this.copperBlitIndex = 0;
	}

	next() {
		this.time++;
		if (++this.pos >= DMA_FRAME_SLOTS) this.restartBeam();
	}

	// Executes the steps of an instruction (see m68kCycles.js). Returns its duration in cycles, waits included
	run(_steps, _idle) {
		let t = this;
		const start = t.time;
		if (!t.isOn()) {
			t.skip(M68K_Cycles.duration(_steps, (t.time & 1) * 2, _idle) >> 1);
			return (t.time - start) * 2;
		}
		const slots = t.slots;
		for (let i = 0; i < _steps.length; i++) {
			const s = _steps[i];
			const blitting = t.blits.length > 0 || t.copperBlitIndex < t.copperBlits.length;
			if (s != 0) { // internal work: the bus is not needed
				const n = (s > 0 ? s : _idle) >> 1;
				if (blitting) for (let k = 0; k < n; k++) t.freeSlot();
				else t.skip(n);
				continue;
			}
			// access: the first slot is not needed, the second one is
			if (blitting) t.freeSlot(); else t.next();
			for (let waited = 0; ; waited++) {
				if (blitting) t.startCopperBlits();
				if (slots[t.pos] != 0) {
					if (blitting) t.blitterStep(waited);
					t.lostToDisplay += 2;
				} else if (blitting && t.blitterStep(waited)) t.lostToBlitter += 2;
				else break;
				t.next();
			}
			t.next();
		}
		if (t.started.length) {
			t.blits.push(...t.started);
			t.started = [];
		}
		return (t.time - start) * 2;
	}

	skip(_slots) {
		this.time += _slots;
		this.pos += _slots;
		if (this.pos >= DMA_FRAME_SLOTS) {
			const pos = this.pos % DMA_FRAME_SLOTS;
			this.restartBeam();
			this.pos = pos;
		}
	}

	// a slot that the 68000 doesn't need
	freeSlot() {
		this.startCopperBlits();
		this.blitterStep(0);
		this.next();
	}

	startCopperBlits() {
		let t = this;
		while (t.copperBlitIndex < t.copperBlits.length && t.copperBlits[t.copperBlitIndex].pos <= t.pos)
			t.blits.push(Object.assign({}, t.copperBlits[t.copperBlitIndex++].blit));
	}

	// ------------------------------------------------------------ blitter

	isBlitterBusy() { return this.inInstr && this.blits.length > 0 && this.isOn(); }

	// Durations: see blit_cycle_diagram in Amiga_Blitter.js. Each word needs 2 to 4 slots. In some of them the blitter doesn't use the memory: the 68000 can
	createBlit(_con0, _con1, _size) {
		const height = (_size >>> 6) || 1024, width = (_size & 63) || 64;
		const channels = (_con0 >>> 8) & 15, A = channels & 8, B = channels & 4, C = channels & 2, D = channels & 1;
		if (_con1 & 1) // line: 4 slots for each pixel, 2 of them in memory. Without C, nothing is read or written
			return { first: C ? [0, 1, 0, 1] : [0, 0, 0, 0], word: C ? [0, 1, 0, 1] : [0, 0, 0, 0], last: [], words: height, step: -2, begin: -1, line: true, width, height };
		const word = [A ? 1 : 0];
		if (B) word.push(1);
		if (C) word.push(1);
		if (D) word.push(1);								// ABD: A B D, CD: - C D
		else if (word.length == 1 || (B && !C)) word.push(0);	// A: A -, AB: A B -, B: - B -
		const first = D ? [...word.slice(0, -1), 0] : word;	// a word is written while the next one is read
		if (D && !C && (_con1 & 0x18)) { word.push(0); first.push(0); } // filling needs one more slot
		return { first, word, last: D ? [0, 1] : [], words: width * height, step: -2, begin: -1, line: false, width, height };
	}

	// BLTSIZE was written
	onBlit(_fromCopper) {
		let t = this;
		if (!t.isOn() || !MACHINE.allowBlitter) return;
		const r = AMIGA_customregs;
		const blit = t.createBlit(r[BLTCON0/2], r[BLTCON1/2], r[BLTSIZE/2]);
		if (_fromCopper) { blit.copper = true; t.nextCopperBlits.push({ pos: t.copperPos, blit }); return; }
		if (!t.inInstr) return; // from javascript
		blit.source = M68K_CURLINE;
		if (t.blits.length && !t.warnedLines.has(M68K_CURLINE)) {
			t.warnedLines.add(M68K_CURLINE);
			console.warn("The previous blit is not finished: on a real Amiga, this one would destroy it. Wait for the blitter before writing its registers.\n" + M68K_CURLINE.getFileLineStr());
		}
		t.started.push(blit); // begins after the instruction
	}

	// The blitter works during the current slot, if it can. _waited: number of slots since the 68000 asks for the bus.
	// Returns true if the blitter used the memory
	blitterStep(_waited) {
		let t = this;
		const b = t.blits[0];
		if (!b) return false;
		if (b.begin < 0) {
			b.begin = t.time;
			if (PROFILER.on) t.log.push(b);
		}
		if (t.slots[t.pos] != 0) return false; // even a step without any access needs a free slot
		if (_waited >= 3 && !(AMIGA_customregs[DMACONR/2] & 0x400)) return false; // the 68000 waited for 3 slots: it gets this one, unless BLTPRI is set
		let used = 0;
		if (b.step < 0) b.step++;	// 2 slots to start
		else {
			const steps = b.words == 0 ? b.last : b.done ? b.word : b.first;
			used = steps[b.step++];
			if (b.step >= steps.length) {
				b.step = 0;
				b.done = true;
				if (b.words-- <= (b.last.length ? 0 : 1)) {
					b.end = t.time + 1;
					t.blits.shift();
				}
			}
		}
		return used != 0;
	}

	// ------------------------------------------------------------ recording of the picture

	beginPicture() {
		let t = this;
		const s = t.nextSlots;
		s.fill(0);
		for (let i = 0; i < DMA_FRAME_SLOTS; i += DMA_LINE_SLOTS)
			for (let x = 3; x < 11 && i + x < DMA_FRAME_SLOTS; x += 2) s[i + x] = DMA_REFRESH;
		t.nextCopperBlits = [];
		t.copperWords = [];	// position of the words read by the copper on this line
		t.copperPos = 0;	// first slot where the next one can be
		t.fetchPos = 0;		// first slot of the line whose bitplanes are not recorded
	}

	take(_pos, _user) {
		if (_pos < DMA_FRAME_SLOTS && this.nextSlots[_pos] == 0) this.nextSlots[_pos] = _user;
	}

	// 2 words are read for a sprite
	sprite(_index, _y) {
		const pos = _y * DMA_LINE_SLOTS + 0x15 + _index * 4;
		this.take(pos, DMA_SPRITES);
		this.take(pos + 2, DMA_SPRITES);
	}

	// horizontal position of the beam, from a pixel of the picture
	hpos(_x) { return Math.min(DMA_LINE_SLOTS - 1, Math.max(0, ((_x + 1) >> 1) + OCS_CONFIG.COPPER_SCREEN_LEFT_X)); }

	// The copper reads an instruction. _register: what it is going to write, 0 for a WAIT
	copper(_x, _y, _register) {
		let t = this;
		if (!(AMIGA_customregs[DMACONR/2] & 0x80)) return;
		// the bitplanes already read don't change with these registers
		if (_register == BPLCON0 || _register == DMACON || (_register >= DIWSTRT && _register <= DDFSTOP)) t.bitplanes(_y, t.hpos(_x));
		const pos = Math.max(_y * DMA_LINE_SLOTS + t.hpos(_x), t.copperPos);
		t.copperWords.push(pos, pos + 2);
		t.copperPos = pos + 4;
	}

	// Records the bitplanes of a line, before the position _end
	bitplanes(_y, _end) {
		let t = this;
		const r = AMIGA_customregs, from = t.fetchPos;
		if (_end <= from) return;
		t.fetchPos = _end;
		if (!(r[DMACONR/2] & 0x100)) return;
		const con0 = r[BPLCON0/2], hires = (con0 & 0x8000) != 0, n = (con0 >>> 12) & 7;
		const count = hires || n == 7 ? Math.min(4, n) : n;
		if (count == 0 || r[DDFSTOP/2] == 0 || _y < DisplayWindowStart_y || _y >= DisplayWindowStop_y) return;
		const start = r[DDFSTRT/2] & 0xfc, stop = Math.min(DMA_LAST_FETCH, r[DDFSTOP/2] & 0xfc);
		const last = start + (Math.ceil((stop - start) / 8) + 1) * 8;	// as in bitplanes.js
		const order = hires ? DMA_HIRES : DMA_LOWRES, mask = order.length - 1, line = _y * DMA_LINE_SLOTS;
		for (let x = Math.max(start, from), e = Math.min(last, _end, DMA_LINE_SLOTS); x < e; x++) {
			const plane = order[(x - start) & mask];
			if (plane && plane <= count) t.take(line + x, DMA_BITPLANES);
		}
	}

	// The copper only uses even slots. It waits when they are taken by bitplanes
	placeCopper() {
		let t = this, free = 0;
		for (let pos of t.copperWords) {
			pos = Math.max(pos, free);
			while (pos < DMA_FRAME_SLOTS && (t.nextSlots[pos] != 0 || (pos % DMA_LINE_SLOTS) & 1)) pos++;
			t.take(pos, DMA_COPPER);
			free = pos + 1;
		}
		t.copperWords.length = 0;
	}

	endLine(_y) {
		this.bitplanes(_y, DMA_LINE_SLOTS);
		this.placeCopper();
		this.fetchPos = 0;
	}

	endPicture() {
		let t = this;
		const r = AMIGA_customregs;
		t.placeCopper();
		// sound: a channel reads 2 samples every 2 * AUDxPER slots, once per line at most
		for (let i = 0; i < 4; i++) {
			if (!(r[DMACONR/2] & (1 << i))) continue;
			const period = Math.max(DMA_LINE_SLOTS, 2 * (r[(AUD0LCH + 6 + i * 16) / 2] || 65536));
			for (let p = 0; p < DMA_FRAME_SLOTS; p += period) t.take(Math.floor(p / DMA_LINE_SLOTS) * DMA_LINE_SLOTS + 13 + i * 2, DMA_SOUND);
		}
		const s = t.nextSlots, count = new Uint32Array(DMA_USERS.length);
		for (let i = 0; i < DMA_FRAME_SLOTS; i++) count[s[i]]++;
		t.usage = {};
		for (let i = 1; i < count.length; i++) t.usage[DMA_USERS[i]] = count[i] * 2;
		t.nextSlots = t.slots;
		t.slots = s;
		t.copperBlits = t.nextCopperBlits;
		t.copperBlitIndex = 0;
		while (t.copperBlitIndex < t.copperBlits.length && t.copperBlits[t.copperBlitIndex].pos < t.pos) t.copperBlitIndex++; // the beam doesn't always go back to the top
	}
}
