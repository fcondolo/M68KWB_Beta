// Tests of the parser and of the CPU, without a browser:
//    node tests/run_tests.js            runs everything
//    node tests/run_tests.js include    only runs the tests whose name contains "include"
// Each test assembles a small source, then executes it or checks the error message.
const { build } = require('./loader.js');

const filter = (process.argv[2] || '').toLowerCase();
let passed = 0, failed = 0;

function test(name, fn) {
  if (!name.toLowerCase().includes(filter)) return;
  try { fn(); passed++; }
  catch (e) { failed++; console.log('FAILED: ' + name + '\n   ' + String(process.env.STACK ? e.stack : e.message).slice(0, 600).replace(/\n/g, '\n   ')); }
}
function check(cond, msg) { if (!cond) throw new Error(msg); }

// src: main file. checks: {D0: 0x22, ...} expected registers after executing "start"
function runs(name, src, checks, opt = {}) {
  test(name, () => {
    const r = build({ files: Object.assign({ 'main.asm': src }, opt.files), main: 'main.asm', config: opt.config, fx: opt.fx, js: opt.js });
    check(r.ok, 'does not assemble: ' + r.errors);
    r.run('start');
    for (const reg in checks) {
      let expected = checks[reg];
      if (typeof expected == 'function') expected = expected(r);
      const got = r.ev(`regs.${reg[0].toLowerCase()}[${reg[1]}]`) >>> 0;
      check(got === expected >>> 0, `${reg}: expected $${(expected >>> 0).toString(16)}, got $${got.toString(16)}`);
    }
    if (opt.after) opt.after(r);
  });
}
function fails(name, src, message, opt = {}) {
  test(name, () => {
    const r = build({ files: Object.assign({ 'main.asm': src }, opt.files), main: 'main.asm', config: opt.config });
    check(!r.ok, 'should not assemble');
    check(message.test(r.errors), 'unexpected error message: ' + r.errors);
  });
}
const loadCount = (r, f) => r.loaded.filter(x => x.toUpperCase() == f.toUpperCase()).length;
const notLoaded = f => r => check(loadCount(r, f) == 0, f + ' should not be loaded');

// ----------------------------------------------------------- includes
const START = 'start:\n';
const V1 = { 'v1.i': 'VAL EQU 1\n', 'v2.i': 'VAL EQU 2\n' };
const USE = START + '  moveq #VAL,d0\n  rts\n';

