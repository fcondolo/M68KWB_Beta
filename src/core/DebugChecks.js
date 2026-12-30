/*
What the debugger watches while the 68000 executes instructions:
  - locks: registers that must not change
  - ranges: address registers that must stay inside a buffer when they are used to access the memory
  - zones: parts of the memory that must not be written (or read), and breakpoints on memory
  - watches: breakpoints on registers
They are set by the program (;>JS lock(d3), ;>JS protect(label('table'), 64)), or by the debugger of VS Code.
Everything is verified once the instruction is executed: the program stops on this instruction, and can go on after that.
*/
class DebugChecks {

  static reset() {
    DebugChecks.zones = [];
    DebugChecks.watches = [];
    DebugChecks.off = {};       // checks disabled in VS Code: {locks, ranges, zones, limits}
    DebugChecks.found = [];     // problems found during the current instruction
    DebugChecks.current = null; // instruction being executed. null: the memory is read or written by something else
    DebugChecks.lastId = 0;
  }

  // ------------------------------------------------------------ registers

  // "d3", "d3.w", "a0.l", "d1.h" (high word): {tab, name, index, mask, part}
  static parseRegister(name) {
    const m = String(name).trim().toLowerCase().replace(/^sp\b/, 'a7').match(/^([ad])([0-7])(?:\.([bwlh]))?$/);
    if (!m) throw new Error('Not a register: ' + name);
    const part = m[3] || 'l';
    return { name: m[1] + m[2], index: parseInt(m[2]), tab: m[1] == 'a' ? regs.a : regs.d, locks: m[1] == 'a' ? lockDataA : lockDataD, part, mask: { b: 0xff, w: 0xffff, h: 0xffff0000, l: 0xffffffff }[part] };
  }

  static present() { if (TIME_MACHINE && !TIME_MACHINE.isPresent()) throw new Error('Go back to the present first (Continue)'); }

  // A lock set by the debugger. untilReturn: it is removed at the end of the current routine
  static lockRegister(name, reason, untilReturn) {
    DebugChecks.present();
    const r = DebugChecks.parseRegister(name);
    r.locks[r.index] = { val: r.tab[r.index] & r.mask, mask: r.mask, reason, source: 'debugger', interrupt: M68K_INTERRUPT_STATE, a7: untilReturn ? regs.a[7] >>> 0 : undefined };
  }

  static unlockRegister(name) {
    const r = DebugChecks.parseRegister(name);
    if (!r.locks[r.index]) throw new Error(r.name + ' is not locked');
    r.locks[r.index] = null;
  }

  static eachLock(fn) {
    for (const [letter, tab, locks] of [['d', regs.d, lockDataD], ['a', regs.a, lockDataA]])
      for (let i = 0; i < 8; i++) if (locks[i]) fn(locks[i], letter + i, tab[i], locks, i);
  }

  // The debugger has changed registers: this is not an error of the program
  static registersChanged() {
    DebugChecks.eachLock((lk, name, value) => { lk.val = value & lk.mask; });
    for (const w of DebugChecks.watches) w.val = DebugChecks.watchValue(w);
  }

  // JavaScript calls the assembler: it is free to change the registers between two calls
  static onInvoke() {
    DebugChecks.eachLock((lk, name, value, locks, i) => {
      if (lk.a7 !== undefined) locks[i] = null;
      else if (lk.source == 'debugger') lk.val = value & lk.mask;
    });
    for (const w of DebugChecks.watches) w.val = DebugChecks.watchValue(w);
  }

  static part(mask) { return { 0xff: '.b', 0xffff: '.w', 0xffff0000: '.h', 0xffffffff: '' }[mask >>> 0] ?? ' & $' + (mask >>> 0).toString(16); }
  static hex(v) { return '$' + (v >>> 0).toString(16); }

