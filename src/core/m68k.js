// timings: https://gist.github.com/cbmeeks/e759c7061d61ec4ac354a7df44a4a8f1

const ERRORIMMUNE_COMMENT = "\nIf this behavior was intended, just add the following comment: '; M68KWB_NOERROR' at the end of the line.\n";

const MAX_32 = (1 << 30);
const MAX_16 = (1 << 16);
const SIGN_BIT_8 = 0x80;
const SIGN_BIT_16 = 0x8000;
const SIGN_BIT_32 = 0x80000000;
const MASK_8BIT = 0xff;
const MASK_16BIT = 0xffff;
const MASK_32BIT = 0xffffffff;
const ALLOW_READ = 1;
const ALLOW_WRITE = 2;
const M68K_VBL_INTERRUPT = 1;

// TARGET PLATFORM API
var CPU_isCustomAdrs = null;
var CPU_setCustom_B = null;
var CPU_setCustom_W = null;
var CPU_setCustom_L = null;
var CPU_getCustom_B = null;
var CPU_getCustom_W = null;
var CPU_getCustom_L = null;
var CPU_CUSTOM_START = null;
var CPU_DBG_READ_ALLOW_START = -1;
var CPU_DBG_READ_ALLOW_END = -1;
var CPU_DBG_WRITE_ALLOW_START = 0;
var CPU_DBG_WRITE_ALLOW_END = 9999999;
var CPU_DBG_WRITE_FORBID_START = -1;
var CPU_DBG_WRITE_FORBID_END = -1;
var CPU_DBG_AFTERINSTR = null;
var CPU_An_RANGES = [
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1},
  {mode:0, min:-1, max:-1}
];
var CPU_LAST_INTERRUPT_TIME = 0;
var LAST_GETARG = [];
var LAST_SETARG = [];
var M68K_IP = 0;
var M68K_NEXTIP = 0;
var M68K_PREVIP = 0;
var M68K_CURLINE = null;
var M68K_lastBranches = new Uint32Array(1024);
var M68K_lastBranchIndex = 0;
var M68K_lastBranchesInterrupt = new Uint32Array(1024);
var M68K_lastBranchIndexInterrupt = 0;
var M68K_TRACINGERR = 'M68KWB_Tracing';
var M68K_INSIDETRYCATCH = false;
var M68K_CYCLES = 0;
var M68K_MINCYCLES = -1;
var M68K_MAXCYCLES = -1;
var M68K_INTERRUPT_COUNTER = 0;
var M68K_INTERRUPT_STATE = null;
var M68K_VBL_CALLBACK = null;
var M68K_HBL_CALLBACK = null;
var M68K_TICKS_PER_SECOND = 8000000;
var M68K_VECTORS_ZONE_SIZE = 0x500; // 0x466 needed for ST VBL counter
var M68K_TICKS_PER_FRAME = Math.floor(M68K_TICKS_PER_SECOND/50);
var M68K_FORCENEXTVBL = false;
var M68K_DEBUGNEXTLINE = false;
var M68K_DIVS_STAT = null;
var M68K_COLLECT_DIVS_STATS = false;

var M68K_EXECUTED = 0;
var M68K_LASTEXEC = new Array(16);

var setArgAllowPredec = true;
var getArgAllowPostInc = true;

function DisallowPrePost() {
  setArgAllowPredec = false;
  getArgAllowPostInc = false;  
}

function AllowPrePost() {
  setArgAllowPredec = true;
  getArgAllowPostInc = true;  
}

var CPU_CODE_SECTION = null;


function DREG(index,bits=32) {
  const mask = (1 << bits) - 1;
  return regs.d[index] & mask;
}

function AREG(index,bits=32) {
  const mask = (1 << bits) - 1;
  return regs.a[index] & mask;
}

// _fromIp = -1 ==> from interrupt, not from branching instruciton
function reportBranch(_fromIp) {
  if (M68K_INTERRUPT_STATE == null) {
    M68K_lastBranches[M68K_lastBranchIndex] = M68K_IP;
    M68K_lastBranchIndex = (M68K_lastBranchIndex + 1) & 1023;
  } else {
    M68K_lastBranchesInterrupt[M68K_lastBranchIndexInterrupt] = M68K_IP;
    M68K_lastBranchIndexInterrupt = (M68K_lastBranchIndexInterrupt + 1) & 1023;
  }
}

function castByte(v) {
  return (v & 0x80) ? (v - 0x100) : v;
}
function castWord(v) {
  return (v & 0x8000) ? (v - 0x10000) : v;
}
function castLong(v) {
  return (v & 0x80000000) ? (v - 0x100000000) : v;
}

function extByteToWord(v) {
  return (v & 0x80) ? (0xff00 | v) : v;
}
function extByte(v) {
  return (v & 0x80) ? ((0xffffff00 | v) >>> 0) : v;
}
function extWord(v) {
  return (v & 0x8000) ? ((0xffff0000 | v) >>> 0) : v;
}

function add32(a, b) {
  var r = a + b;
  return r > 0xffffffff ? r - 0x100000000 : r;
}

function sub32(a, b) {
  var r = a - b;
  return r < 0 ? r + 0x100000000 : r;
}


function checkSignedDouble(_v) {
  const n = Math.floor(_v);
  if ((n > (MAX_32 - 1)) || (n < -MAX_32)) {
    debugger;
    main_Alert("checkSignedDouble failed");
  }
}

function checkSignedWord(_v) {
  const n = Math.floor(_v);
  if ((n > (MAX_16 - 1)) || (n < -MAX_16)) {
    debugger;
    main_Alert("checkSignedWord failed");
  }
}

function checkUnsignedWord(_v) {
  const n = Math.floor(_v);
  if (n > (MAX_16 - 1)) {
    debugger;
    main_Alert("checkUnsignedWord failed");
  }
}


function regstruct() {
  // from: https://scriptedamigaemulator.net/sae/cpu.js
  this.a = new Uint32Array(8);
  this.d = new Uint32Array(8);

  for (let i = 0; i < 8; i++) {
    this.a[i] = 0xdeadbeef;
    this.d[i] = 0xdeadbeef;
  }

  this.pc = 0; //u32

  this.db = 0; //u16
  this.irc = 0, this.ir = 0; //u16

  this.usp = 0, this.isp = 0, this.msp = 0;

  this.t1 = false;
  this.t0 = false;
  this.s = false;
  this.m = false;
  this.x = false;
  this.n = false;
  this.z = false;
  this.v = false;
  this.c = false;
  this.sr = 0;
  this.stopped = false;
  this.halted = 0;
};

var regs = new regstruct();


var lockDataD = [null,null,null,null,null,null,null,null];
var lockDataA = [null,null,null,null,null,null,null,null];


function runtimeError68k(_e, _canSurvive = false) {
  const lineIndex = ASMBL_ADRSTOLINE[M68K_IP];
  let lineStr = null;
  if (lineIndex) {
    const ln = PARSER_lines[lineIndex] ;
    if (ln.filtered)
      lineStr = ln.filtered;
    if ((!ln.filtered) || (ln.filtered == "ILLEGAL")) {
      if (ln.jsString)
        lineStr = ln.jsString;  
    }
  }
    
  showHTMLError(_e);
  if (lineStr) {
    document.getElementById("errors").innerHTML += "<br>executing:\t" + lineStr;
    _e = "<br>executing: " + lineStr + "\n" + _e;
    _e += "<br>" + M68K_CURLINE.getFailString();
  }
  /* now that we have time machine and "where am I", this is not necessary
  _e += "<br>last executed lines (most recent first):";
  for (let i = 1; i <= 16; i++) {
    const l = M68K_LASTEXEC[(M68K_EXECUTED-i)%16];
    if (l) {
      if (l.jsString)
        _e += "<br>(JS) " + l.jsString + " - " + l.getFileLineStr();
      else
        _e += "<br>" + l.filtered + " - " + l.getFileLineStr();
    }
  }*/
  _e += "<br>";

  //main_Alert(_e, true);
  _e = _e.replaceAll("\n","<br>");
  debug(_e);
  if (_canSurvive)
    return;
  MACHINE.stop = true;
  //DEBUGGER_showContext();
  debugger;
}

function lock(_reg, _mask, _reason) {
  if (!_mask)
    _mask = 0xffffffff;
  _reg = _reg.toUpperCase();
  let reg = registerFromName(_reg);
  if (!reg) {
    runtimeError68k('lock: bad register name: ' + _reg, true);
    return;
  }

  let data = null;
  if (reg.tab == regs.a)
    data = lockDataA;
  else
    data = lockDataD;

  if (data[reg.ind] && data[reg.ind].source != 'debugger') {
    runtimeError68k(_reg + ' already locked', true);
  }

  data[reg.ind] = { val: reg.tab[reg.ind] & _mask, mask: _mask, reason: _reason, interrupt: M68K_INTERRUPT_STATE};
}

/*
_mode : 0 ==> not active
_mode : 1 ==> test address register every time it changes
_mode : 2 ==> test address register only when reading or writing memory with (An)
_mode is a mask, can be 0,1,2,3. Though, 1 will always trigger before 2 so 3 is not different from 1.
*/
function DBG_setAnRange(_mode, _index, _min, _max) {
  CPU_An_RANGES[_index].mode = _mode;
  CPU_An_RANGES[_index].min = _min;
  CPU_An_RANGES[_index].max = _max;
}

function DBG_removeAnRange(_index) {
  CPU_An_RANGES[_index].min = -1;
}


function checklocks(_line = null) {
  if (CPU_DBG_AFTERINSTR) {
    if (_line && (!_line.isErrorImmune))
      eval(CPU_DBG_AFTERINSTR);
  }
  for (let i = 0; i < 8; i++) {
    if ((CPU_An_RANGES[i].mode&1) && (CPU_An_RANGES[i].min >= 0) && _line && !_line.isErrorImmune && !DebugChecks.off.ranges) {
      if (
        (_line.arg1 && _line.arg1.tab == regs.a && _line.arg1.ind == i) ||
        (_line.arg2 && _line.arg2.tab == regs.a && _line.arg2.ind == i)
        ){
        if (regs.a[i] < CPU_An_RANGES[i].min) {
          DebugChecks.found.push("Range check failed for A"+i+" : " + (CPU_An_RANGES[i].min - regs.a[i]) + " bytes underflow");
        }
        if (regs.a[i] >= CPU_An_RANGES[i].max) {
          DebugChecks.found.push("Range check failed for A"+i+ " : " + (regs.a[i]-CPU_An_RANGES[i].max) + " bytes overflow");
        }
      }
    }
  }
  DebugChecks.afterInstruction(_line);
}

function unlock(_reg, _check = true) {
  _reg = _reg.toUpperCase();
  let reg = registerFromName(_reg);
  if (!reg) {
    runtimeError68k('unlock: bad register name: ' + _reg, true);
    return;
  }

  let clrTab = null;
  if (reg.tab == regs.a) clrTab = lockDataA; else clrTab = lockDataD;

  if (_check) {
    if (clrTab[reg.ind] == null)
      runtimeError68k("can't unlock " + _reg + " : register is not locked", true);
  }
  clrTab[reg.ind] = null;
}

/*-----------------------------------------------------------------------*/
/* Condition codes */

function flgAdd(S, D, R, m, isADDX) { /* ADD, ADDI, ADDQ, ADDX */
  var Sn = (S & m) != 0;
  var Dn = (D & m) != 0;
  var Rn = (R & m) != 0;
  regs.v = (Sn && Dn && !Rn) || (!Sn && !Dn && Rn);
  regs.c = (Sn && Dn) || (!Rn && Dn) || (Sn && !Rn);
  regs.x = regs.c;
  regs.n = Rn;
  if (isADDX) {
    if (R != 0)
      regs.z = false;
  } else
    regs.z = R == 0;
}

