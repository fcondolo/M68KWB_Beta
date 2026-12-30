/*
Duration of the 68000 instructions.

An instruction is a list of steps, in the order of the real CPU:
  0       access to the bus (reading or writing 16 bits): 4 cycles
  n > 0   internal work: n cycles without any access
  IDLE    internal work whose duration depends on the values (shifts, MULU, MULS, DIVU, DIVS, bit number)
The lists come from the 68000 User's Manual (section 8) and from YACHT, that gives the order of the accesses.

On the Amiga, an access can start on any even cycle: the duration is the sum of the steps, as in Motorola's tables.
The time taken by the DMA (bitplanes, copper, blitter, sprites) is not counted.

On the Atari ST and STE, the video chip shares the memory with the CPU: an access only starts on a multiple of 4 cycles.
Most instructions are rounded up to 4 cycles. But two instructions can also "pair": when the first one ends with 2 internal
cycles and the second one starts with 2 internal cycles, nothing is lost. As the position in the 4 cycles is known,
pairing is counted too.
The results match the durations measured on a real ST by Dio: https://www.atari-forum.com/viewtopic.php?t=16240
*/

const CYC_IDLE = -1;
var M68K_BUS_ALIGN = 4;       // 4: Atari ST and STE, 2: Amiga. See CPU_BUS_ALIGN in config.js
var M68K_IDLECYCLES = 0;      // duration of the IDLE step of the current instruction