  static checkRegisters(line) {
    let any = false; // called for each instruction
    for (let i = 0; i < 8; i++) if (lockDataD[i] !== null || lockDataA[i] !== null) any = true;
    if (!any) return;
    DebugChecks.eachLock((lk, name, value, locks, i) => {
      if (lk.a7 !== undefined && M68K_INTERRUPT_STATE == null && (regs.a[7] >>> 0) > lk.a7) { locks[i] = null; return; } // the routine is over
      // An interrupt may use the register, if it restores it: verified after its RTE
      if ((lk.interrupt || null) !== M68K_INTERRUPT_STATE) return;
      const v = value & lk.mask, old = lk.val;
      if (v == old) return;
      lk.val = v; // only stop once for each change
      if ((line && line.isErrorImmune) || DebugChecks.off.locks) return;
      DebugChecks.found.push('Register ' + name.toUpperCase() + DebugChecks.part(lk.mask).toUpperCase() + ' is locked' + (lk.reason ? ' for: ' + lk.reason : '') + '. It was ' + DebugChecks.hex(old) + ', it is now ' + DebugChecks.hex(v) +
        (line && line.instr == 'RTE' ? '. The interrupt did not restore it' : ''));
    });
  }

  // Address register i must stay between start and end when it is used to access the memory
  static setRange(name, start, end, source = 'debugger', reason) {
    const r = DebugChecks.parseRegister(name);
    if (r.name[0] != 'a') throw new Error('Only address registers can be kept in a buffer');
    if (!(end > start)) throw new Error('The end must be after the start');
    DBG_setAnRange(2, r.index, start, end);
    CPU_An_RANGES[r.index].source = source;
    CPU_An_RANGES[r.index].reason = reason;
  }

  // called when (An), d(An) or d(An,Dn) is used
  static onRangeAccess(i, adrs, size) {
    const g = CPU_An_RANGES[i];
    if (g.min < 0 || DebugChecks.off.ranges || (M68K_CURLINE && M68K_CURLINE.isErrorImmune)) return;
    adrs = (adrs >>> 0) & 0xffffff;
    const under = g.min - adrs, over = adrs + size - g.max;
    if (under <= 0 && over <= 0) return;
    DebugChecks.found.push('Range check failed for A' + i + ': ' + size + ' byte' + (size > 1 ? 's' : '') + ' at ' + DebugChecks.name(adrs) + ', ' +
      (under > 0 ? under + ' bytes underflow' : over + ' bytes overflow') + '. It must stay in ' + DebugChecks.name(g.min) + ' .. ' + DebugChecks.hex(g.max));
  }

  // ------------------------------------------------------------ memory

  static name(adrs) { const s = DebugTools.symbolAt(adrs); return DebugChecks.hex(adrs) + (s ? ' (' + s + ')' : ''); }

  // zone: {start, size, read, write, reason, source, id, breakpoint, condition, hits, onChange}
  static addZone(zone) {
    zone = Object.assign({ read: false, write: true, source: 'program' }, zone);
    if (!(zone.start >= 0) || !(zone.size > 0)) throw new Error('Wrong address or size');
    zone.start &= 0xffffff;
    zone.number = ++DebugChecks.lastId;
    DebugChecks.zones.push(zone);
    return zone;
  }

  static removeZones(filter) {
    const count = DebugChecks.zones.length;
    DebugChecks.zones = DebugChecks.zones.filter(z => !filter(z));
    return count - DebugChecks.zones.length;
  }

  static bytes(z) { let v = 0; for (let i = 0; i < Math.min(z.size, 4); i++) v = v * 256 + (DebugTools.readByte(z.start + i) || 0); return v; }

  // before each access to the memory by the program, and by the blitter that it starts
  static onAccess(adrs, size, isWrite) {
    if (!DebugChecks.current) return;
    for (const z of DebugChecks.zones) {
      if (!(isWrite ? z.write : z.read) || adrs >= z.start + z.size || adrs + size <= z.start) continue;
      if (z.hit) { if (isWrite && !z.hit.isWrite) z.hit = { adrs, size, isWrite, old: z.hit.old }; continue; } // the first access of the instruction
      if (!z.breakpoint && DebugChecks.off.zones) continue;
      z.hit = { adrs, size, isWrite, old: DebugChecks.bytes(z), blitter: !!MACHINE.errorContext.blitter };
      DebugChecks.zoneHit = true;
    }
  }