function flgSub(S, D, R, m, isSUBX) { /* SUB, SUBI, SUBQ, SUBX */
  var Sn = (S & m) != 0;
  var Dn = (D & m) != 0;
  var Rn = (R & m) != 0;
  regs.v = (!Sn && Dn && !Rn) || (Sn && !Dn && Rn);
  regs.c = (Sn && !Dn) || (Rn && !Dn) || (Sn && Rn);
  regs.x = regs.c;
  regs.n = Rn;
  if (isSUBX) {
    if (R != 0)
      regs.z = false;
  } else
    regs.z = R == 0;
}

function flgCmp(S, D, R, m) { /* CAS, CAS2, CMP, CMPA, CMPI, CMPM */
  var Sn = (S & m) != 0;
  var Dn = (D & m) != 0;
  var Rn = (R & m) != 0;
  regs.v = (!Sn && Dn && !Rn) || (Sn && !Dn && Rn);
  regs.c = (Sn && !Dn) || (Rn && !Dn) || (Sn && Rn);
  regs.n = Rn;
  regs.z = R == 0;
}

function flgNeg(D, R, m, isNEGX) { /* NEG, NEGX */
  var Dn = (D & m) != 0;
  var Rn = (R & m) != 0;
  regs.v = Dn && Rn;
  regs.c = Dn || Rn;
  regs.x = regs.c;
  regs.n = Rn;
  if (isNEGX) {
    if (R != 0)
      regs.z = false;
  } else
    regs.z = R == 0;
}

function flgLogical(R, m) { /* AND ANDI OR ORI EOR EORI MOVE MOVEQ EXT NOT TST */
  regs.n = (R & m) != 0;
  regs.z = R == 0;
  regs.v = regs.c = false;
}

/*-----------------------------------------------------------------------*/
/* Bit Manipulation */

function I_BCHG_32(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 31;
  let d = getArg(_instr.arg2, 4, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d ^ m) >>> 0;
  setArg(_instr.arg2, r, 4, false);
  return null;
}

function I_BCHG_16(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 15;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 2, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d ^ m) >>> 0;
  setArg(_instr.arg2, r, 2, false);
  AllowPrePost();
  return null;
}

function I_BCHG_8(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 7;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 1, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d ^ m) >>> 0;
  setArg(_instr.arg2, r, 1, false);
  AllowPrePost();
  return null;
}

function I_BCLR_32(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 31;
  let d = getArg(_instr.arg2, 4, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d & ~m) >>> 0;
  setArg(_instr.arg2, r, 4, false);
  return null;
}

function I_BCLR_16(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 15;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 2, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d & ~m) >>> 0;
  setArg(_instr.arg2, r, 2, false);
  AllowPrePost();
  return null;
}

function I_BCLR_8(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 7;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 1, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d & ~m) >>> 0;
  setArg(_instr.arg2, r, 1, false);
  AllowPrePost();
  return null;
}

function I_BSET_32(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 31;
  let d = getArg(_instr.arg2, 4, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d | m) >>> 0;
  setArg(_instr.arg2, r, 4, false);
  return null;
}

function I_BSET_16(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 15;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 2, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d | m) >>> 0;
  setArg(_instr.arg2, r, 2, false);
  AllowPrePost();
  return null;
}

function I_BSET_8(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 7;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 1, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  var r = (d | m) >>> 0;
  setArg(_instr.arg2, r, 1, false);
  AllowPrePost();
  return null;
}

function I_BTST_32(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 31;
  let d = getArg(_instr.arg2, 4, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  return null;
}

function I_BTST_8(_instr) {
  let s = getArg(_instr.arg1, 1, false).value & 7;
  let d = getArg(_instr.arg2, 1, false).value;
  var m = (1 << s) >>> 0;
  regs.z = (d & m) == 0;
  return null;
}

function I_NOT_32(_instr) {
  DisallowPrePost();
  let a = getArg(_instr.arg1, 4, false).value;
  var r = ~a >>> 0;
  flgLogical(r, SIGN_BIT_32);
  setArg(_instr.arg1, r, 4, false);
  AllowPrePost();
  return null;
}
function I_NOT_16(_instr) {
  DisallowPrePost();
  let a = getArg(_instr.arg1, 2, false).value;
  var r = ~a >>> 0;
  flgLogical(r & 0xffff, SIGN_BIT_16);
  setArg(_instr.arg1, r, 2, false);
  AllowPrePost();
  return null;
}
function I_NOT_8(_instr) {
  DisallowPrePost();
  let a = getArg(_instr.arg1, 1, false).value;
  var r = ~a >>> 0;
  flgLogical(r & 0xff, SIGN_BIT_8);
  setArg(_instr.arg1, r, 1, false);
  AllowPrePost();
  return null;
}

/*-----------------------------------------------------------------------*/
/*  Integer Arithmetic - Extended */

function I_ADDX_32(_instr) {
  let s = getArg(_instr.arg1, 4, false).value;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 4, false).value;
  var r = s + d + (regs.x ? 1 : 0); if (r > 0xffffffff) r -= 0x100000000;
  setArg(_instr.arg2, r, 4, false);
  flgAdd(s, d, r, 0x80000000, true);
  AllowPrePost();
  return null;
}

function I_ADDX_16(_instr) {
  let s = getArg(_instr.arg1, 2, false).value;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 2, false).value;
  var r = s + d + (regs.x ? 1 : 0); if (r > 0xffff) r -= 0x10000;
  setArg(_instr.arg2, r, 2, false);
  flgAdd(s, d, r, 0x8000, true);
  AllowPrePost();
  return null;
}

function I_ADDX_8(_instr) {
  let s = getArg(_instr.arg1, 1, false).value;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 1, false).value;
  var r = s + d + (regs.x ? 1 : 0); if (r > 0xff) r -= 0x100;
  setArg(_instr.arg2, r, 1, false);
  flgAdd(s, d, r, 0x80, true);
  AllowPrePost();
  return null;
}







function I_SUBX_32(_instr) {
  let s = getArg(_instr.arg1, 4, false).value;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 4, false).value;
  var r = d - s - (regs.x ? 1 : 0); if (r < 0) r += 0x100000000;
  setArg(_instr.arg2, r, 4, false);
  flgSub(s, d, r, 0x80000000, true);
  AllowPrePost();
  return null;
}

function I_SUBX_16(_instr) {
  let s = getArg(_instr.arg1, 2, false).value;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 2, false).value;
  var r = d - s - (regs.x ? 1 : 0); if (r < 0) r += 0x10000;
  setArg(_instr.arg2, r, 2, false);
  flgSub(s, d, r, 0x8000, true);
  AllowPrePost();
  return null;
}

function I_SUBX_8(_instr) {
  let s = getArg(_instr.arg1, 1, false).value;
  DisallowPrePost();
  let d = getArg(_instr.arg2, 1, false).value;
  var r = d - s - (regs.x ? 1 : 0); if (r < 0) r += 0x100;
  setArg(_instr.arg2, r, 1, false);
  flgSub(s, d, r, 0x80, true);
  AllowPrePost();
  return null;
}

function I_NEGX_32(_instr) {
  DisallowPrePost();
  let _source = _instr.arg1;
  let d = getArg(_source, 4, false).value;
  let r = 0 - d - (regs.x ? 1 : 0); if (r < 0) r += 0x100000000;
  setArg(_source, r, 4, false);
  flgNeg(d, r, 0x80000000, true);
  AllowPrePost();
  return null;
}

function I_NEGX_16(_instr) {
  DisallowPrePost();
  let _source = _instr.arg1;
  let d = getArg(_source, 2, false).value;
  let r = 0 - d - (regs.x ? 1 : 0); if (r < 0) r += 0x10000;
  setArg(_source, r, 2, false);
  flgNeg(d, r, 0x8000, true);
  AllowPrePost();
  return null;
}

function I_NEGX_8(_instr) {
  DisallowPrePost();
  let _source = _instr.arg1;
  let d = getArg(_source, 1, false).value;
  let r = 0 - d - (regs.x ? 1 : 0); if (r < 0) r += 0x100;
  setArg(_source, r, 1, false);
  flgNeg(d, r, 0x80, true);
  AllowPrePost();
  return null;
}













// All shifts and rotations. _v: value (unsigned), _n: number of bits (0..63), _bits: size of the value (8, 16 or 32)
// They return the new value, and set the flags. X is not changed when _n is 0
function I_ASL(_v, _n, _bits) {
  const mask = _bits == 32 ? 0xffffffff : (1 << _bits) - 1;
  regs.v = false;
  regs.c = false;
  if (_n) {
    regs.x = regs.c = _n <= _bits && ((_v >>> (_bits - _n)) & 1) != 0;
    if (_n >= _bits) {
      regs.v = _v != 0;
      _v = 0;
    } else { // V: the sign changed at any time
      const lost = _v >>> (_bits - 1 - _n);
      regs.v = lost != 0 && lost != (_n == 31 ? 0xffffffff : (1 << (_n + 1)) - 1);
      _v = ((_v << _n) & mask) >>> 0;
    }
  }
  return flgShift(_v, _bits);
}

function I_LSL(_v, _n, _bits) {
  _v = I_ASL(_v, _n, _bits);
  regs.v = false;
  return _v;
}

function I_LSR(_v, _n, _bits) {
  regs.v = false;
  regs.c = false;
  if (_n) {
    regs.x = regs.c = _n <= _bits && ((_v >>> (_n - 1)) & 1) != 0;
    _v = _n >= _bits ? 0 : _v >>> _n;
  }
  return flgShift(_v, _bits);
}

function I_ASR(_v, _n, _bits) {
  const signed = (_v << (32 - _bits)) >> (32 - _bits);
  regs.v = false;
  regs.c = false;
  if (_n) {
    regs.x = regs.c = ((signed >> Math.min(_n - 1, 31)) & 1) != 0;
    _v = ((signed >> Math.min(_n, 31)) & (_bits == 32 ? 0xffffffff : (1 << _bits) - 1)) >>> 0;
  }
  return flgShift(_v, _bits);
}

function I_ROL(_v, _n, _bits) {
  const k = _n % _bits;
  if (k) _v = (((_v << k) | (_v >>> (_bits - k))) & (_bits == 32 ? 0xffffffff : (1 << _bits) - 1)) >>> 0;
  regs.v = false;
  regs.c = _n != 0 && (_v & 1) != 0;
  return flgShift(_v, _bits);
}

function I_ROR(_v, _n, _bits) {
  const k = _n % _bits;
  if (k) _v = (((_v >>> k) | (_v << (_bits - k))) & (_bits == 32 ? 0xffffffff : (1 << _bits) - 1)) >>> 0;
  regs.v = false;
  regs.c = _n != 0 && ((_v >>> (_bits - 1)) & 1) != 0;
  return flgShift(_v, _bits);
}

function I_ROXL(_v, _n, _bits) {
  const mask = _bits == 32 ? 0xffffffff : (1 << _bits) - 1;
  let x = regs.x ? 1 : 0;
  for (let k = _n % (_bits + 1); k > 0; k--) {
    const out = (_v >>> (_bits - 1)) & 1;
    _v = (((_v << 1) | x) & mask) >>> 0;
    x = out;
  }
  regs.v = false;
  regs.x = regs.c = x != 0;
  return flgShift(_v, _bits);
}

function I_ROXR(_v, _n, _bits) {
  let x = regs.x ? 1 : 0;
  for (let k = _n % (_bits + 1); k > 0; k--) {
    const out = _v & 1;
    _v = ((_v >>> 1) | (x << (_bits - 1))) >>> 0;
    x = out;
  }
  regs.v = false;
  regs.x = regs.c = x != 0;
  return flgShift(_v, _bits);
}

