// Checks the complete list of the legal forms of the 68000 instructions: every size with every addressing mode.
//   instructions.txt: opcode (as assembled by GNU as), instruction, cycles of a plain 68000 (Amiga), cycles on the Atari ST, checksum.
//   The checksum covers the registers, flags and memory after a few executions with pseudo-random values. It was made when 60,000
//   executions gave the same results as Musashi, the 68000 emulator of MAME, and when the cycles were those of Motorola's tables.
//   Several durations (a range) mean that the duration depends on the values.
// The ST cycles are also compared with those that Dio measured on a real ST (tables at the end of src/core/m68kCycles.js).
// After a change made on purpose: node tests/instructions.js --write
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { build } = require('./loader.js');
const LIST = path.join(__dirname, 'instructions.txt');
const readList = () => fs.readFileSync(LIST, 'utf8').split(/\r?\n/).filter(l => l && l[0] != ';').map(l => l.split('\t'));
const range = a => { const v = [...new Set(a)].sort((x, y) => x - y); return v.length > 1 ? v[0] + '-' + v[v.length - 1] : '' + v[0]; };

function assemble(forms) {
  const src = ['start: nop'], txt = {};
  forms.forEach((instr, i) => {
    const data = /tab/.test(instr);
    src.push(' ' + instr.replace('tab', 'tab' + i));
    txt[src.length - 1] = instr;
    if (data) {
      if (/^(b[a-z][a-z]|db..?)[. ]/.test(instr) && !/^btst/.test(instr)) src.push(' nop'); // a short branch can't call the next instruction
      src.push(`tab${i}: nop`, ' nop');
    }
  });
  src.push(' rts', ' data', 'buffer: dcb.b 40000,0');
  const r = build({ files: { 'main.asm': src.join('\n') + '\n' }, main: 'main.asm' });
  if (!r.ok) throw new Error(r.errors);
  r.ev(`TXT=${JSON.stringify(txt)};`);
  return r;
}