  // the blitter of the Amiga writes directly in the memory
  static onBlitterWrite(adrs) {
    if (!DebugChecks.current) return;
    const context = MACHINE.errorContext.blitter;
    MACHINE.errorContext.blitter = 'blitter';
    DebugChecks.onAccess(adrs, 2, true);
    MACHINE.errorContext.blitter = context;
  }

  static checkZones() {
    DebugChecks.zoneHit = false;
    for (const z of DebugChecks.zones) {
      const h = z.hit;
      if (!h) continue;
      z.hit = null;
      const access = (h.isWrite ? 'written' : 'read') + (h.blitter ? ' by the blitter' : '');
      if (z.breakpoint) {
        const now = DebugChecks.bytes(z), digits = v => '$' + v.toString(16).padStart(Math.min(z.size, 4) * 2, '0');
        if (h.isWrite && z.onChange && z.size <= 4 && now == h.old) continue;
        if (!DebugChecks.conditionMet(z)) continue;
        DebugChecks.breakpointText = 'Memory ' + access + ' at ' + DebugChecks.name(z.start) + (z.size > 4 ? '' : now != h.old ? ': ' + digits(h.old) + ' becomes ' + digits(now) : ': ' + digits(now));
      } else {
        DebugChecks.found.push('Protected memory ' + access + ': ' + h.size + ' byte' + (h.size > 1 ? 's' : '') + ' at ' + DebugChecks.name(h.adrs) +
          '. ' + (z.name || DebugChecks.hex(z.start)) + ' is protected' + (z.reason ? ' for: ' + z.reason : '') + ' (' + DebugChecks.hex(z.start) + ', ' + z.size + ' bytes)');
      }
    }
  }

  static conditionMet(b) {
    if (!b.condition && !b.hits) return true;
    if (!b.info) b.info = { path: 'data breakpoint', line: 0, breakpointInfo: { condition: b.condition, hits: b.hits, count: 0 } };
    return DebugTools.breakpointHits(b.info);
  }

  // ------------------------------------------------------------ breakpoints on registers

  static watchValue(w) { const r = DebugChecks.parseRegister(w.register); return (r.tab[r.index] & r.mask) >>> 0; }

  static checkWatches() {
    for (const w of DebugChecks.watches) {
      const v = DebugChecks.watchValue(w), old = w.val;
      if (v === old) continue;
      w.val = v;
      if (old === undefined || !DebugChecks.conditionMet(w)) continue;
      DebugChecks.breakpointText = 'Register ' + w.register + ' has changed: ' + DebugChecks.hex(old) + ' becomes ' + DebugChecks.hex(v);
    }
  }

  // ------------------------------------------------------------ after each instruction

  static afterInstruction(line) {
    if (DebugChecks.zoneHit) DebugChecks.checkZones();
    if (DebugChecks.watches.length) DebugChecks.checkWatches();
    DebugChecks.checkRegisters(line);
    DebugChecks.current = null;
    if (DebugChecks.found.length) {
      const text = DebugChecks.found.join('\n');
      DebugChecks.found = [];
      DebugChecks.breakpointText = null;
      debug(text.replace(/\n/g, '<br>'));
    } else if (DebugChecks.breakpointText) {
      const text = DebugChecks.breakpointText;
      DebugChecks.breakpointText = null;
      DEBUGGER_onDataBreakpoint(text);
    }
  }

  // ------------------------------------------------------------ for the debuggers

