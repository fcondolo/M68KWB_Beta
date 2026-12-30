/*
  Sound, page side. The chips are emulated in the audio thread of the browser (SoundChips.js), so that the page can be late
  without any crackle. The page sends it, at the end of each frame:
    - the writes to the sound registers, with their date in CPU cycles
    - the memory that the sound DMA reads, each time it changes

  Only active when the FX has hasAudio : true in user_fx.js. The FX then runs at 50 frames per second whatever the screen,
  with one VBL per frame, because music players count on it. Dates:
    - a frame lasts M68K_TICKS_PER_FRAME cycles. A write that comes n cycles after the start of the frame is played n cycles
      after the start of the frame
    - a routine that takes more than a frame does not slow the music down: its waiting times are shortened, see closeSegment()
*/
const SOUND_REG_DMACON = 0x96;

class SoundOutput {
  constructor() {
    this.on = false;
    this.warned = false;
  }

  // sink: {ready, post(message, buffers)}. By default: the audio thread
  start(sink) {
    const t = this;
    t.on = true;
    t.sink = sink || null;
    t.frame = M68K_TICKS_PER_FRAME;
    t.base = 0;               // date of the start of the frame, in cycles
    t.nextBase = t.frame;
    t.cycles0 = M68K_CYCLES;  // CPU cycles at the start of the frame
    t.sent = 0;               // everything before this date is sent
    t.events = [];            // {t, k, a, b, data}
    t.segment = 0;            // first event of the frame
    t.vblPending = false;
    t.vbls = 0;               // number of VBL in the frame
    t.nextFrameTime = 0;
    t.extraVBLs = 0;
    t.paused = false;
    t.last = new Map();       // last value of each register
    t.dmacon = 0;
    const len = MACHINE.ram.length;
    t.mirror = new Uint8Array(len);             // what the audio thread knows about the memory
    t.watched = new Uint8Array((len >> 8) + 2); // 1 for each block of 256 bytes read by the sound DMA
    t.zones = [[], [], [], []];                 // for each channel, the last zones that it played: [start, end]
    t.stale = [null, null, null, null];         // date of a change of zone that is not handled yet
    t.lost = false;                             // something was not sent, because the browser does not allow the sound yet
    if (FX_INFO.platform == 'OCS') t.write(SOUND_REG_DMACON, 0x8000 | AMIGA_customregs[DMACONR / 2] & 0x3ff);
    else ST_sound_onReset();
  }

  // Creates the audio thread
  async connect(ctx) {
    const t = this;
    if (!ctx.audioWorklet) {
      main_Info("No sound: the browser only allows it when the page is opened with http://localhost, http://127.0.0.1 or https");
      return;
    }
    const url = URL.createObjectURL(new Blob([SOUND_core + '\n(' + SOUND_worklet + ')(SOUND_core());'], { type: 'text/javascript' }));
    try { await ctx.audioWorklet.addModule(url); }
    finally { URL.revokeObjectURL(url); }
    const node = new AudioWorkletNode(ctx, 'm68kwb-sound', {
      numberOfInputs: 0, outputChannelCount: [2],
      processorOptions: { platform: FX_INFO.platform, ramSize: MACHINE.ram.length, cyclesPerFrame: t.frame, options: SOUND_CONFIG }
    });
    node.onprocessorerror = e => console.error('Sound: error in the audio thread', e);
    const gain = ctx.createGain();
    node.connect(gain).connect(ctx.destination);
    t.sink = { node, get ready() { return ctx.state == 'running'; }, post: (m, buffers) => node.port.postMessage(m, buffers || []) };
    t.gainNode = gain;
    t.showPanel();
    const resume = () => { if (ctx.state == 'suspended') ctx.resume(); };
    resume();
    for (const e of ['pointerdown', 'keydown']) document.addEventListener(e, resume); // sound is forbidden before the first click
  }

  showPanel() {
    const slider = document.getElementById('soundVolume');
    const saved = parseInt(localStorage.getItem('soundvolume'));
    slider.value = isNaN(saved) ? SOUND_CONFIG.VOLUME : saved;
    this.setVolume(slider.value);
    document.getElementById('soundPanel').style.display = 'inline';
  }

  setVolume(percent) {
    localStorage.setItem('soundvolume', percent);
    if (this.gainNode) this.gainNode.gain.value = Math.pow(percent / 100, 2);
  }