function flgShift(_v, _bits) {
  regs.n = ((_v >>> (_bits - 1)) & 1) != 0;
  regs.z = _v == 0;
  return _v;
}

function shift(_instr, _func) {
  if (!_instr.arg2) { // memory, one bit
    DisallowPrePost();
    const v = getArg(_instr.arg1, 2, false).value;
    setArg(_instr.arg1, _func(v, 1, 16), 2, false);
    AllowPrePost();
    return null;
  }
  const n = getArg(_instr.arg1, 1, false).value & 63;
  const dst = _instr.arg2;
  const v = dst.tab[dst.ind];
  switch (_instr.instrSize) {
    case 1: dst.tab[dst.ind] = (v & 0xffffff00) | _func(v & 0xff, n, 8); break;
    case 2: dst.tab[dst.ind] = (v & 0xffff0000) | _func(v & 0xffff, n, 16); break;
    case 4: dst.tab[dst.ind] = _func(v, n, 32); break;
    default: return 'unknown instruction';
  }
  if (DEBUGGER_tracing) LAST_SETARG.push({arg:dst, val:dst.tab[dst.ind]});
  return null;
}

function ASL(_instr) { return shift(_instr, I_ASL); }
function ASR(_instr) { return shift(_instr, I_ASR); }
function LSL(_instr) { return shift(_instr, I_LSL); }
function LSR(_instr) { return shift(_instr, I_LSR); }
function ROL(_instr) { return shift(_instr, I_ROL); }
function ROR(_instr) { return shift(_instr, I_ROR); }
function ROXL(_instr) { return shift(_instr, I_ROXL); }
function ROXR(_instr) { return shift(_instr, I_ROXR); }

function I_SWAP(_instr) {
  const arg = _instr.arg1;
  var d = arg.tab[arg.ind];
  var r = (((d & 0xffff) << 16) | (d >>> 16)) >>> 0;
  arg.tab[arg.ind] = r;
  regs.n = (r & 0x80000000) != 0;
  regs.z = r == 0;
  regs.v = regs.c = false;
  return null;
}

// MULS.w : 16x16 --> 32
function I_MULS(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;

  let src = getArg(_source, 2, true);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 2, true);
  if (dst.err) { return dst.err; }

  M68K_Cycles.onMul(src.value, true);
  var s = src.value;
  var d = dst.value;
  var sign = s ^ d;
  if (s & 0x8000) s = -s + 0x10000;
  if (d & 0x8000) d = -d + 0x10000;
  var r = s * d;
  if (r && (sign & 0x8000)) r = -r + 0x100000000;
 // if (r >= 1<<32) runtimeError68k("MULS overflow, result >= 1<<32");
 // else if (r <= -1<<32) runtimeError68k("MULS overflow, result <= -1<<32");
  setArg(_dest, r, 4, true);
  regs.n = (r & 0x80000000) != 0;
  regs.z = r == 0;
  regs.v = false;
  regs.c = false;
  return null;
}

// MULU.w : 16x16 --> 32
function I_MULU(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;

  let src = getArg(_source, 2, false);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 2, false);
  if (dst.err) { return dst.err; }

  M68K_Cycles.onMul(src.value, false);
  var s = src.value;
  var d = dst.value;
  var r = s * d;
  setArg(_dest, r, 4, false);
  regs.n = (r & 0x80000000) != 0;
  regs.z = r == 0;
  regs.v = false;
  regs.c = false;
  return null;
}

function onDivision(_dividend, _divisor) {
  if (!M68K_DIVS_STAT) {
    M68K_DIVS_STAT = {
    minDividend : _dividend,
    maxDividend : _dividend,
    minDivisor : _divisor,
    maxDivisor : _divisor,
    };
  } else {
    M68K_DIVS_STAT.minDividend = Math.min(M68K_DIVS_STAT.minDividend, _dividend);
    M68K_DIVS_STAT.maxDividend = Math.max(M68K_DIVS_STAT.maxDividend, _dividend);
    M68K_DIVS_STAT.minDivisor = Math.min(M68K_DIVS_STAT.minDivisor, _divisor);
    M68K_DIVS_STAT.maxDivisor = Math.max(M68K_DIVS_STAT.maxDivisor, _divisor);
  }
}

// _dest.l / _source.w
// must check if result fits in a word or raise error
// _e : non-blocking errors are allowed
function I_DIVS(_source, _dest, _e) {
  checkSignedWord(_source);
  checkSignedDouble(_dest);

  var s = TOOLS.toInt16(_source);

  regs.c = false;
  if (s == 0) {
    runtimeError68k("DIVISION BY 0");
    return 0;
  } else {   
    var d = Math.floor(_dest);
    if (M68K_COLLECT_DIVS_STATS) onDivision(d, s);
    let quo = d / s;
    if (quo < 0) quo = Math.ceil(quo);
    else quo = Math.floor(quo);

    regs.v = false;
    if ((quo < -32768) || (quo > 32767)) {
      regs.v = true;
      if (CPU_CONFIG.check_div_overflow && _e) {
        runtimeError68k("DIVISION OVERFLOW: " + Math.floor(d) + " / " + Math.floor(s) + " = "  + quo + ERRORIMMUNE_COMMENT, true);
      }
      return _dest; // the register is not changed
    }
    var rem = d % s; // same sign as the dividend
    let uquo = new Uint16Array(1);
    uquo[0] = quo;
    _dest = ((rem & 0xffff) << 16) | uquo[0];
    regs.z = quo == 0;
    regs.n = quo < 0;
  }
  return _dest;
}

// _e : non-blocking errors are allowed
function I_DIVU(_source, _dest, _e = true) {
  checkUnsignedWord(_source);

  var s = Math.floor(_source) & 0xffff;

  regs.c = false;
  if (s == 0) {
    runtimeError68k("DIVISION BY 0");
    return 0;
  } else {
    var d = Math.floor(_dest) >>> 0;
    if (M68K_COLLECT_DIVS_STATS) onDivision(d, s);
    var quo = (d / s) >>> 0;
    regs.v = false;
    if (quo > 0xffff) {
      regs.v = true;
      if (CPU_CONFIG.check_div_overflow && _e) {
        runtimeError68k("DIVISION OVERFLOW: " + Math.floor(d) + " / " + Math.floor(s) + " = "  + quo + ERRORIMMUNE_COMMENT, true);
      }
    } else {
      var rem = d % s;
      _dest = (rem << 16) | quo;
      regs.z = quo == 0;
      regs.n = (quo & 0x8000) != 0;
    }
    return _dest;
  }
}







function I_ADD_8(_src, _dst) {
  var s = _src & 0xff;
  var d = _dst & 0xff;
  var r = s + d; if (r > 0xff) r -= 0x100;
  _dst = (_dst & 0xffffff00) | r;
  flgAdd(s, d, r, 0x80, false);
  return _dst;
}

function I_ADD_16(_src, _dst) {
  var s = _src & 0xffff;
  var d = _dst & 0xffff;
  var r = s + d; if (r > 0xffff) r -= 0x10000;
  _dst = (_dst & 0xffff0000) | r;
  flgAdd(s, d, r, 0x8000, false);
  return _dst;
}

function I_ADD_32(_src, _dst) {
  var s = _src;
  var d = _dst;
  var r = s + d; if (r > 0xffffffff) r -= 0x100000000;
  _dst = r;
  flgAdd(s, d, r, 0x80000000, false);
  return _dst;
}

function I_ADDA_32(_src, _dst) {
  var s = _src;
  var d = _dst;
  var r = s + d; if (r > 0xffffffff) r -= 0x100000000;
  _dst = r;
  return _dst;
}

function I_ADDA_16(_src, _dst) {
  var s = _src & 0xffff;
  s  = extWord(s);
  var d = _dst;
  var r = s + d; if (r > 0xffffffff) r -= 0x100000000;
  _dst = r;
  return _dst;
}

function I_SUB_8(_src, _dst) {
  var s = _src & 0xff;
  var d = _dst & 0xff;
  var r = d - s; if (r < 0) r += 0x100;
  _dst = (_dst & 0xffffff00) | r;
  flgSub(s, d, r, 0x80, false);
  return _dst;
}

function I_SUB_16(_src, _dst) {
  var s = _src & 0xffff;
  var d = _dst & 0xffff;
  var r = d - s; if (r < 0) r += 0x10000;
  _dst = (_dst & 0xffff0000) | r;
  flgSub(s, d, r, 0x8000, false);
  return _dst;
}

function I_SUB_32(_src, _dst) {
  var s = _src;
  var d = _dst;
  var r = d - s; if (r < 0) r += 0x100000000;
  _dst = r;
  flgSub(s, d, r, 0x80000000, false);
  return _dst;
}

function I_NEG_8(_src) {
  var d = _src & 0xff;
  var r = 0 - d; if (r < 0) r += 0x100;
  _src = (_src & 0xffffff00) | r;
  flgNeg(d, r, 0x80, false);
  return _src;
}

function I_NEG_16(_src) {
  var d = _src & 0xffff;
  var r = 0 - d; if (r < 0) r += 0x10000;
  _src = (_src & 0xffff0000) | r;
  flgNeg(d, r, 0x8000, false);
  return _src;
}

function I_NEG_32(_src) {
  var d = _src;
  var r = 0 - d; if (r < 0) r += 0x100000000;
  _src = r;
  flgNeg(d, r, 0x80000000, false);
  return _src;
}

function I_CMP_32(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let src = getArg(_source, 4, true);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 4, true);
  if (dst.err) { return dst.err; }

  var s = src.value;
  var d = dst.value;
  var r = d - s; if (r < 0) r += 0x100000000;
  flgCmp(s, d, r, 0x80000000);
  return ret;
}

function I_CMP_16(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let src = getArg(_source, 2, true);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 2, true);
  if (dst.err) { return dst.err; }

  var s = src.value;
  var d = dst.value;
  var r = d - s; if (r < 0) r += 0x10000;
  flgCmp(s, d, r, 0x8000);
  return ret;
}

function I_CMP_8(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let src = getArg(_source, 1, true);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 1, true);
  if (dst.err) { return dst.err; }

  var s = src.value;
  var d = dst.value;
  var r = d - s; if (r < 0) r += 0x100;
  flgCmp(s, d, r, 0x80);
  return ret;
}


function I_AND_32(_src, _dst) {
  var s = _src & 0xffffffff;
  var d = _dst & 0xffffffff;
  var r = s & d;
  d = r;
  flgLogical(r, SIGN_BIT_32);
  return d;
}

function I_AND_16(_src, _dst) {
  var s = _src & 0xffff;
  var d = _dst & 0xffff;
  var r = s & d;
  d = (d & 0xffff0000) | r;
  flgLogical(r, SIGN_BIT_16);
  return d;
}

function I_AND_8(_src, _dst) {
  var s = _src & 0xff;
  var d = _dst & 0xff;
  var r = s & d;
  d = (d & 0xffffff00) | r;
  flgLogical(r, SIGN_BIT_8);
  return d;
}

function I_OR_32(_src, _dst) {
  var s = _src & 0xffffffff;
  var d = _dst & 0xffffffff;
  var r = s | d;
  d = r;
  flgLogical(r, SIGN_BIT_32);
  return d;
}

function I_OR_16(_src, _dst) {
  var s = _src & 0xffff;
  var d = _dst & 0xffff;
  var r = s | d;
  d = (d & 0xffff0000) | r;
  flgLogical(r, SIGN_BIT_16);
  return d;
}

function I_OR_8(_src, _dst) {
  var s = _src & 0xff;
  var d = _dst & 0xff;
  var r = s | d;
  d = (d & 0xffffff00) | r;
  flgLogical(r, SIGN_BIT_8);
  return d;
}


