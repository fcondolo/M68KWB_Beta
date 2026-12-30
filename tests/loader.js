// Loads the real M68KWB scripts (the ones listed in index.html) in Node.js, without a browser.
// The page elements are replaced by dummy objects: the parser, the assembler and the CPU are the real ones, nothing is displayed.
// See run_tests.js for how to use it.
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const ROOT = process.env.M68KWB_ROOT || path.join(__dirname, '..');

// dummy page element: accepts any property or call
function dummy() {
  return new Proxy(function () {}, {
    get: (t, k) => {
      if (k === Symbol.toPrimitive) return () => '';
      if (k in t) return t[k];
      if (k === 'length') return 0;
      if (k === 'innerHTML') return '';
      return (t[k] = dummy());
    },
    set: (t, k, v) => { t[k] = v; return true; },
    apply: () => dummy(),
    construct: () => dummy()
  });
}

// The parser makes all paths upper case. This finds the real file whatever its case.
const dirCache = {};
function findOnDisk(rel) {
  let cur = ROOT;
  for (const part of rel.split(/[/\\]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') { cur = path.dirname(cur); continue; }
    if (!dirCache[cur]) {
      dirCache[cur] = {};
      try { for (const n of fs.readdirSync(cur)) dirCache[cur][n.toUpperCase()] = n; } catch (e) { return null; }
    }
    const real = dirCache[cur][part.toUpperCase()];
    if (!real) return null;
    cur = path.join(cur, real);
  }
  return cur;
}

let scripts = null;
function loadScripts() {
  if (scripts) return scripts;
  scripts = [];
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const m of html.matchAll(/<script src=['"]([^'"]+)['"]/g)) {
    if (m[1].startsWith('third-party') && !m[1].includes('acorn')) continue;
    const file = path.join(ROOT, m[1]);
    if (fs.existsSync(file)) scripts.push(new vm.Script(fs.readFileSync(file, 'utf8'), { filename: m[1] }));
    if (m[1].endsWith('config.js')) scripts.push(new vm.Script("VSCODE_CONFIG.MCP_URL = '';")); // no connection to an AI assistant
  }
  return scripts;
}

// options:
//   files:    {path: text}  files that exist only for this build (they win over the files on disk)
//   main:     path of the asm file to assemble
//   fx:       the FX_INFO entry (default: an empty Amiga one)
//   config:   {name: value} replaces values of ASSEMBLER_CONFIG
//   js:       javascript executed before assembling
// returns:
//   ok:       true if the build succeeded
//   errors:   text of the errors
//   loaded:   paths of all the files the parser asked for
//   ev(code): evaluates javascript in the emulator's context
//   run(label): executes the asm from this label until its rts
exports.build = function (options) {
  const log = [], loaded = [];
  const files = {};
  for (const f in (options.files || {})) files[f.toUpperCase()] = options.files[f];

  class XHR {
    open(method, url) { this.url = url.split('?')[0].replace(/^\.\//, ''); }
    overrideMimeType() {}
    send() {
      this.readyState = 4;
      loaded.push(this.url);
      const own = files[this.url.toUpperCase()];
      const disk = own === undefined ? findOnDisk(this.url) : null;
      if (own !== undefined) { this.status = 200; this.responseText = own; }
      else if (disk) { this.status = 200; this.responseText = fs.readFileSync(disk, 'latin1'); }
      else { this.status = 404; this.responseText = ''; }
      if (this.onreadystatechange) this.onreadystatechange();
    }
  }
  const text = a => a.map(x => (x && x.stack) || String(x)).join(' ');
  const ctx = {
    console: { log() {}, info() {}, warn(...a) { log.push('warning: ' + text(a)); }, error(...a) { log.push('error: ' + text(a)); } },
    document: { getElementById: dummy, addEventListener() {}, createElement: dummy, createTextNode: dummy, body: dummy(), querySelector: dummy },
    localStorage: { getItem: () => null, setItem() {} },
    XMLHttpRequest: XHR,
    alert(m) { log.push('alert: ' + m); },
    confirm(m) { log.push('alert: ' + m); return true; },
    addEventListener() {}, requestAnimationFrame() {}, setTimeout() {},
    $: dummy, jQuery: dummy, innerWidth: 1000, innerHeight: 1000, location: { search: '' }
  };
  ctx.window = ctx;
  ctx.onDebug = m => { const msg = 'breakpoint: ' + (m || 'debug()') + '\n' + ev('M68K_CURLINE ? M68K_CURLINE.getFileLineStr() + ": " + M68K_CURLINE.filtered : ""'); log.push(msg); throw new Error(msg); };
  vm.createContext(ctx);
  for (const s of loadScripts()) s.runInContext(ctx);
  const ev = code => vm.runInContext(code, ctx);

  const fx = Object.assign({ fxName: 'test', platform: 'OCS', rootPath: '' }, options.fx || {});
  ev(`FX_INFO=${JSON.stringify(fx)}; Object.assign(ASSEMBLER_CONFIG, ${JSON.stringify(options.config || {})});`);
  if (options.js) ev(options.js);
  let ok = false;
  try {
    ev(`${fx.platform == 'OCS' ? 'AMIGA_start()' : fx.platform == 'ST' ? 'ST_start()' : 'STE_start()'};
        if (!TOOLS) new JS_ASM_Tools();
        new M68K_TimeMachine(); new DebugPrimitives();
        DEBUGGER_initFile = DEBUGGER_update = DEBUGGER_dumpRegistersValues = focusOnCodeLine = function(){};
        var cp = new CodeParser();`);
    ok = ev(`cp.ascii68k_loadfile(${JSON.stringify(options.main)})`) === true && !ev('cp.stopGlobalCompilation');
    ev('PARSER_lines = cp.strings.lines; pluginInterfaceSingleton = null; MYFX = {}; debug = onDebug;');
  } catch (e) { log.push('exception: ' + e.stack); ok = false; }

  return {
    ok, log, loaded, ev,
    errors: ev('typeof cp == "undefined" ? "" : cp.errors.join("\\n")') + '\n' + log.join('\n'),
    run(label) {
      const before = log.length;
      ev(`invoke68K(${JSON.stringify(label)})`);
      const problems = log.slice(before).filter(m => !/success/i.test(m)); // some tests display a message when they succeed
      if (problems.length) throw new Error(problems.join('\n'));
    }
  };
};