  // The FX writes to the sound chip, but does not have hasAudio
  forgotten() {
    if (this.warned) return;
    this.warned = true;
    console.log("This FX uses the sound chip. To hear it, add hasAudio : true to its entry in user_fx.js");
  }

  // ------------------------------------------------------------ time

  // Date of the current instruction
  now() { return this.base + Math.max(0, M68K_CYCLES - this.cycles0); }

  // Called at each refresh of the screen, instead of main_mainLoop(): 50 frames per second
  pace(callback) {
    const t = this;
    t.setPaused(PAUSED || DEBUGGER_tracing || RUN.isWaiting() || !play || MACHINE.stop);
    if (RUN.task || PAUSED) return callback(); // in the middle of a frame
    const start = performance.now();
    if (start < t.nextFrameTime) return;
    let now = start;
    do {
      t.nextFrameTime = Math.max(t.nextFrameTime, now - 60) + 20;
      t.extraVBLs = 0;
      callback();
      t.nextFrameTime += 20 * t.extraVBLs;
      now = performance.now();
    } while (now >= t.nextFrameTime && now - start < 10 && !RUN.task && !M68KWB_STOPALL && ANIM_FRAME_WAIT == 0); // a frame was missed
  }

  setPaused(p) {
    p = !!p;
    if (!this.sink || this.paused == p) return;
    this.paused = p;
    this.sink.post({ paused: p });
  }

  beginFrame() {
    const t = this;
    t.closeSegment();
    t.base = t.nextBase;
    t.nextBase += t.frame;
    t.cycles0 = M68K_CYCLES;
    t.vblPending = true;
    t.vbls = 0;
  }

  endFrame() {
    const t = this;
    for (let i = 0; i < 4; i++) t.refreshZone(i);
    if (t.zones.some(z => z.length)) {
      t.watched.fill(0);
      for (const zones of t.zones) for (const z of zones) {
        t.watched.fill(1, z[0] >> 8, (z[1] - 1 >> 8) + 1);
        t.syncMemory(z[0], z[1], t.now()); // what was written by the blitter or by the JavaScript
      }
    }
    t.closeSegment();
    t.flush();
  }

  // Is it the time of a VBL? The first one comes at the start of the frame, the next ones only if the frame is too long
  isVBLDue(time) {
    if (!this.vblPending) return time - CPU_LAST_INTERRUPT_TIME >= 20;
    this.vblPending = false;
    return true;
  }

  onVBL() {
    const t = this;
    if (t.vbls++ == 0) return;
    // the program waited for the next VBL: a new frame for the sound
    t.closeSegment();
    t.base = t.nextBase;
    t.nextBase += t.frame;
    t.cycles0 = M68K_CYCLES;
    t.extraVBLs++;
  }

  // The writes of the frame are complete: puts them in order, inside the frame.
  // When the frame takes too many cycles, only the short delays are kept, those that a player waits for between two writes to DMACON
  closeSegment() {
    const t = this, e = t.events, first = t.segment;
    for (let i = first + 1; i < e.length; i++) if (e[i].t < e[i - 1].t) { // copper, or memory
      const part = e.splice(first).sort((a, b) => a.t - b.t);
      for (const x of part) e.push(x);
      break;
    }
    const end = t.nextBase - 1;
    if (e.length > first && e[e.length - 1].t > end) {
      let next = end, before = e[e.length - 1].t;
      for (let i = e.length - 1; i >= first; i--) {
        const real = e[i].t;
        next = Math.max(t.base, Math.min(real, next - Math.min(before - real, 10000)));
        e[i].t = next;
        before = real;
      }
    }
    t.segment = e.length;
  }

  flush() {
    const t = this;
    const start = t.sent, list = t.events;
    t.sent = t.nextBase;
    t.events = [];
    t.segment = 0;
    if (!t.sink || !t.sink.ready) { t.lost = true; return; }
    if (t.lost) { // sends the current state instead
      t.lost = false;
      list.length = 0;
      t.mirror.fill(0);
      t.events = list;
      list.push({ t: start, k: 2, a: 0, b: 0 });
      for (const zones of t.zones) for (const z of zones) t.syncMemory(z[0], z[1], start);
      for (const [reg, v] of t.last) list.push({ t: start, k: 0, a: reg, b: v });
      if (t.dmacon) list.push({ t: start, k: 0, a: SOUND_REG_DMACON, b: 0x8000 | t.dmacon });
      t.events = [];
    }
    let size = 0;
    for (const e of list) if (e.data) size += e.b;
    const events = new Float64Array(list.length * 4), blob = new Uint8Array(size);
    let w = 0, o = 0;
    for (const e of list) {
      events[w++] = e.t; events[w++] = e.k; events[w++] = e.a; events[w++] = e.b;
      if (e.data) {
        if (e.data instanceof Uint8Array) blob.set(e.data, o); else for (let i = 0; i < e.b; i++) blob[o + i] = e.data[i];
        o += e.b;
      }
    }
    t.sink.post({ start: t.nextBase - t.frame, end: t.nextBase, events, blob }, [events.buffer, blob.buffer]);
  }

