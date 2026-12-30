/*
Tools shared by the debuggers (VS Code extension, MCP server, conditional breakpoints): expressions, call stack, breakpoints.

Expressions are written like the operands of an instruction:
  d0  d0.w  a5  sp  pc  sr          registers
  (a0)  4(a0).l  (a0,d1.w).b        memory
  counter  counter+4  counter.b     memory at a label (default size: the one of its dc or ds)
  #counter                          address of a label
  $dff180.w                         memory at an address
  [d0*4+#table].l                   memory at any computed address
  $10  %101  0x10  42  MYCONST      numbers and constants
  + - * / % & | ^ << >> == != < <= > >= && || ! ~ ( )
*/
class DebugTools {

  // ------------------------------------------------------------ labels

  static labelAddress(l) { return l.dcData ? l.dcData : l.codeSectionOfs; }

  // a local label (.loop) is searched in the current routine first
  static findLabel(name) {
    const cp = CODERPARSER_SINGLETON;
    if (!cp) return null;
    name = name.toUpperCase();
    const all = cp.labels.filter(l => l.label.toUpperCase() == name);
    if (all.length > 1 && M68K_CURLINE) {
      const scope = M68K_CURLINE.labelScope;
      const local = all.find(l => cp.strings.lines[l.index] && cp.strings.lines[l.index].labelScope === scope);
      if (local) return local;
    }
    return all.length ? all[0] : null;
  }

  static findConstant(name) {
    const cp = CODERPARSER_SINGLETON;
    if (!cp) return undefined;
    const c = cp.constants.find(x => x.name.toUpperCase() == name.toUpperCase());
    return !c || c.value === '' || isNaN(c.value) ? undefined : Number(c.value);
  }

  // size of the data declared after a label (1, 2 or 4)
  static labelSize(l) {
    const lines = CODERPARSER_SINGLETON.strings.lines;
    for (let i = l.index; i < Math.min(lines.length, l.index + 4); i++)
      if (lines[i] && /^(DC|DS|DCB|BLK)$/.test(lines[i].instr) && lines[i].instrSize) return lines[i].instrSize;
    return 2;
  }

  static sortedLabels() { // sorted by address, without the local ones
    const cp = CODERPARSER_SINGLETON;
    if (!cp) return [];
    if (DebugTools.labelsOf !== cp || DebugTools.labelsCount != cp.labels.length) {
      DebugTools.labelsOf = cp;
      DebugTools.labelsCount = cp.labels.length;
      DebugTools.labels = cp.labels.filter(l => l.label[0] != '.' && !l.label.startsWith('__HERE_') && DebugTools.labelAddress(l) > 0)
        .map(l => ({ name: l.label, address: DebugTools.labelAddress(l), data: !!l.dcData, label: l })).sort((a, b) => a.address - b.address);
    }
    return DebugTools.labels;
  }

  // nearest label before an address: "table+4". Returns '' if there is none
  static symbolAt(adrs, code = false) {
    adrs = (adrs >>> 0) & 0xffffff;
    if (!MACHINE || adrs < M68K_VECTORS_ZONE_SIZE || adrs >= MACHINE.ramIndex) return '';
    const labels = DebugTools.sortedLabels();
    let lo = 0, hi = labels.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (labels[mid].address <= adrs) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    while (code && found >= 0 && labels[found].data) found--;
    if (found < 0) return '';
    const ofs = adrs - labels[found].address;
    return labels[found].name + (ofs && !code ? '+' + (ofs < 10 ? ofs : '$' + ofs.toString(16)) : '');
  }

  // ------------------------------------------------------------ memory

  // Reads a byte without any side effect or memory protection. Returns undefined outside of the memory
  static readByte(adrs) {
    adrs &= 0xffffff;
    if (CPU_isCustomAdrs(adrs)) {
      if (typeof AMIGA_customregs !== 'undefined' && AMIGA_customregs && FX_INFO.platform == 'OCS') {
        const v = AMIGA_customregs[(adrs - AMIGA_CUSTOM_START) >> 1];
        return (adrs & 1) ? v & 255 : (v >>> 8) & 255;
      }
      return CPU_getCustom_B(adrs - CPU_CUSTOM_START) & 255;
    }
    return MACHINE.ram[adrs];
  }