function I_EOR_32(_src, _dst) {
  var s = _src & 0xffffffff;
  var d = _dst & 0xffffffff;
  var r = s ^ d;
  d = r;
  flgLogical(r, SIGN_BIT_32);
  return d;
}

function I_EOR_16(_src, _dst) {
  var s = _src & 0xffff;
  var d = _dst & 0xffff;
  var r = s ^ d;
  d = (d & 0xffff0000) | r;
  flgLogical(r, SIGN_BIT_16);
  return d;
}

function I_EOR_8(_src, _dst) {
  var s = _src & 0xff;
  var d = _dst & 0xff;
  var r = s ^ d;
  d = (d & 0xffffff00) | r;
  flgLogical(r, SIGN_BIT_8);
  return d;
}


function I_EXT_16(_tab, _ind) {
  var d = _tab[_ind] & 0xff;
  var r = (d & 0x80) ? 0xff00 | d : d;
  flgLogical(r, 0x8000);
  _tab[_ind] = (_tab[_ind] & 0xffff0000) | r;
}

function I_EXT_32(_tab, _ind) {
  var d = _tab[_ind] & 0xffff;
  var r = (d & 0x8000) ? ((0xffff0000 | d) >>> 0) : d;
  d = r;
  flgLogical(r, 0x80000000);
  _tab[_ind] = d;
}

function I_TST_8(_dst) {
  var d = getArg(_dst, 1, false).value;
  flgLogical(d, SIGN_BIT_8);
}
function I_TST_16(_dst) {
  var d = getArg(_dst, 2, false).value;
  flgLogical(d, SIGN_BIT_16);
}

function I_TST_32(_dst) {
  var d = getArg(_dst, 4, false).value;
  flgLogical(d, SIGN_BIT_32);
}


function I_MOVEP_32(_instr) {
  let _source = _instr.arg1;
  let a = getEffectiveAddressFromArg(_instr.arg2);

  let src = getArg(_source, 4, true);
  if (src.err) { return src.err; }

  var s = src.value;

  DEBUGGER_lastWrittenAdrs = a;
  MACHINE.chkMem(a, 6, ALLOW_WRITE, s, true);
  MACHINE.ram[a] = (s >>> 24) & 0xff;
  MACHINE.ram[a + 2] = (s >>> 16) & 0xff;
  MACHINE.ram[a + 4] = (s >>> 8) & 0xff;
  MACHINE.ram[a + 6] = s & 0xff;
  return null;
}


function I_MOVEP_16(_instr) {
  let _source = _instr.arg1;
  let a = getEffectiveAddressFromArg(_instr.arg2);

  let src = getArg(_source, 2, true);
  if (src.err) { return src.err; }

  var s = src.value;

  DEBUGGER_lastWrittenAdrs = a;
  MACHINE.chkMem(a, 2, ALLOW_WRITE, s, true);
  MACHINE.ram[a] = (s >>> 8) & 0xff;
  MACHINE.ram[a + 2] = s & 0xff;
  return null;
}


// value of the index register, e.g: d0.w in (a0,d0.w) or label(pc,d0.w)
function getIndexValue(_arg) {
  const v = _arg.indTab[_arg.indInd];
  if (_arg.indLong) return v | 0;
  return castWord(v & 0xffff);
}

function getArg(_arg, _size, _signed, _isLEA = false, _memOfs = 0) {
  //if (_signed)
    //debugger; // at this stage, everything should be unsigned. decoding of signed/unsigned should be in calling instruction
  let ret = {};
  let mask = 0;
  switch (_size) {
    case 1: mask = MASK_8BIT; break;
    case 2: mask = MASK_16BIT; break;
    case 4: mask = MASK_32BIT; break;
    default: main_Alert('let Soundy know: m68k.js, getArg, wrong mask'); break;
  }
  if (_arg.type == 'imm') _isLEA = true;

  if (_isLEA && (!isNaN(_arg.isLabelIndex))) {
    const label = CODERPARSER_SINGLETON.labels[_arg.isLabelIndex];
    if (label.dcData != null)
      ret.value = label.dcData & mask;
    else if (label.codeSectionOfs != null) {
      ret.value = label.codeSectionOfs & mask;
    }
    else runtimeError68k("could not solve arg address (label not found?)");
    if (DEBUGGER_tracing) LAST_GETARG.push({arg:"error", val:0});
    return ret;
  }
  switch (_arg.type) {
    case 'reg': {
      ret.value = _arg.tab[_arg.ind] & mask;
    }
      break;
    case 'imm':
      ret.value = _arg.value & mask;
      break;
    case 'ind':
    case 'adrs': {
      let mem = NaN;
      let r = _arg // let r = registerFromName(_arg.reg);      
      if (_arg.predecrement) {
        if (r.tab == regs.a && r.ind == 7 && _size == 1)
          regs.a[7] -= 2; // sp must always be aligned
        else
          r.tab[r.ind] -= _size;
      }
      if (_arg.type == 'adrs')
        mem = _arg.value + _memOfs;
      else
        mem = r.tab[r.ind];
      if (_arg.disp) mem += _arg.disp;
      if (_arg.indReg) {
        mem += getIndexValue(_arg);
      }
      if (r.tab == regs.a && (CPU_An_RANGES[r.ind].mode&2)) DebugChecks.onRangeAccess(r.ind, mem, _size);
      ret.value = MACHINE.getRAMValue(mem,_size,false);      
      if (_arg.postincrement && getArgAllowPostInc) {
        if (r.tab == regs.a && r.ind == 7 && _size == 1)
          regs.a[7] += 2; // sp must always be aligned
        else
         r.tab[r.ind] += _size;
      }
    }
      break;
    default:
      if (!isNaN(_arg.isLabelIndex)) {
        ret.value = MACHINE.getRAMValue(CODERPARSER_SINGLETON.labels[_arg.isLabelIndex].dcData + _memOfs + (_arg.indReg ? getIndexValue(_arg) : 0), _size, false);
    if (DEBUGGER_tracing) LAST_GETARG.push({arg:_arg, val:ret.value});
        return ret;
      }
      debugger;
      ret.err = 'unknown adressing mode: ' + _arg.str;
      break;
  }

  if (DEBUGGER_tracing) LAST_GETARG.push({arg:_arg, val:ret.value});
  return ret;
}

function setArg(_arg, _value, _size, _signed, _ofs) {
  // if (_signed)
   // debugger; // at this stage, everything should be unsigned. decoding of signed/unsigned should be in calling instruction
  if (DEBUGGER_tracing) LAST_SETARG.push({arg:_arg, val:_value});
  let ret = {};
  let mask = 0;
  switch (_size) {
    case 1: mask = MASK_8BIT; break;
    case 2: mask = MASK_16BIT; break;
    case 4: mask = MASK_32BIT; break;
    default: main_Alert('let Soundy know: m68k.js, setArg, wrong mask'); break;
  }
  _value &= mask;
  ret.val = _value;
  switch (_arg.type) {
    case 'reg': {
      // if destination is an address register and the size is word, sign extend
      if (_arg.tab == regs.a && _size == 2) {
        const r = (_value & 0x8000) ? ((0xffff0000 | _value) >>> 0) : _value;
        _arg.tab[_arg.ind] = r;
      } else { // default case
        _arg.tab[_arg.ind] &= ~mask;
        _arg.tab[_arg.ind] |= _value;  
      }
    }
    break;
    case 'imm':
    case 'adrs': {
      let mem = _arg.value;
      if (_ofs)
        mem += _ofs;
      MACHINE.setRAMValue(_value, mem,_size);
    }
      break;
    case 'ind': {
      let r = _arg // let r = registerFromName(_arg.reg);
      if (_arg.predecrement && setArgAllowPredec) {
        if (r.tab == regs.a && r.ind == 7 && _size == 1)
          regs.a[7] -= 2; // sp must always be aligned
        else
          r.tab[r.ind] -= _size;
      }
      let mem = r.tab[r.ind];
      if (_arg.disp) mem += _arg.disp;
      if (_arg.indReg) {
        mem += getIndexValue(_arg);
      }
      if (_ofs)
        mem += _ofs;
      if (r.tab == regs.a && (CPU_An_RANGES[r.ind].mode&2)) DebugChecks.onRangeAccess(r.ind, mem, _size);
      MACHINE.setRAMValue(_value, mem,_size);      
      if (_arg.postincrement) {
        if (r.tab == regs.a && r.ind == 7 && _size == 1)
          regs.a[7] += 2; // sp must always be aligned
        else
          r.tab[r.ind] += _size;
      }
    }
      break;
    default:
      if (!isNaN(_arg.isLabelIndex)) {
        MACHINE.setRAMValue(_value, CODERPARSER_SINGLETON.labels[_arg.isLabelIndex].dcData, _size);
        return ret;
      }
      debugger;
      ret.err = 'unknown adressing mode: ' + _arg.str;
      break;
  }
  return ret;
}

function registerFromName(_n) {
  let ret = {};
  if (_n[0] == 'D')
    ret.tab = regs.d;
  else if (_n[0] == 'A')
    ret.tab = regs.a;
  else { ret.err = "bad register name, expected 'A' or 'D', but found: " + _n; return ret; }
  switch (_n[1]) {
    case '0': ret.ind = 0; break;
    case '1': ret.ind = 1; break;
    case '2': ret.ind = 2; break;
    case '3': ret.ind = 3; break;
    case '4': ret.ind = 4; break;
    case '5': ret.ind = 5; break;
    case '6': ret.ind = 6; break;
    case '7': ret.ind = 7; break;
    default: { ret.err = "bad register index, expected 0..7, but found: " + _n; return ret; }
  }
  return ret;
}


function DBG_reg(_name, _size, _signed) {
  _name = _name.toUpperCase();
  let r = registerFromName(_name);
  if (r.err) {
    return NaN;
  }
  let ret = r.tab[r.ind];
  switch (_size) {
    case 1: ret &= 0xff; break;
    case 2: ret &= 0xffff; break;
    default: break;
  }

  if (_signed) {
    switch (_size) {
      case 1: if (ret >= 128) ret = ret - 256; break;
      case 2: if (ret >= 32768) ret = ret - 65536; break;
      case 4: if (ret >= (1 << 31)) ret = ret - (1 << 32); break;
      default: break;
    }
  }

  return ret;
}

function getEffectiveAddressFromArg(_arg) {
  let base = 0;

  if (!isNaN(_arg.isLabelIndex)) { // label (memory address)
    const l = CODERPARSER_SINGLETON.labels[_arg.isLabelIndex];
    base = l.dcData;
    if (base == null) { // no data: it's a code label
      base = l.codeSectionOfs;
    }
  }
  else if (_arg.tab) // register
    base = _arg.tab[_arg.ind];
  else if (_arg.type == 'imm') // immediate address (constant)
    base = _arg.value; // trick to load constants such as 'lea CUSTOM,a6'
  else if (_arg.type == 'adrs')
    base = _arg.value;
  else {
    debugger;
    main_Alert("getEffectiveAddressFromArg: can't interpret agument: " + _arg.str);
    return null;
  }
  if (_arg.disp) // indirect addressing displacement
    base += _arg.disp;
  if (_arg.indReg) {
    base += getIndexValue(_arg);
  }
  return base;
}

function LEA(_instr) {
  let _dest = _instr.arg2;
  let dst = _dest // let dst = registerFromName(_dest.reg);

  let base = getEffectiveAddressFromArg(_instr.arg1);

  dst.tab[dst.ind] = base;

  return null;
}

function PEA(_instr) {
  let base = getEffectiveAddressFromArg(_instr.arg1);
  STACK_PUSH(base, 4);
  return null;
}