const M68K_Cycles = {
  cache: {},

  // steps needed to read an operand. _words: 1 for .b and .w, 2 for .l
  readEA(_mode, _reg, _words) {
    const r = _words == 2 ? [0, 0] : [0];
    switch (_mode) {
      case 0: case 1: return [];
      case 2: case 3: return r;         // (An) (An)+
      case 4: return [2, ...r];         // -(An)
      case 5: return [0, ...r];         // d(An)
      case 6: return [2, 0, ...r];      // d(An,Xn)
    }
    switch (_reg) {
      case 0: return [0, ...r];         // xxx.W
      case 1: return [0, 0, ...r];      // xxx.L
      case 2: return [0, ...r];         // d(PC)
      case 3: return [2, 0, ...r];      // d(PC,Xn)
    }
    return r;                           // #xxx
  },

  // MOVE: steps needed to write the result, and to read the next instruction
  writeMove(_mode, _reg, _words) {
    const w = _words == 2 ? [0, 0] : [0];
    if (_mode < 2) return [0];
    if (_mode < 5) return [...w, 0];                    // no additional cycles for -(An)
    if (_mode == 6) return [2, 0, ...w, 0];
    return _mode == 7 && _reg == 1 ? [0, 0, ...w, 0] : [0, ...w, 0];
  },

  // kind of addressing for LEA, PEA, JMP, JSR and MOVEM, that don't read the operand itself
  addressKind(_mode, _reg) {
    if (_mode < 5) return 'an';
    if (_mode == 6 || (_mode == 7 && _reg == 3)) return 'index';
    return _mode == 7 && _reg == 1 ? 'long' : 'word';
  },

  // _op: opcode, _ext: next word (MOVEM: list of registers. Bit instructions: number of the bit)
  // returns {steps, test, other}
  //   test: what the duration depends on. See prepare()
  //   other: steps to use when a condition is false
  decode(_op, _ext) {
    const C = M68K_Cycles;
    const mode = (_op >> 3) & 7, reg = _op & 7, size = (_op >> 6) & 3, high = (_op >> 9) & 7;
    const isReg = mode < 2, isImm = mode == 7 && reg == 4;
    const ea = w => C.readEA(mode, reg, w);
    const long = size == 2, words = long ? 2 : 1, access = long ? [0, 0] : [0];
    const modify = () => [...ea(words), 0, ...access];  // read, compute, write

    switch (_op >> 12) {
      case 0:
        if (_op & 0x100 || high == 4) { // bit instructions
          if (_op & 0x100 && mode == 1) return { steps: size & 1 ? [0, 0, 0, 0, 0, 0] : [0, 0, 0, 0] }; // MOVEP
          const number = _op & 0x100 ? [] : [0];
          if (!isReg) return { steps: size == 0 ? [...number, ...ea(1), 0] : [...number, ...ea(1), 0, 0] };
          if (size == 0) return { steps: [...number, 0, 2] }; // BTST
          return { steps: [...number, 0, size == 2 ? 4 : 2, CYC_IDLE], test: _op & 0x100 ? 'bitReg' : 'bitImm', bit: _ext & 31 };
        }
        if ((_op & 0x3f) == 0x3c) return { steps: [0, 8, 0, 0] };          // to CCR, SR
        if (high == 6) return { steps: isReg ? (long ? [0, 0, 0, 2] : [0, 0]) : [...access, ...ea(words), 0] }; // CMPI
        if (isReg) return { steps: long ? [0, 0, 0, 4] : [0, 0] };
        return { steps: [...access, ...modify()] };

      case 1: case 2: case 3: {
        const w = (_op >> 12) == 2 ? 2 : 1;
        return { steps: [...ea(w), ...C.writeMove((_op >> 6) & 7, high, w)] };
      }

      case 4: {
        const kind = C.addressKind(mode, reg);
        if (_op == 0x4afc || (_op & 0xfff0) == 0x4e40) return { steps: [4, 0, 0, 0, 0, 0, 0, 2, 0] }; // ILLEGAL, TRAP
        if (_op == 0x4e70) return { steps: [128, 0] };                     // RESET
        if (_op == 0x4e72) return { steps: [4] };                          // STOP
        if (_op == 0x4e73 || _op == 0x4e77) return { steps: [0, 0, 0, 0, 0] }; // RTE, RTR
        if (_op == 0x4e75) return { steps: [0, 0, 0, 0] };                 // RTS
        if ((_op & 0xfff8) == 0x4e50) return { steps: [0, 0, 0, 0] };      // LINK
        if ((_op & 0xfff8) == 0x4e58) return { steps: [0, 0, 0] };         // UNLK
        if ((_op & 0xff80) == 0x4e80) {                                    // JSR, JMP
          const go = { an: [0], word: [2, 0], index: [6, 0], long: [0, 0] }[kind];
          return { steps: _op & 0x40 ? [...go, 0] : [...go, 0, 0, 0] };
        }
        if ((_op & 0xff80) == 0x4e00) return { steps: [0] };               // NOP, MOVE USP, TRAPV
        if ((_op & 0x1c0) == 0x1c0 || ((_op & 0xffc0) == 0x4840 && mode > 1)) { // LEA, PEA
          const adr = { an: [0], word: [0, 0], index: [2, 0, 2, 0], long: [0, 0, 0] }[kind];
          return { steps: _op & 0x100 ? adr : [...adr, 0, 0] };
        }
        if ((_op & 0x1c0) == 0x180) return { steps: [...ea(1), 0, 6] };    // CHK
        if ((_op & 0xfb80) == 0x4880) {
          if (isReg) return { steps: [0] };                                // EXT
          let count = 0;
          for (let i = 0; i < 16; i++) count += (_ext >> i) & 1;
          const steps = [0, ...{ an: [], word: [0], index: [0, 2], long: [0, 0] }[kind], ...new Array(count * (_op & 0x40 ? 2 : 1)).fill(0)];
          return { steps: _op & 0x400 ? [...steps, 0, 0] : [...steps, 0] }; // from memory: reads one more word than needed
        }
        if ((_op & 0xffc0) == 0x4840) return { steps: [0] };               // SWAP
        if ((_op & 0xffc0) == 0x4800) return { steps: isReg ? [0, 2] : [...ea(1), 0, 0] }; // NBCD
        if ((_op & 0xffc0) == 0x4ac0) return { steps: isReg ? [0] : [...ea(1), 2, 0, 0] }; // TAS
        if (size == 3) {
          if (high == 0) return { steps: isReg ? [0, 2] : [...ea(1), 0, 0] }; // MOVE SR,x
          return { steps: [...ea(1), 4, 0, 0] };                           // MOVE x,CCR and x,SR
        }
        if (high == 5) return { steps: [...ea(words), 0] };                // TST
        return { steps: isReg ? (long ? [0, 2] : [0]) : modify() };        // NEGX CLR NEG NOT
      }

      case 5:
        if (size == 3) {
          const cond = (_op >> 8) & 15;
          if (mode == 1) return { steps: [2, 0, 0], other: [2, 0, 0, 0], out: [4, 0, 0], test: 'dbcc', cond }; // branch, counter is over, condition is true
          if (isReg) return { steps: [0, 2], other: [0], test: 'cond', cond };
          return { steps: [...ea(1), 0, 0] };
        }
        if (isReg) return { steps: long || mode == 1 ? [0, 4] : [0] };
        return { steps: modify() };

      case 6: {
        const cond = (_op >> 8) & 15;
        if (cond == 1) return { steps: [2, 0, 0, 0, 0] };                  // BSR
        if (cond == 0) return { steps: [2, 0, 0] };
        return { steps: [2, 0, 0], other: _op & 255 ? [4, 0] : [4, 0, 0], test: 'cond', cond };
      }

      case 7: return { steps: [0] };

      case 14:
        if (size == 3) return { steps: [...ea(1), 0, 0] };
        if (_op & 0x20) return { steps: [0, long ? 4 : 2, CYC_IDLE], test: 'shiftReg', reg: high };
        return { steps: [0, (long ? 4 : 2) + 2 * (high || 8)] };
    }

    // OR/DIV/SBCD, SUB, CMP/EOR, AND/MUL/ABCD/EXG, ADD
    const group = _op >> 12, arith = group == 9 || group == 13;
    if (size == 3) {
      if (group == 12) return { steps: [...ea(1), 0, 34, CYC_IDLE], test: 'mul' };
      if (group == 8) return { steps: [...ea(1), CYC_IDLE, 0], test: _op & 0x100 ? 'divs' : 'divu' };
      const isLong = _op & 0x100;
      if (group == 11) return { steps: [...ea(isLong ? 2 : 1), 0, 2] };    // CMPA
      return { steps: [...ea(isLong ? 2 : 1), 0, isLong && !isReg && !isImm ? 2 : 4] }; // ADDA, SUBA
    }
    if (!(_op & 0x100)) {
      if (!long) return { steps: [...ea(1), 0] };
      return { steps: [...ea(2), 0, group != 11 && (isReg || isImm) ? 4 : 2] };
    }
    if (group == 11 && mode == 1) return { steps: [...access, ...access, 0] }; // CMPM
    if (group == 11 && mode == 0) return { steps: long ? [0, 4] : [0] };   // EOR
    if (!isReg) return { steps: modify() };
    if (arith) return { steps: mode ? [2, ...access, ...access, 0, ...access] : long ? [0, 4] : [0] }; // ADDX, SUBX
    if (size == 0) return { steps: mode ? [2, 0, 0, 0, 0] : [0, 2] };      // ABCD, SBCD
    return { steps: [0, 2] };                                              // EXG
  },

  // cycles between the beginning of the instruction and its end. _phase: position of the CPU in the 4 cycles of an access (0 or 2)
  duration(_steps, _phase, _idle) {
    let t = _phase;
    for (let i = 0; i < _steps.length; i++) {
      const s = _steps[i];
      if (s > 0) t += s;
      else if (s < 0) t += _idle;
      else t += 4 + (M68K_BUS_ALIGN == 4 ? t & 2 : 0);
    }
    return t - _phase;
  },

  // Finds the duration of the instruction of a line, from its opcode
  setLine(_line, _adrs) {
    const op = (CPU_CODE_SECTION[_adrs] << 8) | CPU_CODE_SECTION[_adrs + 1];
    const ext = (CPU_CODE_SECTION[_adrs + 2] << 8) | CPU_CODE_SECTION[_adrs + 3];
    const C = M68K_Cycles;
    const key = op * 65536 + ((op & 0xfb80) == 0x4880 || (op & 0xff00) == 0x0800 ? ext : 0);
    let timing = C.cache[key];
    if (!timing) timing = C.cache[key] = C.decode(op, ext);
    _line.timing = timing;
    // displayed duration. When it depends on the values: branch is taken, longest multiplication or division, shift by one
    const idle = { mul: 32, divu: 132, divs: 152, shiftReg: 2 }[timing.test] || 0;
    _line.cycles = C.rounded(C.duration(timing.steps, 0, idle));
    return timing;
  },

  // an instruction alone, as in the tables for the ST
  rounded(_cycles) { return M68K_BUS_ALIGN == 4 ? (_cycles + 3) & ~3 : _cycles; },

  isTrue(_cond) {
    let r;
    switch (_cond >> 1) {
      case 0: r = true; break;                          // T  F
      case 1: r = !regs.c && !regs.z; break;            // HI LS
      case 2: r = !regs.c; break;                       // CC CS
      case 3: r = !regs.z; break;                       // NE EQ
      case 4: r = !regs.v; break;                       // VC VS
      case 5: r = !regs.n; break;                       // PL MI
      case 6: r = !regs.n == !regs.v; break;            // GE LT
      default: r = !regs.z && !regs.n == !regs.v;       // GT LE
    }
    return _cond & 1 ? !r : r;
  },

  // Called before the execution of an instruction whose duration depends on registers. Returns its steps
  prepare(_line, _timing) {
    M68K_IDLECYCLES = 0;
    switch (_timing.test) {
      case 'cond': return M68K_Cycles.isTrue(_timing.cond) ? _timing.steps : _timing.other;
      case 'dbcc':
        if (M68K_Cycles.isTrue(_timing.cond)) return _timing.out;
        return (regs.d[_line.arg1.ind] & 0xffff) == 0 ? _timing.other : _timing.steps;
      case 'shiftReg': M68K_IDLECYCLES = 2 * (regs.d[_timing.reg] & 63); break;
      case 'bitReg': M68K_IDLECYCLES = (regs.d[_line.arg1.ind] & 31) > 15 ? 2 : 0; break;
      case 'bitImm': M68K_IDLECYCLES = _timing.bit > 15 ? 2 : 0; break;
    }
    return _timing.steps;
  },

  // Called by MULU and MULS: 2 cycles for each bit set, or for each change between a bit and the next one
  onMul(_source, _signed) {
    let v = _signed ? (_source ^ (_source << 1)) & 0xffff : _source & 0xffff;
    M68K_IDLECYCLES = 0;
    for (; v; v &= v - 1) M68K_IDLECYCLES += 2;
  },

  // Called by DIVU and DIVS. The division is done bit by bit, as the CPU does. Algorithm found by Jorge Cwik (ijor)
  onDivu(_dividend, _divisor) {
    _dividend >>>= 0; _divisor &= 0xffff;
    if ((_dividend >>> 16) >= _divisor) { M68K_IDLECYCLES = 6; return; } // overflow
    const divisor = (_divisor << 16) >>> 0;
    let n = 38;
    for (let i = 0; i < 15; i++) {
      const carry = _dividend & 0x80000000;
      _dividend = (_dividend << 1) >>> 0;
      if (carry) _dividend = (_dividend - divisor) >>> 0;
      else {
        n += 2;
        if (_dividend >= divisor) { _dividend = (_dividend - divisor) >>> 0; n--; }
      }
    }
    M68K_IDLECYCLES = n * 2 - 4;
  },

  onDivs(_dividend, _divisor) {
    _dividend |= 0; _divisor = (_divisor << 16) >> 16;
    const a = Math.abs(_dividend), b = Math.abs(_divisor);
    let n = _dividend < 0 ? 7 : 6;
    if (Math.floor(a / 65536) >= b) { M68K_IDLECYCLES = (n + 2) * 2 - 4; return; } // overflow
    let q = Math.floor(a / b);
    n += 55;
    if (_divisor >= 0) n += _dividend >= 0 ? -1 : 1;
    for (let i = 0; i < 15; i++) {
      if (!(q & 0x8000)) n++;
      q <<= 1;
    }
    M68K_IDLECYCLES = n * 2 - 4;
  }
};