  static readValue(adrs, size) {
    let v = 0;
    for (let i = 0; i < size; i++) {
      const b = DebugTools.readByte(adrs + i);
      if (b === undefined) throw new Error('Address out of the memory: $' + (adrs >>> 0).toString(16));
      v = v * 256 + b;
    }
    return v;
  }

  static writeValue(adrs, value, size) {
    adrs &= 0xffffff;
    if (!CPU_isCustomAdrs(adrs) && adrs + size > MACHINE.ram.length) throw new Error('Address out of the memory: $' + adrs.toString(16));
    if (size > 1 && (adrs & 1)) throw new Error('Odd address: $' + adrs.toString(16));
    value >>>= 0;
    // written directly: the memory protection and the breakpoints on memory are for the program only
    if (CPU_isCustomAdrs(adrs)) {
      const i = adrs - CPU_CUSTOM_START;
      if (size == 1) CPU_setCustom_B(i, value & 255); else if (size == 2) CPU_setCustom_W(i, value & 65535); else CPU_setCustom_L(i, value);
      return;
    }
    if (DebugTools.isCode(adrs) || DebugTools.isCode(adrs + size - 1)) throw new Error('Instructions can not be modified: $' + adrs.toString(16));
    for (let i = size - 1; i >= 0; i--) { MACHINE.ram[adrs + i] = value & 255; value = Math.floor(value / 256); }
  }

  static isCode(adrs) { return adrs >= M68K_VECTORS_ZONE_SIZE && adrs < MACHINE.maxCodeAdrs && !MACHINE.isDataInCode(adrs, 1); }

  // ------------------------------------------------------------ registers

  static signed(v, size) { return size == 1 ? castByte(v & 255) : size == 2 ? castWord(v & 65535) : v | 0; }

  static getSR() { return getSR(); }

  static getRegister(name) {
    name = name.toUpperCase();
    if (name == 'SP') name = 'A7';
    if (name == 'PC') return M68K_IP;
    if (name == 'SR' || name == 'CCR') return DebugTools.getSR();
    return (name[0] == 'A' ? regs.a : regs.d)[parseInt(name[1])] | 0;
  }

  static setRegister(name, value, size = 4) {
    DebugTools.changeRegister(name, value, size);
    DebugChecks.registersChanged();
  }

  static changeRegister(name, value, size) {
    name = name.toUpperCase();
    if (name == 'SP') name = 'A7';
    if (/^[XNZVC]$/.test(name)) { regs[name.toLowerCase()] = !!value; return; }
    if (name == 'SR') { setSR(value); return; }
    if (name == 'CCR') { 'cvznx'.split('').forEach((f, i) => regs[f] = !!(value & (1 << i))); return; }
    if (name == 'PC') return DebugTools.setNextInstruction(value);
    const m = name.match(/^([AD])([0-7])$/);
    if (!m) throw new Error('Unknown register: ' + name);
    const tab = m[1] == 'A' ? regs.a : regs.d, i = parseInt(m[2]);
    if (size == 4 || m[1] == 'A') tab[i] = size == 4 ? value | 0 : DebugTools.signed(value, size);
    else if (size == 2) tab[i] = (tab[i] & ~0xffff) | (value & 0xffff);
    else tab[i] = (tab[i] & ~0xff) | (value & 0xff);
  }

  static setNextInstruction(adrs) {
    if (RUN.waiting != 'asm') throw new Error('The program must be paused');
    if (!DebugTools.lineAt(adrs)) throw new Error('There is no instruction at $' + (adrs >>> 0).toString(16));
    M68K_IP = adrs;
  }

  // ------------------------------------------------------------ expressions

