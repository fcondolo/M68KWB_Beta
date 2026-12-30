/*
  Frame profiler: where the CPU cycles of a frame go. Used by the VS Code extension (requests 'profileStart', 'profileState' and 'profile').

  It costs nothing while it is not recording. While it records, the CPU core calls PROFILER.add() after each instruction,
  and the main loop calls PROFILER.frame() at the beginning of each frame.
  A frame is what is executed between two updates of the FX: FX_Update(), asmUpdate and the interrupts.

  Only the cycles of the 68000 are known: neither the time that the display or the blitter steal to the CPU,
  nor the time spent in javascript.
*/
class FrameProfiler {
  constructor() {
    this.on = false;
    this.clear();
  }

  clear() {
    this.frames = [];
    this.wanted = 0;
    this.current = null;
    this.parser = null;
    this.stack = [];
  }

  start(count) {
    this.clear();
    this.wanted = Math.max(1, Math.min(200, count || 50));
    this.parser = CODERPARSER_SINGLETON;
    this.cycles = new Uint32Array(MACHINE.ram.length >> 1); // by address / 2, for the current frame
    this.hits = new Uint32Array(MACHINE.ram.length >> 1);
    this.on = true;
  }

  stop() { // the frame that is not finished is not kept
    this.on = false;
    this.current = null;
    this.cycles = this.hits = null;
  }

  // beginning of a frame, end of the previous one
  frame() {
    const f = this.current;
    if (f) {
      this.closeAll();
      f.lines = new Uint32Array(f.touched.length * 3);
      f.touched.forEach((a, i) => {
        f.lines[i * 3] = a << 1; f.lines[i * 3 + 1] = this.cycles[a]; f.lines[i * 3 + 2] = this.hits[a];
        this.cycles[a] = this.hits[a] = 0;
      });
      delete f.touched;
      this.frames.push(f);
      if (this.frames.length >= this.wanted) return this.stop();
    }
    this.stack = [];
    // calls: address, start, duration, depth of each call, in the order of the calls
    this.current = { total: 0, touched: [], routines: new Map(), calls: [], lost: 0 };
  }

  open(address, sp, interrupt) {
    const f = this.current;
    let r = f.routines.get(address);
    if (!r) f.routines.set(address, r = { address, own: 0, total: 0, calls: 0, active: 0, interrupt: !!interrupt });
    r.calls++;
    r.active++;
    let index = -1;
    if (f.calls.length < 200000) { index = f.calls.length; f.calls.push(address, f.total, 0, this.stack.length); } else f.lost++;
    this.stack.push({ routine: r, sp, start: f.total, index, interrupt });
  }

  close() {
    const f = this.current, c = this.stack.pop(), time = f.total - c.start;
    if (--c.routine.active == 0) c.routine.total += time; // a recursive routine is counted once
    if (c.index >= 0) f.calls[c.index + 2] = time;
  }

  closeAll() { if (this.current) while (this.stack.length) this.close(); }

  // An instruction was executed. out: what it returned, 'exit' when the program returns to javascript
  add(address, cycles, line, out) {
    const f = this.current, s = this.stack;
    if (!f) return;
    if (!s.length) this.open(address, 0, MACHINE.super);
    else if (M68K_INTERRUPT_STATE && !s.some(c => c.interrupt)) this.open(address, 0, true);
    const a = address >> 1;
    if (!this.hits[a]) f.touched.push(a);
    this.hits[a]++;
    this.cycles[a] += cycles;
    f.total += cycles;
    s[s.length - 1].routine.own += cycles;
    switch (line.instr) {
      case 'BSR': case 'JSR': this.open(M68K_NEXTIP, regs.a[7]); break;
      case 'RTS': case 'RTR': // it can also be a jump (address pushed by the program), or leave several routines (addq.l #4,a7)
        for (let i = s.length - 1; i >= 0 && !s[i].interrupt; i--)
          if (s[i].sp && s[i].sp + (line.instr == 'RTR' ? 6 : 4) == regs.a[7]) { while (s.length > i) this.close(); break; }
        break;
      case 'RTE':
        for (let i = s.length - 1; i >= 0; i--)
          if (s[i].interrupt) { while (s.length > i) this.close(); break; }
        break;
    }
    if (out == 'exit') this.closeAll();
  }