  // ------------------------------------------------------------ registers

  write(reg, value, time) {
    if (reg == SOUND_REG_DMACON) this.dmacon = value & 0x8000 ? this.dmacon | value & 0x3ff : this.dmacon & ~value;
    else { this.last.delete(reg); this.last.set(reg, value); }
    this.events.push({ t: time === undefined ? this.now() : time, k: 0, a: reg, b: value });
  }

  // Write to DMACON or to a register of Paula. line: position of the copper, undefined when the CPU writes
  amigaWrite(reg, value, line) {
    const t = this, time = line === undefined ? t.now() : t.base + line * 454;
    if (reg == SOUND_REG_DMACON) {
      t.write(reg, value, time);
      if ((value & 0x8000) && (value & 0x20f)) for (let i = 0; i < 4; i++) {
        if (value & 0x200 || value & (1 << i)) t.stale[i] = time;
        t.refreshZone(i); // the memory has to be there before the channel reads it
      }
      return;
    }
    if ((reg & 15) < 6) { // address or length: the zone will be known when the program has finished to write them
      const c = (reg - 0xa0) >> 4;
      if (t.stale[c] === null) t.stale[c] = time;
    }
    t.write(reg, value, time);
  }

  // Finds the memory that a channel is about to read
  refreshZone(c) {
    const t = this, time = t.stale[c];
    if (time === null) return;
    let start, end;
    if (FX_INFO.platform == 'OCS') {
      if (!(t.dmacon & 0x200) || !(t.dmacon & (1 << c))) return; // later, when it is switched on
      const get = r => t.last.get(0xa0 + c * 16 + r) || 0;
      start = (get(0) << 16 | get(2)) >>> 0;
      end = start + (get(4) || 65536) * 2;
    } else {
      start = t.last.get(0x201) || 0;
      end = t.last.get(0x202) || 0;
    }
    t.stale[c] = null;
    end = Math.min(end, t.mirror.length);
    if (start >= end) return;
    const zones = t.zones[c], known = zones.findIndex(z => z[0] == start && z[1] == end);
    if (known >= 0) zones.splice(known, 1);
    zones.unshift([start, end]);
    if (zones.length > 4) zones.pop();
    t.watched.fill(1, start >> 8, (end - 1 >> 8) + 1);
    t.syncMemory(start, end, time);
  }

  // ------------------------------------------------------------ memory

  // Sends what has changed between two addresses
  syncMemory(start, end, time) {
    const ram = MACHINE.ram, m = this.mirror;
    for (let a = start; a < end; a++) {
      if (ram[a] === m[a]) continue;
      let last = a; // end of the run of changes. Two runs that are close make a single one
      for (let b = a + 1; b < end && b - last < 64; b++) if (ram[b] !== m[b]) last = b;
      const data = ram.slice(a, last + 1);
      m.set(data, a);
      this.events.push({ t: time, k: 1, a, b: data.length, data });
      a = last;
    }
  }

  // The CPU wrote in a block read by the sound DMA. Called by MACHINE.setRAMValue()
  onMemoryWrite(at, size) {
    const t = this, time = t.now(), ram = MACHINE.ram, prev = t.events[t.events.length - 1];
    let data;
    if (prev && prev.k == 1 && Array.isArray(prev.data) && prev.a + prev.b == at && time - prev.t < 500 && t.events.length > t.segment) data = prev.data; // next to the previous one
    else t.events.push({ t: time, k: 1, a: at, b: 0, data: data = [] });
    for (let i = 0; i < size; i++) data.push(t.mirror[at + i] = ram[at + i]);
    t.events[t.events.length - 1].b = data.length;
  }
}

var SOUND = new SoundOutput();