  // Returns {value, size (1, 2, 4 or undefined for a number), address (when in memory), register (when in a register)}
  static evaluate(str) {
    const REG = /^(d[0-7]|a[0-7]|sp|pc|sr|ccr)\b/i;
    const src = String(str);
    let p = 0;
    const skip = () => { while (src[p] == ' ' || src[p] == '\t') p++; };
    const eat = s => { skip(); if (src.startsWith(s, p)) { p += s.length; return true; } return false; };
    const fail = m => { throw new Error(m + ' in "' + src.trim() + '"'); };
    const match = re => { skip(); const m = src.substring(p).match(re); if (m) p += m[0].length; return m; };
    const size = def => { const m = src.substring(p).match(/^\.([bwl])(?![\w.])/i); if (!m) return def; p += 2; return { b: 1, w: 2, l: 4 }[m[1].toLowerCase()]; };
    const memory = (adrs, s) => { adrs = (adrs >>> 0) & 0xffffff; return { value: DebugTools.signed(DebugTools.readValue(adrs, s), s), size: s, address: adrs }; };

    // (a0)  (a0)+  (a0,d1.w)  (pc)  (4,a0): returns the address, or undefined if it is something else
    const indirect = () => {
      const m = src.substring(p).match(/^\(\s*(?:([^(),]+),)?\s*(a[0-7]|sp|pc)\s*(?:,\s*([ad][0-7])(?:\.([wl]))?\s*)?\)/i);
      if (!m) return undefined;
      p += m[0].length;
      let adrs = m[2].toLowerCase() == 'pc' ? 0 : DebugTools.getRegister(m[2]);
      if (m[1]) adrs += DebugTools.evaluate(/^[\s\d$%-]/.test(m[1]) ? m[1] : '#' + m[1]).value;
      if (m[3]) { const r = DebugTools.getRegister(m[3]); adrs += (m[4] || 'w').toLowerCase() == 'l' ? r : castWord(r & 0xffff); }
      if (src[p] == '+' && !/^\+\s*[\w$(#[.]/.test(src.substring(p))) p++; // (a0)+
      return adrs;
    };

    const labelOffset = () => { let ofs = 0, m; while (m = src.substring(p).match(/^\s*([+-])\s*(\$[0-9a-f]+|\d+)(?!\w|\.(?![bwl]\b))/i)) { p += m[0].length; ofs += (m[1] == '-' ? -1 : 1) * number(m[2]); } return ofs; };
    const number = s => s[0] == '$' ? parseInt(s.substring(1), 16) : s[0] == '%' ? parseInt(s.substring(1), 2) : /^0x/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);

    const primary = () => {
      skip();
      let m, adrs;
      if (p >= src.length) fail('Incomplete expression');
      if (eat('#')) {
        if (m = match(/^\.?[a-z_@][\w@.]*?(?=\.[bwl]\b|[^\w@.]|$)/i)) {
          const l = DebugTools.findLabel(m[0]);
          if (l) return { value: DebugTools.labelAddress(l) };
          const c = DebugTools.findConstant(m[0]);
          if (c === undefined) fail('Unknown name: ' + m[0]);
          return { value: c };
        }
        return primary();
      }
      if (eat('[')) { const v = or(); if (!eat(']')) fail('Missing ]'); return memory(v.value, size(2)); }
      if (src[p] == '-' && /^-\s*\(\s*(a[0-7]|sp)\s*\)/i.test(src.substring(p))) { // -(a0)
        const start = p; p++; skip(); adrs = indirect(); const s = size(2); if (adrs === undefined) p = start; else return memory(adrs - s, s);
      }
      if (src[p] == '(') {
        adrs = indirect();
        if (adrs !== undefined) return memory(adrs, size(2));
        p++;
        const v = or();
        if (!eat(')')) fail('Missing )');
        const s = size();
        return s ? memory(v.value, s) : { value: v.value, size: v.size };
      }
      if (m = match(/^(\$[0-9a-f]+|0x[0-9a-f]+|%[01]+|\d+)/i)) {
        const v = number(m[0]);
        if (src[p] == '(') { adrs = indirect(); if (adrs !== undefined) return memory(adrs + v, size(2)); }
        const s = size();
        return s ? memory(v, s) : { value: v };
      }
      if (m = match(REG)) {
        const s = size(/^(sr|ccr)$/i.test(m[0]) ? 2 : 4);
        return { value: DebugTools.signed(DebugTools.getRegister(m[0]), s), size: s, register: m[0].toLowerCase() };
      }
      if (m = match(/^\.?[a-z_@][\w@.]*?(?=\.[bwl]\b|[^\w@.]|$)/i)) {
        const l = DebugTools.findLabel(m[0]);
        if (l) {
          adrs = DebugTools.labelAddress(l);
          const idx = src[p] == '(' ? indirect() : undefined;
          if (idx !== undefined) return memory(adrs + idx, size(2));
          const start = p, ofs = labelOffset();
          if (/^\s*[*\/]/.test(src.substring(p))) { p = start; return memory(adrs, size(DebugTools.labelSize(l))); }
          return Object.assign(memory(adrs + ofs, size(DebugTools.labelSize(l))), { code: !l.dcData });
        }
        const c = DebugTools.findConstant(m[0]);
        if (c !== undefined) {
          const idx = src[p] == '(' ? indirect() : undefined;
          return idx !== undefined ? memory(c + idx, size(2)) : { value: c };
        }
        fail('Unknown name: ' + m[0]);
      }
      fail('Unexpected "' + src.substring(p) + '"');
    };
    const unary = () => {
      skip();
      if (src[p] == '-' && !/^-\s*\(\s*(a[0-7]|sp)\s*\)/i.test(src.substring(p))) {
        p++; skip();
        if (/^(\$|0x|%|\d)/i.test(src.substring(p))) { // -4(a0)
          const start = p, m = match(/^(\$[0-9a-f]+|0x[0-9a-f]+|%[01]+|\d+)/i);
          if (src[p] == '(') { const adrs = indirect(); if (adrs !== undefined) return memory(adrs - number(m[0]), size(2)); }
          p = start;
        }
        return { value: -unary().value };
      }
      if (eat('~')) { const v = unary(); return { value: ~v.value, size: v.size }; }
      if (src[p] == '!' && src[p + 1] != '=') { p++; return { value: unary().value ? 0 : 1 }; }
      return primary();
    };
    // operators, from the first to the last executed
    const LEVELS = [['*', '/', '%'], ['+', '-'], ['<<', '>>'], ['<=', '>=', '<', '>'], ['==', '!=', '='], ['&'], ['^'], ['|'], ['&&'], ['||']];
    const level = n => {
      if (n < 0) return unary();
      let a = level(n - 1);
      for (;;) {
        skip();
        const op = LEVELS[n].find(o => src.startsWith(o, p) && !((o == '&' || o == '|') && src[p + 1] == o) && !((o == '<' || o == '>') && src[p + 1] == o));
        if (!op) return a;
        p += op.length;
        const b = level(n - 1), x = a.value, y = b.value;
        const s = Math.min(a.size || 4, b.size || 4), mask = s == 1 ? 255 : s == 2 ? 65535 : -1;
        let v;
        switch (op) {
          case '*': v = x * y; break;
          case '/': v = y ? Math.trunc(x / y) : fail('Division by zero'); break;
          case '%': v = y ? x % y : fail('Division by zero'); break;
          case '+': v = x + y; break;
          case '-': v = x - y; break;
          case '<<': v = x << y; break;
          case '>>': v = x >> y; break;
          case '<': v = x < y ? 1 : 0; break;
          case '>': v = x > y ? 1 : 0; break;
          case '<=': v = x <= y ? 1 : 0; break;
          case '>=': v = x >= y ? 1 : 0; break;
          case '==': case '=': v = ((x ^ y) & mask) == 0 ? 1 : 0; break; // d0.w == $ffff and d0.w == -1 are the same
          case '!=': v = ((x ^ y) & mask) != 0 ? 1 : 0; break;
          case '&': v = x & y; break;
          case '^': v = x ^ y; break;
          case '|': v = x | y; break;
          case '&&': v = x && y ? 1 : 0; break;
          case '||': v = x || y ? 1 : 0; break;
        }
        a = { value: v };
      }
    };
    const or = () => level(LEVELS.length - 1);
    const result = or();
    skip();
    if (p < src.length) fail('Unexpected "' + src.substring(p) + '"');
    return result;
  }

  // "$fffe -2" for a value of a given size
  static format(value, size) {
    const digits = (size || 4) * 2;
    const v = size == 1 ? value & 255 : size == 2 ? value & 65535 : value >>> 0;
    let hex = v.toString(16);
    if (size) hex = hex.padStart(digits, '0');
    const s = DebugTools.signed(v, size || 4);
    return '$' + hex + '  ' + v + (s < 0 ? '  ' + s : '');
  }

  // {text, address, size, value} of an expression, to be displayed
  static describe(str) {
    const r = DebugTools.evaluate(str);
    let text = DebugTools.format(r.value, r.size);
    if (r.address !== undefined) text += '   at $' + r.address.toString(16);
    if (/^(a[0-7]|sp|pc)$/.test(r.register || '') && r.size == 4) {
      const s = DebugTools.symbolAt(r.value);
      if (s) text += '   ' + s;
    }
    const ref = r.address !== undefined ? r.address : r.register && r.size == 4 && !/^(d|sr|ccr)/.test(r.register) ? r.value : undefined;
    return { text, value: r.value, size: r.size, address: ref === undefined ? undefined : (ref >>> 0) & 0xffffff };
  }

  // Changes a register or the memory
  static assign(target, valueStr) {
    const value = DebugTools.evaluate(valueStr).value;
    if (/^[xnzvc]$/i.test(target.trim())) { DebugTools.setRegister(target.trim(), value); return; }
    const r = DebugTools.evaluate(target);
    if (r.register) DebugTools.setRegister(r.register, value, r.size);
    else if (r.address !== undefined && !r.code) DebugTools.writeValue(r.address, value, r.size);
    else throw new Error('"' + target + '" can not be changed');
  }

  // values of the operands of an instruction, to be displayed next to it
  static operandValues(ln) {
    if (!ln || !ln.isInstr || !ln.filtered || ln.jsString) return [];
    const m = ln.filtered.trim().match(/^\S+\s+(.*)$/);
    if (!m) return [];
    const ret = [];
    const suffix = { 1: '.b', 2: '.w', 4: '.l' }[ln.instrSize] || '';
    let depth = 0, cur = '', list = [];
    for (const c of m[1]) { if (c == '(') depth++; if (c == ')') depth--; if (c == ',' && !depth) { list.push(cur); cur = ''; } else cur += c; }
    list.push(cur);
    for (let op of list) {
      op = op.trim().toLowerCase();
      if (!op || op[0] == '#') continue;
      if (/^[ad][0-7]([\/-][ad]?[0-7])+/.test(op)) continue; // movem
      const isBranch = ln.isBranchInstr || /^(LEA|PEA)$/.test(ln.instr);
      try {
        const isReg = /^(d[0-7]|a[0-7]|sp)$/.test(op);
        if (isReg) { ret.push({ name: op, text: op[0] == 'd' && !isBranch ? DebugTools.format(DebugTools.evaluate(op + suffix).value, ln.instrSize) : DebugTools.describe(op).text }); continue; }
        const inner = op.match(/\b(a[0-7]|sp)\b/);
        if (inner) ret.push({ name: inner[1], text: '$' + (DebugTools.getRegister(inner[1]) >>> 0).toString(16) });
        if (!isBranch) { const v = DebugTools.evaluate(/\.[bwl]$/.test(op) && !/^\$|^\(/.test(op) ? op : op.replace(/\.[wl]$/, '') + suffix); ret.push({ name: op, text: DebugTools.format(v.value, v.size) }); }
      } catch (e) { }
    }
    return ret.filter((r, i) => ret.findIndex(x => x.name == r.name) == i);
  }

  // ------------------------------------------------------------ code

  static lineAt(adrs) {
    const idx = ASMBL_ADRSTOLINE ? ASMBL_ADRSTOLINE[adrs] : undefined;
    return (idx === undefined || idx === null) ? null : PARSER_lines[idx];
  }

  static samePath(a, b) {
    a = '/' + a.replace(/\\/g, '/').replace(/^(\.?\/)+/, '').toUpperCase();
    b = '/' + b.replace(/\\/g, '/').replace(/^(\.?\/)+/, '').toUpperCase();
    return a.endsWith(b) || b.endsWith(a);
  }

  // Instructions generated by a line of a source file. A line in a macro, a REPT or a file included twice gives several ones.
  // If the line has no instruction, uses the next one that has
  static findLines(file, line) {
    const inFile = (PARSER_lines || []).filter(l => l && l.path && l.isInstr && l.instrBytes > 0 && l.line + 1 >= line && l.line + 1 <= line + 20 && DebugTools.samePath(l.path, file));
    let first = Infinity;
    for (const l of inFile) first = Math.min(first, l.line + 1);
    return inFile.filter(l => l.line + 1 == first);
  }

  // The routines that led to the current instruction, found with the return addresses on the stack
  static callStack() {
    const frames = [];
    const add = (adrs, ret) => {
      const ln = DebugTools.lineAt(adrs);
      const f = { address: adrs, name: DebugTools.symbolAt(adrs, true) || '$' + adrs.toString(16) };
      if (ln && ln.path) { f.file = ln.path; f.line = ln.line + 1; f.instruction = (ln.filtered || '').trim(); }
      frames.push(f);
    };
    add(M68K_IP);
    if (!DEBUGGER_insideInvoke) return frames;
    const end = MACHINE.super ? MACHINE.endSuperStack : MACHINE.endUserStack;
    for (let a = regs.a[7] >>> 0; a + 4 <= end && frames.length < 64;) {
      const ret = DebugTools.readValue(a, 4);
      let call = null;
      if (!(ret & 1) && ret > M68K_VECTORS_ZONE_SIZE && ret < MACHINE.maxCodeAdrs)
        for (let size = 2; size <= 6 && !call; size += 2) {
          const ln = DebugTools.lineAt(ret - size);
          if (ln && ln.instrBytes == size && (ln.instr == 'BSR' || ln.instr == 'JSR')) call = ret - size;
        }
      if (call) { add(call); a += 4; } else a += 2;
    }
    return frames;
  }

  // Assembled instructions: count ones, from "before" instructions before an address
  static disassemble(adrs, before, count) {
    const code = [];
    if (DebugTools.codeOf !== ASMBL_ADRSTOLINE || !DebugTools.codeAddresses || !DebugTools.codeAddresses.length) {
      DebugTools.codeOf = ASMBL_ADRSTOLINE;
      DebugTools.codeAddresses = [];
      for (let a = M68K_VECTORS_ZONE_SIZE; a < MACHINE.maxCodeAdrs; a += 2) { const ln = DebugTools.lineAt(a); if (ln && ln.instrBytes > 0) DebugTools.codeAddresses.push(a); }
    }
    const list = DebugTools.codeAddresses;
    let i = list.findIndex(a => a >= adrs);
    if (i < 0) i = list.length;
    for (let k = i - before; k < i - before + count; k++) {
      if (k < 0 || k >= list.length) { code.push({ address: k < 0 ? Math.max(0, (list[0] || 0) + k * 2) : (list[list.length - 1] || 0) + (k - list.length + 1) * 2, text: '' }); continue; }
      const a = list[k], ln = DebugTools.lineAt(a);
      let bytes = '';
      for (let b = 0; b < ln.instrBytes; b++) bytes += (MACHINE.ram[a + b] || 0).toString(16).padStart(2, '0');
      const label = DebugTools.sortedLabels().find(l => l.address == a && !l.data);
      code.push({ address: a, bytes, text: (ln.filtered || '').trim(), label: label ? label.name : undefined, file: ln.path, line: ln.line + 1, cycles: ln.cycles || 0 });
    }
    return code;
  }

  // ------------------------------------------------------------ breakpoints

  // Called when an instruction that has a breakpoint is reached. Returns false if the program must continue.
  // ln.breakpointInfo: {condition, hits (number of times it must be reached), log (message to display instead of stopping)}
  static breakpointHits(ln) {
    const info = ln.breakpointInfo;
    if (!info) return true;
    if (info.condition) {
      try { if (!DebugTools.evaluate(info.condition).value) return false; }
      catch (e) { DebugTools.log('Breakpoint ' + ln.path + ':' + (ln.line + 1) + ': ' + e.message); return true; }
    }
    if (info.hits) {
      info.count = (info.count || 0) + 1;
      if (!DebugTools.hitCount(info.hits, info.count)) return false;
    }
    if (info.log) {
      DebugTools.log(info.log.replace(/\{([^{}]*)\}/g, (all, e) => { try { return DebugTools.describe(e).text; } catch (err) { return '{' + err.message + '}'; } }));
      return false;
    }
    return true;
  }

  // hits: "5" (from the 5th time), "== 5", "> 5", "% 5" (every 5 times)
  static hitCount(hits, count) {
    const m = String(hits).trim().match(/^(>=|>|==|=|%)?\s*(\d+)$/);
    if (!m) return true;
    const n = parseInt(m[2]);
    return m[1] == '>' ? count > n : m[1] == '%' ? n > 0 && count % n == 0 : m[1] == '==' || m[1] == '=' ? count == n : count >= n;
  }

  static log(text) {
    if (DebugTools.onLog) DebugTools.onLog(text);
    else console.log(text);
  }
}
DebugTools.onLog = null;