function MOVE_B(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let res = setArg(_dest, getArg(_source, 1, false).value, 1, false);
  if (res.err) return res.err;

  const isAdReg = (_dest.type == 'reg') && (_dest.tab == regs.a);
  if (!isAdReg) // flags not updated when writing to address register
    flgLogical(res.val, SIGN_BIT_8)
  return ret;
}

function MOVE_W(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let res = setArg(_dest, getArg(_source, 2, false).value, 2, false);
  if (res.err) return res.err;

  const isAdReg = (_dest.type == 'reg') && (_dest.tab == regs.a);
  if (!isAdReg) // flags not updated when writing to address register
    flgLogical(res.val, SIGN_BIT_16)
  return ret;
}

function MOVE_L(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let res = setArg(_dest, getArg(_source, 4, false, _source.isFetchingCodeLabel).value, 4, false);
  if (res.err) return res.err;

  const isAdReg = (_dest.type == 'reg') && (_dest.tab == regs.a);
  if (!isAdReg) // flags not updated when writing to address register
    flgLogical(res.val, SIGN_BIT_32)
  return ret;
}

function MOVEA_X(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;
  let val = getArg(_source, _instr.instrSize, false, _source.isFetchingCodeLabel).value;
  if (_instr.instrSize == 2) val = extWord(val); // does not change the flags
  _dest.tab[_dest.ind] = val;
 
  const isAdReg = (_dest.type == 'reg') && (_dest.tab == regs.a);
  if (!isAdReg) // flags not updated when writing to address register
    flgLogical(val, SIGN_BIT_32)
  return ret;
}

function DIVU(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let src = getArg(_source, 2, false);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 4, false);
  if (dst.err) { return dst.err; }

  M68K_Cycles.onDivu(dst.value, src.value);
  setArg(_dest, I_DIVU(src.value, dst.value, !_instr.isErrorImmune), 4, false);
  return ret;
}

function DIVS(_instr) {
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let ret = null;

  let src = getArg(_source, 2, true);
  if (src.err) { return src.err; }

  let dst = getArg(_dest, 4, true);
  if (dst.err) { return dst.err; }

  M68K_Cycles.onDivs(dst.value, src.value);
  setArg(_dest, I_DIVS(src.value, dst.value, !_instr.isErrorImmune), 4, true);
  return ret;
}

function MOVE(_instr) {
  switch (_instr.instrSize) {
    case 1: return MOVE_B(_instr);
    case 2: return MOVE_W(_instr);
    case 4: return MOVE_L(_instr);
    default: return { err: 'unknown instruction' };
  }
}

const MOVEM_VALUES = new Uint32Array(16);
function MOVEM(_instr) {
  if (_instr.instrSize < 2)
    return { err: 'movem size can be only .w or .l' };
  const size = _instr.instrSize;
  if (_instr.arg1.movem) { // registers ==> memory
    if (_instr.arg2.movem)
      return { err: "movem can't use registers lists both as source and destination" };
    const list = _instr.arg1.movem;
    const _dest = _instr.arg2;
    const count = list.length;
    const values = MOVEM_VALUES; // read before writing: the address register can be in the list
    for (let i = 0; i < count; i++) {
      values[i] = list[i].tab[list[i].ind];
      if (DEBUGGER_tracing) LAST_GETARG.push({arg:list[i], val:values[i]});
    }
    let destOfs = 0;
    for (let k = 0; k < count; k++) {
      const i = _dest.predecrement ? count - 1 - k : k; // store registers in reverse order when dest is predecremented (i.e., -(An))
      const res = setArg(_dest, values[i], size, false, destOfs);
      if (res.err) return res.err;
      // When a group of registers is transferred to or from memory (using an addressing mode other than pre-decrementing or postincrementing), the registers are transferred starting at the specified address and up through higher addresses.
      if (!_dest.predecrement) destOfs += size;
    }
    return null;
  }
  if (_instr.arg2.movem) { // memory ==> registers
    const _source = _instr.arg1;
    const list = _instr.arg2.movem;
    const count = list.length;
    const values = MOVEM_VALUES; // the registers of the address can be in the list: they are changed at the end
    const isInd = _source.type == 'ind' && _source.tab == regs.a;
    const base = isInd ? _source.tab[_source.ind] : 0;
    for (let i = 0; i < count; i++) {
      let val;
      if (isInd && !_source.postincrement) {
        _source.tab[_source.ind] = base + i * size;
        val = getArg(_source, size, false).value;
      } else
        val = getArg(_source, size, false, false, _source.postincrement ? 0 : i * size).value;
      // MOVEM.W sign-extends words when writing to data or address registers
      values[i] = size == 2 ? extWord(val) : val;
    }
    const end = isInd && _source.postincrement ? _source.tab[_source.ind] : base;
    if (isInd) _source.tab[_source.ind] = end;
    for (let i = 0; i < count; i++)
      list[i].tab[list[i].ind] = values[i];
    if (isInd && _source.postincrement) _source.tab[_source.ind] = end; // when it is in the list, the value read from memory is lost
    return null;
  }
  main_Alert("let Soundy know: fucked up movem");
  return null;
}




function ADD(_instr) {
  let ret = null;
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let size = _instr.instrSize;

  let src = getArg(_source, size, true);
  if (src.err) return src.err;

  let srcVal = src.value;

  // extend to 32 bits when destination is an address register
  if ((size == 2) && (_dest.tab == regs.a) && (_dest.type == 'reg')) {
    srcVal = extWord(srcVal);
    size = 4;
  }

  if ((_dest.type == 'reg') && (_dest.tab == regs.a)) { // address registers: the flags are not changed
    AllowPrePost();
    _dest.tab[_dest.ind] += srcVal;
    if (DEBUGGER_tracing) LAST_SETARG.push({arg:_dest, val:_dest.tab[_dest.ind]});
    return ret;
  }

  DisallowPrePost();
  let dst = getArg(_dest, size, true);
  if (dst.err) return dst.err;

  switch (size) {
    case 1: setArg(_dest, I_ADD_8(srcVal, dst.value), 1, true); break;
    case 2: setArg(_dest, I_ADD_16(srcVal, dst.value), 2, true); break;
    case 4: setArg(_dest, I_ADD_32(srcVal, dst.value), 4, true); break;
    default: return 'unknown instruction';
  }
  AllowPrePost();
  return ret;
}

function ADDA(_instr) {
  let ret = null;
  let _source = _instr.arg1;
  let _dest = _instr.arg2;

  let size = _instr.instrSize;
  let src = getArg(_source, size, true);
  if (src.err) return src.err;

  // extend to long if source is word and writing to address register
  if ((size == 2) && (_dest.tab == regs.a) && (_dest.type == 'reg')) {
    src.value = extWord(src.value);
    size = 4;
  }
  
  DisallowPrePost();
  let dst = getArg(_dest, 4, true);
  if (dst.err) return dst.err;

  switch (size) {
    case 2: setArg(_dest, I_ADDA_16(src.value, dst.value), 2, true); break;
    case 4: setArg(_dest, I_ADDA_32(src.value, dst.value), 4, true); break;
    default: return 'unknown instruction';
  }
  AllowPrePost();
  return ret;
}

