// Assembles all the FX listed in user_fx.js and prints one line per FX, with a checksum of the assembled code and data.
// Save the output before and after a change of the parser, then compare both files:
//    node tests/samples.js > before.txt
// "node tests/samples.js name" only assembles the FX whose name contains "name".
const crypto = require('crypto');
const { build } = require('./loader.js');

const list = build({ files: { 'e.asm': ' rts\n' }, main: 'e.asm' }).ev('user_fx');
const filter = (process.argv[2] || '').toUpperCase();
const md5 = b => crypto.createHash('md5').update(b).digest('hex').slice(0, 12);

for (const fx of list) {
  if (!fx.source || !fx.fxName.toUpperCase().includes(filter)) continue;
  let root = fx.rootPath || '';
  if (root && !root.endsWith('/')) root += '/';
  const info = {};
  for (const k of ['fxName', 'platform', 'rootPath', 'xtraInclude']) if (fx[k]) info[k] = fx[k];
  if (!info.rootPath) delete info.rootPath;
  const r = build({ main: root + fx.source, fx: info });
  let res;
  if (r.ok) {
    const code = r.ev('CPU_CODE_SECTION'), end = r.ev('MACHINE.maxCodeAdrs');
    const ram = r.ev('MACHINE.ram');
    const labels = r.ev('cp.labels.map(l=>l.label+":"+l.codeSectionOfs+":"+l.dcData).join()');
    res = `ok code:${end - 0x500} ${md5(Buffer.from(code.slice(0, end)))} ram:${md5(Buffer.from(ram))} labels:${md5(labels)}`;
  } else res = 'FAILED ' + r.errors.trim().replace(/\s*\n\s*/g, ' | ').slice(0, 200);
  console.log(`${fx.platform} ${fx.fxName}: ${res}`);
}
