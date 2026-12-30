// Runs the first frames of the FX listed in user_fx.js and prints a checksum of the picture for each of them.
// Save the output before and after a change of the emulation, then compare both files:
//    node tests/frames.js > before.txt
// "node tests/frames.js name" only runs the FX whose name contains "name".
// The result of Math.random() and the clock are always the same, so that two runs can be compared.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { build } = require('./loader.js');

const FRAMES = 2;
const ROOT = process.env.M68KWB_ROOT || path.join(__dirname, '..');
const empty = { files: { 'empty.asm': 'start: rts\n' }, main: 'empty.asm' };
const filter = (process.argv[2] || '').toUpperCase();

for (const fx of JSON.parse(build(empty).ev('JSON.stringify(user_fx)'))) {
  if (!fx.fxName.toUpperCase().includes(filter)) continue;
  let res;
  try {
    const main = fx.source ? (fx.rootPath ? fx.rootPath + '/' : '') + fx.source : empty.main;
    const r = build({ files: empty.files, main, fx });
    if (!r.ok) throw new Error('does not assemble: ' + r.errors);
    r.ev(`var screenImg = null, clock = 1.7e12;
      BACKBUF_CVS = { width: 483, height: 470 };
      BACKBUF_CTX = { setTransform() {}, drawImage() {}, save() {}, restore() {}, translate() {}, putImageData: i => { screenImg = i; },
        getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) };
      debug = () => {}; // a breakpoint of the FX is not an error
      Math.random = () => 0.37; Date.now = () => (clock += 20);`);
    if (fx.js) {
      // converted like in the page
      r.source = fs.readFileSync(path.join(ROOT, fx.js), 'utf8');
      r.ev(r.ev('source => JSConverter.convert(source, { trace: ' + !!process.env.TRACE_JS + ' }).code')(r.source));
      if (fx.classname) r.ev(`MYFX = new ${fx.classname}()`);
    }
    r.ev('if (MYFX.FX_Init) RUN.launch(MYFX.FX_Init())');
    if (fx.asmInit) r.run(fx.asmInit);
    for (let i = 0; i < FRAMES; i++) {
      r.ev('if (MYFX.FX_Update) RUN.launch(MYFX.FX_Update())');
      if (fx.asmUpdate) r.run(fx.asmUpdate);
      r.ev('MACHINE.customUpdate()');
    }
    const img = r.ev('screenImg');
    res = img ? crypto.createHash('md5').update(Buffer.from(img.data)).digest('hex').slice(0, 12) : 'no picture';
  } catch (e) { res = 'STOPPED ' + e.message.replace(/\s*\n\s*/g, ' | ').slice(0, 200); }
  console.log(`${fx.platform} ${fx.fxName}: ${res}`);
}