// ------------------------------------------------------------ durations measured on an Atari ST, for reference
// Cycles table stolen from Dio https://www.atari-forum.com/viewtopic.php?t=16240

/*
// the first is the cycle count for each 68000 instruction when the previous and next instructions don't do anything odd with phasing, and all memory operations are to main RAM (the shifter domain, subject to waitstates).
// - The second describes the phasing effects for each instruction. An 'L' indicates that the instruction finishes on the odd phase ('leaves' odd phase); an 'A' indicates the instruction pairs with a preceding instruction if it starts on the odd phase ('accepts' odd phase). The simple rule is that if an A instruction follows an L instruction in your instruction stream you save 4 cycles.
const m68kcyclesdata = "\n
Name                : Dn   An  (A)  (A)+ -(A) $(A) I(A)  .W   .L  $(P) I(P)  #\n
add.w *,d0             4    4    8    8   12   12   16   12   16   12   16    8\n
add.w d0,*                      12   12   16   16   20   16   20\n
adda.w *,a1            8    8   12   12   16   16   20   16   20   16   20   12\n
add.w #1,*             8        16   16   20   20   24   20   24\n
addq.w #1,*            4    8   12   12   16   16   20   16   20\n
addx.w *,*             4                  20\n
and.w *,d0             4         8    8   12   12   16   12   16   12   16    8\n
and.w d0,*                      12   12   16   16   20   16   20\n
and.w #1,*             8        16   16   20   20   24   20   24\n
asl.w #7,d0           20\n
asl.w d0,d0           16\n
asr.w #7,d0           20\n
asr.w d0,d0           16\n
clr.w *                4        12   12   16   16   20   16   20\n
cmp.w *,d0             4    4    8    8   12   12   16   12   16   12   16    8\n
cmpa.w *,a1            8    8   12   12   16   16   20   16   20   16   20   12\n
cmp.w #1,*             8        12   12   16   16   20   16   20\n
eor.w d0,*             4        12   12   16   16   20   16   20\n
eor.w #1,*             8        16   16   20   20   24   20   24\n
lsl.w #7,d0           20\n
lsl.w d0,d0           16\n
lsr.w #7,d0           20\n
lsr.w d0,d0           16\n
move.w *,d0            4    4    8    8   12   12   16   12   16   12   16    8\n
move.w *,a1            4    4    8    8   12   12   16   12   16   12   16    8\n
move.w *,(a1)          8    8   12   12   16   16   20   16   20   16   20   12\n
move.w *,(a1)+         8    8   12   12   16   16   20   16   20   16   20   12\n
move.w *,-(a1)         8    8   12   12   16   16   20   16   20   16   20   12\n
move.w *,24(a1)       12   12   16   16   20   20   24   20   24   20   24   16\n
move.w *,20(a1,d0.w)  16   16   20   20   24   24   28   24   28   24   28   20\n
move.w *,$200.w       12   12   16   16   20   20   24   20   24   20   24   16\n
move.w *,scratchpad   16   16   20   20   24   24   28   24   28   24   28   20\n
movem.w *,d0-d3                 28   28        32   36   32   36\n
movem.w d0-d3,*                 24        24   28   32   28   32\n
movep.w d0,4(a1)      16\n
movep.w 4(a0),d0      16\n
neg.w *                4        12   12   16   16   20   16   20\n
negx.w *               4        12   12   16   16   20   16   20\n
not.w *                4        12   12   16   16   20   16   20\n
or.w *,d0              4         8    8   12   12   16   12   16   12   16    8\n
or.w d0,*                       12   12   16   16   20   16   20\n
or.w #1,*              8        16   16   20   20   24   20   24\n
rol.w #7,d0           20\n
rol.w d0,d0           16\n
ror.w #7,d0           20\n
ror.w d0,d0           16\n
roxl.w #7,d0          20\n
roxl.w d0,d0          16\n
roxr.w #7,d0          20\n
roxr.w d0,d0          16\n
sub.w *,d0             4    4    8    8   12   12   16   12   16   12   16    8\n
sub.w d0,*                      12   12   16   16   20   16   20\n
suba.w *,a1            8    8   12   12   16   16   20   16   20   16   20   12\n
sub.w #1,*             8        16   16   20   20   24   20   24\n
subq.w #1,*            4    8   12   12   16   16   20   16   20\n
subx.w *,*             4                  20\n
tst.w *                4         8    8   12   12   16   12   16\n
add.l *,d0             8    8   16   16   20   20   24   20   24   20   24   16\n
add.l d0,*                      20   20   24   24   28   24   28\n
adda.l *,a1            8    8   16   16   20   20   24   20   24   20   24   16\n
add.l #1,*            16        28   28   32   32   36   32   36\n
addq.l #1,*            8    8   20   20   24   24   28   24   28\n
addx.l *,*             8                  32\n
and.l *,d0             8        16   16   20   20   24   20   24   20   24   16\n
and.l d0,*                      20   20   24   24   28   24   28\n
and.l #1,*            16        28   28   32   32   36   32   36\n
asl.l #7,d0           24\n
asl.l d0,d0           16\n
asr.l #7,d0           24\n
asr.l d0,d0           16\n
clr.l *                8        20   20   24   24   28   24   28\n
cmp.l *,d0             8    8   16   16   20   20   24   20   24   20   24   16\n
cmpa.l *,a1            8    8   16   16   20   20   24   20   24   20   24   16\n
cmp.l #1,*            16        20   20   24   24   28   24   28\n
eor.l d0,*             8        20   20   24   24   28   24   28\n
eor.l #1,*            16        28   28   32   32   36   32   36\n
lsl.l #7,d0           24\n
lsl.l d0,d0           16\n
lsr.l #7,d0           24\n
lsr.l d0,d0           16\n
move.l *,d0            4    4   12   12   16   16   20   16   20   16   20   12\n
move.l *,a1            4    4   12   12   16   16   20   16   20   16   20   12\n
move.l *,(a1)         12   12   20   20   24   24   28   24   28   24   28   20\n
move.l *,(a1)+        12   12   20   20   24   24   28   24   28   24   28   20\n
move.l *,-(a1)        12   12   20   20   24   24   28   24   28   24   28   20\n
move.l *,24(a1)       16   16   24   24   28   28   32   28   32   28   32   24\n
move.l *,20(a1,d0.l)  20   20   28   28   32   32   36   32   36   32   36   28\n
move.l *,$200.l       20   20   28   28   32   32   36   32   36   32   36   28\n
move.l *,scratchpad   20   20   28   28   32   32   36   32   36   32   36   28\n
movem.l *,d0-d3                 44   44        48   52   48   52\n
movem.l d0-d3,*                 40        40   44   48   44   48\n
movep.l d0,4(a1)      24\n
movep.l 4(a0),d0      24\n
neg.l *                8        20   20   24   24   28   24   28\n
negx.l *               8        20   20   24   24   28   24   28\n
not.l *                8        20   20   24   24   28   24   28\n
or.l *,d0              8        16   16   20   20   24   20   24   20   24   16\n
or.l d0,*                       20   20   24   24   28   24   28\n
or.l #1,*             16        28   28   32   32   36   32   36\n
rol.l #7,d0           24\n
rol.l d0,d0           16\n
ror.l #7,d0           24\n
ror.l d0,d0           16\n
roxl.l #7,d0          24\n
roxl.l d0,d0          16\n
roxr.l #7,d0          24\n
roxr.l d0,d0          16\n
sub.l *,d0             8    8   16   16   20   20   24   20   24   20   24   16\n
sub.l d0,*                      20   20   24   24   28   24   28\n
suba.l *,a1            8    8   16   16   20   20   24   20   24   20   24   16\n
sub.l #1,*            16        28   28   32   32   36   32   36\n
subq.l #1,*            8    8   20   20   24   24   28   24   28\n
subx.l *,*             8                  32\n
tst.l *                4        12   12   16   16   20   16   20\n
asl.w #1,*             8        12   12   16   16   20   16   20\n
asr.w #1,*             8        12   12   16   16   20   16   20\n
lsl.w #1,*             8        12   12   16   16   20   16   20\n
lsr.w #1,*             8        12   12   16   16   20   16   20\n
rol.w #1,*             8        12   12   16   16   20   16   20\n
ror.w #1,*             8        12   12   16   16   20   16   20\n
roxl.w #1,*            8        12   12   16   16   20   16   20\n
roxr.w #1,*            8        12   12   16   16   20   16   20\n
bchg #1,*             12        16   16   20   20   24   20   24\n
bchg d0,*              8        12   12   16   16   20   16   20\n
bset #1,*             12        16   16   20   20   24   20   24\n
bset d0,*              8        12   12   16   16   20   16   20\n
bclr #1,*             12        16   16   20   20   24   20   24\n
bclr d0,*              8        12   12   16   16   20   16   20\n
btst #1,*             12        12   12   16   16   20   16   20\n
btst d0,*              8         8    8   12   12   16   12   16\n
pea *                           12             16   24   16   20   16   24\n
lea *,a1                         4              8   16    8   12    8   16\n
link a0,#4            16\n
unlk a0               12\n
mulu *,d0             40        64   64   48   68   76   72   72   48   52   44\n
muls *,d0             44        52   52   48   68   64   60   60   48   52   48\n
abcd *,*               8                  20\n
nbcd *                 8        12   12   16   16   20   16   20\n
sbcd *,*               8                  20\n
st *                   8        12   12   16   16   20   16   20\n
tas *                  4        16   16   20   20   24   20   24\n
moveq #0,d0            4\n
exg d0,d1              8\n
ext.w d0               4\n
ext.l d0               4\n
swap d0                4\n
nop                    4\n
move.w sr,*            8        12   12   16   16   20   16   20\n
move.w *,ccr          12        16   16   20   20   24   20   24   20   24   16\n
move.w #$2200,sr      16\n
andi #$2700,sr        20\n
ori #$2200,sr         20\n
eori #$0100,sr        20\n
\n
unlk a0               12\n
bra.l/.s              12   12\n
bcc.l/.s taken        12   12\n
bcs.l/.s not          12    8\n
bsr.l/.s              20   20\n
dbcc cc true,nz,z     12   12   16\n
jmp                              8             12   16   12   12   12\n
jsr                             16             20   24   20   20   20\n
rts/rte               16   20\n
trap/illegal          36   36\n
";

const m68kcyclespairing = "\n
add.w *,d0            --   --   --   --   A-   --   A-   --   --   --   A-   --\n
add.w d0,*                      --   --   A-   --   A-   --   --\n
adda.w *,a1           --   --   --   --   A-   --   A-   --   --   --   A-   --\n
add.w #1,*            --        --   --   --   --   --   --   --\n
addq.w #1,*           --   --   --   --   A-   --   A-   --   --\n
addx.w *,*            --                  A-\n
and.w *,d0            --        --   --   A-   --   A-   --   --   --   A-   --\n
and.w d0,*                      --   --   A-   --   A-   --   --\n
and.w #1,*            --        --   --   --   --   --   --   --\n
asl.w #7,d0           --\n
asl.w d0,d0           -L\n
asr.w #7,d0           --\n
asr.w d0,d0           -L\n
clr.w *               --        --   --   A-   --   A-   --   --\n
cmp.w *,d0            --   --   --   --   A-   --   A-   --   --   --   A-   --\n
cmpa.w *,a1           -L   -L   -L   -L   AL   -L   AL   -L   -L   -L   AL   -L\n
cmp.w #1,*            --        --   --   --   --   --   --   --\n
eor.w d0,*            --        --   --   A-   --   A-   --   --\n
eor.w #1,*            --        --   --   --   --   --   --   --\n
lsl.w #7,d0           --\n
lsl.w d0,d0           -L\n
lsr.w #7,d0           --\n
lsr.w d0,d0           -L\n
move.w *,d0           --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,a1           --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,(a1)         --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,(a1)+        --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,-(a1)        --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,24(a1)       --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,20(a1,d0.w)  A-   A-   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,$200.w       --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.w *,scratchpad   --   --   --   --   A-   --   A-   --   --   --   A-   --\n
movem.w *,d0-d3                 --   --        --   --   --   --\n
movem.w d0-d3,*                 --        --   --   --   --   --\n
movep.w d0,4(a1)      --\n
movep.w 4(a0),d0      --\n
neg.w *               --        --   --   A-   --   A-   --   --\n
negx.w *              --        --   --   A-   --   A-   --   --\n
not.w *               --        --   --   A-   --   A-   --   --\n
or.w *,d0             --        --   --   A-   --   A-   --   --   --   A-   --\n
or.w d0,*                       --   --   A-   --   A-   --   --\n
or.w #1,*             --        --   --   --   --   --   --   --\n
rol.w #7,d0           --\n
rol.w d0,d0           -L\n
ror.w #7,d0           --\n
ror.w d0,d0           -L\n
roxl.w #7,d0          --\n
roxl.w d0,d0          -L\n
roxr.w #7,d0          --\n
roxr.w d0,d0          -L\n
sub.w *,d0            --   --   --   --   A-   --   A-   --   --   --   A-   --\n
sub.w d0,*                      --   --   A-   --   A-   --   --\n
suba.w *,a1           --   --   --   --   A-   --   A-   --   --   --   A-   --\n
sub.w #1,*            --        --   --   --   --   --   --   --\n
subq.w #1,*           --   --   --   --   A-   --   A-   --   --\n
subx.w *,*            --                  A-\n
tst.w *               --        --   --   A-   --   A-   --   --\n
add.l *,d0            --   --   -L   -L   AL   -L   AL   -L   -L   -L   AL   --\n
add.l d0,*                      --   --   A-   --   A-   --   --\n
adda.l *,a1           --   --   -L   -L   AL   -L   AL   -L   -L   -L   AL   --\n
add.l #1,*            --        --   --   --   --   --   --   --\n
addq.l #1,*           --   --   --   --   A-   --   A-   --   --\n
addx.l *,*            --                  A-\n
and.l *,d0            --        -L   -L   AL   -L   AL   -L   -L   -L   AL   --\n
and.l d0,*                      --   --   A-   --   A-   --   --\n
and.l #1,*            --        --   --   --   --   --   --   --\n
asl.l #7,d0           -L\n
asl.l d0,d0           --\n
asr.l #7,d0           -L\n
asr.l d0,d0           --\n
clr.l *               -L        --   --   A-   --   A-   --   --\n
cmp.l *,d0            -L   -L   -L   -L   AL   -L   AL   -L   -L   -L   AL   -L\n
cmpa.l *,a1           -L   -L   -L   -L   AL   -L   AL   -L   -L   -L   AL   -L\n
cmp.l #1,*            -L        --   --   --   --   --   --   --\n
eor.l d0,*            --        --   --   A-   --   A-   --   --\n
eor.l #1,*            --        --   --   --   --   --   --   --\n
lsl.l #7,d0           -L\n
lsl.l d0,d0           --\n
lsr.l #7,d0           -L\n
lsr.l d0,d0           --\n
move.l *,d0           --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,a1           --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,(a1)         --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,(a1)+        --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,-(a1)        --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,24(a1)       --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,20(a1,d0.l)  A-   A-   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,$200.l       --   --   --   --   A-   --   A-   --   --   --   A-   --\n
move.l *,scratchpad   --   --   --   --   A-   --   A-   --   --   --   A-   --\n
movem.l *,d0-d3                 --   --        --   --   --   --\n
movem.l d0-d3,*                 --        --   --   --   --   --\n
movep.l d0,4(a1)      --\n
movep.l 4(a0),d0      --\n
neg.l *               -L        --   --   A-   --   A-   --   --\n
negx.l *              -L        --   --   A-   --   A-   --   --\n
not.l *               -L        --   --   A-   --   A-   --   --\n
or.l *,d0             --        -L   -L   AL   -L   AL   -L   -L   -L   AL   --\n
or.l d0,*                       --   --   A-   --   A-   --   --\n
or.l #1,*             --        --   --   --   --   --   --   --\n
rol.l #7,d0           -L\n
rol.l d0,d0           --\n
ror.l #7,d0           -L\n
ror.l d0,d0           --\n
roxl.l #7,d0          -L\n
roxl.l d0,d0          --\n
roxr.l #7,d0          -L\n
roxr.l d0,d0          --\n
sub.l *,d0            --   --   -L   -L   AL   -L   AL   -L   -L   -L   AL   --\n
sub.l d0,*                      --   --   A-   --   A-   --   --\n
suba.l *,a1           --   --   -L   -L   AL   -L   AL   -L   -L   -L   AL   --\n
sub.l #1,*            --        --   --   --   --   --   --   --\n
subq.l #1,*           --   --   --   --   A-   --   A-   --   --\n
subx.l *,*            --                  A-\n
tst.l *               --        --   --   A-   --   A-   --   --\n
asl.w #1,*            --        --   --   A-   --   A-   --   --\n
asr.w #1,*            --        --   --   A-   --   A-   --   --\n
lsl.w #1,*            --        --   --   A-   --   A-   --   --\n
lsr.w #1,*            --        --   --   A-   --   A-   --   --\n
rol.w #1,*            --        --   --   A-   --   A-   --   --\n
ror.w #1,*            --        --   --   A-   --   A-   --   --\n
roxl.w #1,*           --        --   --   A-   --   A-   --   --\n
roxr.w #1,*           --        --   --   A-   --   A-   --   --\n
bchg #1,*             -L        --   --   --   --   --   --   --\n
bchg d0,*             -L        --   --   A-   --   A-   --   --\n
bset #1,*             -L        --   --   --   --   --   --   --\n
bset d0,*             -L        --   --   A-   --   A-   --   --\n
bclr #1,*             --        --   --   --   --   --   --   --\n
bclr d0,*             --        --   --   A-   --   A-   --   --\n
btst #1,*             -L        --   --   --   --   --   --   --\n
btst d0,*             -L        --   --   A-   --   A-   --   --\n
pea *                           --             --   A-   --   --   --   A-\n
lea *,a1                        --             --   A-   --   --   --   A-\n
link a0,#4            --\n
unlk a0               --\n
mulu *,d0             --        -L   -L   AL   --   A-   --   -L   -L   AL   --\n
muls *,d0             -L        -L   -L   AL   -L   AL   -L   -L   -L   AL   -L\n
abcd *,*              -L                  A-\n
nbcd *                -L        --   --   A-   --   A-   --   --\n
sbcd *,*              -L                  A-\n
st *                  -L        --   --   A-   --   A-   --   --\n
tas *                 --        --   --   A-   --   A-   --   --\n
moveq #0,d0           --\n
exg d0,d1             -L\n
ext.w d0              --\n
ext.l d0              --\n
swap d0               --\n
nop                   --\n
move.w sr,*           -L        --   --   A-   --   A-   --   --\n
move.w *,ccr          --        --   --   A-   --   A-   --   --   --   A-   --\n
move.w #$2200,sr      --\n
andi #$2700,sr        --\n
ori #$2200,sr         --\n
eori #$0100,sr        --\n
";
*/