runs('include: simple', ' include "v1.i"\n' + USE, { D0: 1 }, { files: V1 });
runs('include: missing file inside a false block', ' IFD NOPE\n include "missing.i"\n ENDC\nVAL EQU 3\n' + USE, { D0: 3 });
runs('include: file of a false block is not loaded', ' IFD NOPE\n include "v1.i"\n ELSE\n include "v2.i"\n ENDC\n' + USE, { D0: 2 }, { files: V1, after: notLoaded('v1.i') });
runs('include: file of the ELSE branch is not loaded', ' IFD M68KWB\n include "v1.i"\n ELSE\n include "v2.i"\n ENDC\n' + USE, { D0: 1 }, { files: V1, after: notLoaded('v2.i') });
runs('include: same file in both branches', ' IFD NOPE\n include "v1.i"\n ELSE\n include "v1.i"\n ENDC\n' + USE, { D0: 1 }, { files: V1, config: { allow_duplicate_includes: false } });
runs('include: nested false blocks', ' IFD NOPE\n IFD M68KWB\n include "missing.i"\n ELSE\n include "missing2.i"\n ENDC\n ELSE\n include "v1.i"\n ENDC\n' + USE, { D0: 1 }, { files: V1 });
runs('include: condition uses a constant of a previous include', ' include "v2.i"\n IFEQ VAL-1\n include "missing.i"\n ENDC\n' + USE, { D0: 2 }, { files: V1 });
runs('include: condition uses a computed constant', 'A EQU 3\nB EQU A*2\n IFGT B-6\n include "missing.i"\n ELSE\n include "v1.i"\n ENDC\n' + USE, { D0: 1 }, { files: V1 });
runs('include: condition uses a constant defined further down', ' IFEQ LATER\n include "v1.i"\n ELSE\n include "v2.i"\n ENDC\nBASE EQU 4\nLATER EQU BASE-4\n' + USE, { D0: 1 }, { files: V1, after: notLoaded('v2.i') });
runs('include: IFD on a constant of a block evaluated later', ' IFEQ LATER\nFOO EQU 1\n ENDC\n IFD FOO\n include "v1.i"\n ELSE\n include "v2.i"\n ENDC\nBASE EQU 4\nLATER EQU BASE-4\n' + USE, { D0: 1 }, { files: V1, after: notLoaded('v2.i') });
fails('include: condition that can never be evaluated', ' IFEQ NEVER\n include "v1.i"\n ENDC\n' + USE, /can't tell if this file must be included/, { files: V1 });
fails('include: missing file', ' include "missing.i"\n' + USE, /failed loading MISSING.I/);
fails('include: missing ENDC', ' IFD M68KWB\n' + USE, /can't find the end of the conditional block/);

const GUARDED = { 'g.i': ' IFND G_I\nG_I EQU 1\ncount: dc.w 7\n ENDC\n', 'a.i': ' include "g.i"\n', 'b.i': ' include "g.i"\n' };
runs('include: guard using EQU', ' include "a.i"\n include "b.i"\n' + START + ' move.w count,d0\n rts\n', { D0: 7 }, { files: GUARDED });
runs('include: guard using SET', ' include "a.i"\n include "b.i"\n' + START + ' move.w count,d0\n rts\n', { D0: 7 }, { files: Object.assign({}, GUARDED, { 'g.i': GUARDED['g.i'].replace('EQU', 'SET') }) });
runs('include: same file twice', START + ' moveq #0,d0\n include "add.i"\n include "add.i"\n rts\n', { D0: 6 }, { files: { 'add.i': ' addq.l #3,d0\n' } });
runs('include: same constants twice', ' include "v1.i"\n include "v1.i"\n' + USE, { D0: 1 }, { files: V1 });
fails('include: same file twice, not allowed', START + ' include "add.i"\n include "add.i"\n rts\n', /file already included/, { files: { 'add.i': ' addq.l #3,d0\n' }, config: { allow_duplicate_includes: false } });
fails('include: same labels twice', ' include "l.i"\n include "l.i"\n' + START + ' rts\n', /label lab already exists/, { files: { 'l.i': 'lab: dc.w 1\n' } });
fails('include: file including itself', ' include "me.i"\n' + START + ' rts\n', /nested includes/, { files: { 'me.i': ' nop\n include "me.i"\n' } });
runs('include: file including itself, with a guard', ' include "me.i"\n' + START + ' move.w lab,d0\n rts\n', { D0: 5 }, { files: { 'me.i': ' IFND ME\nME EQU 1\n include "me.i"\nlab: dc.w 5\n ENDC\n' } });
runs('include: INCDIR', ' incdir "sub"\n include "v1.i"\n' + USE, { D0: 9 }, { files: { 'sub/v1.i': 'VAL EQU 9\n', 'v1.i': 'VAL EQU 1\n' } });
runs('include: INCDIR in a false block', ' IFD NOPE\n incdir "sub"\n ENDC\n include "v1.i"\n' + USE, { D0: 1 }, { files: V1 });
runs('include: INCDIR with several passes', ' incdir "sub"\n IFEQ LATER\n include "v1.i"\n ENDC\nB EQU 1\nLATER EQU B-1\n' + USE, { D0: 9 }, { files: { 'sub/v1.i': 'VAL EQU 9\n' } });
runs('include: from an extra include', START + ' move.w lab,d0\n rts\n', { D0: 5 }, { fx: { xtraInclude: 'x.i' }, files: { 'x.i': ' include "y.i"\n', 'y.i': 'lab: dc.w 5\n' } });

// ----------------------------------------------------------- conditions
for (const [cond, value, expected] of [['IF', 1, 1], ['IF', 0, 2], ['IFNE', 1, 1], ['IFEQ', 0, 1], ['IFGT', 1, 1], ['IFGT', 0, 2], ['IFGE', 0, 1], ['IFGE', -1, 2], ['IFLT', -1, 1], ['IFLT', 0, 2], ['IFLE', 0, 1], ['IFLE', 1, 2]])
  for (const space of ['', ' '])
    runs(`condition: ${space ? '' : 'first column '}${cond} ${value}`, `N EQU ${value}\n${space}${cond} N\nVAL EQU 1\n${space}ELSE\nVAL EQU 2\n${space}ENDC\n` + USE, { D0: expected });
runs('condition: "if" inside a text', 'txt: dc.b "what if",0\n even\n' + START + ' lea txt,a0\n moveq #0,d0\n move.b (a0),d0\n rts\n', { D0: 0x77 });
runs('constant: divisions give an integer', 'A EQU 5/2\nB EQU A*2\n' + START + ' moveq #A,d0\n moveq #B,d1\n rts\n', { D0: 2, D1: 4 });

// ----------------------------------------------------------- PC-relative
const TAB = '\n even\ntab: dc.w $11,$22,$33,$44\n';
const pc = (name, code, checks) => runs('pc-relative: ' + name, START + code + '\n rts\n' + TAB, checks);
const adr = (l, o = 0) => r => r.ev(`TOOLS.getLabelAdrs("${l}")`) + o;
pc('lea label(pc)', ' lea tab(pc),a0', { A0: adr('tab') });
pc('lea label(PC) on the line of a label', 'l2: lea tab(pc),a0', { A0: adr('tab') });
pc('lea (label,pc)', ' lea (tab,pc),a0', { A0: adr('tab') });
pc('lea label+4(pc)', ' lea tab+4(pc),a0', { A0: adr('tab', 4) });
pc('lea label-2(pc)', ' lea tab-2(pc),a0', { A0: adr('tab', -2) });
pc('lea label(pc,d0.w)', ' moveq #4,d0\n lea tab(pc,d0.w),a0', { A0: adr('tab', 4) });
pc('lea label(pc,d0)', ' moveq #4,d0\n lea tab(pc,d0),a0', { A0: adr('tab', 4) });
pc('lea (label,pc,d0.w)', ' moveq #4,d0\n lea (tab,pc,d0.w),a0', { A0: adr('tab', 4) });
pc('lea label+2(pc,a1.w)', ' move.w #4,a1\n lea tab+2(pc,a1.w),a0', { A0: adr('tab', 6) });
pc('index is a signed word', ' move.l #$1fffe,d0\n lea tab(pc,d0.w),a0', { A0: adr('tab', -2) });
pc('index is a long', ' move.l #$10000,d0\n lea tab(pc,d0.l),a0', { A0: adr('tab', 0x10000) });
pc('move.w label(pc)', ' moveq #0,d1\n move.w tab(pc),d1', { D1: 0x11 });
pc('move.w label(pc,d0.w)', ' moveq #2,d0\n moveq #0,d1\n move.w tab(pc,d0.w),d1', { D1: 0x22 });
pc('move.w label(pc,d0.w) with same register', ' moveq #6,d0\n move.w tab(pc,d0.w),d0', { D0: 0x44 });
pc('move.w label+2(pc,d0.w)', ' moveq #2,d0\n moveq #0,d1\n move.w tab+2(pc,d0.w),d1', { D1: 0x33 });
pc('move.l label(pc,d0.w)', ' moveq #2,d0\n move.l tab(pc,d0.w),d1', { D1: 0x220033 });
pc('or.b label(pc,d0.w)', ' moveq #3,d0\n moveq #1,d1\n or.b tab(pc,d0.w),d1', { D1: 0x23 });
pc('add, cmp and and', ' moveq #2,d0\n moveq #1,d1\n moveq #0,d2\n add.w tab(pc,d0.w),d1\n cmp.w tab(pc,d0.w),d1\n beq.s .bad\n moveq #1,d2\n.bad: and.w tab(pc),d1', { D1: 0x01, D2: 1 });
pc('move to memory', ' moveq #2,d0\n lea tab(pc),a0\n move.w tab(pc,d0.w),(a0)\n moveq #0,d1\n move.w tab,d1', { D1: 0x22 });
pc('movem.w label(pc)', ' movem.w tab(pc),d1-d3', { D1: 0x11, D2: 0x22, D3: 0x33 });
pc('movem.w label(pc,d0.w)', ' moveq #2,d0\n movem.w tab(pc,d0.w),d1-d3', { D1: 0x22, D2: 0x33, D3: 0x44 });
pc('pea label(pc,d0.w)', ' moveq #2,d0\n pea tab(pc,d0.w)\n move.l (sp)+,d1', { D1: adr('tab', 2) });
pc('btst #0,label(pc)', ' moveq #0,d1\n btst #0,tab+1(pc)\n beq.s .z\n moveq #1,d1\n.z:', { D1: 1 });
runs('pc-relative: jsr label(pc)', START + ' jsr sub(pc)\n rts\nsub: moveq #5,d0\n rts\n', { D0: 5 });
runs('pc-relative: jmp (label,pc)', START + ' jmp (sub,pc)\nother: rts\nsub: moveq #5,d0\n rts\n', { D0: 5 });
runs('pc-relative: jmp label(pc,d0.w)', START + ' moveq #8,d0\n jmp .t(pc,d0.w)\n.t: bra.w .a\n bra.w .b\n bra.w .c\n.a: moveq #1,d1\n rts\n.b: moveq #2,d1\n rts\n.c: moveq #3,d1\n rts\n', { D1: 3 });
runs('pc-relative: jsr label(pc,d0.w)', START + ' moveq #4,d0\n jsr t(pc,d0.w)\n moveq #9,d2\n rts\nt: moveq #1,d1\n rts\n moveq #2,d1\n rts\n', { D1: 2, D2: 9 });
for (const [name, code, msg] of [
  ['number', ' lea 4(pc),a0', /needs a label/], ['number and index', ' move.w 4(pc,d0.w),d1', /needs a label/],
  ['destination', ' move.w d0,tab(pc)', /read only/], ['destination and index', ' move.w d1,tab(pc,d0.w)', /read only/],
  ['clr', ' clr.w tab(pc)', /read only/], ['wrong index', ' move.w tab(pc,x0),d1', /wrong index register/], ['unknown label', ' move.w nope(pc,d0.w),d1', /NOPE/]])
  fails('pc-relative: error: ' + name, START + code + '\n rts\n' + TAB, msg);

// ----------------------------------------------------------- labels
runs('label: local data labels', START + ' bsr one\n bsr two\n rts\none: move.b .txt(pc),d0\n lea .txt,a0\n rts\n.txt: dc.b 1,1\ntwo: move.b .txt(pc),d1\n lea .txt+1,a1\n move.l #.txt,a2\n rts\n.txt: dc.b 2,3\n',
  { D0: 1, D1: 2 }, { after: r => check(r.ev('regs.a[1]-regs.a[2]') == 1 && r.ev('MACHINE.getRAMValue(regs.a[1],1,false)') == 3, 'wrong address for .txt+1 or #.txt') });
runs('label: local label in dc.l', 'a: dc.w 0\n.x: dc.w 1\nb: dc.l .x\n.x: dc.w 2\n' + START + ' move.l b,a0\n moveq #0,d0\n move.w (a0),d0\n rts\n', { D0: 2 });
fails('label: local label of another block', START + ' lea .x,a0\n rts\nb: rts\n.x: dc.w 2\n', /\.X/);
fails('label: unknown label ending like another one', START + ' move.w xtab,d0\n rts\n' + TAB, /XTAB/);
runs('label: tab-2 is not tab2', START + ' lea tab-2,a0\n rts\ntab2: dc.w 1,2,3' + TAB, { A0: adr('tab', -2) });
runs('label: 4+label', START + ' lea 4+tab,a0\n rts\n' + TAB, { A0: adr('tab', 4) });
runs('label: label+(b-a)', START + ' lea tab+(tab_e-tab),a0\n move.w tab_e-tab+tab-2,d0\n rts\n' + TAB + 'tab_e: dc.w 1\n', { A0: adr('tab', 8), D0: 0x44 });
runs('label: label.l and (label).l', START + ' moveq #0,d0\n moveq #0,d1\n move.w tab.l,d0\n move.w (tab).l,d1\n lea tab+2.l,a0\n rts\n' + TAB, { D0: 0x11, D1: 0x11, A0: adr('tab', 2) });
runs('constant: names included in each other', 'A EQU 1\nAB EQU 10\nB EQU 100\n' + START + ' move.w #AB+B+A,d0\n rts\n', { D0: 111 });
runs('jump: label+4', START + ' moveq #1,d0\n jmp skip+2\nskip: moveq #2,d0\n jsr sub+2(pc)\n rts\nsub: moveq #3,d0\n addq.l #4,d0\n rts\n', { D0: 5 });
runs('jump: label.l', START + ' moveq #1,d0\n jmp skip.l\n moveq #2,d0\nskip: rts\n', { D0: 1 });
runs('jump: 4(a0), (a0,d1.w)', START + ' lea sub(pc),a0\n moveq #1,d0\n moveq #4,d1\n jsr 2(a0)\n jsr (a0,d1.w)\n jsr -2(a0,d1.w)\n rts\nsub: moveq #0,d0\n addq.l #1,d0\n addq.l #2,d0\n rts\n', { D0: 9 });
runs('machine code: branches', START + ' moveq #3,d1\n moveq #0,d0\n dc.w $5240,$51c9,$fffc,$6002,$5240,$6100,$0004,$4e75,$5640,$4e75\n', { D0: 7 });
runs('machine code: pc-relative, negative displacements', START + ' moveq #-2,d1\n lea tab+4(pc),a0\n dc.w $303a,$000e,$3428,$fffe,$3630,$10fe,$78ff,$4e75\n' + TAB, { D0: 0x11, D2: 0x22, D3: 0x11, D4: -1 });
runs('machine code: adda.w extends the sign', START + ' lea $1000.w,a0\n dc.w $d0fc,$fffc,$4e75\n', { A0: 0xffc });
fails('PC-relative: too far', START + ' move.w tab(pc),d0\n rts\n ds.b 40000\n' + TAB, /too far/i);
fails('PC-relative: too far with an index', START + ' move.w tab(pc,d0.w),d0\n rts\n ds.b 200\n' + TAB, /too far/i);
fails('PC-relative: data in the data section', START + ' move.w tab(pc),d0\n rts\n section d,data\n' + TAB, /data or bss section/i);
fails('branch: .s too far', START + ' bra.s far\n ds.b 130\nfar: rts\n', /too far/i);
runs('branch: .s to the next instruction', START + ' moveq #1,d0\n bra.s next\nnext: rts\n', { D0: 1 });
runs('addressing: (sp) twice', START + ' move.l #$1234,-(sp)\n move.l (sp),-(sp)\n move.l (sp)+,d0\n move.l (sp)+,d1\n rts\n', { D0: 0x1234, D1: 0x1234 });
runs('addressing: (sp) on the line of a label', START + ' move.l #$1234,-(sp)\nl2: move.l (sp)+,d0\n rts\n', { D0: 0x1234 });
runs('addressing: (sp,d0.w)', START + ' move.l #$1234,-(sp)\n moveq #2,d0\n moveq #0,d1\n move.w (sp,d0.w),d1\n addq.l #4,sp\n rts\n', { D1: 0x1234 });
runs('addressing: "(pc)" and "(sp)" inside a text', START + ' lea t,a0\n move.l (a0)+,d0\n move.l (a0),d1\n rts\nt: dc.b "(PC)(SP)"\n', { D0: 0x28504329, D1: 0x28535029 });
runs('addressing: (a0,d0.l)', START + ' lea tab,a0\n suba.l #$10000,a0\n move.l #$10002,d0\n moveq #0,d1\n move.w (a0,d0.l),d1\n move.w d1,2(a0,d0.l)\n move.w tab+4,d2\n rts\n' + TAB, { D1: 0x22, D2: 0x22 });

// ----------------------------------------------------------- tests of fx/tests, the ones that only need the CPU
for (const label of ['testBranches_init', 'testMovem_init', 'testLabels_init', 'testIFD_init', 'testshifts_init'])
  test('non regression: ' + label, () => {
    const r = build({ main: 'fx/tests/Non_Regression_Tests.asm', fx: { rootPath: 'fx/tests' } });
    check(r.ok, 'does not assemble: ' + r.errors);
    r.run(label);
  });
test('non regression: opcodes', () => {
  const r = build({ files: { 'e.asm': 'start: rts\n' }, main: 'e.asm' });
  const code = require('fs').readFileSync(require('path').join(process.env.M68KWB_ROOT || require('path').join(__dirname, '..'), 'fx/tests/testParser.js'), 'latin1');
  r.ev(code + '; new FX_TestParser().FX_Init();');
  check(r.log.length == 1 && /all passed/i.test(r.log[0]), r.log.join('\n'));
});

// ----------------------------------------------------------- data in the code section
const near = r => { // distance between start and tab
  const d = adr('tab')(r) - adr('start')(r);
  check(d > 0 && d < 100, 'tab should be next to the code, distance: ' + d);
};
runs('data in code: between instructions', START + ' lea tab(pc),a0\n move.w (a0)+,d0\n bra.s .over\ntab: dc.w 5,6\n.over: move.w (a0),d1\n rts\n'.replace('.over: ', 'over: ').replace('.over', 'over'), { D0: 5, D1: 6 }, { after: near });
runs('data in code: jump table with offsets', START + ' moveq #2,d0\n move.w .t(pc,d0.w),d0\n jmp .t(pc,d0.w)\n.t: dc.w .a-.t,.b-.t\n.a: moveq #1,d1\n rts\n.b: moveq #2,d1\n rts\n', { D1: 2 });
runs('data in code: jump table with addresses', START + ' moveq #4,d0\n lea t,a0\n move.l (a0,d0.w),a0\n jmp (a0)\nt: dc.l one,two\none: moveq #1,d1\n rts\ntwo: moveq #2,d1\n rts\n', { D1: 2 });
runs('data in code: variable next to the code', START + ' addq.w #1,tab\n move.w tab(pc),d0\n move.l var,d1\n move.l #$12345,var\n move.l var(pc),d2\n rts\ntab: dc.w 41\nvar: dc.l 7\n', { D0: 42, D1: 7, D2: 0x12345 }, { after: near });
runs('data in code: ds, dcb and even', START + ' lea a,a0\n lea b,a1\n lea c,a2\n suba.l a0,a1\n suba.l a0,a2\n moveq #0,d0\n move.b c,d0\n rts\na: ds.b 3\n even\nb: dcb.w 3,1\nc: dc.b 9\n even\n', { A1: 4, A2: 10, D0: 9 });
runs('data in code: instruction after an odd number of bytes', START + ' bsr sub\n rts\ntxt: dc.b "abc"\nsub: moveq #5,d0\n rts\n', { D0: 5 });
runs('data in code: several labels', START + ' move.w a,d0\n move.w b(pc),d1\n rts\na:\nb: dc.w 3\n', { D0: 3, D1: 3 });
runs('data in code: no label', START + ' lea r,a0\n move.w -2(a0),d0\n rts\n dc.w $1234\nr: rts\n', { D0: 0x1234 });
runs('data in code: size of a routine', START + ' move.w #r_end-r,d0\n move.w #(r_end-r)/2-1,d1\n moveq #r_end-r,d2\n rts\nr: nop\n nop\n rts\nr_end:\n rts\n', { D0: 6, D1: 2, D2: 6 });
runs('data in code: size of a table', START + ' move.w #e-tab,d0\n lea tab+(e-tab),a0\n lea e,a1\n suba.l a0,a1\n rts\ntab: dc.w 1,2,3\ne:\n', { D0: 6, A1: 0 });
runs('data in code: displacement depending on labels', START + ' lea base,a0\n move.w v1-base(a0),d0\n move.w v2-base(a0),d1\n rts\nbase:\nv1: dc.w 1\nv2: dc.w 2\n', { D0: 1, D1: 2 });
runs('data in code: instructions written as dc.w', START + ' moveq #1,d0\n dc.w $7005,$4e71\n dc.w $4e75\n', { D0: 5 });
runs('data in code: modified instruction written as dc.w', START + ' bsr sub\n move.w #$7007,sub\n bsr sub\n rts\nsub: dc.w $7005,$4e75\n', { D0: 7 });
runs('data in code: javascript between data', START + ' lea tab,a0\n move.w 2(a0),d0\n rts\ntab: dc.w 1\n ;>JS debug("never executed");\n dc.w 2\n', { D0: 2 });
runs('data in code: javascript between label and data', START + ' move.w tab,d0\n rts\ntab:\n ;>JS debug("never executed");\n dc.w 2\n', { D0: 2 });
runs('data in code: javascript before a label is executed', START + ' move.w tab,d0\n ;>JS regs.d[1]=3;\n rts\ntab: dc.w 2\n', { D0: 2, D1: 3 });
runs('data in code: incbin', START + ' move.w tab(pc),d0\n rts\ntab: incbin "f.bin"\nend: rts\n', { D0: 0x4142 }, { files: { 'f.bin': 'AB' }, after: near });
runs('data in code: more than 64 KB', START + ' move.w e,d0\n move.w v,d1\n rts\ntab: ds.b 100000\ne: dc.w 4\n section data\nv: dc.w 5\n', { D0: 4, D1: 5 });
runs('data in code: data sections stay apart', START + ' move.w v,d0\n lea v_end,a1\n lea v,a0\n suba.l a0,a1\n rts\n section data\nv: dc.w 5,6\nv_end:\n section bss\nx: ds.w 1\n section code\ntab: dc.w 1\n', { D0: 5, A1: 4 },
  { after: r => check(adr('v')(r) >= 0x10000 && adr('x')(r) >= 0x10000 && adr('tab')(r) < 0x10000, 'wrong section') });
for (const sec of ['section data', 'section name,data', 'section "name",data_c', 'section bss', 'data', 'bss_c', 'data_f'])
  runs('data in code: ' + sec, START + ' rts\n ' + sec + '\nv: ds.w 5\n', {}, { after: r => check(adr('v')(r) >= 0x10000, 'wrong section') });
for (const sec of ['section code', 'section text', 'section name,code_c', 'section name', 'text', 'code_c'])
  runs('data in code: ' + sec, ' section data\nw: dc.w 1\n ' + sec + '\n' + START + ' rts\ntab: ds.w 5\n', {}, { after: near });
for (const sec of ['SECTION name,DATA_C', 'section data', 'section "my name",bss', 'section name , data ; comment', 'SECTION name,BSS,CHIP', 'DATA_C', 'bss_f'])
  runs('data in code: in the first column, ' + sec, START + ' rts\n' + sec + '\nv: ds.w 5\n', {}, { after: r => check(adr('v')(r) >= 0x10000, 'wrong section') });
runs('data in code: section .data', START + ' rts\n section .data\nv: ds.w 5\n', {}, { after: r => check(adr('v')(r) >= 0x10000, 'wrong section') });
runs('data in code: back to a named section', ' section vars,bss\na: ds.w 1\n section main,code\n' + START + ' rts\n section vars\nv: ds.w 5\n', {}, { after: r => check(adr('v')(r) >= 0x10000, 'wrong section') });
runs('data in code: label named data', START + ' move.w data,d0\n rts\ndata\n dc.w 5\n', { D0: 5 });
runs('data in code: option set to false', START + ' move.w tab(pc),d0\n rts\ntab: dc.w 5\n', { D0: 5 }, { config: { data_in_code_section: false }, after: r => check(adr('tab')(r) >= 0x10000, 'wrong section') });
test('data in code: writing over an instruction is still forbidden', () => {
  const r = build({ files: { 'main.asm': START + ' move.w #1,sub\n rts\ntab: dc.w 1\nsub: nop\n rts\n' }, main: 'main.asm' });
  check(r.ok, r.errors);
  let err = ''; try { r.run('start'); } catch (e) { err = e.message; }
  check(/Overwriting code section|writing outside/i.test(err), 'no error: ' + err);
});
fails('data in code: dc.w at an odd address', START + ' rts\na: dc.b 1\nb: dc.w 2\n', /even address/);

// ----------------------------------------------------------- texts used as values
const value = (text, v) => runs('text as a value: ' + text, `start: moveq #0,d0\n move.l #${text},d0\n rts\n`, { D0: v });
value("'YM6!'", 0x594d3621);
value('"YM6!"', 0x594d3621);
value("'a'", 0x61);
value("'!'!$100", 0x121);
value("'a b!'", 0x61206221);
value("'A,(!'", 0x412c2821);
value("'12'+1", 0x3133);
runs('text as a value: EQU, dc.w and dc.l', "K EQU 'ab!c'\nstart: move.l #K,d0\n move.w t,d1\n move.l t+2,d2\n rts\nt: dc.w 'a!'\n dc.l 'YM6!'\n", { D0: 0x61622163, D1: 0x6121, D2: 0x594d3621 });
runs('text as a value: dc.b keeps its strings', "start: move.l t,d0\n move.l t+4,d1\n rts\nt: dc.b '12',\"a!\",',','b',1,'('\n", { D0: 0x31326121, D1: 0x2c620128 });
runs('text as a value: after a label on the same line', "start: move.l #'aB!',d0\n rts\n", { D0: 0x614221 });
runs('text with the characters of a comment', "start: move.l t,d0\n move.l t+4,d1\n move.l #'a;b!',d2 ; it's a comment; isn't it\n move.w d2,d3 * don't; can't\n rts\nt: dc.b 'a;b','* c'\n dc.b \"/*\" ; 'x'\n", { D0: 0x613b622a, D1: 0x20632f2a, D2: 0x613b6221, D3: 0x6221 });
fails('text of more than 4 characters as a value', "start: move.l #'abcde',d0\n rts\n", /can't interpret value/);
runs('IFC ignores the case', "start: moveq #0,d0\n IFC 'abc','ABC'\n moveq #1,d0\n ENDC\n rts\n", { D0: 1 });

// ----------------------------------------------------------- Amiga display
// Copper list with 1 bitplane of 320x256, at $2c81. Colours: sprites 17-31 are $111*(n-16), colour 0 is 0, colour 1 is $f00
const SCREEN = (opt = {}) => {
  const window = opt.window || '$8e,$2c81,$90,$2cc1,$92,$38,$94,$d0';
  let s = START + ` lea $dff000,a6\n move.l #copper,$80(a6)\n move.w #$${opt.dmacon || '83a0'},$96(a6)\n rts\n`;
  s += `copper: dc.w ${window},$102,${opt.scroll || 0},$108,0,$10a,0\n`;
  s += ` dc.w $100,$${opt.bplcon0 || '1200'},$104,$${opt.bplcon2 || '0024'}\n`;
  (opt.planes || ['plane']).forEach((p, i) => s += ` dc.w $${(0xe0 + i * 4).toString(16)},${p}>>16,$${(0xe2 + i * 4).toString(16)},${p}&$ffff\n`);
  for (let i = 0; i < 8; i++) { const p = (opt.sprites || [])[i] || 'null'; s += ` dc.w $${(0x120 + i * 4).toString(16)},${p}>>16,$${(0x122 + i * 4).toString(16)},${p}&$ffff\n`; }
  s += ' dc.w $180,0,$182,$f00\n';
  for (let i = 1; i < 16; i++) s += ` dc.w $${(0x1a0 + i * 2).toString(16)},$${(i * 0x111).toString(16)}\n`;
  s += (opt.copper || '') + ' dc.w $ffff,$fffe\nnull: dc.l 0,0\n' + (opt.data || '') + '\n section data\nplane: ds.b 40*256\nfull: dcb.b 40*256,$ff\n';
  return s;
};
// checks: [x, y, colour]: colour ($rgb) of the pixel at x,y in the bitplanes
function displays(name, opt, checks) {
  test('sprites: ' + name, () => {
    const r = build({ files: { 'main.asm': SCREEN(opt) }, main: 'main.asm', fx: { platform: 'OCS' } });
    check(r.ok, 'does not assemble: ' + r.errors);
    r.run('start');
    r.ev(`var screenImg = null;
      BACKBUF_CVS = { width: 483, height: 470 };
      BACKBUF_CTX = { setTransform() {}, drawImage() {}, getImageData: (x, y, w, h) => ({ width: w, data: new Uint8ClampedArray(w * h * 4) }), putImageData: i => { screenImg = i; } };`);
    for (let frame = 0; frame < (opt.frames || 1); frame++) r.ev('MACHINE.customUpdate()');
    const bad = [];
    for (const [x, y, color] of checks) {
      const scale = r.ev('AMIGA_screenScaleX'); // x is in low resolution: 0.5 is the second pixel in high resolution
      const d = 4 * (scale * (483 * (62 - 27 + 0x2c + y) + 57 + 36) + Math.floor(x * scale));
      const got = r.ev(`((screenImg.data[${d}]>>4)<<8) | (screenImg.data[${d + 1}]&0xf0) | (screenImg.data[${d + 2}]>>4)`);
      if (got != color) bad.push(`${x},${y}: expected $${color.toString(16)}, got $${got.toString(16)}`);
    }
    check(bad.length == 0, bad.join('\n'));
  });
}
// POS and CTL words of a sprite displayed at x,y in the bitplanes
const posctl = (x, y, h, attached = false) => {
  const hs = x + 0x81, vs = y + 0x2c, ve = vs + h;
  return `$${(((vs & 255) << 8) | (hs >> 1)).toString(16)},$${(((ve & 255) << 8) | (attached ? 0x80 : 0) | ((vs >> 8) << 2) | ((ve >> 8) << 1) | (hs & 1)).toString(16)}`;
};
const sprite = (name, x, y, lines, attached) => `${name}: dc.w ${posctl(x, y, lines.length, attached)}\n` + lines.map(l => ` dc.w ${l}\n`).join('') + ' dc.w 0,0\n';
const LINE123 = '$a000,$6000'; // pixels: 1,2,3 then transparent

const line = (name, words) => `${name}: dc.w ${words}\n ds.b 60*256\n`;
const col = `dc.w ${Array.from({ length: 16 }, (_, i) => `$${(0x180 + 2 * i).toString(16)},$${(i * 0x111).toString(16)}`).join()}\n`;
displays('extra half-brite', { bplcon0: '6200', planes: ['a', 'z', 'z', 'z', 'z', 'a2'], copper: ' dc.w $180,$fff,$182,$e95\n', data: line('a', '$a000') + line('a2', '$c000') + line('z', '0') },
  [[0, 0, 0x742], [1, 0, 0x777], [2, 0, 0xe95], [3, 0, 0xfff]]);
displays('colour 0 when the bitplane DMA is off', { dmacon: '82a0', copper: ' dc.w $180,$123,$8001,$fffe,$180,$456\n' }, [[0, 5, 0x123], [160, 20, 0x123], [160, 200, 0x456], [319, 255, 0x456]]);
test('STE: 4096 colours after MACHINE.openGFX', () => {
  for (const [platform, color] of [['STE', 17], ['ST', 0]]) { // $8 is the darkest grey of the STE. The ST ignores this bit
    const r = build({ files: { 'a.asm': 'start: move.w #$888,$ffff8240.w\n rts\n' }, main: 'a.asm', fx: { platform } });
    check(r.ok, 'does not assemble: ' + r.errors);
    r.ev('MACHINE.openGFX({})');
    r.run('start');
    r.ev('ST_bitplanes_updateValues()');
    check(r.ev('ST_BITPLANES_CTX.pal[0]') == color, platform + ': ' + r.ev('ST_BITPLANES_CTX.pal[0]'));
  }
});
// 7 bitplanes: 4 are read, BPL5DAT and BPL6DAT give the other 2. $7777 and $cccc: red, green, blue, blue
const ham7 = { bplcon0: '7a00', planes: ['a', 'b', 'c', 'd', 'null', 'null'], copper: ' dc.w $118,$7777,$11a,$cccc\n' };
// values of the pixels: 1,2,4,4 then 8,8,8,8 then 0
const ham7Data = line('a', '$8000') + line('b', '$4000') + line('c', '$3000') + line('d', '$0f00');
displays('HAM with 7 bitplanes', { ...ham7, data: ham7Data }, [[0, 0, 0x100], [1, 0, 0x120], [2, 0, 0x124], [3, 0, 0x124], [4, 0, 0x824], [5, 0, 0x884], [6, 0, 0x888], [8, 0, 0x088], [10, 0, 0], [319, 0, 0]]);
displays('HAM with 7 bitplanes: scrolling', { ...ham7, scroll: '$22', copper: ham7.copper + ' dc.w $180,$fff\n', data: ham7Data }, [[0, 0, 0xfff], [1, 0, 0xfff], [2, 0, 0x1ff], [3, 0, 0x12f], [4, 0, 0x124], [6, 0, 0x824]]);
displays('7 bitplanes without HAM: extra half-brite', { ...ham7, bplcon0: '7200', copper: ham7.copper + ' dc.w $180,$fff\n', data: line('a', 0) + line('b', 0) + line('c', 0) + line('d', 0) }, [[0, 0, 0x777], [1, 0, 0]]);
displays('BPL5DAT and BPL6DAT are replaced when 6 bitplanes are read', { bplcon0: '6200', planes: ['z', 'z', 'z', 'z', 'z', 'full'], data: 'z: ds.b 40*256\n',
  copper: ' dc.w $180,$eee,$118,0,$11a,0,$3001,$fffe,$100,$7200\n' }, [[0, 0, 0x777], [0, 10, 0x777]]);
displays('copper MOVEs with 7 bitplanes: 8 pixels each', { ...ham7, bplcon0: '7200', copper: ' dc.w $118,0,$11a,0,$3c3d,$fffe,$180,$111,$180,$222,$180,$333\n', data: line('a', 0) + line('b', 0) + line('c', 0) + line('d', 0) }, [[7, 16, 0x111], [8, 16, 0x222], [16, 16, 0x333]]);
displays('high resolution', { bplcon0: '9200', window: '$8e,$2c81,$90,$2cc1,$92,$3c,$94,$d4', planes: ['a'], data: 'a: dc.w $a000,0\n dcb.b 74,0\n dc.w $0001,$4000\n ds.b 80*256\n' },
  [[0, 0, 0xf00], [0.5, 0, 0], [1, 0, 0xf00], [1.5, 0, 0], [319, 0, 0], [319.5, 0, 0xf00], [0, 1, 0], [0.5, 1, 0xf00], [1, 1, 0], [320, 0, 0]]);
displays('high resolution: sprites and scrolling', { bplcon0: '9200', scroll: '$11', window: '$8e,$2c81,$90,$2cc1,$92,$3c,$94,$d4', planes: ['a'], data: 'a: dc.w $a000,0\n ds.b 80*256\n' + sprite('s', 5, 0, [LINE123]), sprites: ['s'] },
  [[0.5, 0, 0], [1, 0, 0xf00], [1.5, 0, 0], [2, 0, 0xf00], [5, 0, 0x111], [5.5, 0, 0x111], [6, 0, 0x222], [6.5, 0, 0x222], [8, 0, 0]]);
displays('high resolution on a part of the screen', { bplcon0: '9200', window: '$8e,$2c81,$90,$2cc1,$92,$3c,$94,$d4', planes: ['a'], data: 'a: dcb.b 80*256,$aa\n', copper: ' dc.w $4001,$fffe,$92,$38,$94,$d0,$100,$1200\n' },
  [[0, 0, 0xf00], [0.5, 0, 0], [0, 30, 0xf00], [0.5, 30, 0xf00], [1, 30, 0], [1.5, 30, 0]]);
displays('16 pixels more on the left, hidden by the window', { window: '$8e,$2c81,$90,$2cc1,$92,$30,$94,$d0', scroll: 3, planes: ['a'], data: 'a: dc.w $0009,$8000\n ds.b 42*256\n' },
  [[-1, 0, 0], [0, 0, 0], [1, 0, 0], [2, 0, 0xf00], [3, 0, 0xf00], [4, 0, 0]]);
displays('address of a bitplane changed by the copper', { planes: ['a'], data: 'a: dcb.b 40*256,$80\nb: dcb.b 40*8,$40\n', copper: ' dc.w $3001,$fffe,$e0,b>>16,$e2,b&$ffff\n dc.w $3801,$fffe,$100,$0200\n dc.w $3a01,$fffe,$e0,a>>16,$e2,a&$ffff,$100,$1200\n' },
  [[0, 3, 0xf00], [1, 3, 0], [0, 4, 0], [1, 4, 0xf00], [1, 11, 0xf00], [0, 12, 0], [1, 12, 0], [0, 14, 0xf00], [1, 14, 0]]);
// copper WAIT: 1 unit is 2 low resolution pixels, $3d is the left edge of the bitplanes. Colour 0 is black before the WAITs
displays('copper WAIT at the left edge and in the middle', { copper: ' dc.w $3c3d,$fffe,$180,$111,$3c8d,$fffe,$180,$222,$3cdd,$fffe,$180,$333\n' },
  [[-1, 16, 0], [0, 16, 0x111], [159, 16, 0x111], [160, 16, 0x222], [319, 16, 0x222], [320, 16, 0x333], [0, 17, 0x333]]);
displays('copper MOVEs in a row: 8 pixels each', { copper: ' dc.w $3c3d,$fffe,$180,$111,$180,$222,$180,$333\n' }, [[7, 16, 0x111], [8, 16, 0x222], [15, 16, 0x222], [16, 16, 0x333]]);
displays('copper WAIT at the beginning of a line: 11 MOVEs before the image', { copper: ` dc.w $3c01,$fffe,${'$182,$fff,'.repeat(10)}$180,$111,$180,$222\n` }, [[-36, 15, 0], [331, 15, 0], [-36, 16, 0x111], [-34, 16, 0x111], [-33, 16, 0x222]]);
displays('copper WAIT for a line already passed', { copper: ' dc.w $3c01,$fffe,$180,$111,$30dd,$fffe,$180,$222\n' }, [[-36, 16, 0x222]]);
displays('copper WAIT on each line, without the line number', { copper: ' dc.w ' + ['$3c01', '$3d01', '$3e01'].map(w => w + ',$fffe,$180,0,$008d,$80fe,$180,$555').join() + '\n' },
  [[159, 16, 0], [160, 16, 0x555], [331, 16, 0x555], [-36, 17, 0], [159, 18, 0], [160, 18, 0x555], [0, 19, 0x555]]);
displays('copper WAIT below line 255', { copper: ' dc.w $ffdf,$fffe,$180,$111,$0001,$fffe,$180,$222,$018d,$fffe,$180,$333\n' },
  [[0, 211, 0], [323, 211, 0], [324, 211, 0x111], [0, 212, 0x222], [159, 213, 0x222], [160, 213, 0x333]]);
displays('copper WAIT below line 255, with $ffe1', { copper: ' dc.w $ffe1,$fffe,$0001,$fffe,$180,$222,$2001,$fffe,$180,$333\n' }, [[330, 211, 0], [-36, 212, 0x222], [331, 243, 0x222], [-36, 244, 0x333]]);
displays('copper SKIP', { copper: ' dc.w $3c8d,$fffe,$3c7d,$ffff,$180,$111,$3ce1,$ffff,$180,$222\n' }, [[200, 16, 0x222]]);
displays('narrow window', { window: '$8e,$2c91,$90,$2cb1,$92,$38,$94,$d0', planes: ['full'], sprites: ['s'], data: sprite('s', 14, 0, ['$ffff,$ffff']) },
  [[0, 0, 0], [15, 0, 0], [16, 0, 0x333], [29, 0, 0x333], [30, 0, 0xf00], [303, 0, 0xf00], [304, 0, 0], [319, 0, 0]]);
displays('window wider than the bitplanes', { window: '$8e,$2c81,$90,$2cc1,$92,$40,$94,$c8', scroll: 2, planes: ['full'] },
  [[15, 0, 0], [17, 0, 0], [18, 0, 0xf00], [305, 0, 0xf00], [306, 0, 0]]);
displays('position and colours', { sprites: ['s'], data: sprite('s', 11, 5, [LINE123, '$8000,$8000']) },
  [[10, 5, 0], [11, 5, 0x111], [12, 5, 0x222], [13, 5, 0x333], [14, 5, 0], [11, 4, 0], [11, 6, 0x333], [12, 6, 0], [11, 7, 0]]);
displays('colours of each pair', { sprites: ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'], data: [0, 1, 2, 3, 4, 5, 6, 7].map(i => sprite('s' + i, i * 20, 0, [LINE123])).join('') },
  [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i * 20 + 2, 0, ((i >> 1) * 4 + 3) * 0x111]));
displays('line above 255', { sprites: ['s'], data: sprite('s', 0, 230, [LINE123, LINE123]) }, [[0, 229, 0], [0, 230, 0x111], [0, 231, 0x111], [0, 232, 0]]);
displays('VSTART below 256 and VSTOP above', { sprites: ['s'], data: sprite('s', 0, 208, Array(10).fill(LINE123)) }, [[0, 207, 0], [0, 208, 0x111], [0, 217, 0x111], [0, 218, 0]]);
displays('starts in the top border', { sprites: ['s'], data: sprite('s', 0, -4, [LINE123, LINE123, LINE123, LINE123, '$8000,$8000']) }, [[0, 0, 0x333], [0, 1, 0]]);
displays('cut by the left border', { sprites: ['s'], data: sprite('s', -2, 0, [LINE123]) }, [[0, 0, 0x333], [1, 0, 0]]);
displays('cut by the right border', { sprites: ['s'], data: sprite('s', 319, 0, [LINE123]) }, [[319, 0, 0x111]]);
displays('reuse down the screen', { sprites: ['s'], data: `s: dc.w ${posctl(10, 5, 2)},${LINE123},${LINE123},${posctl(50, 8, 1)},${LINE123},${posctl(90, 10, 1)},${LINE123},0,0\n` },
  [[10, 5, 0x111], [10, 6, 0x111], [10, 7, 0], [50, 7, 0], [50, 8, 0x111], [50, 9, 0], [90, 10, 0x111], [90, 11, 0]]);
displays('same image at the second frame', { frames: 2, sprites: ['s'], data: sprite('s', 11, 5, [LINE123]) }, [[11, 5, 0x111], [11, 6, 0]]);
displays('attached', { sprites: ['s0', 's1'], data: sprite('s0', 0, 0, ['$5500,$3300']) + sprite('s1', 0, 0, ['$0f00,$00ff'], true) },
  [[0, 0, 0], [1, 0, 0x111], [2, 0, 0x222], [3, 0, 0x333], [4, 0, 0x444], [7, 0, 0x777], [8, 0, 0x888], [15, 0, 0x888]]);
displays('attached: only one of the two is there', { sprites: ['s0', 's1'], data: sprite('s0', 0, 0, ['$8000,$8000']) + sprite('s1', 40, 0, ['$8000,$0000'], true) }, [[0, 0, 0x333], [40, 0, 0x444]]);
displays('priority between sprites', { sprites: ['s0', 's1', 's2'], data: sprite('s0', 1, 0, ['$8000,0']) + sprite('s1', 0, 0, ['$e000,$e000']) + sprite('s2', 0, 0, ['$f000,0']) },
  [[0, 0, 0x333], [1, 0, 0x111], [2, 0, 0x333], [3, 0, 0x555]]);
for (const [pri, front] of [['0000', [0, 0, 0, 0]], ['0008', [1, 0, 0, 0]], ['0010', [1, 1, 0, 0]], ['0024', [1, 1, 1, 1]]])
  displays('priority with the playfield, BPLCON2=$' + pri, { bplcon2: pri, planes: ['full'], sprites: ['s0', null, 's2', null, 's4', null, 's6'], data: [0, 2, 4, 6].map(i => sprite('s' + i, i * 20, 0, ['$8000,0'])).join('') },
    front.map((f, i) => [i * 40, 0, f ? (i * 4 + 1) * 0x111 : 0xf00]));
displays('behind the playfield, but visible where it is empty', { bplcon2: '0000', sprites: ['s0'], data: sprite('s0', 0, 0, ['$8000,0']) }, [[0, 0, 0x111]]);
displays('dual playfield: behind playfield 1, in front of playfield 2', { bplcon0: '2600', bplcon2: '0020', planes: ['full', 'full'], sprites: ['s0'], data: sprite('s0', 0, 0, ['$8000,0']) }, [[0, 0, 0xf00]]);
displays('dual playfield: only playfield 2 has a pixel', { bplcon0: '2600', bplcon2: '0020', planes: ['plane', 'full'], sprites: ['s0'], data: sprite('s0', 0, 0, ['$8000,0']) }, [[0, 0, 0x111]]);
displays('DMA off', { dmacon: '8380', sprites: ['s'], data: sprite('s', 0, 0, [LINE123]) }, [[0, 0, 0]]);
displays('no bitplane, no sprite', { bplcon0: '0200', sprites: ['s'], data: sprite('s', 0, 0, [LINE123]) }, [[0, 0, 0]]);
displays('written by the copper, without DMA', { dmacon: '8380', copper: ` dc.w $3001,$fffe,$140,$3050,$142,0,$146,$6000,$144,$a000\n dc.w $3201,$fffe,$142,0\n` },
  [[31, 3, 0], [31, 4, 0x111], [31, 5, 0x111], [31, 6, 0]]);

// ----------------------------------------------------------- opcodes
test('opcodes: same bytes as the GNU assembler', () => {
  const src = ['start: nop'], expected = {};
  require('fs').readFileSync(require('path').join(__dirname, 'opcodes.txt'), 'utf8').split(/\r?\n/).forEach((l, i) => {
    if (!l || l[0] == ';') return;
    let [bytes, instr] = l.split('\t');
    const label = instr.match(/^(\w+): *(.*)/);
    if (label) { src.push(label[1] + ':'); instr = label[2]; }
    const usesData = /tab|back/.test(instr);
    if (usesData) src.push(`back${i}: dc.w 1`);
    src.push(' ' + instr.replace('tab', 'tab' + i).replace('back', 'back' + i));
    expected[src.length - 1] = [bytes, instr];
    if (usesData) src.push(`tab${i}: dc.w 1,2`);
  });
  src.push(' rts');
  const r = build({ files: { 'main.asm': src.join('\n') + '\n' }, main: 'main.asm' });
  check(r.ok, r.errors);
  const got = JSON.parse(r.ev(`JSON.stringify(cp.strings.lines.filter(l => l.asmBytes && l.path.toUpperCase() == 'MAIN.ASM').map(l =>
    [l.line, Array.from(CPU_CODE_SECTION.subarray(l.codeSectionOfs, l.codeSectionOfs + l.asmBytes.length)).map(b => b.toString(16).padStart(2, '0')).join('')]))`));
  const bad = [];
  let count = 0;
  for (const [line, bytes] of got) {
    if (!expected[line]) continue;
    count++;
    if (bytes != expected[line][0]) bad.push(`${expected[line][1]}: expected ${expected[line][0]}, got ${bytes}`);
  }
  check(bad.length == 0, bad.join('\n'));
  check(count == Object.keys(expected).length, 'missing instructions');
});

test('cpu: every instruction gives the same result as a real 68000 core', () => {
  const bad = require('./cpu.js').check();
  check(bad.length == 0, bad.length + ' instructions are wrong: ' + bad.slice(0, 20).join(' | '));
});
test('instructions: every legal form of the 68000 has the right opcode, result and duration', () => {
  const bad = require('./instructions.js').check();
  check(bad.length == 0, bad.length + ' instructions are wrong: ' + bad.slice(0, 20).join(' | '));
});
test('instructions: same durations as on a real ST', () => {
  const bad = require('./instructions.js').checkST();
  check(bad.length == 0, bad.length + ' durations are different: ' + bad.slice(0, 20).join(' | '));
});
const timing = ` lsr.w #2,d1
 move.w -(a0),d2
 move.w (a0),d2
 rts
 data
 dc.w 1
buf: dc.w 2
`; // 10+10+8+16 on the Amiga, 12+8+8+16 on the ST: the two first instructions pair
const cycles = expected => r => { const n = r.ev('M68K_CYCLES'); check(n == expected, `expected ${expected} cycles, got ${n}`); };
const NO_DMA = 'OCS_CONFIG.count_dma = false';
runs('duration on the Amiga', 'start: lea buf,a0\n' + timing, { D2: 1 }, { js: NO_DMA, after: cycles(12 + 44) });
runs('duration on the ST', 'start: lea buf,a0\n' + timing, { D2: 1 }, { fx: { platform: 'ATARI_STE' }, after: cycles(12 + 44) });
runs('duration on the ST, without pairing', 'start: lea buf,a0\n lsr.w #2,d1\n nop\n move.w -(a0),d2\n rts\n data\n dc.w 1\nbuf: dc.w 2\n', { D2: 1 }, { fx: { platform: 'ATARI_STE' }, after: cycles(12 + 12 + 4 + 12 + 16) });
runs('duration of loops and shifts', `start: moveq #3,d0
 moveq #5,d1
.l: lsl.l d1,d2
 dbf d0,.l
 rts
`, { D0: 0xffff }, { js: NO_DMA, after: cycles(8 + 4 * 18 + 3 * 10 + 14 + 16) });
runs('move sr, reset, usp', `start: move.w #$2700,sr
 move.w sr,d0
 andi.w #$f8ff,sr
 move.w sr,-(sp)
 ori.w #$11,sr
 move.w sr,d2
 move.w (sp)+,sr
 move.w sr,d1
 reset
 move.l a7,a0
 move.l a0,usp
 move.l usp,a1
 cmp.l a0,a1
 seq d3
 stop #$2004
 move.w sr,d4
 rts
`, { D0: 0x2700, D1: 0x2000, D2: 0x2011, D3: 0xff, D4: 0x2004 });
runs('jsr and jmp to a fixed address', `start: move.l #$7a074e75,buf
 jsr $10000
 move.l #$7c084e75,buf+8
 jsr $10008.l
 jmp $10008
 data
buf: dcb.b 32,0
`, { D5: 7, D6: 8 });
runs('dbt, btst dn,#value, asl #1,(an)', `start: moveq #3,d0
 dbt d0,start
 moveq #4,d1
 btst d1,#$10
 sne d2
 btst d1,#$ef
 seq d3
 lea buf,a0
 asl.w #1,(a0)+
 roxr.w #1,(a0)
 move.l buf,d4
 rts
 data
buf: dc.w $4001,$8001
`, { D0: 3, D2: 0xff, D3: 0xff, D4: 0x80024000 });
fails('andi dn,sr', 'start: andi.w d0,sr\n rts\n', /SR can only be used with MOVE/);
runs('list of registers of movem, in any order', `start: moveq #1,d0
 moveq #2,d3
 lea 5.w,a2
 movem.l a2/d3/d0,-(sp)
 movem.l (sp)+,d5-d7
 rts
`, { D5: 1, D6: 2, D7: 5 });
runs('link, unlk, st, tas, rtr', `start: link a6,#-8
 move.l #$1234,-4(a6)
 move.l -4(a6),d0
 unlk a6
 st d1
 moveq #1,d2
 tas d2
 bsr.s .sub
 scs d3
 rts
.sub: move.w #1,-(sp)
 rtr
`, { D0: 0x1234, D1: 0xff, D2: 0x81, D3: 0xff });

// ----------------------------------------------------------- macros
runs('absolute short addresses', `start: move.l #vbl,$70.w
 lea vbl(pc),a1
 move.l $70.w,d0
 sub.l a1,d0
 lea $ffff8000.w,a0
 rts
vbl: rte
`, { D0: 0, A0: 0xffff8000 }, { fx: { platform: 'STE' } });
runs('EQU using the address of a label', `LAST equ table+4
SIZE equ tableEnd-table
COUNT equ SIZE/2
HALF = COUNT/2
start: move.w LAST,d0
 lea LAST,a0
 move.w (a0),d1
 move.w #SIZE,d2
 moveq #COUNT-1,d3
.loop: dbra d3,.loop
 lea LAST(pc),a1
 move.w -2(a1),d4
 move.w #2*SIZE,d5
 lea table+SIZE,a2
 sub.l #tableEnd,a2
 moveq #HALF,d6
 moveq #LENGTH,d7
 rts
table: dc.w 1,2,3,4
tableEnd: dc.w SIZE
other: dc.b 1,2,3,4,5,6
LENGTH = *-other
 even
`, { D0: 3, D1: 3, D2: 8, D3: 0xffff, D4: 2, D5: 16, A2: 0, D6: 2, D7: 6 });
runs('IFC and IFNC', `start: moveq #0,d0
 ifc "abc","abc"
 addq.w #1,d0
 endc
 ifc "abc","abd"
 addq.w #2,d0
 endc
 ifnc "abc","abd"
 addq.w #4,d0
 endc
 ifnc 'a b','a b'
 addq.w #8,d0
 endc
 rts
`, { D0: 5 });
runs('macro: conditions depend on the arguments', `load macro
 ifc "\\2",""
 moveq #\\1,d0
 else
 moveq #\\1,\\2
 endc
 ifgt \\1-10
 addq.w #1,d7
 endc
 endm
start: moveq #0,d7
 load 5
 load 20,d1
 load 30,d2
 rts
`, { D0: 5, D1: 20, D2: 30, D7: 2 });
runs('macro: arguments with commas, NARG', `get macro
 move.w \\1,\\2
 moveq #narg,d6
 endm
start: moveq #2,d1
 lea table,a0
 get 2(a0,d1.w),d0
 get <table+2>, d2
 rts
 data
table: dc.w 1,2,3
`, { D0: 3, D2: 2, D6: 2 });
runs('macro: macros and rept inside a macro', `one macro
 addq.w #\\1,d0
 endm
many macro
 rept \\1
 one \\2
 endr
 endm
countdown macro
 ifgt \\1
 addq.w #1,d1
 countdown \\1-1
 endc
 endm
start: moveq #0,d0
 moveq #0,d1
 many 3,2
 many 2,1
 countdown 4
 rts
`, { D0: 8, D1: 4 });

// ----------------------------------------------------------- stack and keyboard
runs('stack: clr to the stack is allowed', `start: clr.l -(sp)
 clr.w -(sp)
 addq.l #6,sp
 moveq #1,d0
 rts
`, { D0: 1 });
runs('atari: keyboard register', `start: moveq #0,d0
 cmp.b #$39,$fffffc02.w
 beq.s .key
 moveq #1,d0
.key: move.b #$12,$fffffc02
 rts
`, { D0: 1 }, { fx: { platform: 'STE' } });

// ----------------------------------------------------------- commands of the MCP server (page side)
test('mcp: commands of the page', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': `SIZE equ 40
start: moveq #0,d1
 rts
double: add.w d0,d0
 bsr.s .sub
 rts
.sub: addq.w #1,d0
 rts
 data
table: dc.w 1,2,$1234
` } });
  check(r.ok, r.errors);
  r.ev(`sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }; MYFX = { couldStart: true, SYS_initialized: true, updatedFramesCount: 0 }; imgDataToScreen = () => {}; link = new MCPLink();`);
  const cmd = (name, args) => { const v = r.ev(`JSON.stringify(link.cmd_${name}(${JSON.stringify(args || {})}))`); return v === undefined ? v : JSON.parse(v); };
  const adrs = r.ev("link.parseAddress('table')");
  check(r.ev("link.parseAddress('table+4')") == adrs + 4, 'label+4');
  check(r.ev("link.parseAddress('$10+SIZE-0x8')") == 48, 'constants');
  check(/: 0001 0002 1234$/.test(cmd('read_memory', { address: 'table', count: 3 })), 'read_memory');
  cmd('write_memory', { address: 'table+2', values: ['$abcd', 'SIZE'] });
  check(/: 0001 abcd 0028$/.test(cmd('read_memory', { address: 'table', count: 3 })), 'write_memory');
  const call = cmd('call_routine', { label: 'double', registers: { d0: 21 } });
  check(call.completed && call.registers.d0 == '$2b' && call.instructions == 5, 'call_routine: ' + JSON.stringify(call));
  check(/double:\n.*ADD\.W D0,D0/.test(cmd('list_code', { address: 'double', count: 2 })), 'list_code');
  const bp = cmd('set_breakpoint', { file: 'main.asm', line: 7 });
  check(bp.length == 1 && bp[0].line == 7, 'set_breakpoint');
  const stopped = cmd('call_routine', { label: 'double', registers: { d0: 1 } });
  check(!stopped.completed && stopped.nextInstruction.line == 7 && stopped.registers.d0 == '$2', 'breakpoint: ' + JSON.stringify(stopped));
  check(cmd('clear_breakpoints').removed == 1, 'clear_breakpoints');
  check(cmd('find_symbols', { text: 'tab' }).total == 1, 'find_symbols');
});

// ----------------------------------------------------------- debugger
const DEBUG_SOURCE = `SIZE equ 40
start: moveq #3,d0
 bsr.s double
 move.w d0,result
 lea table,a0
 moveq #2,d6
.loop: add.w (a0)+,d3
 dbra d6,.loop
 rts
double: move.l d1,-(sp)
 bsr.s addone
 add.w d0,d0
 move.l (sp)+,d1
 rts
addone: addq.w #1,d0
 rts
 data
result: dc.w 0
table: dc.w 1,2,-3
`;
test('debugger: expressions', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': DEBUG_SOURCE } });
  check(r.ok, r.errors);
  r.run('start');
  const value = e => r.ev(`DebugTools.evaluate(${JSON.stringify(e)}).value`);
  const table = value('#table');
  for (const [e, v] of [['d0', 8], ['d0.w', 8], ['result', 8], ['table+2', 2], ['table+4.w', -3], ['-2(a0)', -3], ['SIZE*2+1', 81],
    ['(1+2)*3', 9], ['#table+2', table + 2], ['d0.w==8', 1], ['d0.w<8', 0], ['$10', 16], ['%101', 5], ['a0', table + 6]]) {
    check(value(e) === v, `${e}: ${value(e)} instead of ${v}`);
  }
  let error = '';
  try { value('nolabel'); } catch (e) { error = e.message; }
  check(/Unknown name/.test(error), 'unknown name: ' + error);
  r.ev(`DebugTools.assign('d5','$1234'); DebugTools.assign('result','table+2')`);
  check(value('d5') === 0x1234 && value('result') === 2, 'assign');
});
// runs one instruction at a time, calls onStep with the text of the next one
const trace = (r, onStep) => {
  r.ev(`stepHook = null; const before_ = DEBUGGER_BeforeInstr; DEBUGGER_BeforeInstr = function() { stepHook(M68K_CURLINE.filtered); };`);
  r.ev('(f => { stepHook = f; })')(onStep);
};
test('debugger: call stack', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': DEBUG_SOURCE } });
  let depth = null; const seen = [];
  trace(r, text => { seen.push(text); if (/ADDQ.* #1,D0/i.test(text)) depth = r.ev('DebugTools.callStack().map(c => c.line).join()'); });
  r.run('start');
  check(depth !== null, 'addone not reached: ' + seen.join());
  check(depth == '15,11,3', 'call stack: ' + depth);
});
test('debugger: breakpoint conditions, hit counts and messages', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': DEBUG_SOURCE } });
  const hits = info => {
    r.ev(`theLine = PARSER_lines.find(l => /ADD\\.W \\(A0\\)\\+,D3/i.test(l.filtered)); theLine.breakpointInfo = ${JSON.stringify(info)}; regs.d[3] = 0; messages = []; DebugTools.onLog = m => messages.push(m);`);
    const found = [];
    r.ev('(f => { stepHook = f; })')(() => { if (r.ev('M68K_CURLINE == theLine && DebugTools.breakpointHits(theLine)')) found.push(r.ev('regs.d[6]')); });
    r.run('start');
    return found.join();
  };
  trace(r, () => {});
  check(hits({}) == '2,1,0', 'plain');
  check(hits({ condition: 'd6.w == 1' }) == '1', 'condition');
  check(hits({ hits: '2' }) == '1,0', 'hits');
  check(hits({ hits: '== 3' }) == '0', 'hits ==');
  check(hits({ log: 'd3 is {d3.w}' }) == '' && r.ev('messages.length') == 3 && /^d3 is .*1/.test(r.ev('messages[1]')), 'message: ' + r.ev('messages.join()'));
});
test('time machine: undo and redo registers and memory', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': DEBUG_SOURCE } });
  const states = [];
  const state = () => r.ev(`[M68K_IP, ...regs.d, ...regs.a].map(v => v >>> 0).join() + ' ' + Array.from(MACHINE.ram).reduce((h, b) => (h * 31 + b) | 0, 7)`);
  trace(r, () => states.push(state()));
  r.run('start');
  const last = state();
  for (let i = states.length - 1; i >= 0; i--) {
    check(r.ev('TIME_MACHINE.move(false)'), 'move back ' + i);
    check(state() == states[i], 'state ' + i + ' differs');
  }
  check(!r.ev('TIME_MACHINE.move(false)'), 'the oldest instruction');
  check(r.ev('TIME_MACHINE.move(true)') && state() == states[1], 'forwards');
  r.ev('TIME_MACHINE.restorePresent()');
  check(r.ev('TIME_MACHINE.isPresent()') && state().split(' ')[1] == last.split(' ')[1], 'present');
  check(!r.ev('TIME_MACHINE.move(true)'), 'nothing after the present');
});
test('time machine: only the last instructions are kept', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': DEBUG_SOURCE }, config: { time_machine: 5 } });
  r.run('start');
  let n = 0;
  while (r.ev('TIME_MACHINE.move(false)')) n++;
  check(n == 5, n + ' instructions');
});

// ----------------------------------------------------------- locks, ranges, protected memory
// Executes a source and returns what stops it: [{line, text}]. js: executed before. The program goes on after each stop
function stops(src, js, opt = {}) {
  const r = build(Object.assign({ main: 'main.asm', files: { 'main.asm': src } }, opt));
  check(r.ok, 'does not assemble: ' + r.errors);
  r.ev(`var stopList = []; debug = m => stopList.push({ line: M68K_CURLINE.line + 1, text: String(m) }); DEBUGGER_onDataBreakpoint = debug;`);
  if (js) r.ev(js);
  r.run('start');
  r.list = r.ev('JSON.stringify(stopList)');
  r.stops = JSON.parse(r.list);
  return r;
}
function stopsAt(name, src, js, expected, text, opt) {
  test('checks: ' + name, () => {
    const r = stops(src, js, opt);
    check(r.stops.map(s => s.line).join() == expected, 'stops at ' + r.list);
    if (text) check(text.test(r.stops.map(s => s.text).join('\n')), 'text: ' + r.list);
  });
}
const REGS = `start: moveq #1,d3
 ;>JS lock(d3,0xffff,"counter")
 move.l #$50001,d3
 moveq #7,d3
 moveq #8,d3 ; M68KWB_NOERROR
 moveq #8,d3
 moveq #9,d3
 ;>JS unlock(d3)
 moveq #0,d3
 rts
`;
stopsAt('lock() on the low word, once for each change', REGS, '', '4,7', /D3\.W is locked for: counter\. It was \$1, it is now \$7/);
stopsAt('locks disabled', REGS, 'DebugChecks.off = { locks: true }', '');
const LOOP = `start: bsr.s work
 moveq #5,d3
 rts
work: movem.l d3/a0,-(sp)
 nop
 moveq #1,d2
 moveq #4,d3
 movem.l (sp)+,d3/a0
 rts
`;
const at = (line, js) => `{ const old_ = DEBUGGER_BeforeInstr; let done_ = false; DEBUGGER_BeforeInstr = () => { old_(); if (!done_ && M68K_CURLINE.line + 1 == ${line}) { done_ = true; ${js}; } }; }`;
stopsAt('lock until the end of the routine', LOOP, at(5, "DebugChecks.command('lock d3 return my value')"), '7', /locked for: my value/);
stopsAt('lock of the debugger', LOOP, at(5, "DebugChecks.command('lock d3')"), '7,8,2');
stopsAt('breakpoint on a register', LOOP, at(5, "DebugChecks.watches = [{ register: 'd3', val: DebugChecks.watchValue({ register: 'd3' }), condition: 'd3 == 4' }]"), '7', /d3 has changed: .* becomes \$4/);
const MEMORY = `start: lea buffer,a0
 lea table,a1
 moveq #4,d0
.fill: move.w d0,(a0)+
 dbra d0,.fill
 move.w (a1),d1
 move.w 2(a1),(a1)
 move.b #1,3(a1)
 rts
 data
buffer: ds.w 4
table: dc.w 5,6
end: dc.w 0
`;
stopsAt('protected memory', MEMORY, "DebugChecks.addZone(Object.assign(DebugChecks.resolve('table'), { reason: 'sinus' }))", '4,7,8', /Protected memory written: 2 bytes at \$\w+ \(table\)\. table is protected for: sinus \(\$\w+, 4 bytes\)/);
stopsAt('protected memory, read only', MEMORY, "TOOLS.protect(TOOLS.getLabelAdrs('table'), 2, '', 'read')", '6', /memory read/);
stopsAt('several protected zones', MEMORY, "TOOLS.protect(TOOLS.getLabelAdrs('buffer'), 2); TOOLS.protect(TOOLS.getLabelAdrs('table') + 3, 1)", '4,8');
stopsAt('protect() in the source', MEMORY.replace(' moveq #4,d0', ' ;>JS protect(label("table"), 4)').replace(' move.w (a1),d1', ' ;>JS unprotect(label("table"))').replace('#4', '#0').replace('move.w d0,(a0)+', 'move.w d0,8(a0)'), 'regs.d[0]=0', '4');
stopsAt('address register kept in a buffer', MEMORY, at(3, "DebugChecks.command('keep a0 in buffer'); DebugChecks.command('keep a1 in table')"), '4', /A0: 2 bytes at \$\w+ \(table\), 2 bytes overflow/);
stopsAt('breakpoint on a change of the memory', MEMORY, "DebugChecks.addZone({ start: TOOLS.getLabelAdrs('table'), size: 2, onChange: true, breakpoint: true })", '4,7', /written at .*: \$0005 becomes \$0000/);
stopsAt('breakpoint on memory with a condition', MEMORY, "DebugChecks.addZone({ start: TOOLS.getLabelAdrs('table'), size: 2, breakpoint: true, condition: 'table == 6' })", '7');
stopsAt('the interrupt must restore a locked register', LOOP + 'vbl: moveq #9,d3\n move.w d3,d4\n rte\n',
  at(5, "DebugChecks.command('lock d3'); M68K_VBL_CALLBACK = CODERPARSER_SINGLETON.getLabelCodeSectionOffset('vbl'); M68K_FORCENEXTVBL = true; CPU_LAST_INTERRUPT_TIME = Infinity"), '12,7,8,2', /The interrupt did not restore it/);
stopsAt('memory written by the blitter', `start: lea $dff000,a6
 move.w #$8240,$96(a6)
 move.l #$01000000,$40(a6)
 move.l #buffer,$54(a6)
 move.w #0,$66(a6)
 move.w #64+4,$58(a6)
 rts
 data
buffer: ds.w 2
table: dc.w 5,6
`, "TOOLS.protect(TOOLS.getLabelAdrs('table'), 4)", '6', /written by the blitter/);
test('checks: go back to the last change', () => {
  const r = stops(MEMORY, '');
  const back = e => { r.ev('TIME_MACHINE.restorePresent()'); return [r.ev(`DebugChecks.goBackToChange(${JSON.stringify(e)})`), r.ev('DebugTools.lineAt(M68K_IP).line + 1')]; };
  for (const [e, line, text] of [['table', 8, /MOVE.B #1/i], ['table.w', 7, /\$0 becomes \$6/], ['d0.w', 5, /becomes \$ffff/], ['a1', 2, /./], ['buffer+2', 4, /./]]) {
    const b = back(e);
    check(b[1] == line && text.test(b[0]), e + ': line ' + b[1] + ', ' + b[0]);
  }
  r.ev('TIME_MACHINE.restorePresent()');
  let error = ''; try { back('d7'); } catch (e) { error = e.message; }
  check(/d7 was not changed by the last \d+ instructions/.test(error) && r.ev('TIME_MACHINE.isPresent()'), 'd7: ' + error);
});
test('checks: commands of the debug console', () => {
  const r = stops(MEMORY, '');
  const c = t => { try { return JSON.parse(r.ev(`JSON.stringify(DebugChecks.command(${JSON.stringify(t)})) || 'null'`)); } catch (e) { return e.message; } };
  check(c('table+2') === null && c('lock') === null, 'expressions are not commands');
  check(c('lock d9') == 'Not a register: d9' && c('keep d0 in table') == 'Only address registers can be kept in a buffer', 'errors');
  check(/data register/.test(c('protect d3')), 'a data register is not an address');
  c('lock d3.b loop counter'); c('keep a2 in buffer');
  check(/^lock d3\.b  loop counter  \(debugger\)\nkeep a2 in \$\w+ \(buffer\) \.\. \$\w+  \(debugger\)$/.test(c('checks').text), 'checks: ' + c('checks').text);
  c('unlock d3'); c('free a2');
  check(/Nothing/.test(c('checks').text), 'removed: ' + c('checks').text);
  const p = c('protect table 2 all sinus table').protect;
  check(p && p.size == 2 && p.read && p.write && p.reason == 'sinus table' && /^table$/i.test(p.expression), JSON.stringify(p));
  check(/^\$1234  4660/.test(c('js regs.d[7] = 0x1234').text) && /^\$2468/.test(c('js d7.w * 2').text), 'js: ' + JSON.stringify(c('js d7.w * 2')));
  check(r.ev(`DebugChecks.hardware().some(h => h.name == 'COLOR0' && h.group == 'Palette')`), 'hardware: ' + r.ev(`JSON.stringify(DebugChecks.hardware().slice(0,40))`));
});
test('user_fx: options of config.js for one FX', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': 'start: rts\n' } });
  const values = () => r.ev(`JSON.stringify([ASSEMBLER_CONFIG.allow_ds_0, ASSEMBLER_CONFIG.defines.map(d => d.name).join(), OCS_CONFIG.RAMSIZE, CPU_CONFIG.watchdog_maxInstr])`);
  const before = values();
  r.ev(`main_applyFXConfig({ fxName: 'a', watchdog: 0, config: { ASSEMBLER_CONFIG: { allow_ds_0: true, defines: [{ name: 'DEBUG', value: 1 }] }, OCS_CONFIG: { RAMSIZE: 1000 } } })`);
  check(values() == '[true,"M68KWB,DEBUG",1000,0]', values());
  r.ev(`main_applyFXConfig({ fxName: 'b' })`);
  check(values() == before, 'the options of the previous FX are still there: ' + values());
});
test('checks: copper list', () => {
  const r = stops('start: move.l #copper,$dff080\n rts\ncopper: dc.w $180,$f00,$2c07,$fffe,$ffdf,$fffe,$0107,$fffe,$182,$123,$ffff,$fffe\n');
  const t = r.ev('DebugChecks.copperList().map(c => c.text).join(" | ")');
  check(t == 'MOVE $0f00,COLOR0 | WAIT line 44, x $06 | WAIT line 255, x $de | WAIT line 257, x $06 | MOVE $0123,COLOR1 | END', t);
});
test('profiler: cycles of the routines and of the lines', () => {
  const source = 'start: bsr one\n bsr one\n move.l a7,d6\n lea buf,a7\n move.l d0,-(a7)\n move.l d6,a7\n bsr two\n rts\n' + // line 5: the stack pointer is used to write
    'one: nop\n rts\ntwo: bsr three\n nop\nback: rts\nthree: addq.l #4,a7\n rts\njump: pea one\n rts\n data\n ds.l 4\nbuf: dc.w 0\n';
  const r = build({ main: 'main.asm', files: { 'main.asm': source } });
  check(r.ok, r.errors);
  r.ev('PROFILER.start(2); PROFILER.frame(); M68K_CYCLES = 0;');
  r.run('start');
  const cycles = r.ev('M68K_CYCLES');
  r.ev('PROFILER.frame()');
  r.run('jump');
  r.ev('PROFILER.frame(); PROFILER.frame()');
  const get = n => JSON.parse(r.ev(`JSON.stringify(PROFILER.result(${n}))`));
  const p = get(0), by = {};
  for (const x of p.routines) by[x.name.toLowerCase()] = x;
  check(p.total == cycles && p.totals.length == 2 && !r.ev('PROFILER.on'), 'total: ' + p.total + ' / ' + cycles);
  check(by.start.total == cycles && by.one.calls == 2 && by.one.own == 2 * (4 + 16) && by.three.own == 8 + 16, JSON.stringify(p.routines));
  check(by.two.total == 18 + 24 && by.start.own == cycles - 40 - 42, 'two: ' + JSON.stringify(by.two)); // "three" returns to "start": the end of "two" is not executed
  const sum = list => list.reduce((t, x) => t + x.own, 0);
  check(sum(p.routines) == cycles && sum(p.lines) == cycles && sum(p.labels) == cycles, 'sums');
  const nop = p.lines.find(l => l.place[1] == 9);
  check(nop.own == 8 && nop.hits == 2 && /nop/i.test(nop.text) && /main\.asm$/i.test(p.files[nop.place[0]]), JSON.stringify(nop));
  const depth = [];
  for (let i = 0; i < p.calls.length; i += 4) depth.push(p.routines[p.calls[i]].name.toLowerCase() + p.calls[i + 3]);
  check(depth.join() == 'start0,one1,one1,two1,three2', depth.join());
  check(get(1).routines.length == 1 && get().frame == 0, 'a RTS used as a jump is not a return');
});
test('profiler: interrupt', () => {
  const r = build({ main: 'main.asm', files: { 'main.asm': 'start: bsr sub\n rts\nsub: nop\n nop\n rts\nvbl: bsr sub2\n rte\nsub2: rts\n' } });
  r.ev(`M68K_VBL_CALLBACK = CODERPARSER_SINGLETON.getLabelCodeSectionOffset('vbl'); PROFILER.start(1); PROFILER.frame(); M68K_FORCENEXTVBL = true;`);
  r.run('start');
  r.ev('PROFILER.frame()');
  const p = JSON.parse(r.ev('JSON.stringify(PROFILER.result())')), names = {};
  for (const x of p.routines) names[x.name.toLowerCase()] = x;
  check(names.vbl.interrupt && !names.sub.interrupt && names.vbl.calls == 1 && names.sub2.own == 16 && names.vbl.total == 18 + 16 + 20, JSON.stringify(p.routines));
  check(names.sub.own == 4 + 4 + 16 && names.start.total == p.total, JSON.stringify(p.routines));
});

// ----------------------------------------------------------- pause and resume, in asm and in JavaScript
// An FX executed by the real main loop. js: its class FX. Each step gives "asm: instruction" or "js line"
function page(asm, js, opt = {}) {
  const r = build({ main: 'main.asm', files: { 'main.asm': asm }, fx: Object.assign({ js: 'fx/fx.js', source: 'main.asm' }, opt.fx) });
  check(r.ok, r.errors);
  r.js = js;
  r.ev(`var T = []; ctx = document.createElement('canvas'); play = true; imgDataToScreen = onNewOutputResolution = () => {};
    BACKBUF_CTX = { drawImage() {}, save() {}, restore() {}, translate() {}, putImageData() {}, getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) };
    WATCHES = BENCHMARKS = { update() {}, entries: [] }; DEBUGPRIM.draw = () => {}; main_Alert = m => T.push('ALERT ' + m); main_Info = () => {}; debug = m => { T.push('debug ' + m); RUN.breakIn(); };
    CPU_CONFIG.vbl_from_cycles = true;
    var get = l => MACHINE.getRAMValue(CODERPARSER_SINGLETON.getLabelCodeSectionOffset(l), 2, false);
    var frame = (n = 1) => { while (n--) main_mainLoop(); };
    var where = () => !RUN.isWaiting() ? 'running' : RUN.waiting == 'js' ? 'js ' + JSTRACE.current.line : 'asm: ' + DebugTools.lineAt(M68K_IP).filtered.trim().toLowerCase();
    var step = mode => { RUN.resume(mode); frame(); return where(); };
    var asmBreak = text => { PARSER_lines.find(l => l.isInstr && l.filtered.toLowerCase().includes(text)).breakpoint = true; };
    var noBreak = () => { for (const l of PARSER_lines) if (l) l.breakpoint = false; JSTRACE.breakpoints.clear(); };`);
  r.ev(`{ const c = JSConverter.convert(js, { trace: ${!!opt.trace} }); JSTRACE.load('fx/fx.js', js, c, ${!!opt.trace}); (0, eval)(c.code + '; MYFX = new FX(); MYFX.SYS_initialized = true; MYFX.updatedFramesCount = 0;'); }`.replace(/\bjs\b(?=[,)])/g, JSON.stringify(js)));
  r.log.length = 0;
  r.steps = (mode, n) => { const list = []; while (n--) list.push(r.ev(`step('${mode}')`)); return list.join(' | '); };
  r.trace = () => r.ev('T.splice(0).join()');
  return r;
}
const TWO = 'one: moveq #1,d0\n addq.w #1,cnt1\n rts\ntwo: moveq #2,d0\n addq.w #1,cnt2\n rts\ncnt1: dc.w 0\ncnt2: dc.w 0\n';
const FX_TWO = `class FX {
  FX_Update() {
    T.push('A');
    invoke68K('one');
    T.push('B' + regs.d[0]);
    this.sub(5);
    T.push('C');
  }
  sub(x) {
    let y = x * 2;
    invoke68K('two');
    return y + regs.d[0];
  }
}`;
test('run: the JavaScript goes on after a breakpoint', () => {
  const r = page(TWO, FX_TWO);
  r.ev("asmBreak('cnt1'); frame()");
  check(r.ev('where()') == 'asm: addq.w #1,cnt1' && r.trace() == 'A', 'stopped: ' + r.ev('where()'));
  r.ev('frame(3)');
  check(r.trace() == '' && r.ev('get("cnt1")') == 0, 'the program must not move while it is paused');
  r.ev("noBreak(); RUN.resume('run'); frame()");
  check(r.trace() == 'B1,C' && r.ev('get("cnt1") + "," + get("cnt2") + "," + MYFX.updatedFramesCount') == '1,1,1', 'after run');
  r.ev('frame(2)');
  check(r.trace() == 'A,B1,C,A,B1,C' && r.ev('get("cnt2")') == 3, 'next frames');
});
test('run: steps from a routine to the next one, in the right order', () => {
  const r = page(TWO, FX_TWO);
  r.ev("asmBreak('cnt1'); frame(); noBreak()");
  const s = r.steps('into', 7);
  check(s == 'asm: rts | asm: moveq #2,d0 | asm: addq.w #1,cnt2 | asm: rts | running | asm: moveq #1,d0 | asm: addq.w #1,cnt1', s);
  check(r.trace() == 'A,B1,C,A', 'JavaScript');
  check(r.ev('JSTRACE.frames().map(f => f.name + ":" + f.line).join()') == 'FX.FX_Update:4', 'who called the asm: ' + r.ev('JSTRACE.frames().map(f => f.name + ":" + f.line).join()'));
});
test('run: a pause does not change what the program does', () => {
  const state = pause => {
    const r = page(TWO, FX_TWO);
    r.ev(pause ? 'RUN.breakIn(); for (let i = 0; i < 200 && MYFX.updatedFramesCount < 5; i++) { frame(); RUN.resume(i % 3 ? "into" : "over"); }' : 'frame(5)');
    return r.ev('MYFX.updatedFramesCount + " " + T.join() + get("cnt1") + get("cnt2") + regs.a[7]');
  };
  check(state(true) == state(false), state(true) + ' / ' + state(false));
});
test('run: breakpoint on a loop of one instruction', () => {
  const r = page('one: moveq #4,d7\n.l: dbra d7,.l\n rts\n', "class FX { FX_Update() { invoke68K('one'); } }");
  r.ev("asmBreak('dbra'); frame()");
  let n = 0;
  while (r.ev('RUN.isWaiting() && MYFX.updatedFramesCount == 0') && n < 20) { n++; r.ev("RUN.resume('run'); frame()"); }
  check(n == 5, n + ' stops');
});
test('run: step over and step out', () => {
  const r = page('one: bsr sub\n moveq #1,d1\n rts\nsub: moveq #2,d2\n bsr sub2\n rts\nsub2: rts\n', "class FX { FX_Update() { invoke68K('one'); } }");
  r.ev('RUN.breakIn(); frame()');
  const over = r.steps('over', 2);
  check(over == 'asm: moveq #1,d1 | asm: rts', over);
  r.ev("step('run'); RUN.breakIn(); frame(); step('into')");
  const out = r.steps('out', 1);
  check(out == 'asm: rts' && r.ev('regs.a[7] < MACHINE.endUserStack'), out);
});
test('run: an exception of the emulator is displayed, and the FX goes on', () => {
  const r = page(TWO, FX_TWO);
  r.ev("var ln = PARSER_lines.find(l => l.isInstr && l.filtered.toLowerCase().includes('cnt1')); var call = ln.call; ln.call = () => { throw new Error('bug'); }; frame()");
  check(/ALERT .*updating.*bug/s.test(r.trace()) && r.ev('DEBUGGER_insideInvoke') === null, 'message');
  r.ev('ln.call = call; frame()');
  check(r.trace() == 'A,B1,C', 'next frame');
});
test('run: asm called from a callback', () => {
  const r = page(TWO, "class FX { FX_Update() { T.push('A'); [1, 2].forEach(v => { invoke68K('one'); T.push(v); }); T.push('B'); } }");
  r.ev('frame()');
  check(r.trace() == 'A,1,2,B' && r.ev('get("cnt1")') == 2, 'without pause');
  r.ev("asmBreak('cnt1'); frame()");
  check(r.ev('where()') == 'asm: addq.w #1,cnt1', 'stopped');
  r.ev("noBreak(); RUN.resume('run'); frame(); T.length = 0; frame()");
  check(r.trace() == 'A,1,2,B' && r.ev('get("cnt1")') == 5, 'the asm is finished, and the next frame is normal: ' + r.ev('get("cnt1")'));
});
test('run: key pressed while paused', () => {
  const r = page(TWO, "class FX { FX_Update() { invoke68K('one'); } FX_OnKey(k) { invoke68K('two'); return true; } }");
  check(r.ev('RUN.launch(MYFX.FX_OnKey(1))') === true && r.ev('get("cnt2")') == 1, 'result');
  r.ev("asmBreak('cnt1'); frame(); RUN.launch(MYFX.FX_OnKey(1))");
  check(r.ev('get("cnt2")') == 1, 'must wait');
  r.ev("noBreak(); RUN.resume('run'); frame(2)");
  check(r.ev('get("cnt2")') == 2, 'done after the frame');
});
const HBL = 'start: move.l #hbl,$120.w\n move.b #0,$fffffa1b.w\n move.b #1,$fffffa21.w\n move.b #8,$fffffa1b.w\n move.b #2,$ffff8201.w\n move.b #0,$ffff8203.w\n rts\nhbl: addq.w #1,lines\n addq.w #1,lines2\n rte\nlines: dc.w 0\nlines2: dc.w 0\n';
test('run: breakpoint in a Timer B routine', () => {
  const r = page(HBL, "class FX { FX_Update() { T.push('A'); } }", { fx: { platform: 'STE' } });
  r.ev("invoke68K('start'); frame()");
  check(r.ev('get("lines")') == 200, 'lines: ' + r.ev('get("lines")') + r.trace());
  r.ev("asmBreak('lines2'); frame()");
  check(r.ev('where()') == 'asm: addq.w #1,lines2' && r.ev('get("lines") + "," + DEBUGGER_insideInvoke') == '201,HBL Timer B line: 0', r.ev('where() + get("lines") + DEBUGGER_insideInvoke'));
  r.ev("RUN.resume('run'); frame()");
  check(r.ev('get("lines") + "," + DEBUGGER_insideInvoke') == '202,HBL Timer B line: 1', 'next line');
  r.ev('MACHINE.customUpdate()');
  r.ev("noBreak(); RUN.resume('run'); frame()");
  check(r.ev('get("lines") + "," + get("lines2")') == '400,400', 'end of the picture: ' + r.ev('get("lines")'));
});
test('run: the VBL while tracing', () => {
  const r = page('one: move.w ticks,d0\n.wait: cmp.w ticks,d0\n beq.s .wait\n rts\nvbl: addq.w #1,ticks\n rte\nticks: dc.w 0\n', "class FX { FX_Update() { invoke68K('one'); } }");
  r.ev("M68K_VBL_CALLBACK = CODERPARSER_SINGLETON.getLabelCodeSectionOffset('vbl'); M68K_TICKS_PER_FRAME = 200; M68K_INTERRUPT_COUNTER = 0; RUN.breakIn(); frame()");
  let n = 0;
  while (r.ev('MYFX.updatedFramesCount') == 0 && n < 100) { n++; r.ev("step('into')"); }
  check(n < 100 && r.ev('get("ticks")') == 1, n + ' steps');
});

test('js: steps in the JavaScript and in the asm', () => {
  const r = page(TWO, FX_TWO, { trace: true });
  r.ev('RUN.breakIn(); frame()');
  check(r.ev('where()') == 'js 3', r.ev('where()'));
  const s = r.steps('into', 12);
  check(s == 'js 4 | asm: moveq #1,d0 | asm: addq.w #1,cnt1 | asm: rts | js 5 | js 6 | js 10 | js 11 | asm: moveq #2,d0 | asm: addq.w #1,cnt2 | asm: rts | js 12', s);
  check(r.ev('JSTRACE.frames().map(f => f.name + ":" + f.line).join()') == 'FX.sub:12,FX.FX_Update:6', 'call stack');
  check(r.ev('JSTRACE.variables(0).map(v => v.name + "=" + v.text).join()') == 'this=FX {updatedFramesCount: 0, SYS_initialized: true},y=10  $a,x=5' ||
    /y=10 {2}\$a,x=5$/.test(r.ev('JSTRACE.variables(0).map(v => v.name + "=" + v.text).join()')), 'variables: ' + r.ev('JSTRACE.variables(0).map(v => v.name + "=" + v.text).join()'));
  r.ev("JSTRACE.assign(0, 'y', 'x + 1')");
  check(r.ev("JSTRACE.evaluate(0, 'y * 2')") == 12, 'assign and evaluate');
  const end = r.steps('into', 3);
  check(end == 'js 7 | running | js 3', end);
});
test('js: step over, step out and breakpoints', () => {
  const r = page(TWO, FX_TWO, { trace: true });
  r.ev('RUN.breakIn(); frame()');
  const over = r.steps('over', 4);
  check(over == 'js 4 | js 5 | js 6 | js 7' && r.ev('get("cnt2")') == 1, over);
  r.ev("JSTRACE.breakpoints.set(11, { condition: 'y == 10' }); RUN.resume('run'); frame(2)");
  check(r.ev('where()') == 'js 11', 'breakpoint: ' + r.ev('where()'));
  const out = r.steps('out', 1);
  check(out == 'js 7' && r.ev('get("cnt2")') == 2, out);
  r.ev("JSTRACE.breakpoints.set(11, { condition: 'y == 11' }); RUN.resume('run'); frame(3)");
  check(r.ev('where()') == 'running', 'condition');
  r.ev("noBreak(); asmBreak('cnt2'); frame()");
  check(r.ev('where()') == 'asm: addq.w #1,cnt2', 'asm breakpoint');
  const next = r.steps('into', 2);
  check(next == 'asm: rts | js 12', next);
});
test('js: breakpoint() in the JavaScript', () => {
  const r = page(TWO, "class FX { FX_Update() {\n T.push('A');\n if (T.length) breakpoint('here');\n T.push('B');\n invoke68K('one'); } }");
  r.ev('frame(3)');
  check(r.ev('where()') == 'js 3' && r.trace() == 'A', r.ev('where()'));
  r.ev("RUN.resume('run'); frame()");
  check(r.trace() == 'B', 'goes on');
});
test('js: conversion of the functions', () => {
  const r = page(TWO, FX_TWO);
  const conv = (src, trace) => JSON.parse(r.ev(`JSON.stringify(JSConverter.convert(${JSON.stringify(src)}, { trace: ${!!trace} }))`));
  const same = (src, expected) => { const c = conv(src).code; check(c == expected, c); };
  same('function f() { return 1 + 2 }', 'function f() { return 1 + 2 }');
  same('class A { b() {\n x = 1\n invoke68K("a") } }', 'class A { *b() {\n x = 1\n ;(yield* JS_call(invoke68K_task("a"),0,3)) } }');
  same('class A { constructor() { this.b() } b() { invoke68K("a"); } }', 'class A { constructor() { RUN.launch(this.b()) } *b() { ;(yield* JS_call(invoke68K_task("a"),0,1)); } }');
  same('class A { b() { invoke68K("a"); } c() { l.forEach(this.b); } }', 'class A { b() { invoke68K("a"); } c() { l.forEach(this.b); } }');
  same('function F() { invoke68K("a"); } new F();', 'function F() { invoke68K("a"); } new F();');
  same('class A { static b() { return invoke68K("a"), 1; } get c() { return A.b(); } }', 'class A { static *b() { return (yield* JS_call(invoke68K_task("a"),0,1)), 1; } get c() { return RUN.launch(A.b()); } }');
  same('var o = { f: function(a) { invoke68K(a) }, g(a) { if (a) this.f(a); else this.f(1) } }',
    'var o = { f: function*(a) { ;(yield* JS_call(invoke68K_task(a),0,1)) }, *g(a) { if (a) (yield* JS_call(this.f(a),1,1)); else (yield* JS_call(this.f(1),1,1)) } }');
  const t = conv('class A { b(x) {\n if (x)\n  c = 1\n else c = 2\n for (const k of x) k()\n lab: while (1) break lab\n switch (x) { case 1: x++ }\n return x\n } }', true);
  check(t.lines.join() == '2,3,4,5,6,7,8' && t.code.split('\n').length == 9, t.lines.join() + t.code);
  let error = '';
  try { conv('class { }'); } catch (e) { error = e.name; }
  check(error == 'SyntaxError', 'syntax error: ' + error);
});

// ----------------------------------------------------------- sound
// Executes "init", then "update" at each frame, and computes the sound as the audio thread does. 48000 samples per second, 960 per frame
function sound(asm, platform = 'OCS', fx = {}) {
  const r = page(asm, 'class FX {}', { fx: Object.assign({ platform, hasAudio: true, asmInit: 'init', asmUpdate: 'update' }, fx) });
  r.sent = [];
  r.ev('m => { SOUND.start({ ready: true, post: x => { if (x.events) m.push(x); } }); MYFX.SYS_initialized = false; }')(r.sent);
  const core = r.ev('SOUND_core()');
  const player = new core.Player(r.ev('({ platform: FX_INFO.platform, ramSize: MACHINE.ram.length, cyclesPerFrame: M68K_TICKS_PER_FRAME, options: { LATENCY: 40, AMIGA_STEREO: 100, AMIGA_LOWPASS: 0 } })'), 48000);
  r.ev('frame()'); // init
  r.play = (n, last = n) => { // executes n frames, returns the sound of the last ones
    const L = new Float32Array(960), R = new Float32Array(960), out = { L: [], R: [] };
    for (let i = 0; i < n; i++) {
      r.ev('frame()');
      while (r.sent.length) player.push(r.sent.shift());
      player.render(L, R, 960);
      if (i >= n - last) { out.L.push(...L); out.R.push(...R); }
    }
    check(!r.trace().includes('ALERT'), 'error');
    return out;
  };
  r.player = player;
  return r;
}
const peak = a => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
// frequency: number of times that the signal becomes positive
function hertz(a) {
  const top = peak(a) * 0.3;
  let n = 0, low = false;
  for (const x of a) if (x < -top) low = true; else if (x > top && low) { low = false; n++; }
  return n * 48000 / a.length;
}
const about = (a, b, tolerance, what) => check(Math.abs(a - b) <= tolerance, `${what}: expected ${b}, got ${a}`);
const PAULA = ` lea CUSTOM,a6
 move.l #wave,AUD1LCH(a6)
 move.w #4,AUD1LEN(a6)
 move.w #443,AUD1PER(a6)
 move.w #64,AUD1VOL(a6)
 move.w #$8202,DMACON(a6)
 rts
`;
const WAVE = ' section data\nwave: dc.b 100,100,100,100,-100,-100,-100,-100\nwave2: dc.b 100,100,-100,-100,100,100,-100,-100\ndone: dc.w 0\n';

test('sound: Paula, pitch and side', () => {
  const s = sound('init:\n' + PAULA + 'update: rts\n' + WAVE).play(30, 20);
  about(hertz(s.R), 3546895 / 443 / 8, 5, 'pitch');
  check(peak(s.L) == 0 && peak(s.R) > 0.3, 'channel 1 is on the right');
});
test('sound: Paula, byte written to the volume', () => {
  const s = sound('init:\n' + PAULA + 'update: move.b #0,CUSTOM+AUD1VOL+1\n rts\n' + WAVE).play(20, 5);
  check(peak(s.R) < 0.01, 'volume 0: ' + peak(s.R));
});
test('sound: Paula, the address written while playing is used at the end of the sample', () => {
  const s = sound('init:\n' + PAULA + 'update: move.l #wave2,CUSTOM+AUD1LCH\n rts\n' + WAVE).play(30, 20);
  about(hertz(s.R), 3546895 / 443 / 4, 5, 'pitch');
});
test('sound: Paula, a new sample needs a wait between the 2 writes to DMACON', () => {
  // the first sample is long and silent: the second one is only heard if the channel restarts
  const src = wait => `init: lea CUSTOM,a6
 move.l #silence,AUD0LCH(a6)
 move.w #20000,AUD0LEN(a6)
 move.w #400,AUD0PER(a6)
 move.w #64,AUD0VOL(a6)
 move.w #$8201,DMACON(a6)
 rts
update: tst.w done
 bne.s .out
 move.w #1,done
 lea CUSTOM,a6
 move.w #1,DMACON(a6)
 move.l #wave,AUD0LCH(a6)
 move.w #4,AUD0LEN(a6)
 move.w #${wait},d0
.w dbf d0,.w
 move.w #$8201,DMACON(a6)
.out rts
` + WAVE + 'silence: ds.b 40000\n';
  check(peak(sound(src(0)).play(15, 5).L) == 0, 'without wait');
  check(peak(sound(src(400)).play(15, 5).L) > 0.3, 'with a wait');
  // the routine takes several frames: the wait is still there
  check(peak(sound(src(400).replace('.out rts', '.out rts').replace('update:', 'update: move.w #30000,d1\n.busy dbf d1,.busy\n')).play(15, 5).L) > 0.3, 'late in a long frame');
});
test('sound: samples changed while they are played', () => {
  const loud = 'update: not.b flip\n lea wave,a0\n move.l #$40404040,(a0)+\n move.l #$c0c0c0c0,(a0)\n rts\n';
  const src = 'init:\n' + PAULA + loud + ' section data\nwave: ds.b 8\nflip: dc.w 0\n';
  about(hertz(sound(src).play(30, 20).R), 3546895 / 443 / 8, 5, 'written by the CPU');
  const r = sound('init:\n' + PAULA + 'update: rts\n section data\nwave: ds.b 8\n');
  r.play(2);
  r.ev("{ const a = TOOLS.getLabelAdrs('wave'); for (let i = 0; i < 8; i++) MACHINE.ram[a + i] = i < 4 ? 64 : 192; }");
  about(hertz(r.play(30, 20).R), 3546895 / 443 / 8, 5, 'written by the JavaScript');
});
test('sound: copper writes', () => {
  const s = sound('init:\n' + PAULA.replace(' rts\n', ' move.w #0,AUD1VOL(a6)\n move.l #cop,COP1LCH(a6)\n move.w #$8280,DMACON(a6)\n rts\n') + 'update: rts\n' + WAVE + 'cop: dc.w $9001,$fffe,AUD1VOL,64,$ffff,$fffe\n').play(20, 5);
  check(peak(s.R) > 0.3, 'volume set by the copper');
});
runs('sound: position of the raster', 'start: moveq #0,d1\n move.w VHPOSR+CUSTOM,d0\n.w cmp.b VHPOSR+CUSTOM,d1\n beq.s .w\n moveq #0,d0\n move.b VHPOSR+CUSTOM,d0\n rts\n', { D0: 1 }, { after: () => {} });
runs('sound: the name of a register can be defined again', 'AUD0VOL EQU $dff0a8\nstart: move.l #AUD0VOL,d0\n rts\n', { D0: 0xdff0a8 });

// Writes the registers of the YM2149: ym(0, 100, 7, 0x3e)
const ym = (...l) => { let s = ''; for (let i = 0; i < l.length; i += 2) s += ` move.b #${l[i]},$ffff8800.w\n move.b #${l[i + 1]},$ffff8802.w\n`; return s; };
test('sound: YM2149, tone', () => {
  const r = sound('init:\n' + ym(0, 0x1c, 1, 1, 7, 0x3e, 8, 15) + ' move.b #0,$ffff8800.w\n moveq #0,d3\n move.b $ffff8800.w,d3\n rts\nupdate: rts\n', 'ST');
  check(r.ev('regs.d[3]') == 0x1c, 'the program can read a register');
  const s = r.play(30, 20);
  about(hertz(s.L), 125000 / 0x11c, 5, 'pitch');
  check(s.L.every((x, i) => x == s.R[i]), 'mono');
  const loud = peak(s.L), soft = peak(sound('init:\n' + ym(0, 0x1c, 1, 1, 7, 0x3e, 8, 13) + ' rts\nupdate: rts\n', 'ST').play(30, 20).L);
  about(soft / loud, 0.5, 0.01, '3 dB per step');
});
test('sound: YM2149, long write and noise', () => {
  const s = sound('init: move.l #$07003700,$ffff8800.w\n move.l #$08000f00,$ffff8800.w\n move.l #$06000400,$ffff8800.w\n rts\nupdate: rts\n', 'ST').play(30, 20).L;
  let same = 0;
  for (let i = 0; i < 9600; i++) same += s[i] * s[i + 4800];
  check(peak(s) > 0.1 && Math.abs(same) / s.slice(0, 9600).reduce((a, x) => a + x * x, 0) < 0.1, 'noise is not periodic');
});
test('sound: YM2149, shapes of the envelope', () => {
  const core = build({ files: { 'a.asm': 'start: rts\n' }, main: 'a.asm' }).ev('SOUND_core()');
  const D = [31, 0], U = [0, 31]; // first and last value of each period, for 3 periods
  const shapes = { 0: [D, 0, 0], 4: [U, 0, 0], 8: [D, D, D], 9: [D, 0, 0], 10: [D, U, D], 11: [D, 31, 31], 12: [U, U, U], 13: [U, 31, 31], 14: [U, D, U], 15: [U, 0, 0] };
  for (const n in shapes) {
    const y = new core.YM2149(48000);
    y.write(13, +n);
    const v = [];
    for (let i = 0; i < 96; i++) { v.push(y.env); y.stepEnvelope(); }
    shapes[n].forEach((p, i) => { const [a, b] = Array.isArray(p) ? p : [p, p]; check(v[i * 32] == a && v[i * 32 + 31] == b, `shape ${n}, period ${i}: ${v[i * 32]}..${v[i * 32 + 31]}`); });
  }
});
const setAdr = (reg, v) => ` move.l #${v},d0\n move.b d0,$ffff${(reg + 4).toString(16)}.w\n lsr.l #8,d0\n move.b d0,$ffff${(reg + 2).toString(16)}.w\n lsr.l #8,d0\n move.b d0,$ffff${reg.toString(16)}.w\n`;
const DMA = ctrl => setAdr(0x8903, 'pcm') + setAdr(0x890f, 'pcm+1000') + ` move.b #$81,$ffff8921.w\n move.b #${ctrl},$ffff8901.w\n`;
const PCM = ' section data\npcm:\n rept 125\n dc.b 100,100,100,100,-100,-100,-100,-100\n endr\n';
const POSITION = ' moveq #0,d3\n move.b $ffff8909.w,d3\n lsl.l #8,d3\n move.b $ffff890b.w,d3\n lsl.l #8,d3\n move.b $ffff890d.w,d3\n sub.l #pcm,d3\n moveq #0,d4\n move.b $ffff8901.w,d4\n rts\n';
test('sound: STE DMA, loop', () => {
  const r = sound('init:\n' + DMA(3) + ' rts\nupdate:' + POSITION + PCM, 'STE');
  about(hertz(r.play(30, 20).L), 12516.5 / 8, 5, 'pitch');
  r.ev('frame()');
  const a = r.ev('regs.d[3]');
  r.ev('frame()');
  about((r.ev('regs.d[3]') - a + 1000) % 1000, 250, 4, 'bytes read during a frame');
});
test('sound: STE DMA, played once', () => {
  const r = sound('init:\n' + DMA(1) + ' rts\nupdate:' + POSITION + PCM, 'STE');
  r.play(3);
  check(r.ev('regs.d[4]') == 1 && r.ev('regs.d[3]') > 400, 'position while playing: ' + r.ev('regs.d[3]'));
  r.play(4);
  check(r.ev('regs.d[4]') == 0 && r.ev('regs.d[3]') == 0, 'the control register goes back to 0 at the end');
  check(peak(r.play(10, 5).L) < 0.01, 'silent after the end');
});
test('sound: STE volume with the Microwire', () => {
  const vol = v => peak(sound('init:\n' + DMA(3) + ` move.w #$7ff,$ffff8924.w\n move.w #%10011000000+${v},$ffff8922.w\n rts\nupdate: rts\n` + PCM, 'STE').play(20, 10).L);
  about(vol(30) / vol(40), 0.1, 0.005, '10 steps of 2 dB');
  check(vol(0) == 0, 'volume 0');
});
test('sound: one VBL per frame, more if the program waits', () => {
  const vbl = "init: move.l #vbl,$70.w ; M68KWB_NOERROR\n rts\nvbl: addq.w #1,cnt\n rte\n";
  const cnt = 'cnt: dc.w 0\n';
  const r = sound(vbl + 'update: rts\n' + cnt, 'ST');
  r.ev('var before = get("cnt")');
  r.play(10);
  check(r.ev('get("cnt") - before') == 10, 'VBL: ' + r.ev('get("cnt") - before'));
  const w = sound(vbl + 'update: move.w cnt,d0\n addq.w #2,d0\n.w cmp.w cnt,d0\n bne.s .w\n rts\n' + cnt, 'ST');
  w.ev('var before = get("cnt"), date = SOUND.base');
  w.play(5);
  check(w.ev('get("cnt") - before') == 10 && w.ev('SOUND.base - date') == 10 * w.ev('M68K_TICKS_PER_FRAME'), 'the date follows the VBL: ' + w.ev('get("cnt") - before'));
});
test('sound: silent while the program is paused, and when the page is frozen', () => {
  const r = sound('init:\n' + PAULA + 'update: rts\n' + WAVE);
  r.play(10);
  const L = new Float32Array(48000), R = new Float32Array(48000);
  r.player.render(L, R, 48000);
  check(peak(R.slice(0, 5000)) > 0.3 && peak(R.slice(20000)) == 0, 'frozen page');
  check(peak(r.play(10, 5).R) > 0.3, 'comes back');
  r.player.paused = true;
  check(peak(r.play(10, 5).R) == 0, 'paused');
});
test('sound: the audio thread starts late', () => {
  const r = sound('init:\n' + PAULA + 'update: rts\n' + WAVE);
  r.ev('SOUND.sink.ready = false; frame(5)');
  r.sent.length = 0;
  r.player.chip.reset();
  r.player.ram.fill(0);
  r.ev('SOUND.sink.ready = true');
  check(peak(r.play(10, 5).R) > 0.3, 'the registers and the samples are sent again');
});
test('sound: nothing happens without hasAudio', () => {
  const r = page('update: move.w #64,CUSTOM+AUD0VOL\n rts\n', 'class FX {}', { fx: { asmUpdate: 'update' } });
  r.ev('frame(2)');
  check(!r.ev('SOUND.on') && r.ev('SOUND.warned'), 'only a hint in the console');
});

// ----------------------------------------------------------- message box
test('box: opened by the callback of another box, it keeps its own callback', () => {
  const r = page('update: rts\n', 'class FX {}', { fx: { asmUpdate: 'update' } });
  r.ev('const boxElements = {}; document.getElementById = id => boxElements[id] = boxElements[id] || { style: {} }; document.getElementsByClassName = name => [document.getElementById(name)]');
  const how = {
    button: 'document.getElementById("modalclose").onclick()',
    cross: 'document.getElementsByClassName("close")[0].onclick()',
    outside: 'window.onclick({ target: document.getElementById("myModal") })'
  };
  for (const [name, close] of Object.entries(how)) {
    r.ev('var calls = ""; document.getElementById("myModal").style.display = "none"');
    r.ev('showModalBox("list", () => { calls += "a"; showModalBox("start", () => { calls += "b"; }); })');
    r.ev(close);
    check(r.ev('calls') == 'a', name + ', first box: ' + r.ev('calls'));
    r.ev(close);
    r.ev(close);
    check(r.ev('calls') == 'ab', name + ', second box: ' + r.ev('calls'));
  }
});

// ----------------------------------------------------------- Amiga: time taken by the display and the blitter
// copper: copper list, "planes" bitplanes on 320x256. The program is measured from the first line of the display window
const DMA_SCREEN = (planes, more = '', con0 = 0x200) => `copper: dc.w $8e,$2c81,$90,$2cc1,$92,$${planes && con0 & 0x8000 ? '3c' : '38'},$94,$${con0 & 0x8000 ? 'd4' : 'd0'},$100,$${(planes * 0x1000 + con0).toString(16)}\n${more} dc.w $ffff,$fffe\n`;
function dma(asm, copper, dmacon = '$83c0') {
  const r = page(`init: move.l #copper,CUSTOM+COP1LCH\n move.w #${dmacon},CUSTOM+DMACON\n rts\nupdate: ${asm}\n rts\n data\n${copper}\n bss\nbuf: ds.b 40000\n`, 'class FX { FX_Update() { if (!window.go) return; MACHINE.dma.restartBeam(); MACHINE.dma.skip(50 * 227); M68K_CYCLES = 0; invoke68K("update"); } }');
  r.ev('CPU_CONFIG.vbl_from_cycles = false; BACKBUF_CVS = {}; BACKBUF_CTX.setTransform = () => {}; invoke68K("init"); frame(); go = true; frame()');
  return r;
}
const NOP_LOOP = 'move.w #999,d0\n.l: nop\n nop\n dbf d0,.l';			// 18 cycles per loop: 2 cycles without any access in each of them
const alone = 8 + 1000 * 18 + 4 + 16;
const measure = (...args) => { const r = dma(...args); return r.ev('M68K_CYCLES'); };
test('dma: slots used by bitplanes', () => {
  for (const [planes, con0, words] of [[1, 0x200, 20], [4, 0x200, 80], [5, 0x200, 100], [6, 0x200, 120], [7, 0xa00, 80], [2, 0x8200, 80], [4, 0x8200, 160]]) {
    const u = JSON.parse(dma('nop', DMA_SCREEN(planes, '', con0)).ev('JSON.stringify(MACHINE.dma.usage)'));
    check(u.bitplanes == words * 256 * 2 && u.refresh == 313 * 8 && u.sprites == 0 && u.sound == 0, planes + ' bitplanes: ' + JSON.stringify(u));
    check(u.copper == 6 * 4, 'copper: ' + u.copper);
  }
});
test('dma: the 68000 with bitplanes', () => {
  const t = [0, 1, 4, 5, 6].map(n => measure(NOP_LOOP, DMA_SCREEN(n))), hires = measure(NOP_LOOP, DMA_SCREEN(4, '', 0x8200));
  check(t[0] >= alone && t[0] < alone * 1.02, 'no bitplane: ' + t);
  check(t[2] > alone * 1.05 && t[2] <= alone * 20 / 18 * 1.01, '4 bitplanes: at most rounded to 4 cycles: ' + t);
  check(t[0] <= t[1] && t[1] <= t[2] && t[2] < t[3] && t[3] < t[4], 'more bitplanes, more time: ' + t);
  check(t[4] > alone * 1.4 && t[4] < alone * 1.7, '6 bitplanes: ' + t);
  check(hires > alone * 2.5, '4 bitplanes in high resolution: only the borders are left: ' + hires);
});
test('dma: a multiple of 4 cycles is not slowed down by 4 bitplanes', () => {
  const loop = 'move.w #999,d0\n.l: ' + 'move.w (a7),d1\n '.repeat(8) + 'dbf d0,.l';
  const one = measure(loop, DMA_SCREEN(0)), four = measure(loop, DMA_SCREEN(4));
  check(four < one * 1.05, one + ' / ' + four);
});
test('dma: sprites, sound, copper', () => {
  const sprites = Array.from({ length: 16 }, (_, i) => ` dc.w $${(0x120 + i * 2).toString(16)},0\n`).join('');
  let u = JSON.parse(dma('nop', DMA_SCREEN(1, sprites), '$83e0').ev('JSON.stringify(MACHINE.dma.usage)'));
  check(u.sprites == 8 * 2 * 2, 'empty sprites: only 2 words each: ' + u.sprites);
  u = JSON.parse(dma('move.w #227,CUSTOM+AUD0PER\n move.w #454,CUSTOM+AUD1PER', DMA_SCREEN(1), '$83c3').ev('JSON.stringify(MACHINE.dma.usage)'));
  check(u.sound == (157 + 79) * 2, 'sound: ' + u.sound);
  const lines = Array.from({ length: 100 }, (_, i) => ` dc.w $${(0x40 + i).toString(16)}07,$fffe,$180,$123\n`).join('');
  u = JSON.parse(dma('nop', DMA_SCREEN(1, lines)).ev('JSON.stringify(MACHINE.dma.usage)'));
  check(u.copper == (6 + 200) * 4, 'copper: ' + u.copper);
});
const DMA_BLIT = (con0, size, wait = '.w: btst #6,CUSTOM+DMACONR\n bne.s .w') => `btst #6,CUSTOM+DMACONR\n move.l #$${con0}0000,CUSTOM+BLTCON0\n move.l #buf,CUSTOM+BLTAPTH\n move.l #buf,CUSTOM+BLTBPTH\n move.l #buf,CUSTOM+BLTCPTH\n move.l #buf+20000,CUSTOM+BLTDPTH\n move.l #0,CUSTOM+BLTAMOD\n move.l #0,CUSTOM+BLTCMOD\n move.w #${size},CUSTOM+BLTSIZE\n${wait}`;
test('dma: duration of the blits', () => {
  // channels, slots per word. BLTPRI is set: the 68000 takes nothing. No display
  for (const [con0, slots] of [['0100', 2], ['09f0', 2], ['0bfa', 3], ['0dfc', 3], ['0fca', 4], ['07ca', 4], ['0a00', 2]]) {
    const r = dma(DMA_BLIT(con0, '100*64+20'), DMA_SCREEN(0), '$87c0');
    r.ev('PROFILER.start(1); frame(2)');
    const p = JSON.parse(r.ev('JSON.stringify(PROFILER.result())'));
    const time = p.dma.blits[0].time / 2, wanted = 2000 * slots;
    check(time >= wanted && time < wanted * 1.03, con0 + ': ' + time + ' slots, expected ' + wanted);
    check(p.total > wanted * 2 && p.total < wanted * 2.1 + 400, con0 + ': the program waits for the end: ' + p.total);
    check(p.dma.blits.length == 1 && p.dma.blits[0].width == 320 && p.dma.blits[0].height == 100 && p.dma.blits[0].place[1] == 12, JSON.stringify(p.dma.blits));
  }
});
test('dma: the 68000 during a blit', () => {
  const none = measure(DMA_BLIT('09f0', '1*64+1', ' ' + NOP_LOOP), DMA_SCREEN(0));
  const run = (con0, dmacon) => measure(DMA_BLIT(con0, '200*64+20', ' ' + NOP_LOOP), DMA_SCREEN(0), dmacon) - none;
  const clear = run('0100', '$83c0'), copy = run('09f0', '$83c0'), nasty = run('09f0', '$87c0');
  check(clear < alone * 0.12, 'a clear leaves one slot out of 2: ' + clear);
  check(copy > 3000 && copy < nasty, 'copy: ' + copy);
  check(nasty > 15500 && nasty < 16500, 'BLTPRI: the 68000 is stopped during the 16000 cycles of the blit: ' + nasty);
});
test('dma: bitplanes slow the blitter down', () => {
  const t = [0, 4, 6].map(n => measure(DMA_BLIT('09f0', '100*64+20'), DMA_SCREEN(n)));
  check(t[1] > t[0] * 1.3 && t[2] > t[1] * 1.2, t.join());
});
test('dma: blit started by the copper', () => {
  const r = dma('move.w #$4000,d1\n and.w CUSTOM+DMACONR,d1', DMA_SCREEN(0, ' dc.w $40,$100,$42,0,$54,buf>>16,$56,buf&$ffff,$66,0,$3001,$fffe,$58,200*64+20\n'));
  check(r.ev('MACHINE.dma.copperBlits.length') == 1 && Math.floor(r.ev('MACHINE.dma.copperBlits[0].pos') / 227) == 0x30, 'position');
  check(r.ev('regs.d[1]') == 0x4000, 'started on line 48, not finished on line 50');
});
test('dma: what javascript sees and does', () => {
  const r = dma(DMA_BLIT('09f0', '100*64+20', ' nop'), DMA_SCREEN(0));
  check(r.ev('MACHINE.dma.blits.length') == 1 && r.ev('AMIGA_getCustom(DMACONR) & 0x4000') == 0, 'the blitter is never busy for javascript');
  r.ev('go = false; frame()');
  check(r.ev('MACHINE.dma.blits.length') == 0, 'the blitter had the end of the frame to finish');
  r.ev('AMIGA_setCustom(BLTSIZE, 641)');
  check(r.ev('MACHINE.dma.blits.length + MACHINE.dma.started.length') == 0, 'blits of javascript are not counted');
});
test('dma: count_dma = false', () => {
  const r = page('init: move.l #copper,CUSTOM+COP1LCH\n move.w #$83c0,CUSTOM+DMACON\n rts\nupdate: ' + DMA_BLIT('09f0', '100*64+20') + '\n rts\n data\n' + DMA_SCREEN(6) + ' bss\nbuf: ds.b 40000\n', 'class FX { FX_Update() { M68K_CYCLES = 0; invoke68K("update"); } }');
  r.ev('CPU_CONFIG.vbl_from_cycles = OCS_CONFIG.count_dma = false; invoke68K("init"); frame(2)');
  check(r.ev('M68K_CYCLES') < 400 && r.ev('MACHINE.dma.lostToDisplay') == 0, 'cycles: ' + r.ev('M68K_CYCLES'));
});
test('dma: a blit that is not finished is reported', () => {
  const r = dma(DMA_BLIT('09f0', '100*64+20', ' move.w #65,CUSTOM+BLTSIZE ; M68KWB_NOERROR'), DMA_SCREEN(0));
  r.ev('MACHINE.dma.warnedLines.clear()');
  r.log.length = 0;
  r.ev('frame(3)');
  check(r.log.filter(m => /not finished/.test(m)).length == 1, 'one warning: ' + r.log.join());
});

// ----------------------------------------------------------- result
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
