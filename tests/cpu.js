// Executes each instruction of opcodes.txt (and a few more) with pseudo-random registers and memory, and compares the
// registers, flags and memory with those of a real 68000 core.
// The reference (cpu_expected.txt) holds one checksum per instruction. It was made when the results of 34,000 executions
// were identical to those of Musashi, the 68000 emulator of MAME.
// If you change the list of instructions on purpose: node tests/cpu.js --write
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { build } = require('./loader.js');
const EXPECTED = path.join(__dirname, 'cpu_expected.txt');
const EXTRA = `movem.l d0/a1,-(a1)
movem.l d0-d7/a0-a6,-(a1)
movem.w d0-d7/a0-a6,-(a1)
movem.l (a1)+,d0/a1/a2
movem.w (a1)+,d0-d7/a0-a6
movem.w (a1),d0/a1/a2
movem.l d0/a1,$12346.l
movem.l (sp)+,d0-d7/a0-a6
movem.l d3-d5,4(a1)
move.b (a1)+,(a1)+
move.w -(a1),-(a1)
move.l (a1)+,-(a1)
move.w (a1)+,4(a1)
move.l a1,(a1)+
move.l a1,-(a1)
move.b (sp)+,d1
move.b d1,-(sp)
neg.w (a1)+
neg.l -(a1)
not.b (a1)+
negx.w -(a1)
tas (a1)+
tas -(a1)
nbcd (a1)+
nbcd -(a1)
sbcd -(a1),-(a4)
subx.w -(a1),-(a4)
subx.l -(a1),-(a4)
subx.b -(a1),-(a4)
subx.b d1,d4
add.b (a1)+,d1
addq.b #1,(a1)+
addq.w #1,-(a1)
addq.b #1,(sp)+
cmpm.b (a1)+,(a1)+
eor.w d1,(a1)+
or.b d1,-(a1)
exg a1,d3
move.w a1,d1
move.w #$8001,a2
move.w (a1),a2
lea 4(a1,d2.w),a1
pea 4(a1)
pea (sp)
move.l sp,-(sp)
link a6,#-20
unlk a4
swap d3
movep.w d1,4(a1)
movep.l d1,4(a1)
divs.w #-7,d3
divu.w #7,d3
muls.w (a1)+,d3
mulu.w -(a1),d3
ori.b #$15,ccr
eori.b #$1f,ccr
move.w (a1)+,ccr
move.w #4,ccr
movem.l a2/d3/d0,-(a1)
movem.l (a1)+,a2/d3/d0
movem.l a2-a4/d5/d0-d1,(a1)`;

function execute(times, seed) {
  const src = ['start: nop'], txt = {};
  const list = fs.readFileSync(path.join(__dirname, 'opcodes.txt'), 'utf8').split(/\r?\n/).filter(l => l && l[0] != ';').map(l => l.split('\t')[1]).concat(EXTRA.split(/\r?\n/));
  list.forEach((instr, i) => {
    if (/^(illegal|trap #|rte|reset|stop|bkpt)|\$[0-9a-f]+\.w/.test(instr)) return;
    instr = instr.replace('$12345', '$12346');
    const lab = instr.match(/^(\w+): *(.*)/);
    if (lab) { src.push(lab[1] + ':'); instr = lab[2]; }
    const data = /tab|back/.test(instr);
    if (data) src.push(`back${i}: dc.w 1`);
    src.push(' ' + instr.replace('tab', 'tab' + i).replace('back', 'back' + i));
    txt[src.length - 1] = instr;
    if (data) src.push(`tab${i}: dc.w 1,2`);
  });
  src.push(' rts', ' data', 'buffer: dcb.b 40000,0');
  const r = build({ files: { 'main.asm': src.join('\n') + '\n' }, main: 'main.asm' });
  if (!r.ok) throw new Error(r.errors);
  r.ev(`TXT=${JSON.stringify(txt)};`);
  const out = r.ev(`(()=>{
 let seed=${seed};const rnd=()=>{seed=(Math.imul(seed,1103515245)+12345)&0x7fffffff;return (seed>>>8)};const r32=()=>((rnd()<<16)^rnd())>>>0;const SP=[0,1,0x7f,0x80,0xff,0x7fff,0x8000,0xffff,0x7fffffff,0x80000000,0xffffffff];
 const B=0x10000,E=0x19000; for(let a=B;a<E;a++)MACHINE.ram[a]=rnd()%5==0?[0,0xff,0x80,0x7f][rnd()%4]:rnd()&255;
 const base=MACHINE.ram.slice();const sp0=regs.a[7]||MACHINE.endUserStack-64;const res=[];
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
   const sc=[];const pre=MACHINE.ram; for(let a=B;a<E;a++)if(pre[a]!=base[a])sc.push(a,pre[a]);
   setF(rnd()&31);const st=[...regs.d,...regs.a].map(v=>v>>>0),cc=getF();
   M68K_IP=l.codeSectionOfs;M68K_NEXTIP=M68K_IP+l.instrBytes;M68K_CURLINE=l;let err=null;AllowPrePost();
   try{l.call(l)}catch(e){err='error'}
   const df=[];for(let a=B;a<E;a++)if(pre[a]!=base[a]){df.push(a,pre[a]);pre[a]=base[a]}
   res.push([t,Array.from(MACHINE.ram.subarray(l.codeSectionOfs,l.codeSectionOfs+l.instrBytes)),l.codeSectionOfs,st,cc,sc,err,[...regs.d,...regs.a].map(v=>v>>>0),getF(),df,M68K_NEXTIP>>>0,l.cycles]);
  }}
 RAMBASE=base; return JSON.stringify(res)})()`.replace(/setF\(/g,'((v)=>{regs.x=!!(v&16);regs.n=!!(v&8);regs.z=!!(v&4);regs.v=!!(v&2);regs.c=!!(v&1)})(').replace(/getF\(\)/g,'((regs.x?16:0)|(regs.n?8:0)|(regs.z?4:0)|(regs.v?2:0)|(regs.c?1:0))'));
  const hashes = {};
  for (const c of JSON.parse(out)) (hashes[c[0]] = hashes[c[0]] || crypto.createHash('md5')).update(JSON.stringify(c.slice(6, 11)));
  for (const k in hashes) hashes[k] = hashes[k].digest('hex').slice(0, 8);
  return hashes;
}

// returns the instructions that do not give the expected result
exports.check = () => {
  const got = execute(6, 1), bad = [];
  for (const l of fs.readFileSync(EXPECTED, 'utf8').split(/\r?\n/)) {
    const [hash, instr] = l.split('\t');
    if (instr && got[instr] != hash) bad.push(instr);
  }
  return bad;
};

if (require.main === module) {
  if (process.argv[2] == '--write') fs.writeFileSync(EXPECTED, Object.entries(execute(6, 1)).map(([k, h]) => h + '\t' + k + '\r\n').join(''));
  const bad = exports.check();
  console.log(bad.length ? 'Wrong results: ' + bad.join(' | ') : 'All the results are right');
}