function BCHG(_instr) {
  switch (_instr.instrSize) {
    case 1: I_BCHG_8(_instr); break;
    case 2: I_BCHG_16(_instr); break;
    case 4: I_BCHG_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}


function BCLR(_instr) {
  switch (_instr.instrSize) {
    case 1: I_BCLR_8(_instr); break;
    case 2: I_BCLR_16(_instr); break;
    case 4: I_BCLR_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}


function BSET(_instr) {
  switch (_instr.instrSize) {
    case 1: I_BSET_8(_instr); break;
    case 2: I_BSET_16(_instr); break;
    case 4: I_BSET_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}


function BTST(_instr) {
  switch (_instr.instrSize) {
    case 1: I_BTST_8(_instr); break;
    case 2: return "BTST is .B or .L only";
    case 4: I_BTST_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}

function ILLEGAL(_instr) {
  if (_instr.jsString) {
    if (!DEBUGGER_AllowJS) return null;
    try {
      eval(_instr.jsString);
    } catch (error) {
      debugger;
      showHTMLError(error.toString());
      debug("error executing inline JS: " + error.toString());
    }
    return null;
  }
  debug("ILLEGAL instruction reached");
  return null;
}

function TRAP(_instr) {
  switch (FX_INFO.platform) {
    case "ST" :
    case "STE" :
      let v1 = getArg(_instr.arg1, 4, false);
      ST_Trap(v1.value);
    return null;
    default: return null;
  }  
}

function NOP(_instr) {
  return null;
}

function EXG(_instr) {
  let v = new Uint32Array(2);
  v[0] = _instr.arg1.tab[_instr.arg1.ind];
  v[1] = _instr.arg2.tab[_instr.arg2.ind];
  _instr.arg1.tab[_instr.arg1.ind] = v[1];
  _instr.arg2.tab[_instr.arg2.ind] = v[0];
}

function NOT(_instr) {
  switch (_instr.instrSize) {
    case 1: I_NOT_8(_instr); break;
    case 2: I_NOT_16(_instr); break;
    case 4: I_NOT_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}


function ADDX(_instr) {
  switch (_instr.instrSize) {
    case 1: I_ADDX_8(_instr); break;
    case 2: I_ADDX_16(_instr); break;
    case 4: I_ADDX_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}



function SUBX(_instr) {
  switch (_instr.instrSize) {
    case 1: I_SUBX_8(_instr); break;
    case 2: I_SUBX_16(_instr); break;
    case 4: I_SUBX_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}

function NEGX(_instr) {
  switch (_instr.instrSize) {
    case 1: I_NEGX_8(_instr); break;
    case 2: I_NEGX_16(_instr); break;
    case 4: I_NEGX_32(_instr); break;
    default: return 'unknown instruction';
  }
  return null;
}

function MOVEP(_instr) {
  DEBUGGER_saveAndSetParanoid(false);
  if (_instr.arg1.type != 'reg') { // memory to register
    const a = getEffectiveAddressFromArg(_instr.arg1);
    let v = 0;
    for (let i = 0; i < _instr.instrSize; i++) v = (v << 8) | MACHINE.getRAMValue(a + i * 2, 1, false);
    setArg(_instr.arg2, v, _instr.instrSize, false);
    DEBUGGER_restoreParanoid();
    return null;
  }
  switch (_instr.instrSize) {
    case 2: I_MOVEP_16(_instr); break;
    case 4: I_MOVEP_32(_instr); break;
    default: 
      DEBUGGER_restoreParanoid();
    return 'MOVEP is .W or .L only';
  }
  DEBUGGER_restoreParanoid();
  return null;
}

function AND(_instr) {
  let ret = null;
  let _source = _instr.arg1;
  let _dest = _instr.arg2;

  let src = getArg(_source, _instr.instrSize, true);
  if (src.err) return src.err;

  DisallowPrePost();
  let dst = getArg(_dest, _instr.instrSize, true);
  if (dst.err) return dst.err;

  switch (_instr.instrSize) {
    case 1: setArg(_dest, I_AND_8(src.value, dst.value), 1, true); break;
    case 2: setArg(_dest, I_AND_16(src.value, dst.value), 2, true); break;
    case 4: setArg(_dest, I_AND_32(src.value, dst.value), 4, true); break;
    default: return 'unknown instruction';
  }
  AllowPrePost();
  return ret;
}

function OR(_instr) {
  let ret = null;
  let _source = _instr.arg1;
  let _dest = _instr.arg2;

  let src = getArg(_source, _instr.instrSize, true);
  if (src.err) return src.err;

  DisallowPrePost();
  let dst = getArg(_dest, _instr.instrSize, true);
  if (dst.err) return dst.err;

  switch (_instr.instrSize) {
    case 1: setArg(_dest, I_OR_8(src.value, dst.value), 1, true); break;
    case 2: setArg(_dest, I_OR_16(src.value, dst.value), 2, true); break;
    case 4: setArg(_dest, I_OR_32(src.value, dst.value), 4, true); break;
    default: return 'unknown instruction';
  }
  AllowPrePost();
  return ret;
}

function EOR(_instr) {
  let ret = null;
  let _source = _instr.arg1;
  let _dest = _instr.arg2;

  let src = getArg(_source, _instr.instrSize, true);
  if (src.err) return src.err;

  DisallowPrePost();
  let dst = getArg(_dest, _instr.instrSize, true);
  if (dst.err) return dst.err;

  switch (_instr.instrSize) {
    case 1: setArg(_dest, I_EOR_8(src.value, dst.value), 1, true); break;
    case 2: setArg(_dest, I_EOR_16(src.value, dst.value), 2, true); break;
    case 4: setArg(_dest, I_EOR_32(src.value, dst.value), 4, true); break;
    default: return 'unknown instruction';
  }
  AllowPrePost();
  return ret;
}

function SUB(_instr) {
  let ret = null;
  let _source = _instr.arg1;
  let _dest = _instr.arg2;
  let size = _instr.instrSize;

  let src = getArg(_source, size, true);
  if (src.err) return src.err;

  DisallowPrePost();

  let srcVal = src.value;
  // extend to 32 bits when destination is an address register
  if ((size == 2) && (_dest.tab == regs.a) && (_dest.type == 'reg')) {
    srcVal = extWord(srcVal);
    size = 4;
  }

  if ((_dest.type == 'reg') && (_dest.tab == regs.a)) { // address registers: the flags are not changed
    AllowPrePost();
    _dest.tab[_dest.ind] -= srcVal;
    if (DEBUGGER_tracing) LAST_SETARG.push({arg:_dest, val:_dest.tab[_dest.ind]});
    return ret;
  }

  let dst = getArg(_dest, size, true);
  if (dst.err) return dst.err;

  switch (size) {
    case 1: setArg(_dest, I_SUB_8(srcVal, dst.value), 1, true); break;
    case 2: setArg(_dest, I_SUB_16(srcVal, dst.value), 2, true); break;
    case 4: setArg(_dest, I_SUB_32(srcVal, dst.value), 4, true); break;
    default: return 'unknown instruction';
  }
  AllowPrePost();
  return ret;
}


function EXT(_instr) {
  let ret = null;

  switch (_instr.instrSize) {
    case 1: return 'ext.b is wrong, must be .w or ,l';
    case 2: I_EXT_16(_instr.arg1.tab, _instr.arg1.ind); break;
    case 4: I_EXT_32(_instr.arg1.tab, _instr.arg1.ind); break;
    default: return 'unknown instruction';
  }
  return ret;
}







function CLR(_instr) {
  let ret = null;
  let _source = _instr.arg1;

  switch (_instr.instrSize) {
    case 1: setArg(_source, 0, 1, false); break;
    case 2: setArg(_source, 0, 2, false); break;
    case 4: setArg(_source, 0, 4, false); break;
    default: return 'unknown instruction';
  }
  regs.z = true; regs.n = regs.v = regs.c = false;
  return ret;
}

function NEG(_instr) {
  let ret = null;
  DisallowPrePost();

  let src = getArg(_instr.arg1, _instr.instrSize, true);

  switch (_instr.instrSize) {
    case 1: setArg(_instr.arg1,I_NEG_8(src.value), 1, true); break;
    case 2: setArg(_instr.arg1,I_NEG_16(src.value), 2, true); break;
    case 4: setArg(_instr.arg1,I_NEG_32(src.value), 4, true); break;
    default: return 'unknown instruction size';
  }
  AllowPrePost();
  return ret;
}

function CMP(_instr) {
  let ret = null;
  if (_instr.arg2.type == 'reg' && _instr.arg2.tab == regs.a) { // CMPA: always compares 32 bits
    let s = getArg(_instr.arg1, _instr.instrSize, true).value;
    if (_instr.instrSize == 2) s = extWord(s);
    const d = getArg(_instr.arg2, 4, true).value;
    let r = d - s; if (r < 0) r += 0x100000000;
    flgCmp(s, d, r, 0x80000000);
    return ret;
  }
  switch (_instr.instrSize) {
    case 1: I_CMP_8(_instr); break;
    case 2: I_CMP_16(_instr); break;
    case 4: I_CMP_32(_instr); break;
    default: return 'unknown instruction size';
  }
  return ret;
}

function SPL(_instr) {
  if (regs.n)
    setArg(_instr.arg1, 0, 1, false);
  else
    setArg(_instr.arg1, 0xff, 1, false);
  return null;
}

function SCC(_instr) {
  if (regs.c)
    setArg(_instr.arg1, 0, 1, false);
  else
    setArg(_instr.arg1, 0xff, 1, false);
  return null;
}

function SCS(_instr) {
  if (regs.c)
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SHI(_instr) {
  if (!regs.c && !regs.z)
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SLS(_instr) {
  if (regs.c || regs.z)
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SGE(_instr) {
  if ((regs.n && regs.v) || (!regs.n && !regs.v))
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SGT(_instr) {
  if ((regs.n && regs.v && !regs.z) || (!regs.n && !regs.v && !regs.z))
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SMI(_instr) {
  if (regs.n)
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SEQ(_instr) {
  if (regs.z)
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SLE(_instr) {
  if ((regs.z) || (regs.n && !regs.v) || (!regs.n && regs.v))
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SLT(_instr) {
  if ((regs.n && !regs.v) || (!regs.n && regs.v))
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function SNE(_instr) {
  if (regs.z)
    setArg(_instr.arg1, 0, 1, false);
  else
    setArg(_instr.arg1, 0xff, 1, false);
  return null;
}

function SVC(_instr) {
  if (regs.v)
    setArg(_instr.arg1, 0, 1, false);
  else
    setArg(_instr.arg1, 0xff, 1, false);
  return null;
}

function SVS(_instr) {
  if (regs.v)
    setArg(_instr.arg1, 0xff, 1, false);
  else
    setArg(_instr.arg1, 0, 1, false);
  return null;
}

function ST(_instr) {
  setArg(_instr.arg1, 0xff, 1, false);
  return null;
}

function SF(_instr) {
  setArg(_instr.arg1, 0, 1, false);
  return null;
}

function TST(_instr) {
  let ret = null;
  switch (_instr.instrSize) {
    case 1: I_TST_8(_instr.arg1); break;
    case 2: I_TST_16(_instr.arg1); break;
    case 4: I_TST_32(_instr.arg1); break;
    default: return 'unknown instruction';
  }
  return ret;
}


function NOT_IMPLEMENTED(_instr) {
  main_Alert(_instr.filtered + ": instruction not yet implemented. Sorry");
  return null;
}

function getCCR() {
  return (regs.x ? 16 : 0) | (regs.n ? 8 : 0) | (regs.z ? 4 : 0) | (regs.v ? 2 : 0) | (regs.c ? 1 : 0);
}

function setCCR(_v) {
  regs.x = (_v & 16) != 0;
  regs.n = (_v & 8) != 0;
  regs.z = (_v & 4) != 0;
  regs.v = (_v & 2) != 0;
  regs.c = (_v & 1) != 0;
}

// System byte of SR: it is stored, but interrupts are not masked by it, and there is no privilege violation
function getSR() {
  return (regs.sr & 0xff00) | (MACHINE.super ? 0x2000 : 0) | getCCR();
}

function setSR(_v) {
  regs.sr = _v & 0xa700;
  setCCR(_v);
}

function MOVE_FROM_SR(_instr) { const res = setArg(_instr.arg2, getSR(), 2, false); return res.err || null; }
function MOVE_TO_SR(_instr) { setSR(getArg(_instr.arg1, 2, false).value); return null; }
function ANDI_SR(_instr) { setSR(getSR() & _instr.arg1.value); return null; }
function ORI_SR(_instr) { setSR(getSR() | _instr.arg1.value); return null; }
function EORI_SR(_instr) { setSR(getSR() ^ _instr.arg1.value); return null; }

// USP: in an interrupt, a7 is the supervisor stack, and USP the stack of the program
function MOVE_TO_USP(_instr) {
  if (MACHINE.super) MACHINE.userStack = regs.a[_instr.arg1.ind];
  else regs.usp = regs.a[_instr.arg1.ind];
  return null;
}

function MOVE_FROM_USP(_instr) {
  regs.a[_instr.arg2.ind] = MACHINE.super ? MACHINE.userStack : regs.usp;
  return null;
}

// interrupts don't happen at a precise moment: does not wait
function STOP(_instr) {
  setSR(_instr.arg1.value);
  return null;
}

// resets the peripherals of the real machine: nothing to do here
function RESET(_instr) {
  return null;
}

function MOVE_TO_CCR(_instr) { setCCR(getArg(_instr.arg1, 2, false).value); return null; }
function ANDI_CCR(_instr) { setCCR(getCCR() & _instr.arg1.value); return null; }
function ORI_CCR(_instr) { setCCR(getCCR() | _instr.arg1.value); return null; }
function EORI_CCR(_instr) { setCCR(getCCR() ^ _instr.arg1.value); return null; }

// Reads a byte, and writes the byte returned by _func(value) at the same place
function modifyByte(_arg, _func) {
  DisallowPrePost();
  const v = getArg(_arg, 1, false).value;
  setArg(_arg, _func(v), 1, false);
  AllowPrePost();
  return null;
}

function TAS(_instr) {
  return modifyByte(_instr.arg1, v => { flgLogical(v, SIGN_BIT_8); return v | 0x80; });
}

// Z is only cleared, never set. N and V are undefined
function flgBCD(_r, _carry) {
  regs.x = regs.c = _carry;
  regs.n = (_r & 0x80) != 0;
  if (_r) regs.z = false;
  return _r;
}

function subtractBCD(_d, _s) {
  const x = regs.x ? 1 : 0;
  let r = _d - _s - x;
  if ((_d & 15) - (_s & 15) - x < 0) r -= 6;
  const carry = _d - _s - x < 0;
  if (carry) r -= 0x60;
  return flgBCD(r & 0xff, carry || r < 0);
}

function ABCD(_instr) {
  const s = getArg(_instr.arg1, 1, false).value;
  return modifyByte(_instr.arg2, d => {
    let r = (s & 15) + (d & 15) + (regs.x ? 1 : 0);
    if (r > 9) r += 6;
    r += (s & 0xf0) + (d & 0xf0);
    const carry = r > 0x99;
    if (carry) r += 0x60;
    return flgBCD(r & 0xff, carry);
  });
}

function SBCD(_instr) {
  const s = getArg(_instr.arg1, 1, false).value;
  return modifyByte(_instr.arg2, d => subtractBCD(d, s));
}

function NBCD(_instr) {
  return modifyByte(_instr.arg1, d => subtractBCD(0, d));
}

function CHK(_instr) {
  const max = castWord(getArg(_instr.arg1, 2, false).value);
  const v = castWord(getArg(_instr.arg2, 2, false).value);
  if (v < 0 || v > max) {
    regs.n = v < 0;
    runtimeError68k("CHK: " + _instr.arg2.str + " is " + v + ", outside of 0.." + max);
  }
  return null;
}

function TRAPV(_instr) {
  if (regs.v) runtimeError68k("TRAPV: overflow");
  return null;
}

function LINK(_instr) {
  const a = _instr.arg1.ind;
  STACK_PUSH(a == 7 ? regs.a[7] - 4 : regs.a[a], 4);
  regs.a[a] = regs.a[7];
  regs.a[7] += _instr.arg2.value;
  return null;
}

function UNLK(_instr) {
  const a = _instr.arg1.ind;
  regs.a[7] = regs.a[a];
  regs.a[a] = STACK_POP(4);
  return null;
}

function RTR(_instr) {
  setCCR(STACK_POP(2));
  return RTS(_instr);
}

function EVEN(_instr) {
  return null;
}


function STACK_PUSH(_value, _size) {
  regs.a[7] -= _size;
  MACHINE.setRAMValue(_value, regs.a[7], _size);
}

function STACK_POP(_size) {
  let r = MACHINE.getRAMValue(regs.a[7], _size, false);
  regs.a[7] += _size;
  return r;
}

function BCCExec(_l, _cond) {
  if (_cond) {
    M68K_NEXTIP = _l.branchIP; 
    reportBranch(M68K_IP);
  }
}

function DBCCExec(_l, _v) {
  if (_v != -1) {
    M68K_NEXTIP = _l.branchIP; 
    reportBranch(M68K_IP);
  }
}

function CCIsTrue(_l) {
}

function DBT(_line) {
  return CCIsTrue(_line);
}

function BHI(_line) { BCCExec(_line,((!regs.c) && (!regs.z)));}			// !C && !Z
function BLS(_line) { BCCExec(_line, ((regs.c) || (regs.z)));}			// C || Z
function BCS(_line) { BCCExec(_line, (regs.c));}									// C
function BCC(_line) { BCCExec(_line, (!regs.c));}									// !C
function BNE(_line) { BCCExec(_line, (!regs.z));}									// !Z
function BEQ(_line) { BCCExec(_line, (regs.z));}									// Z
function BVC(_line) { BCCExec(_line, (!regs.v));}									// !V
function BVS(_line) { BCCExec(_line, (regs.v));}									// V
function BPL(_line) { BCCExec(_line, (!regs.n));}									// !N
function BMI(_line) { BCCExec(_line, (regs.n));}									// N
function BGE(_line) { BCCExec(_line, ((regs.n && regs.v) || (!regs.n && !regs.v)));}			// (N && V) || (!N && !V)
function BLT(_line) { BCCExec(_line, ((regs.n && !regs.v) || (!regs.n && regs.v)));}			// (N && !V) || (!N && V)
function BGT(_line) { BCCExec(_line, ((regs.n && regs.v && !regs.z) || (!regs.n && !regs.v && !regs.z)));} // (N && V && !Z) || (!N && !V && !Z)
function BLE(_line) { BCCExec(_line, ((regs.z) || (regs.n && !regs.v) || (!regs.n && regs.v)));} // Z || (N && !V) || (!N && V)
function BSR(_line) { 
  reportBranch(M68K_IP);
  STACK_PUSH(M68K_NEXTIP, 4);
  if (!isNaN(_line.branchAx)) 
    M68K_NEXTIP = regs.a[_line.branchAx]; 
  else if (_line.branchIndirect)
    M68K_NEXTIP = getEffectiveAddressFromArg(_line.branchIndirect);
  else if (_line.arg1.pcRel && _line.arg1.indReg)
    M68K_NEXTIP = getIndexedBranchIP(_line);
  else 
    M68K_NEXTIP = _line.branchIP;
}
// destination of: jmp label(pc,d0.w)
function getIndexedBranchIP(_line) {
  const ip = _line.branchIP + getIndexValue(_line.arg1);
  if ((ip & 1) || (ip < M68K_VECTORS_ZONE_SIZE) || (ip >= MACHINE.maxCodeAdrs))
    runtimeError68k("Jumping to a wrong address: $" + (ip>>>0).toString(16));
  return ip;
}

function BRA(_line) { 
  reportBranch(M68K_IP); 
  if (!isNaN(_line.branchAx)) {
    M68K_NEXTIP = regs.a[_line.branchAx]; 
    if (!_line.isErrorImmune && DEBUGGER_isParanoid()) {
      if (M68K_NEXTIP < M68K_VECTORS_ZONE_SIZE) runtimeError68k("Pointing to the wrong address? Instruction jumping below code section: $"  + M68K_NEXTIP.toString(16) + ERRORIMMUNE_COMMENT, true);
      if (M68K_NEXTIP > MACHINE.maxCodeAdrs) runtimeError68k("Pointing to the wrong address? Instruction jumping above code section: $"  + M68K_NEXTIP.toString(16) + ERRORIMMUNE_COMMENT, true);
    }  
  }
  else if (_line.branchIndirect) {
    M68K_NEXTIP = getEffectiveAddressFromArg(_line.branchIndirect);
    if (!_line.isErrorImmune && DEBUGGER_isParanoid()) {
      if (M68K_NEXTIP < M68K_VECTORS_ZONE_SIZE) runtimeError68k("Pointing to the wrong address? Instruction jumping below code section: $"  + M68K_NEXTIP.toString(16) + ERRORIMMUNE_COMMENT, true);
      if (M68K_NEXTIP > MACHINE.maxCodeAdrs) runtimeError68k("Pointing to the wrong address? Instruction jumping above code section: $"  + M68K_NEXTIP.toString(16) + ERRORIMMUNE_COMMENT, true);
    }  
  }
  else if (_line.arg1.pcRel && _line.arg1.indReg)
    M68K_NEXTIP = getIndexedBranchIP(_line);
  else M68K_NEXTIP = _line.branchIP;
}

function DBF(_line) {
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBHI(_line) {
  if ((!regs.c) && (!regs.z)) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBLS(_line) {
  if ((regs.c) || (regs.z)) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBCS(_line) {
  if (regs.c) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBCC(_line) {
  if (!regs.c) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBNE(_line) {
  if (!regs.z) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBEQ(_line) {
  if (regs.z) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBVC(_line) {
  if (!regs.v) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBVS(_line) {
  if (regs.v) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBPL(_line) {
  if (!regs.n) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBMI(_line) {
  if (regs.n) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBGE(_line) {
  if ((regs.n && regs.v) || (!regs.n && !regs.v)) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBLT(_line) {
  if ((regs.n && !regs.v) || (!regs.n && regs.v)) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBGT(_line) {
  if ((regs.n && regs.v && !regs.z) || (!regs.n && !regs.v && !regs.z)) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}

function DBLE(_line) {
  if ((regs.z) || (regs.n && !regs.v) || (!regs.n && regs.v)) return CCIsTrue(_line);
  let v = _line.arg1.tab[_line.arg1.ind] & 0xffff;
  v -= 1;
  _line.arg1.tab[_line.arg1.ind] = (_line.arg1.tab[_line.arg1.ind] & 0xffff0000) | (v & 0xffff);
  DBCCExec(_line, v);
}



function RTS(_line) {
  if (MACHINE.isStackOver()) {
    M68K_IP = 0;
    M68K_NEXTIP = 0;
    M68K_lastBranches = new Uint32Array(1024);    
    M68K_lastBranchIndex = 0;
    M68K_lastBranchesInterrupt = new Uint32Array(1024);    
    M68K_lastBranchIndexInterrupt = 0;
    return 'exit';
  }
  let candidateIP = STACK_POP(4);
  if (DEBUGGER_isParanoid() && (!_line.isErrorImmune)) {
    if (candidateIP < M68K_VECTORS_ZONE_SIZE) {
      runtimeError68k("Corrupted stack?<br>RTS instruction popped an invalid address from stack:<br>Address below code section: $"  + M68K_NEXTIP.toString(16) + ERRORIMMUNE_COMMENT);
      return;
    }
    if (candidateIP > MACHINE.maxCodeAdrs) {
      runtimeError68k("Corrupted stack?<br>RTS instruction popped an invalid address from stack:<br>Address above code section: $"  + M68K_NEXTIP.toString(16) + ERRORIMMUNE_COMMENT);
      return;
    }
  }
  reportBranch(M68K_IP);
  M68K_NEXTIP = candidateIP;
}


function RTE(_line) {
  reportBranch(M68K_IP);
  MACHINE.exitSuper(_line);
  M68K_INTERRUPT_STATE = null;
}

/* reAssembles instructions in RAM
_ip : start address to reAssemble
_count : number of instructions to reAssemble
needed to get the debugger show the right insturctions when opcodes are modified 
*/
function reAssemble(_ip,_count) {
  let line = null;
  for (let i = 0; i < _count; i++) {
    let byteCode = new Uint8Array(16);
    let w = 0;
    for (let k = 0; k < 16; k++) {
      byteCode[w++] = CPU_CODE_SECTION[_ip + k];
    }
    let r = decode_instruction_generated(byteCode, _ip);
    const text = InstructionToString(r.instruction, _ip);
    let str = text.fullString;
    line = new LineParser("disassembly", str, str);
    line.codeSectionOfs = _ip;
    CODERPARSER_SINGLETON.process_oneLineInstr(line);
    if (CODERPARSER_SINGLETON.stopGlobalCompilation) return null;
    CODERPARSER_SINGLETON.solveDisassembledBranch(line);
    CODERPARSER_SINGLETON.process_executionCallback_oneLine(line);
    line.IP = _ip;
    line.codeSectionOfs = _ip;
    let lnIndex = ASMBL_ADRSTOLINE[_ip];
    if (lnIndex) {
      line.finalLine = lnIndex;
      PARSER_lines[lnIndex] = line;
      ASMBL_ADRSTOLINE[_ip] = lnIndex;
    } else {
      line.finalLine = PARSER_lines.length;
      ASMBL_ADRSTOLINE[_ip] = PARSER_lines.length;
      PARSER_lines.push(line);  
    }
    line.instrBytes = r.bytes_used;
    _ip += r.bytes_used;
  }
  if (DEBUGGER_tracing)  
    DEBUGGER_initFile();
  else
    DEBUGGER_NeedReload = true;
  return line;
}

function DBG_ExitASMBackToJS() {
  if (PROFILER.on) PROFILER.closeAll();
  DEBUGGER_insideInvoke = null;
  MACHINE.super = false;
  M68K_INTERRUPT_STATE = null;
  MACHINE.forceExitAsm = true;
  return 'exit';
}

function CPU_EvaluateVBL(_nextInstr) {
  DEBUGGER_saveAndSetParanoid(false);

  let doInterrupt = M68K_FORCENEXTVBL;

  if (DEBUGGER_tracing || CPU_CONFIG.vbl_from_cycles) { // do not trust clock when tracing, use cycle counter instead
    if (M68K_INTERRUPT_COUNTER >= M68K_TICKS_PER_FRAME) doInterrupt = true;
    else if (SOUND.on && !DEBUGGER_tracing && SOUND.vblPending) doInterrupt = SOUND.isVBLDue(0);
  } else { // use clock when not tracing, way more accurate
    const ctime = new Date().getTime();
    if (SOUND.on ? SOUND.isVBLDue(ctime) : ctime - CPU_LAST_INTERRUPT_TIME >= 16) {
      CPU_LAST_INTERRUPT_TIME = ctime;
      doInterrupt = true;
    }
  }

  if (doInterrupt && MACHINE.super && M68K_INTERRUPT_STATE == null) { // in an HBL routine: right after it
    if (M68K_VBL_CALLBACK) M68K_FORCENEXTVBL = true;
    doInterrupt = false;
  }
  if (doInterrupt && (M68K_INTERRUPT_STATE == null)) {
    M68K_INTERRUPT_COUNTER = 0;
    // without a VBL routine, the clock can say that a frame is over at any moment: nothing changes for the program
    if (MACHINE.dma && (M68K_VBL_CALLBACK || CPU_CONFIG.vbl_from_cycles || DEBUGGER_tracing)) MACHINE.dma.restartBeam();
    if (SOUND.on) SOUND.onVBL();
    switch (FX_INFO.platform) {
      case "ST" :
      case "STE" :
      {
        let frameIndex = MACHINE.getRAMValue(0x466,4,false);
        MACHINE.setRAMValue(frameIndex+1,0x466,4);
      }
      break;
    }
    if (M68K_VBL_CALLBACK) {
      //console.log("ENTERING VBL");
      M68K_INTERRUPT_STATE = "VBL";
      M68K_FORCENEXTVBL = false;
      reportBranch(M68K_VBL_INTERRUPT);  // specific address to indicate interrupt instead of actual branch
      MACHINE.enterSuper(M68K_VBL_CALLBACK, _nextInstr);
      if (DEBUGGER_PAUSEVBL) debug();
    }
  }
  DEBUGGER_restoreParanoid();
  return doInterrupt;
}


// Executes instructions until the routine called by invoke68K() is finished.
// Returns CPU_PAUSED if the program must stop before the next instruction: see CPU_task()
function execCPU() {
  if (!DEBUGGER_insideInvoke) {
    main_Alert("should not call execCPU() outside of an invoke");
    debugger;
    return;
  }
  MYFX.updateInvokedAsm = true;
  let WATCHDOG = 0;
  while (M68K_IP < MACHINE.ram.length) {
    if (MACHINE.stop) {
      LAST_GETARG = [];
      LAST_SETARG = [];
      return;
    }
    regs.PC = M68K_IP;
    DebugChecks.current = null;
    let line = null;
    let lineIndex = ASMBL_ADRSTOLINE[M68K_IP];
    //if (typeof lineIndex == 'undefined') debugger;

    if (typeof lineIndex != 'undefined' && lineIndex !== null) {
      // line already compiled
      line = PARSER_lines[lineIndex];
      if (isNaN(line.instrBytes) || line.instrBytes <= 0) {
        let errStr  = "wrong instruction at OFS: $" + M68K_IP.toString(16);
        if (M68K_CURLINE) {
          errStr += "<br>" + "prev instruction: " + M68K_CURLINE.getFileLineStr();
          errStr += "<br>" + M68K_CURLINE.filtered;
          errStr += "<br> OFS: $" + M68K_CURLINE.IP.toString(16);
          errStr += "<br> opcode size: " + M68K_CURLINE.instrBytes;
        }
        runtimeError68k(errStr);
        MACHINE.stop = true;
        LAST_GETARG = [];
        LAST_SETARG = [];
        return;
      }
    } else {
      line = reAssemble(M68K_IP,1);
      if (!line) {
        const l = ASMBL_ADRSTOLINE_GEN.length;
        for (let i = 0; i < l; i++) {
          if (ASMBL_ADRSTOLINE_GEN[i].ip == M68K_IP) {
            lineIndex = ASMBL_ADRSTOLINE_GEN[i].ln;
            line = PARSER_lines[lineIndex];
            break;
          }
        }
      }
      if (!line) {
        // line not yet compiled (modified or generated code?)
        let byteCode = new Uint8Array(16);
        let w = 0;
        for (let k = 0; k < 16; k++) {
          byteCode[w++] = CPU_CODE_SECTION[M68K_IP + k];
        }
        let r = decode_instruction_generated(byteCode, M68K_IP);
        let str = InstructionToString(r.instruction);
        line = new LineParser("disassembly", str.fullString, str.fullString);
        line.instr = str.instr;
        line.isInstr = true;
        line.instrSize = str.size;
        line.parsingOK = true;
        if (line.instr) {
          CODERPARSER_SINGLETON.process_oneLineInstr(line);
          CODERPARSER_SINGLETON.process_executionCallback_oneLine(line);
          ASMBL_ADRSTOLINE_GEN.push({ip:M68K_IP, ln:PARSER_lines.length});
          PARSER_lines.push(line);
          let out = {tab:new Uint8Array(16), ofs:0};
          asmbl_go(line, out);
          if (out.ofs > 0) {
            line.instrBytes = out.ofs;
          }
        }
        //console.log(line.filtered);
      }
    }    
    if (!line) debugger;
    M68K_CURLINE = line;
    M68K_NEXTIP = M68K_IP + line.instrBytes;

    DEBUGGER_BeforeInstr();

    if (DEBUGGER_tracing && RUN.mustPauseCPU()) return CPU_PAUSED;

    if (line.isInstr) { // if actual 68k code
      if (M68K_DEBUGNEXTLINE) {
        M68K_DEBUGNEXTLINE = false;
        alert("open your browser's debugger cause we reached M68K_DEBUGNEXTLINE");
        debugger;
      }
      if (!line.call) {
        debug("CPU is lost! Executing unknown code, try using the time machine to understand what happened");
        MACHINE.forceExitAsm = false;
        LAST_GETARG = [];
        LAST_SETARG = [];
        RUN.waiting = 'asm';
        RUN.waitingSince = Date.now();
        return CPU_PAUSED;
      }
      if (TIME_MACHINE) TIME_MACHINE.onCPUInstr();
      const timing = line.jsString ? null : line.timing || M68K_Cycles.setLine(line, M68K_IP);
      const steps = !timing ? null : timing.test ? M68K_Cycles.prepare(line, timing) : timing.steps;
      DebugChecks.current = line;
      const dma = MACHINE.dma; // Amiga only
      if (dma) dma.inInstr = !!timing;
      const out = line.call(line);
      if (dma) dma.inInstr = false;
      if (MACHINE.forceExitAsm) {
        MACHINE.forceExitAsm = false;
        LAST_GETARG = [];
        LAST_SETARG = [];
        return;
      }

      M68K_LASTEXEC[M68K_EXECUTED%16] = line;
      M68K_EXECUTED++;
       
      //console.log("executed: " + line.filtered);
      if (timing) {
        const waited = dma ? dma.lostToDisplay + dma.lostToBlitter : 0;
        const cycles = dma ? dma.run(steps, M68K_IDLECYCLES) : M68K_Cycles.duration(steps, M68K_CYCLES & 2, M68K_IDLECYCLES);
        M68K_CYCLES += cycles;
        M68K_INTERRUPT_COUNTER += cycles;
        if (PROFILER.on) PROFILER.add(regs.PC, cycles, line, out, dma ? dma.lostToDisplay + dma.lostToBlitter - waited : 0);
        if (timing.test) line.cycles = M68K_Cycles.rounded(M68K_Cycles.duration(steps, 0, M68K_IDLECYCLES)); // depends on the values
      }

      /* don't do this, would forbid jumping to auto generated code
      if (M68K_NEXTIP>=ASMBL_ADRSTOLINE.length) {
        runtimeError68k("Next instruction is out of bounds. Did you overwrite the stack or jump to a fancy address?");
        DEBUGGER_insideInvoke = null;
        return;
      }
      */
      if (out) {
        if (line.instr == 'RTS') {
          if (out == 'exit') { // all asm code executed, final RTS executed (back to the top of the stack)
            DEBUGGER_insideInvoke = null;
            if (MACHINE.super) {
              console.error(line.getFailString("should exit supervisor mode through RTE, not RTS"));
              debugger;
              MACHINE.exitSuper(line);
            }
            else if (M68K_INTERRUPT_STATE != null) {
              console.error(line.getFailString("interrupt state but not in super mode"));
              debugger;
            }
            LAST_GETARG = [];
            LAST_SETARG = [];
            return;
          }
          main_Alert("RTS + out = " + out);
          LAST_GETARG = [];
          LAST_SETARG = [];
          return;
        }
        runtimeError68k(out);
      }
    } 
    if (DEBUGGER_tracing)
      DEBUGGER_AfterInstr();
    else {
      LAST_GETARG = [];
      LAST_SETARG = [];
    }
    
    if (DEBUGGER_isParanoid())
      checklocks(line);

    M68K_PREVIP = M68K_IP;
    M68K_IP = M68K_NEXTIP;

    if (pluginInterfaceSingleton && DEBUGGER_tracing) {
      Plugin_GotoCurIP('step',"");
    }

    CPU_EvaluateVBL(M68K_IP);

    if (CPU_CONFIG.watchdog_maxInstr > 0) {
      WATCHDOG++;
      if (WATCHDOG > CPU_CONFIG.watchdog_maxInstr) { // avoid blocking infinite loop
        debug("watchdog triggered: infinite loop? If not, increase CPU_CONFIG.watchdog_maxInstr, or set it to 0 to disable watchdog");
        RUN.waiting = 'asm';
        RUN.waitingSince = Date.now();
        return CPU_PAUSED;
      }
    }
  }

  runtimeError68k("CPU is lost! Are you still executing source code? IP = $" + M68K_IP.toString(16));
  DEBUGGER_insideInvoke = null;
}

// Executes the CPU until the end of the routine. Does a "yield" each time the program is paused
function* CPU_task() {
  while (execCPU() === CPU_PAUSED) yield 'asm';
  if (MACHINE.stop) yield 'stopped'; // after an error. DEBUGGER_insideInvoke is kept, to see where it was
  DEBUGGER_insideInvoke = null;
}

// Calls an asm routine. The JavaScript of the FX uses this version instead of invoke68K(): see JSConverter.js
function* invoke68K_task(_label, _trace) {
  if (MACHINE.super) {
    main_Alert("Not sure how the JS could invoke anything if the CPU is executing an interruption. contact Soundy (if possible, send the browser's call stack)");
    debugger;
    return;
  }
  if (!_label) {
    debugger;
    main_Alert("can't invoke null label");
    return;
  }
  if (MACHINE.stop) return; // an error stopped the program
  if (DEBUGGER_insideInvoke) {
    main_Alert("error: can't invoke68K '" + _label + "' while already executing '" + DEBUGGER_insideInvoke + "'. asm invoking js invoking asm is not supported");
    return;
  }
  const adrs = CODERPARSER_SINGLETON.getLabelCodeSectionOffset(_label);
  if (!(adrs >= 0)) {
    debugger;
    main_Alert("invoke68K: invoked asm label not found: " + _label);
    return;
  }
  M68K_IP = adrs;
  AllowPrePost(); // may have been left disabled by an instruction that failed
  if (_trace) RUN.breakIn();
  DEBUGGER_insideInvoke = _label;
  DebugChecks.onInvoke();
  yield* CPU_task();
}

// Calls an asm routine, from JavaScript that was not converted
function invoke68K(_label, _trace) {
  RUN.launch(invoke68K_task(_label, _trace));
}


function M68K_singleLine(ascii) {
  ascii = ascii.toUpperCase();
  const adrs = MACHINE.codeSectionEnd-18;
  const compiled = asciiToBinary(ascii, adrs); 
  if (!compiled) {
    lastError = "M68K_singleLine failed for " + ascii + ": compilation returned null";
    alert(lastError);
    debugger;
    return;
  } 
  let byteCode = new Uint8Array(16);
  let w = 0;
  for (let k = 0; k < 16; k++) {
    byteCode[w++] = compiled.tab[k];
  }
  let r = decode_instruction_generated(byteCode, adrs);
  let str = InstructionToString(r.instruction);
  line = new LineParser("disassembly", str.fullString, str.fullString);
  line.instr = str.instr;
  line.isInstr = true;
  line.instrSize = str.size;
  line.parsingOK = true;
  if (line.instr) {
    CODERPARSER_SINGLETON.process_oneLineInstr(line);
    CODERPARSER_SINGLETON.process_executionCallback_oneLine(line);
    ASMBL_ADRSTOLINE_GEN.push({ip:M68K_IP, ln:PARSER_lines.length});
    PARSER_lines.push(line);
    let out = {tab:new Uint8Array(16), ofs:0};
    asmbl_go(line, out);
    if (out.ofs > 0) {
      line.instrBytes = out.ofs;
    }
    if (line.call)
      line.call(line);
  }
}