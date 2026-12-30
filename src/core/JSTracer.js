/*
  Position in the JavaScript of the FX, and execution line by line.

  JSConverter.js adds calls to these functions in the JavaScript of the FX:
    JS_call   around each call of a function that can be paused: remembers who calls, for the call stack
    JS_break  instead of debug() and breakpoint(): really stops there
    JS_at and JS_stop   before each statement, only when the FX is loaded to be traced ("alt + j" in the page, or a breakpoint
              set in the JavaScript in VS Code). It makes the JavaScript slower.
  f is the index of a function in JSTRACE.functions, and ev evaluates an expression with the variables of this function.
*/
class JSTracer {
  constructor() {
    this.file = null;         // path of the JavaScript of the FX
    this.source = [];         // its lines
    this.traced = false;      // true if it can be executed line by line
    this.functions = [];      // {name, line, vars: [{name, from, to}]}
    this.lines = [];          // lines where the program can stop
    this.breakpoints = new Map(); // line: {condition, hits, log, count}
    this.current = null;      // {f, line, ev} when the program is paused in JavaScript
    this.objects = [];        // objects displayed by the debugger: see preview()
  }

  // Must the JavaScript of the FX be loaded so that it can be traced?
  static isWanted() {
    return !!(DEBUGGER_CONFIG.trace_js || localStorage.getItem('trace_js') == '1' ||
      (pluginInterfaceSingleton && pluginInterfaceSingleton.wantsJSTrace()));
  }

  static toggle() {
    const on = localStorage.getItem('trace_js') == '1';
    if (on) localStorage.removeItem('trace_js'); else localStorage.setItem('trace_js', '1');
    window.location.reload();
  }

  load(file, source, conversion, traced) {
    this.file = file;
    this.source = source.split(/\r?\n/);
    this.functions = conversion.functions;
    this.lines = conversion.lines;
    this.traced = traced;
    if (!pluginInterfaceSingleton) this.restoreBreakpoints();
  }

  // ------------------------------------------------------------ breakpoints

  // first line where the program can stop, from this one. undefined if there is none
  lineFrom(line) { return this.lines.find(l => l >= line && l <= line + 20); }

  toggleBreakpoint(line) {
    line = this.lineFrom(line);
    if (line === undefined) return;
    if (!this.breakpoints.delete(line)) this.breakpoints.set(line, {});
    localStorage.setItem('js_breakpoints', JSON.stringify({ file: this.file, lines: [...this.breakpoints.keys()] }));
  }

