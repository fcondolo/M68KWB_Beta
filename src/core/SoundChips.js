/*
  Emulation of the sound chips. Nothing here knows the page: this code runs in the audio thread of the browser (AudioWorklet),
  and in Node for the tests. Sound.js sends it the register writes, each with its date in CPU cycles.

  Everything is inside one function, because the audio thread receives its source: see SoundOutput in Sound.js.

  Register numbers used in the events:
    Amiga:  offset from $dff000 ($96: DMACON, $a0..$da: AUDx)
    YM2149: $100 + register
    STE:    $200 DMA control, $201 frame base address, $202 frame end address, $203 sound mode, $210 + command of the LMC1992
*/
function SOUND_core() {

  const EVENT_REG = 0;    // t, EVENT_REG, register, value
  const EVENT_RAM = 1;    // t, EVENT_RAM, address, length: the bytes are the next ones of the blob
  const EVENT_RESET = 2;  // t, EVENT_RESET, 0, 0

  const signed8 = v => v & 0x80 ? v - 0x100 : v;

  // ------------------------------------------------------------ Amiga: 4 channels of 8 bit samples
  class Paula {
    constructor(ram, rate, options) {
      this.ram = ram;
      this.clocks = 3546895 / rate;       // PAL color clocks per output sample
      const f = options.AMIGA_LOWPASS || 0; // the filter that is always on in an Amiga 500
      this.lowpass = f > 0 ? 1 - Math.exp(-2 * Math.PI * f / rate) : 1;
      this.side = 1 - Math.min(100, Math.max(0, options.AMIGA_STEREO === undefined ? 100 : options.AMIGA_STEREO)) / 100;
      this.reset();
    }

    reset() {
      this.dmacon = 0;
      this.fl = this.fr = 0;
      this.ch = [];
      for (let i = 0; i < 4; i++)
        this.ch.push({ lc: 0, len: 0, per: 428, vol: 0, dma: false, run: false, pt: 0, left: 0, second: false, low: 0, cnt: 0, out: 0 });
    }

    write(reg, v) {
      if (reg == 0x96) {
        if (v & 0x8000) this.dmacon |= v & 0x7fff; else this.dmacon &= ~v;
        for (let i = 0; i < 4; i++) {
          const c = this.ch[i], on = (this.dmacon & 0x200) != 0 && (this.dmacon & (1 << i)) != 0;
          // Switched on again before the end of its current word, a channel goes on: it does not restart. Same as on the real Amiga
          if (on && !c.run) { c.run = true; c.cnt = 0; c.second = false; c.pt = c.lc; c.left = c.len || 65536; }
          c.dma = on;
        }
        return;
      }
      const c = this.ch[(reg - 0xa0) >> 4];
      if (!c) return;
      switch (reg & 0xe) {
        case 0x0: c.lc = (v << 16 | c.lc & 0xffff) & 0x1fffffe; break;
        case 0x2: c.lc = (c.lc & 0xffff0000 | v & 0xfffe) & 0x1fffffe; break;
        case 0x4: c.len = v & 0xffff; break;
        case 0x6: c.per = Math.max(113, v & 0xffff || 65536); break; // the DMA reads one word per line at most
        case 0x8: c.vol = v & 0x40 ? 64 : v & 0x3f; break;
        case 0xa: // without DMA: the CPU gives 2 samples
          if (!c.dma && !c.run) { c.run = true; c.cnt = c.per; c.out = signed8(v >> 8 & 255); c.low = signed8(v & 255); c.second = true; }
          break;
      }
    }

    next(c) {
      if (c.second) c.out = c.low;
      else {
        if (!c.dma) { c.run = false; return; }
        if (c.left == 0) { c.pt = c.lc; c.left = c.len || 65536; }
        c.out = signed8(this.ram[c.pt] || 0);
        c.low = signed8(this.ram[c.pt + 1] || 0);
        c.pt += 2;
        c.left--;
      }
      c.second = !c.second;
      c.cnt += c.per;
    }

    // Average of the output during one sample: result in l and r
    mix() {
      let l = 0, r = 0;
      for (let i = 0; i < 4; i++) {
        const c = this.ch[i];
        let rest = this.clocks, sum = 0;
        while (c.run && c.cnt <= rest) {
          sum += c.out * c.cnt;
          rest -= c.cnt;
          c.cnt = 0;
          this.next(c);
        }
        sum += c.out * rest;
        if (c.run) c.cnt -= rest;
        const v = sum / this.clocks * c.vol / 16384; // 128 * 64, and 2 channels on each side
        if (i == 0 || i == 3) l += v; else r += v;
      }
      const m = (l + r) / 2 * this.side, k = 1 - this.side;
      this.fl += (l * k + m - this.fl) * this.lowpass;
      this.fr += (r * k + m - this.fr) * this.lowpass;
      this.l = this.fl;
      this.r = this.fr;
    }
  }

  // ------------------------------------------------------------ Atari: 3 square waves, noise, envelope
  class YM2149 {
    constructor(rate) {
      this.ticks = 250000 / rate; // 2 MHz / 8
      this.level = new Float64Array(32); // 1.5 dB per step. The 16 volumes are the odd ones
      for (let i = 1; i < 32; i++) this.level[i] = Math.pow(2, (i - 31) / 4);
      this.reset();
    }

    reset() {
      this.regs = new Uint8Array(16);
      this.regs[7] = 0x3f;
      this.cnt = [0, 0, 0];
      this.bit = [1, 1, 1];
      this.noiseCnt = 0; this.noise = 1;
      this.envCnt = 0; this.envStep = 0; this.env = 0; this.envHeld = false; this.envUp = false;
      this.frac = 0; this.out = 0;
    }

    write(reg, v) {
      this.regs[reg] = v;
      if (reg != 13) return;
      this.envUp = (v & 4) != 0;  // attack
      this.envStep = 0; this.envCnt = 0; this.envHeld = false;
      this.env = this.envUp ? 0 : 31;
    }

    stepEnvelope() {
      if (this.envHeld) return;
      if (++this.envStep < 32) { this.env = this.envUp ? this.envStep : 31 - this.envStep; return; }
      const shape = this.regs[13];
      this.envStep = 0;
      if (!(shape & 8)) { this.envHeld = true; this.env = 0; return; }
      if (shape & 1) { // hold
        this.envHeld = true;
        this.env = this.envUp != ((shape & 2) != 0) ? 31 : 0;
        return;
      }
      if (shape & 2) this.envUp = !this.envUp; // alternate
      this.env = this.envUp ? 0 : 31;
    }

    // Average of the output during one sample, 0 to 1
    mix() {
      const r = this.regs;
      this.frac += this.ticks;
      const n = Math.floor(this.frac);
      if (n == 0) return this.out;
      this.frac -= n;
      const per = [Math.max(1, (r[1] & 15) << 8 | r[0]), Math.max(1, (r[3] & 15) << 8 | r[2]), Math.max(1, (r[5] & 15) << 8 | r[4])];
      const noisePer = 2 * Math.max(1, r[6] & 31), envPer = Math.max(1, r[12] << 8 | r[11]);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        if (++this.noiseCnt >= noisePer) {
          this.noiseCnt = 0;
          this.noise = this.noise >> 1 | ((this.noise ^ this.noise >> 3) & 1) << 16;
        }
        if (++this.envCnt >= envPer) { this.envCnt = 0; this.stepEnvelope(); }
        for (let c = 0; c < 3; c++) {
          if (++this.cnt[c] >= per[c]) { this.cnt[c] = 0; this.bit[c] ^= 1; }
          // a source that is switched off counts as 1: with both of them off, the volume register is the output (digitized sounds)
          if ((this.bit[c] | r[7] >> c & 1) & (this.noise & 1 | r[7] >> c + 3 & 1))
            sum += this.level[r[8 + c] & 16 ? this.env : (r[8 + c] & 15) ? (r[8 + c] & 15) * 2 + 1 : 0];
        }
      }
      return this.out = sum / n / 3;
    }
  }

  // ------------------------------------------------------------ STE: 8 bit samples, and the LMC1992 (volume, bass, treble)
  class DMASound {
    constructor(ram, rate) {
      this.ram = ram;
      this.rate = rate;
      this.reset();
    }

    reset() {
      this.ctrl = 0; this.base = 0; this.end = 0; this.mode = 0;
      this.pt = 0; this.stop = 0; this.run = false; this.cnt = 0;
      this.outL = this.outR = 0;
      this.l = this.r = 0;
    }

    write(reg, v) {
      switch (reg) {
        case 0x200:
          if (!(v & 1)) this.run = false;
          else if (!this.run) { this.run = true; this.cnt = 0; this.pt = this.base; this.stop = this.end; }
          this.ctrl = v;
          break;
        case 0x201: this.base = v; break;
        case 0x202: this.end = v; break;
        case 0x203: this.mode = v; break;
      }
    }

    next() {
      if (this.pt >= this.stop) {
        this.pt = this.base; this.stop = this.end;
        if (!(this.ctrl & 2) || this.pt >= this.stop) { this.run = false; return; }
      }
      this.outL = signed8(this.ram[this.pt++] || 0);
      this.outR = this.mode & 128 ? this.outL : signed8(this.ram[this.pt++] || 0);
      this.cnt += 1;
    }

    mix() {
      const all = 50066 / (8 >> (this.mode & 3)) / this.rate; // samples of the STE during one output sample
      let rest = all, l = 0, r = 0;
      while (this.run && this.cnt <= rest) {
        l += this.outL * this.cnt; r += this.outR * this.cnt;
        rest -= this.cnt;
        this.cnt = 0;
        this.next();
      }
      if (this.run) this.cnt -= rest;
      this.l = (l + this.outL * rest) / all / 128;
      this.r = (r + this.outR * rest) / all / 128;
    }
  }

  // Bass or treble control: shelving filter
  class Shelf {
    constructor(rate, frequency, treble) {
      this.w = 2 * Math.PI * frequency / rate;
      this.sign = treble ? -1 : 1;
      this.set(0);
      this.state = [0, 0, 0, 0, 0, 0, 0, 0];
    }

    set(dB) {
      this.flat = dB == 0;
      const A = Math.pow(10, dB / 40), c = Math.cos(this.w) * this.sign, a = Math.sin(this.w) / 2 * Math.SQRT2, q = 2 * Math.sqrt(A) * a;
      const n = (A + 1) + (A - 1) * c + q, s = this.sign;
      this.b0 = A * ((A + 1) - (A - 1) * c + q) / n;
      this.b1 = s * 2 * A * ((A - 1) - (A + 1) * c) / n;
      this.b2 = A * ((A + 1) - (A - 1) * c - q) / n;
      this.a1 = s * -2 * ((A - 1) + (A + 1) * c) / n;
      this.a2 = ((A + 1) + (A - 1) * c - q) / n;
    }

    run(x, side) {
      const s = this.state, o = side * 4;
      const y = this.b0 * x + this.b1 * s[o] + this.b2 * s[o + 1] - this.a1 * s[o + 2] - this.a2 * s[o + 3];
      s[o + 1] = s[o]; s[o] = x; s[o + 3] = s[o + 2]; s[o + 2] = y;
      return this.flat ? x : y;
    }
  }

  class AtariSound {
    constructor(ram, rate, ste) {
      this.ym = new YM2149(rate);
      this.dma = ste ? new DMASound(ram, rate) : null;
      this.bass = new Shelf(rate, 118, false);
      this.treble = new Shelf(rate, 8440, true);
      this.reset();
    }

    reset() {
      this.ym.reset();
      if (this.dma) this.dma.reset();
      this.lmc = [1, 6, 6, 40, 20, 20]; // mixer, bass, treble, master, right, left: values set by the TOS
      this.update();
    }

    update() {
      const dB = v => Math.pow(10, v / 20), v = this.lmc;
      const master = v[3] == 0 ? 0 : dB(2 * Math.min(40, v[3]) - 80);
      this.gainL = master * (v[5] == 0 ? 0 : dB(2 * Math.min(20, v[5]) - 40));
      this.gainR = master * (v[4] == 0 ? 0 : dB(2 * Math.min(20, v[4]) - 40));
      this.ymGain = [dB(-12), 1, 0, 0][v[0] & 3];
      this.bass.set(2 * Math.min(12, v[1]) - 12);
      this.treble.set(2 * Math.min(12, v[2]) - 12);
    }

    write(reg, v) {
      if (reg < 0x200) this.ym.write(reg & 15, v);
      else if (!this.dma) return;
      else if (reg < 0x210) this.dma.write(reg, v);
      else if (reg < 0x216) { this.lmc[reg - 0x210] = v; this.update(); }
    }

    mix() {
      const y = this.ym.mix();
      if (!this.dma) { this.l = this.r = y; return; }
      this.dma.mix();
      const m = y * this.ymGain * 0.7;
      this.l = this.treble.run(this.bass.run(m + this.dma.l * 0.5, 0), 0) * this.gainL;
      this.r = this.treble.run(this.bass.run(m + this.dma.r * 0.5, 1), 1) * this.gainR;
    }
  }

  // ------------------------------------------------------------ plays the frames sent by the page
  class Player {
    // o: platform, ramSize, cyclesPerFrame, options (SOUND_CONFIG)
    constructor(o, rate) {
      this.ram = new Uint8Array(o.ramSize);
      this.chip = o.platform == 'OCS' ? new Paula(this.ram, rate, o.options) : new AtariSound(this.ram, rate, o.platform == 'STE');
      this.frame = o.cyclesPerFrame;
      this.step = this.frame * 50 / rate;    // CPU cycles per output sample
      this.latency = (o.options.LATENCY || 40) / 1000 * this.frame * 50;
      this.pos = NaN;                         // date of the sample being played, in CPU cycles
      this.queue = [];                        // frames to play
      this.ev = 0; this.bytes = 0;            // position in the first one
      this.rate = rate;
      this.silentAfter = rate / 4;            // the page is frozen or hidden: do not hold the last note
      this.idle = 0;
      this.paused = false;
      this.gain = 0;
      this.x = [0, 0]; this.y = [0, 0];
      this.resyncs = 0;
    }

    // msg: {start, end, events: Float64Array, blob: Uint8Array}
    push(msg) {
      this.idle = 0;
      // The page and the sound card do not have the same clock, and the page can be late: come back to the wanted delay
      const ahead = msg.start - this.pos;
      if (!(ahead >= 0) || ahead > this.latency + 5 * this.frame) {
        if (!isNaN(this.pos)) this.resyncs++;
        this.pos = msg.start - this.latency;
      } else if (ahead > this.latency + this.frame) { // too late by a few frames: catches up little by little, between two events
        const more = Math.min(ahead - this.latency - this.frame, this.frame / 20);
        const m = this.queue[0];
        if (!m || !(m.events[this.ev] <= this.pos + more)) this.pos += more;
      }
      this.queue.push(msg);
    }

    applyEvents() {
      while (this.queue.length) {
        const m = this.queue[0], e = m.events;
        while (this.ev < e.length) {
          const i = this.ev;
          if (e[i] > this.pos) return;
          switch (e[i + 1]) {
            case EVENT_REG: this.chip.write(e[i + 2], e[i + 3]); break;
            case EVENT_RAM:
              this.ram.set(m.blob.subarray(this.bytes, this.bytes + e[i + 3]), e[i + 2]);
              this.bytes += e[i + 3];
              break;
            case EVENT_RESET: this.chip.reset(); this.ram.fill(0); break;
          }
          this.ev += 4;
        }
        this.queue.shift();
        this.ev = this.bytes = 0;
      }
    }

    // Fills n samples of the arrays L and R
    render(L, R, n) {
      this.applyEvents();
      const fade = 1 / (0.005 * this.rate), chip = this.chip;
      for (let i = 0; i < n; i++) {
        const mute = this.paused || this.idle > this.silentAfter || isNaN(this.pos);
        this.idle++;
        this.gain = mute ? Math.max(0, this.gain - fade) : Math.min(1, this.gain + fade);
        if (this.gain == 0) { L[i] = R[i] = 0; continue; } // the chips wait too
        this.pos += this.step;
        if (this.queue.length) this.applyEvents();
        chip.mix();
        // removes the constant part of the signal, as the output of the machine does
        const yl = chip.l - this.x[0] + 0.9985 * this.y[0], yr = chip.r - this.x[1] + 0.9985 * this.y[1];
        this.x[0] = chip.l; this.x[1] = chip.r; this.y[0] = yl; this.y[1] = yr;
        L[i] = Math.max(-1, Math.min(1, yl * this.gain));
        R[i] = Math.max(-1, Math.min(1, yr * this.gain));
      }
    }
  }

  return { Player, Paula, YM2149, DMASound, AtariSound, EVENT_REG, EVENT_RAM, EVENT_RESET };
}

// Only executed in the audio thread
function SOUND_worklet(core) {
  registerProcessor('m68kwb-sound', class extends AudioWorkletProcessor {
    constructor(o) {
      super();
      this.player = new core.Player(o.processorOptions, sampleRate);
      this.port.onmessage = e => {
        if (e.data.events) this.player.push(e.data);
        else if (e.data.paused !== undefined) this.player.paused = e.data.paused;
        else if (e.data.status) {
          const p = this.player;
          this.port.postMessage({ pos: p.pos, queue: p.queue.length, resyncs: p.resyncs, gain: p.gain, peak: this.peak });
          this.peak = 0;
        }
      };
      this.peak = 0;
    }
    process(inputs, outputs) {
      const L = outputs[0][0], R = outputs[0][1];
      this.player.render(L, R, L.length);
      for (let i = 0; i < L.length; i++) this.peak = Math.max(this.peak, Math.abs(L[i]), Math.abs(R[i]));
      return true;
    }
  });
}