function execute(r, times, seed) {
  const out=r.ev(`(()=>{
 let seed=${seed};const rnd=()=>{seed=(Math.imul(seed,1103515245)+12345)&0x7fffffff;return (seed>>>8)};const r32=()=>((rnd()<<16)^rnd())>>>0;const SP=[0,1,0x7f,0x80,0xff,0x7fff,0x8000,0xffff,0x7fffffff,0x80000000,0xffffffff];
 const B=0x10000,E=0x19000;const EXTRA=[];for(let a=0x60;a<0x90;a++)EXTRA.push(a);for(let a=0x23440;a<0x23470;a++)EXTRA.push(a);const ALL=EXTRA.concat(Array.from({length:E-B},(_, i)=>B+i)); for(const a of ALL)MACHINE.ram[a]=rnd()%5==0?[0,0xff,0x80,0x7f][rnd()%4]:rnd()&255;
 const base=MACHINE.ram.slice();const CY=s=>{const o=M68K_BUS_ALIGN;const r=[];for(const [al,ph] of [[2,0],[4,0],[4,2]]){M68K_BUS_ALIGN=al;r.push(M68K_Cycles.duration(s,ph,M68K_IDLECYCLES))}M68K_BUS_ALIGN=o;return r};const sp0=regs.a[7]||MACHINE.endUserStack-64;const res=[];
 const lines=cp.strings.lines.filter(l=>l.asmBytes&&TXT[l.line]&&/MAIN.ASM/i.test(l.path)&&l.instr);
 MACHINE.sp=sp0;TIME_MACHINE=null;DEBUGGER_insideInvoke='start';
 for(const l of lines){const t=TXT[l.line];l.isErrorImmune=true;
  for(let k=0;k<${times};k++){
   for(let i=0;i<8;i++){regs.d[i]=rnd()%3==0?SP[rnd()%SP.length]:r32();regs.a[i]=0x10400+(rnd()%0x2c00&~1)}
   if(/d2[.][wl]/.test(t))regs.d[2]=/d2.l/.test(t)?((rnd()%200-100)&~1)>>>0:((r32()&0xffff0000)|(((rnd()%200-100)&~1)&0xffff))>>>0;
   if(/pc,a3/.test(t))regs.a[3]=((rnd()%200-100)&~1)>>>0;
   if(/^[bsc].*d1,/.test(t)&&rnd()%2)regs.d[1]=rnd()%40;if(/^div/.test(t)&&rnd()%2)regs.d[3]=rnd()%100000;
   if(/^[abns]+cd/.test(t)){for(const i of[1,4]){let v=0;for(let j=0;j<8;j++)v=v*16+rnd()%10;regs.d[i]=v}if(/-/.test(t))for(const i of [1,4]){const v=(rnd()%10)*16+rnd()%10;MACHINE.ram[regs.a[i]-1]=v}if(/[+]/.test(t))MACHINE.ram[regs.a[1]]=0x47}
   if(/^(rts|rtr)/.test(t)){const o=t=='rtr'?2:0;const a=regs.a[7];MACHINE.ram[a+o]=MACHINE.ram[a+o+1]=0;MACHINE.ram[a+o+2]=0x05}
   if(/^chk/.test(t))regs.d[4]=rnd()%100;
   const sc=[];const pre=MACHINE.ram; for(const a of ALL)if(pre[a]!=base[a])sc.push(a,pre[a]);
   const PR=/sr|usp/.test(t);setF(rnd()&31);if(PR){regs.sr=0x2700;MACHINE.super=true;MACHINE.userStack=0x12340}else{regs.sr=0;MACHINE.super=false}const st=[...regs.d,...regs.a].map(v=>v>>>0),cc=getF();
   M68K_IP=l.codeSectionOfs;M68K_NEXTIP=M68K_IP+l.instrBytes;M68K_CURLINE=l;let err=null;AllowPrePost();
   const tm=M68K_Cycles.setLine(l,l.codeSectionOfs);const stp=tm.test?M68K_Cycles.prepare(l,tm):tm.steps;try{l.call(l)}catch(e){err='error'}
   const df=[];for(const a of ALL)if(pre[a]!=base[a]){df.push(a,pre[a]);pre[a]=base[a]}
   res.push([t,Array.from(MACHINE.ram.subarray(l.codeSectionOfs,l.codeSectionOfs+l.instrBytes)),l.codeSectionOfs,st,cc,sc,err,[...regs.d,...regs.a].map(v=>v>>>0),getF(),df,M68K_NEXTIP>>>0,CY(stp),PR?(regs.sr&0xff00):0,MACHINE.userStack>>>0]);
  }}
 RAMBASE=base; return JSON.stringify(res)})()`.replace(/setF\(/g,'((v)=>{regs.x=!!(v&16);regs.n=!!(v&8);regs.z=!!(v&4);regs.v=!!(v&2);regs.c=!!(v&1)})(').replace(/getF\(\)/g,'((regs.x?16:0)|(regs.n?8:0)|(regs.z?4:0)|(regs.v?2:0)|(regs.c?1:0))'));
  return JSON.parse(out);
}

function results() {
  const list = readList(), r = assemble(list.map(l => l[1])), res = {};
  for (const [instr, bytes, plain, st] of JSON.parse(r.ev(`JSON.stringify(cp.strings.lines.filter(l=>l.asmBytes&&TXT[l.line]&&/MAIN.ASM/i.test(l.path)).map(l=>[TXT[l.line],
      Array.from(MACHINE.ram.subarray(l.codeSectionOfs,l.codeSectionOfs+l.instrBytes)),...[2,4].map(al=>{const o=M68K_BUS_ALIGN;M68K_BUS_ALIGN=al;M68K_IDLECYCLES=0;const d=M68K_Cycles.duration(M68K_Cycles.setLine(l,l.codeSectionOfs).steps,0,0);M68K_BUS_ALIGN=o;return d})]))`)))
    res[instr] = { hex: Buffer.from(bytes).toString('hex'), plain: [plain], st: [(st + 3) & ~3], hash: '-' };
  const cases = {};
  for (const c of execute(r, 5, 1)) (cases[c[0]] = cases[c[0]] || []).push(c);
  for (const instr in cases) {
    const h = crypto.createHash('md5');
    for (const c of cases[instr]) h.update(JSON.stringify([...c.slice(6, 11), ...c.slice(12), c[6] ? 0 : c[11]]));
    const ok = cases[instr].filter(c => !c[6]);
    Object.assign(res[instr], { hash: h.digest('hex').slice(0, 8) }, ok.length ? { plain: ok.map(c => c[11][0]), st: ok.map(c => (c[11][1] + 3) & ~3) } : {});
  }
  return list.map(([hex, instr]) => { const x = res[instr] || { hex: '?', plain: [0], st: [0] }; return [x.hex, instr, range(x.plain), range(x.st), x.hash]; });
}

// returns the forms with a wrong opcode, result or duration
exports.check = () => {
  const list = readList(), got = results();
  return list.filter((l, i) => l.join() != got[i].join()).map(l => l[1]);
};

// compares the durations on the ST, and the pairing with the previous and next instructions, with the measured ones
exports.checkST = () => {
  const src=fs.readFileSync(path.join(__dirname, '../src/core/m68kCycles.js'),'utf8').replace(/\r/g,'');
  const tb=n=>{const o={};src.split('const '+n)[1].split('";')[0].split('\n').slice(2).forEach(l=>{l=l.replace(/\\n$/,'');const m=l.match(/^(.{20})(.*)$/);if(m)o[m[1].trim()]=m[2]});return o};
  const A=tb('m68kcyclesdata'),B=tb('m68kcyclespairing');
  const cols=['d3','a2','(a2)','(a2)+','-(a2)','6(a2)','6(a2,d2.w)','$70.w','$12346.l','lab(pc)','lab(pc,d2.w)','#1'];
  const cases=[];
  for(const k in A){if(/^(mul|bra|bcc|bcs|bsr|dbcc|rts|trap|Name)/.test(k))continue;
   for(let c=0;c<12;c++){const v=(' '+A[k]).substr(c*5,5).trim(),p=((' '+(B[k]||'')).substr(c*5,5)).trim();if(!v)continue;
    let t=(/^j/.test(k)?k+' *':k).replace('scratchpad','$12346.l').replace(/(^| )code/,'');
    if(/\*,\*/.test(t))t=t.replace('*,*',c?'-(a3),-(a2)':'d4,d3');else t=t.replace('*',cols[c].replace('lab','lab'+cases.length));t=t.replace(/^((add|sub|move)[.][wl]) #1,/,(m,a)=>a+' #$1234,');
    cases.push([t,+v,p,k])}}
  const lines=['start: nop'];const idx={};cases.forEach((c,i)=>{lines.push(' '+c[0]);idx[lines.length-1]=i;if(/lab/.test(c[0]))lines.push(`lab${i}: nop`)});
  const r=build({files:{'m.asm':lines.join('\n')+'\n'},main:'m.asm'});if(!r.ok)throw new Error(r.errors);
  const got=JSON.parse(r.ev(`(()=>{const o=[];for(const l of cp.strings.lines)if(l.asmBytes&&/M.ASM/i.test(l.path)){const t=M68K_Cycles.setLine(l,l.codeSectionOfs);M68K_BUS_ALIGN=4;M68K_IDLECYCLES=0;
   let s=t.steps;M68K_IDLECYCLES=0;if(t.test){regs.d[0]=4;s=M68K_Cycles.prepare(l,t)}
   o.push([l.line,M68K_Cycles.duration(s,0,M68K_IDLECYCLES),M68K_Cycles.duration(s,2,M68K_IDLECYCLES)])}return JSON.stringify(o)})()`));
  const bad=[];let n=0;for(const [l,a,b] of got){const c=cases[idx[l]];if(!c)continue;n++;const cy=(a+3)&~3;const p=(b+2<=a?'A':'-')+(a%4?'L':'-');
   if(cy!=c[1]||(c[2]&&p!=c[2])){bad.push(`${c[0]}: ${cy} ${p} instead of ${c[1]} ${c[2]}`)}}
  if (n < 900) bad.push('only ' + n + ' durations compared');
  return bad;
};

if (require.main === module) {
  if (process.argv[2] == '--write') {
    const head = fs.readFileSync(LIST, 'utf8').split(/\r?\n/).filter(l => l[0] == ';');
    fs.writeFileSync(LIST, [...head, ...results().map(l => l.join('\t'))].join('\r\n') + '\r\n');
  }
  const bad = exports.check(), st = exports.checkST();
  console.log(bad.length ? 'Wrong: ' + bad.join(' | ') : 'All the instructions are right');
  console.log(st.length ? 'Different from the ST: ' + st.join(' | ') : 'Same durations as on a real ST');
}