  restoreBreakpoints() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem('js_breakpoints')); } catch (e) { }
    if (!saved || saved.file != this.file) return;
    for (const l of saved.lines) if (this.lineFrom(l) !== undefined) this.breakpoints.set(this.lineFrom(l), {});
  }

  // Is the condition of a breakpoint met?
  hits(b, ev) {
    if (b.condition) {
      try { if (!ev(b.condition)) return false; }
      catch (e) { DebugTools.log('Condition of a breakpoint: ' + e.message); }
    }
    b.count = (b.count || 0) + 1;
    if (b.hits && !DebugTools.hitCount(b.hits, b.count)) return false;
    if (!b.log) return true;
    DebugTools.log(b.log.replace(/\{([^{}]*)\}/g, (_, e) => { try { return JSTracer.text(ev(e)); } catch (err) { return '<' + err.message + '>'; } }));
    return false;
  }

  // ------------------------------------------------------------ position

  // JavaScript functions, from the current one to FX_Update: [{name, line, file, f, ev}]
  frames() {
    const list = RUN.callers.slice().reverse();
    if (RUN.waiting == 'js' && this.current) list.unshift(this.current);
    return list.map(c => ({ name: this.functions[c.f].name, line: c.line, file: this.file, f: c.f, ev: c.ev }));
  }

  pause(f, line, ev, reason, text) {
    this.current = { f, line, ev };
    this.objects = [];
    RUN.breakIn();
    RUN.waiting = 'js';
    RUN.waitingSince = Date.now();
    if (pluginInterfaceSingleton) pluginInterfaceSingleton.onJSWaiting(reason, text);
    this.show();
  }

  // ------------------------------------------------------------ values

  static text(v, short) {
    const integer = n => Number.isInteger(n) && Math.abs(n) > 9 ? `${n}  $${(n < 0 ? n >>> 0 : n).toString(16)}` : String(n);
    switch (typeof v) {
      case 'number': return short ? String(v) : integer(v);
      case 'string': return JSON.stringify(v.length > 200 ? v.slice(0, 200) + '...' : v);
      case 'function': return /^class\b/.test(Function.prototype.toString.call(v)) ? 'class ' + v.name : 'function ' + v.name;
      case 'object': break;
      default: return String(v);
    }
    if (v === null) return 'null';
    const name = (v.constructor && v.constructor.name) || 'Object';
    const list = Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
    if (short) return list ? `${name}(${v.length})` : name;
    if (list) return `${name}(${v.length}) [${Array.from(v.slice(0, 8), x => JSTracer.text(x, true)).join(', ')}${v.length > 8 ? ', ...' : ''}]`;
    const keys = Object.keys(v);
    return `${name} {${keys.slice(0, 5).map(k => { let x; try { x = JSTracer.text(v[k], true); } catch (e) { x = '?'; } return k + ': ' + x; }).join(', ')}${keys.length > 5 ? ', ...' : ''}}`;
  }

  // {name, text, type, ref}. ref: number to give to children() to see what is inside
  preview(name, v) {
    const r = { name, text: JSTracer.text(v), type: typeof v, ref: 0 };
    if (v instanceof Object && typeof v != 'function' && (Object.keys(v).length || v.length)) r.ref = this.objects.push(v);
    return r;
  }

  children(ref) {
    const o = this.objects[ref - 1];
    if (!o) return [];
    const keys = Object.keys(o);
    const list = keys.slice(0, 500).map(k => { try { return this.preview(k, o[k]); } catch (e) { return { name: k, text: e.message, ref: 0 }; } });
    if (keys.length > 500) list.push({ name: '...', text: (keys.length - 500) + ' more', ref: 0 });
    return list;
  }

  // variables of a function of frames()
  variables(index) {
    const c = this.frames()[index];
    if (!c || !c.ev) return [];
    const ret = [], seen = new Set();
    for (const v of ['this'].concat(this.functions[c.f].vars.filter(v => v.from <= c.line && c.line <= v.to).map(v => v.name).reverse())) {
      if (seen.has(v)) continue;
      seen.add(v);
      try {
        const value = c.ev(v);
        if (v != 'this' || value) ret.push(this.preview(v, value));
      } catch (e) { } // not initialized yet
    }
    return ret;
  }

  evaluate(index, expression) {
    const c = this.frames()[index];
    if (!c || !c.ev) throw new Error('The variables of this function are not available');
    return c.ev(expression);
  }

  assign(index, name, value) {
    this.evaluate(index, `${name} = (${value})`);
    return this.preview(name, this.evaluate(index, name));
  }

  // ------------------------------------------------------------ display in the page

  hide() {
    const box = document.getElementById('jsTracer');
    if (box && this.shown) box.style.display = 'none';
    this.shown = false;
  }

  // The JavaScript, with the current line and the variables. Also when the program is paused in asm called by JavaScript
  show() {
    const box = document.getElementById('jsTracer');
    if (!box || !this.file) return;
    const frames = this.frames();
    if (!frames.length) return this.hide();
    const make = (type, text, parent, css) => {
      const e = document.createElement(type);
      if (text !== null) e.textContent = text;
      if (css) e.className = css;
      parent.appendChild(e);
      return e;
    };
    if (this.displayed !== this.source) {
      this.displayed = this.source;
      box.textContent = '';
      this.title = make('div', '', box, 'jsTracer_title');
      const area = make('div', null, box, 'jsTracer_source');
      this.rows = this.source.map((text, i) => {
        const row = make('div', null, area, 'jsTracer_line');
        make('span', String(i + 1).padStart(4) + ' ', row, 'jsTracer_number');
        make('span', text || ' ', row);
        if (this.traced) row.addEventListener('click', () => { this.toggleBreakpoint(i + 1); this.show(); });
        return row;
      });
      this.area = area;
      this.values = make('table', null, box);
    }
    const inJS = RUN.waiting == 'js', here = frames[0];
    this.title.textContent = (inJS ? 'JavaScript: ' : 'Routine called by JavaScript: ') + frames.map(f => `${f.name} (line ${f.line})`).join(', called by ') +
      (this.traced ? '' : '. Press alt + j to trace the JavaScript line by line');
    this.rows.forEach((row, i) => {
      row.classList.toggle('jsTracer_breakpoint', this.breakpoints.has(i + 1));
      row.classList.toggle('jsTracer_current', inJS && i + 1 == here.line);
      row.classList.toggle('jsTracer_caller', !inJS && i + 1 == here.line);
    });
    this.values.textContent = '';
    for (const v of this.variables(0)) {
      const tr = make('tr', null, this.values);
      make('td', v.name, tr);
      make('td', v.text, tr);
    }
    box.style.display = 'block';
    this.shown = true;
    const row = this.rows[here.line - 1];
    if (row) this.area.scrollTop += row.getBoundingClientRect().top - this.area.getBoundingClientRect().top - this.area.clientHeight / 2;
  }
}

var JSTRACE = new JSTracer();

// Calls a function that may be a generator. Its caller is at this line of the function f
function* JS_call(v, f, line, ev) {
  if (!FXRunner.isTask(v)) return v;
  const depth = RUN.callers.length;
  RUN.callers.push({ f, line, ev });
  try { return yield* v; }
  finally { RUN.callers.length = depth; }
}

// Quick test before each statement: is there something to do?
function JS_at(line) {
  if (RUN.sync) return false; // can't be suspended here
  if (DEBUGGER_tracing || JSTRACE.breakpoints.has(line)) return true;
  const target = RUN.jsTarget;
  return !!target && (RUN.callers.length <= target.depth || RUN.frame != target.frame);
}

function* JS_stop(f, line, ev) {
  const b = JSTRACE.breakpoints.get(line);
  const target = RUN.jsTarget && (RUN.callers.length <= RUN.jsTarget.depth || RUN.frame != RUN.jsTarget.frame);
  let reason = DEBUGGER_tracing || target ? 'step' : null;
  if (b && JSTRACE.hits(b, ev)) reason = 'breakpoint';
  if (!reason) return;
  JSTRACE.pause(f, line, ev, reason);
  yield 'js';
}

// debug() or breakpoint() in the JavaScript of the FX
function* JS_break(f, line, ev, message) {
  if (RUN.sync || DEBUGGER_insideInvoke) return debug(message);
  if (message) main_Info(String(message));
  JSTRACE.pause(f, line, ev, 'breakpoint', message ? String(message) : undefined);
  yield 'js';
}