  // ------------------------------------------------------------ results

  state() { return { recording: this.on, done: this.frames.length, wanted: this.wanted }; }

  // The details of a frame, the longest one by default. fullPath: gives the path of a file for the extension
  result(number, fullPath = p => p) {
    if (!this.frames.length) return null;
    if (this.parser !== CODERPARSER_SINGLETON) throw new Error('The program was restarted: record it again');
    const totals = this.frames.map(f => f.total);
    if (!(number >= 0 && number < totals.length)) number = totals.indexOf(Math.max(...totals));
    const f = this.frames[number], files = [], fileNumber = new Map();
    const place = adrs => { // [file, line]
      const l = DebugTools.lineAt(adrs);
      if (!l || !l.path || l.path == 'disassembly') return [-1, 0];
      if (!fileNumber.has(l.path)) { fileNumber.set(l.path, files.length); files.push(fullPath(l.path)); }
      return [fileNumber.get(l.path), l.line + 1];
    };
    const name = adrs => DebugTools.symbolAt(adrs, true) || '$' + adrs.toString(16);

    const routines = [...f.routines.values()].map(r => ({ name: name(r.address), place: place(r.address), own: r.own, total: r.total, calls: r.calls, interrupt: r.interrupt, address: r.address }));
    const index = new Map(routines.map((r, i) => [r.address, i]));

    const labels = new Map(), lines = new Map();
    for (let i = 0; i < f.lines.length; i += 3) {
      const adrs = f.lines[i], cycles = f.lines[i + 1], hits = f.lines[i + 2];
      const label = name(adrs);
      if (!labels.has(label)) labels.set(label, { name: label, place: [-1, 0], first: Infinity, own: 0 });
      const lb = labels.get(label);
      lb.own += cycles;
      if (adrs < lb.first) { lb.first = adrs; lb.place = place(adrs); }
      const p = place(adrs), key = p[0] < 0 ? 'a' + adrs : p.join();
      let ln = lines.get(key); // a line in a macro or a REPT gives several instructions
      if (!ln) lines.set(key, ln = { place: p, text: ((DebugTools.lineAt(adrs) || {}).filtered || '$' + adrs.toString(16)).trim(), own: 0, hits: 0 });
      ln.own += cycles;
      ln.hits += hits;
    }

    // there can be thousands of calls: the shortest ones cannot be seen
    let shortest = 0, count = f.calls.length / 4;
    const MAX = 6000;
    if (count > MAX) {
      const times = [];
      for (let i = 2; i < f.calls.length; i += 4) times.push(f.calls[i]);
      times.sort((a, b) => b - a);
      shortest = times[MAX] + 1;
    }
    const calls = [];
    for (let i = 0; i < f.calls.length; i += 4) if (f.calls[i + 2] >= shortest) calls.push(index.get(f.calls[i]), f.calls[i + 1], f.calls[i + 2], f.calls[i + 3]);

    const amiga = FX_INFO.platform == 'OCS', byCycles = (a, b) => b.own - a.own;
    return {
      frame: number, totals, total: f.total, available: M68K_TICKS_PER_FRAME, cyclesPerRasterLine: amiga ? 454 : 512, platform: FX_INFO.platform,
      files, routines, calls, hiddenCalls: count - calls.length / 4 + f.lost,
      labels: [...labels.values()].sort(byCycles).map(l => ({ name: l.name, place: l.place, own: l.own })),
      lines: [...lines.values()].sort(byCycles)
    };
  }
}
var PROFILER = new FrameProfiler();