  // Memory designated by an expression: a label (all its data by default), (a0), $20000... {start, size, name}
  static resolve(expression, size) {
    const e = String(expression).trim().replace(/^#/, '');
    const l = DebugTools.findLabel(e);
    if (l) {
      const start = DebugTools.labelAddress(l);
      if (!size) {
        const next = DebugTools.sortedLabels().find(x => x.address > start);
        // memory allocated by JavaScript after the data of the program belongs to nobody
        const alloc = DEBUGGER_AllocsList.find(a => a.size > 0 && start >= a.adrs && start < a.adrs + a.size && a.label && a.label != 'Total RAM size' && a.label != 'Code Section');
        size = Math.min(next ? next.address : Infinity, alloc ? alloc.adrs + alloc.size : MACHINE.ramIndex) - start;
      }
      return { start, size, name: e };
    }
    if (/^d[0-7](\.[bwl])?$/i.test(e)) throw new Error(e + ' is a data register: lock it, or give a label or an address');
    const r = DebugTools.evaluate(e);
    const start = ((r.address !== undefined ? r.address : r.value) >>> 0) & 0xffffff;
    return { start, size: size || (r.address !== undefined && r.size) || 2, name: DebugTools.symbolAt(start) || DebugChecks.hex(start) };
  }

  static state() {
    const locks = [], ranges = [], limit = (start, end) => ({ start, end, symbol: DebugTools.symbolAt(start) });
    DebugChecks.eachLock((lk, name) => locks.push({ register: name, part: DebugChecks.part(lk.mask), reason: lk.reason || '', source: lk.source || 'program', untilReturn: lk.a7 !== undefined }));
    CPU_An_RANGES.forEach((g, i) => { if (g.mode && g.min >= 0) ranges.push({ register: 'a' + i, start: g.min, end: g.max, symbol: DebugTools.symbolAt(g.min), reason: g.reason || '', source: g.source || 'program' }); });
    const zones = DebugChecks.zones.filter(z => !z.breakpoint).map(z => ({ number: z.number, id: z.id, name: z.name || DebugTools.symbolAt(z.start), start: z.start, size: z.size, read: z.read, write: z.write, reason: z.reason || '', source: z.source }));
    const limits = {};
    if (MACHINE) {
      if (CPU_DBG_WRITE_ALLOW_END < 9999999 && (CPU_DBG_WRITE_ALLOW_START != MACHINE.codeSectionEnd || CPU_DBG_WRITE_ALLOW_END != MACHINE.ramIndex)) limits.write = limit(CPU_DBG_WRITE_ALLOW_START, CPU_DBG_WRITE_ALLOW_END);
      if (CPU_DBG_READ_ALLOW_END > 0 && CPU_DBG_READ_ALLOW_END < 9999999) limits.read = limit(CPU_DBG_READ_ALLOW_START, CPU_DBG_READ_ALLOW_END);
      if (CPU_DBG_WRITE_FORBID_END > 0) limits.forbidden = limit(CPU_DBG_WRITE_FORBID_START, CPU_DBG_WRITE_FORBID_END);
    }
    return { locks, ranges, zones, limits, off: Object.assign({}, DebugChecks.off) };
  }

  static remove(what) { // {lock: 'd3'} {range: 'a0'} {zone: number} {limit: 'write'}
    if (what.lock) DebugChecks.unlockRegister(what.lock);
    else if (what.range) CPU_An_RANGES[DebugChecks.parseRegister(what.range).index].min = -1;
    else if (what.zone) DebugChecks.removeZones(z => z.number == what.zone);
    else if (what.limit == 'read') TOOLS.freeRead();
    else if (what.limit == 'write') { CPU_DBG_WRITE_ALLOW_START = MACHINE.codeSectionEnd; CPU_DBG_WRITE_ALLOW_END = MACHINE.ramIndex; } // as without limitWrite()
    else if (what.limit == 'forbidden') CPU_DBG_WRITE_FORBID_START = CPU_DBG_WRITE_FORBID_END = -1;
  }

  // Goes back in time, just before the last instruction that changed a register or wrote in the memory. Returns a text
  static goBackToChange(expression) {
    const tm = TIME_MACHINE;
    if (!tm) throw new Error("The time machine is disabled. Set 'time_machine' in ASSEMBLER_CONFIG (config.js)");
    const from = tm.cur, e = String(expression).trim();
    let reg = null, zone = null;
    try { reg = DebugChecks.parseRegister(e); } catch (err) { zone = DebugChecks.resolve(e); }
    const value = () => reg ? (reg.tab[reg.index] & reg.mask) >>> 0 : DebugChecks.bytes(zone);
    const now = value();
    let after = now;
    const found = tm.travel(false, () => {
      if (reg) { const v = value(); if (v !== after) return true; after = v; return false; }
      const w = tm.writes[tm.cur % tm.len];
      if (w) for (let i = 0; i < w.length; i += 3) if (w[i] < zone.start + zone.size && w[i] + w[i + 1] > zone.start) return true;
      return false;
    });
    const what = reg ? e : zone.name;
    if (!found) {
      const count = from - tm.first;
      tm.travel(true, () => tm.cur == from);
      throw new Error(what + ' was not ' + (reg ? 'changed' : 'written') + ' by the last ' + count + ' instructions' + (reg ? '' : ' (what the blitter writes is not remembered)') + ". See 'time_machine' in ASSEMBLER_CONFIG (config.js)");
    }
    const ln = DebugTools.lineAt(M68K_IP);
    return what + ': ' + DebugChecks.hex(value()) + ' becomes ' + DebugChecks.hex(now) + (ln ? ' with "' + (ln.filtered || '').trim() + '"' : '');
  }

  // Hardware registers, for the Variables view: [{group, name, target, value, text, address}]
  static hardware() {
    const list = [], hex = (v, n) => '$' + (v >>> 0).toString(16).padStart(n, '0');
    const add = (group, name, address, size) => {
      const v = DebugTools.readValue(address, size), s = size == 4 ? DebugTools.symbolAt(v) : '';
      list.push({ group, name, address, target: '$' + address.toString(16) + (size == 4 ? '.l' : size == 2 ? '.w' : '.b'), text: hex(v, size * 2) + (s ? '  ' + s : '') });
    };
    if (FX_INFO.platform == 'OCS') {
      const names = {};
      for (const c of AMIGA_Constants) if (c.value < 0x200 && !(c.value in names)) names[c.value] = c.name;
      const group = o => o >= 0x180 && o < 0x1c0 ? 'Palette' : o >= 0x120 && o < 0x180 ? 'Sprites' : o >= 0x40 && o < 0x78 ? 'Blitter' : (o >= 0x8e && o < 0x96) || (o >= 0xe0 && o < 0x120) ? 'Display' : 'Control';
      for (let o = 0; o < 0x200; o += 2) {
        if (!names[o]) continue;
        const pointer = /^(COP[12]LC|BPL\dPT|SPR\dPT|BLT[A-D]PT|AUD\dLC)[HR]?$/.test(names[o]) && !(o & 2);
        if (pointer || o >= 0x180 || AMIGA_customregs[o >> 1]) add(group(o), names[o].replace(/(PT|LC)[HR]?$/, m => pointer ? m.substring(0, 2) : m), 0xdff000 + o, pointer ? 4 : 2);
        if (pointer) o += 2;
      }
    } else {
      const reg = (name, a, size = 2) => add('Control', name, a, size);
      list.push({ group: 'Control', name: 'screen', address: 0xff8201, text: hex((DebugTools.readByte(0xff8201) << 16) | (DebugTools.readByte(0xff8203) << 8) | (FX_INFO.platform == 'STE' ? DebugTools.readByte(0xff820d) : 0), 6) });
      if (FX_INFO.platform == 'STE') { reg('LINEOFFSET', 0xff820f, 1); reg('PIXOFFSET', 0xff8265, 1); }
      for (let i = 0; i < 16; i++) add('Palette', 'COLOR' + i, 0xff8240 + i * 2, 2);
      if (FX_INFO.platform == 'STE') {
        for (const [n, o, s] of [['SRC X INC', 0x20], ['SRC Y INC', 0x22], ['SRC ADDRESS', 0x24, 4], ['ENDMASK 1', 0x28], ['ENDMASK 2', 0x2a], ['ENDMASK 3', 0x2c], ['DST X INC', 0x2e], ['DST Y INC', 0x30], ['DST ADDRESS', 0x32, 4], ['X COUNT', 0x36], ['Y COUNT', 0x38], ['HOP', 0x3a, 1], ['OP', 0x3b, 1], ['CONTROL', 0x3c, 1], ['SKEW', 0x3d, 1]]) add('Blitter', n, 0xff8a00 + o, s || 2);
        for (let i = 0; i < 16; i++) add('Blitter', 'HALFTONE ' + i, 0xff8a00 + i * 2, 2);
      }
    }
    return list;
  }

  // Current copper list, decoded: [{name, text, address}]
  static copperList(max = 512) {
    if (FX_INFO.platform != 'OCS') return [];
    const list = [], hex = (v, n) => '$' + v.toString(16).padStart(n, '0');
    let a = AMIGA_getCustomFromPtr_L(cper_activeList), below255 = false;
    while (a && a + 4 <= MACHINE.ram.length && list.length < max) {
      const w1 = DebugTools.readValue(a, 2), w2 = DebugTools.readValue(a + 2, 2);
      let text;
      if (!(w1 & 1)) text = 'MOVE ' + hex(w2, 4) + ',' + (AMIGA_Constants.some(c => c.value == (w1 & 0x1fe)) ? AMIGA_GetConstantName(w1 & 0x1fe) : hex(w1, 3));
      else if (w1 == 0xffff && w2 == 0xfffe) text = 'END';
      else {
        const y = w1 >> 8;
        text = (w2 & 1 ? 'SKIP' : 'WAIT') + ' line ' + (y < 64 && below255 ? y + 256 : y) + ', x ' + hex(w1 & 0xfe, 2) + ((w2 | 0x8000) == 0xfffe || (w2 | 0x8001) == 0xffff ? '' : ', mask ' + hex(w2, 4));
        if (y == 255) below255 = true;
      }
      list.push({ name: hex(a, 1), address: a, text });
      if (text == 'END') break;
      a += 4;
    }
    return list;
  }

  // Commands typed in the debug console. Returns undefined if it is not one, or {text, protect, unprotect, moved}
  static command(line) {
    const m = String(line).trim().match(/^(lock|unlock|protect|unprotect|keep|free|back|checks|js|help)\b\s*([\s\S]*)$/i);
    if (!m) return undefined;
    const cmd = m[1].toLowerCase(), rest = m[2].trim();
    if (cmd != 'help' && cmd != 'checks' && !rest) return undefined; // a label may have this name
    const w = rest.split(/\s+/), lower = rest.toLowerCase();
    switch (cmd) {
      case 'help': return { text: DebugChecks.HELP };
      case 'js': return { text: DebugChecks.executeJS(rest), changed: true };
      case 'lock': {
        const until = /^return$/i.test(w[1] || '');
        DebugChecks.lockRegister(w[0], w.slice(until ? 2 : 1).join(' ').replace(/^["']|["']$/g, ''), until);
        return { text: w[0] + ' is locked' + (until ? ' until the end of the routine' : ''), changed: true };
      }
      case 'unlock':
        if (lower == 'all') { lockDataD.fill(null); lockDataA.fill(null); } else DebugChecks.unlockRegister(rest);
        return { text: lower == 'all' ? 'No register is locked' : rest + ' is unlocked', changed: true };
      case 'protect': {
        const p = rest.match(/^(\S+)(?:\s+(\$[0-9a-f]+|\d+))?(?:\s+(read|write|all))?(?:\s+(.*))?$/i);
        const size = p[2] ? DebugTools.evaluate(p[2]).value : undefined, access = (p[3] || 'write').toLowerCase();
        const z = DebugChecks.resolve(p[1], size);
        return { text: z.name + ' is protected: ' + z.size + ' bytes at ' + DebugChecks.hex(z.start), protect: DebugChecks.request(p[1], size, z, access != 'write', access != 'read', (p[4] || '').replace(/^["']|["']$/g, '')) };
      }
      case 'unprotect':
        return { text: lower == 'all' ? 'No memory is protected' : rest + ' is not protected any more', unprotect: lower == 'all' ? 'all' : DebugChecks.resolve(rest).start, changed: true };
      case 'keep': { // keep a0 in buffer | keep a0 start end
        const p = rest.match(/^(\S+)\s+(?:in\s+)?(\S+)(?:\s+(\S+))?$/i);
        if (!p) throw new Error('keep a0 in buffer, or keep a0 start end');
        const z = DebugChecks.resolve(p[2]);
        const end = p[3] ? DebugChecks.resolve(p[3]).start : z.start + z.size;
        DebugChecks.setRange(p[1], z.start, end);
        return { text: p[1] + ' must stay in ' + DebugChecks.name(z.start) + ' .. ' + DebugChecks.hex(end), changed: true };
      }
      case 'free':
        DebugChecks.remove({ range: rest });
        return { text: rest + ' can go anywhere', changed: true };
      case 'back': return { text: DebugChecks.goBackToChange(rest), moved: true };
      case 'checks': {
        const s = DebugChecks.state(), t = [];
        for (const l of s.locks) t.push('lock ' + l.register + l.part + (l.reason ? '  ' + l.reason : '') + '  (' + l.source + ')');
        for (const r of s.ranges) t.push('keep ' + r.register + ' in ' + DebugChecks.name(r.start) + ' .. ' + DebugChecks.hex(r.end) + '  (' + r.source + ')');
        for (const z of s.zones) t.push('protect ' + (z.name || '') + ' ' + DebugChecks.hex(z.start) + ', ' + z.size + ' bytes, ' + (z.read ? z.write ? 'all' : 'read' : 'write') + (z.reason ? '  ' + z.reason : '') + '  (' + z.source + ')');
        for (const k in s.limits) t.push((k == 'forbidden' ? 'write forbidden' : k + ' limited to') + ' ' + DebugChecks.name(s.limits[k].start) + ' .. ' + DebugChecks.hex(s.limits[k].end) + '  (program)');
        return { text: t.join('\n') || 'Nothing is locked or protected' };
      }
    }
  }

  // Protection to remember: by its label when there is one, so that it is still right after a change of the source
  static request(expression, size, z, read, write, reason) {
    const label = DebugTools.findLabel(String(expression).trim().replace(/^#/, ''));
    return { expression: label ? label.label : '$' + z.start.toString(16), size: label ? size : z.size, read, write, reason };
  }

  // JavaScript written as in ;>JS lines: d0.w, label("x")...
  static executeJS(code) {
    const line = { jsString: code };
    CODERPARSER_SINGLETON.translateJS(line);
    const r = (0, eval)(line.jsString);
    DebugChecks.registersChanged();
    if (r === undefined) return 'done';
    if (typeof r == 'number') return Number.isInteger(r) ? DebugTools.format(r) : String(r);
    if (typeof r == 'string') return r;
    try { return JSON.stringify(r).slice(0, 2000); } catch (e) { return String(r); }
  }
}
DebugChecks.HELP = `lock d3 [reason]              stop when d3 changes. Also d3.w, d3.b, d3.h (high word)
lock d3 return [reason]       the same, until the end of the current routine
unlock d3 | all
protect buffer [size] [read | write | all] [reason]     stop when the program or the blitter writes there. Default size: up to the next label
unprotect buffer | all
keep a0 in buffer             stop when a0 is used to access the memory outside of buffer. Also: keep a0 start end
free a0
checks                        what is locked and protected
back d3 | buffer              goes back to the last instruction that changed it
js code                       JavaScript, as in ;>JS lines: js label("table"), js d0.w * 2
d0 = 5     counter = d0+1     changes a value
Anything else is an expression: d0.w, 4(a0), table+2, [#table+d0*2].w`;
DebugChecks.reset();
