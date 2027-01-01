/*
Link between this page and the MCP server (mcp/server.js), which lets an AI assistant run and debug the FX.
Active in 2 cases, and does nothing otherwise:
- the page is opened by the MCP server, with ?mcp in its URL
- the page is debugged with VS Code (VSCODE_CONFIG.AUTO_CONNECT) and a MCP server is running: the assistant and VS Code share
  the page. See PluginInterface.onAssistant...

The server sends {id, cmd, args}, the page answers {id, result} or {id, error}.
Each command is a method of MCPLink whose name starts with cmd_
*/

var MCP_LINK = null;

class MCPLink {
  // withVSCode: the page is also connected to VS Code
  constructor(withVSCode = false) {
    let t = this;
    t.withVSCode = withVSCode;
    t.memoryBreakpoints = [];   // {address, size}
    t.breakpointLines = [];     // instructions with a breakpoint set by the assistant
    t.ws = null;
    t.loaded = false;           // the FX is assembled (or failed)
    t.loading = false;
    t.replaced = false;
    t.messages = [];            // what would have been displayed in alert boxes since the last command
    t.frames = 0;
    t.cycles = null;            // CPU cycles per frame during the last run_frames
    t.breakpoints = JSON.parse(sessionStorage.getItem('mcp_breakpoints') || '[]'); // kept when the page is reloaded
    if (!withVSCode) VSCODE_CONFIG.AUTO_CONNECT = false;
    const showAlert = window.alert.bind(window), showConfirm = window.confirm.bind(window);

    // an alert box would block the page until someone clicks on it
    window.alert = (m) => {
      t.addMessage(m);
      if (!withVSCode) return;
      if (!t.isConnected()) showAlert(m);
      else if (pluginInterfaceSingleton) pluginInterfaceSingleton.send({ event: 'output', category: 'stderr', text: MCPLink.toText(m) });
    };
    window.confirm = (m) => { t.addMessage(m); return withVSCode && !t.isConnected() ? showConfirm(m) : true; };
    window.addEventListener('error', (e) => { t.addMessage(e.message + ' (' + (e.filename || '').split('/').pop() + ':' + e.lineno + ')'); });

    const startFX = main_startChosenFx;
    main_startChosenFx = (name) => { t.loading = true; t.loaded = false; return startFX(name); };
    const onLoaded = main_onFXJSLoaded;
    main_onFXJSLoaded = () => {
      try { onLoaded(); }
      catch (e) { t.addMessage(e.message); }
      t.loaded = true;
      t.loading = false;
      if (MYFX && MYFX.couldStart) t.applyBreakpoints();
      t.send({ event: 'loaded' });
    };
  }

  // ------------------------------------------------------------ messages

  addMessage(m) {
    const text = MCPLink.toText(m);
    if (text && this.messages[this.messages.length - 1] !== text) this.messages.push(text);
    if (this.messages.length > 20) this.messages.shift();
    if (this.loading && text.startsWith('Error loading script')) { // the page will not go further
      this.loading = false;
      this.loaded = true;
      this.send({ event: 'loaded' });
    }
  }

  // removes the HTML tags of an error message
  static toText(html) {
    return String(html === undefined || html === null ? '' : html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/\n\s*\n+/g, '\n').trim();
  }

  static show(text) { if (document.getElementById('oneLiner')) ShowDebugLog(text); } // the page may still be loading

  static hex(v) { return '$' + (v >>> 0).toString(16); }

  connect() {
    let t = this;
    t.ws = new WebSocket(t.withVSCode ? VSCODE_CONFIG.MCP_URL : 'ws://' + window.location.host + '/mcp');
    t.ws.onopen = () => {
      if (t.withVSCode) console.log('[MCP] an AI assistant can use this page');
      else MCPLink.show("<b>MCP mode</b>: an AI assistant can control this page");
      t.send({ event: 'hello', loaded: t.loaded, loading: t.loading });
    };
    t.ws.onmessage = (ev) => { t.onCommand(JSON.parse(ev.data)); };
    t.ws.onclose = () => { if (!t.replaced) setTimeout(() => t.connect(), t.withVSCode ? 3000 : 1000); };
  }

  isConnected() { return !!this.ws && this.ws.readyState === WebSocket.OPEN && !this.replaced; }

  // The connection with VS Code, only during a debug session
  vscode() { return this.withVSCode && pluginInterfaceSingleton && pluginInterfaceSingleton.isConnected() ? pluginInterfaceSingleton : null; }

  // Page shared with VS Code, loaded again by run_fx: VS Code starts the FX if a debug session is active, otherwise do it here
  startRequestedFX() {
    let t = this;
    const request = JSON.parse(sessionStorage.getItem('mcp_run_fx') || 'null');
    sessionStorage.removeItem('mcp_run_fx');
    if (!request) return;
    t.loading = true;
    const start = () => { if (!FX_INFO) main_startChosenFx(request.name); };
    if (request.debugged) setTimeout(start, 4000); // the debug session may be over, or the extension too old
    else start();
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  onCommand(msg) {
    let t = this;
    if (msg.cmd == 'replaced') { // another page took the control
      t.replaced = true;
      if (!t.withVSCode) MCPLink.show("<b>MCP mode</b>: another page is now controlled by the AI assistant");
      return;
    }
    let reply = { id: msg.id };
    try {
      const fn = t['cmd_' + msg.cmd];
      if (!fn) throw new Error('unknown command: ' + msg.cmd);
      const vscode = t.vscode();
      const executes = ['run_frames', 'pause', 'continue', 'step', 'call_routine'].includes(msg.cmd);
      if (vscode && executes && t.isInThePast()) {
        reply.result = t.replay(vscode, msg.cmd, msg.args || {});
        t.send(reply);
        return;
      }
      const wasPaused = t.isPaused();
      if (vscode && executes) vscode.onAssistantResumes(msg.cmd == 'pause' ? 'pause' : null);
      try { reply.result = fn.call(t, msg.args || {}); }
      finally {
        if (vscode && executes) {
          if (wasPaused && t.isPaused() && !vscode.stopped) Plugin_GotoCurIP('step', ''); // nothing was executed
          vscode.onAssistantDone();
        }
        if (vscode && ['set_registers', 'write_memory', 'run_javascript'].includes(msg.cmd)) vscode.onAssistantChange();
      }
      if (reply.result === undefined) reply.result = null;
    } catch (e) { reply.error = MCPLink.toText(e.message); }
    t.send(reply);
  }

  // VS Code can go back in time
  isInThePast() { return !!(TIME_MACHINE && this.isPaused() && !TIME_MACHINE.isPresent()); }

  replay(vscode, cmd, args) {
    if (cmd == 'step') for (let i = 0; i < Math.min(args.count || 1, 1000) && this.isInThePast(); i++) vscode.emulatorStep(args.mode == 'over' || args.mode == 'out' ? args.mode : 'into');
    else if (cmd == 'continue') vscode.emulatorContinue();
    else if (cmd != 'pause') throw new Error('The program is paused in the past, by the step back of VS Code. Use continue or step first');
    return this.status();
  }

  // ------------------------------------------------------------ tools for commands

  needsFX() {
    if (!MACHINE || !MYFX || !MYFX.couldStart) throw new Error('No FX is running. Use run_fx first' + (CODERPARSER_SINGLETON && CODERPARSER_SINGLETON.errors.length ? ': the last one does not assemble, see get_status' : ''));
  }

  needsAsm() {
    this.needsFX();
    if (!CODERPARSER_SINGLETON) throw new Error('This FX has no assembler source');
  }

  // Address given as a number, "$dff180", "0xdff180", "label", "label+4", "a0", "-8(a5)"
  parseAddress(str) {
    if (typeof str == 'number') return str;
    const terms = String(str).trim().match(/[+-]?[^+-]+/g);
    if (!terms) throw new Error('Missing address');
    let total = 0;
    for (let term of terms) {
      term = term.trim();
      let sign = 1;
      if (term[0] == '-' || term[0] == '+') { if (term[0] == '-') sign = -1; term = term.substring(1).trim(); }
      let m, v;
      const disp = term.match(/^(.*)\((a[0-7]|sp|pc)\)$/i);
      if (disp) {
        total += this.getRegister(disp[2]);
        term = disp[1].trim();
        if (term == '') continue;
      }
      if (m = term.match(/^(?:\$|0x)([0-9a-f]+)$/i)) v = parseInt(m[1], 16);
      else if (/^\d+$/.test(term)) v = parseInt(term, 10);
      else if (/^(a[0-7]|d[0-7]|sp|pc)$/i.test(term)) v = this.getRegister(term);
      else {
        const label = this.findLabel(term);
        if (label) v = MCPLink.labelAddress(label);
        else {
          const c = CODERPARSER_SINGLETON ? CODERPARSER_SINGLETON.constants.find(x => x.name.toUpperCase() == term.toUpperCase()) : null;
          if (!c || isNaN(c.value)) throw new Error('Unknown label or constant: ' + term);
          v = Number(c.value);
        }
      }
      total += sign * v;
    }
    return total;
  }

  findLabel(name) {
    if (!CODERPARSER_SINGLETON) return null;
    name = name.toUpperCase();
    return CODERPARSER_SINGLETON.labels.find(l => l.label.toUpperCase() == name);
  }

  static labelAddress(l) { return l.dcData ? l.dcData : l.codeSectionOfs; }

  getRegister(name) {
    name = name.toLowerCase();
    if (name == 'sp') name = 'a7';
    if (name == 'pc') return M68K_IP;
    return (name[0] == 'a' ? regs.a : regs.d)[parseInt(name[1])] >>> 0;
  }

  registers() {
    const r = {};
    for (const t of ['d', 'a']) for (let i = 0; i < 8; i++) r[t + i] = isNaN(regs[t][i]) ? null : MCPLink.hex(regs[t][i]);
    r.pc = MCPLink.hex(M68K_IP);
    r.flags = ['x', 'n', 'z', 'v', 'c'].filter(f => regs[f]).join('').toUpperCase();
    return r;
  }

  lineAt(adrs) {
    const idx = ASMBL_ADRSTOLINE ? ASMBL_ADRSTOLINE[adrs] : undefined;
    return (idx === undefined || idx === null) ? null : PARSER_lines[idx];
  }

  position(ln) {
    if (!ln) return null;
    const src = (ln.text || ln.filtered || '').trim();
    return { file: ln.path, line: ln.line + 1, source: src };
  }

  isPaused() { return !!RUN.waiting || !!(DEBUGGER_insideInvoke && DEBUGGER_tracing); }
  isStopped() { return !!(M68KWB_STOPALL || (MACHINE && MACHINE.stop)); }

  status() {
    let t = this;
    const s = { fx: FX_INFO ? FX_INFO.fxName : null, platform: FX_INFO ? FX_INFO.platform : null };
    if (t.withVSCode) s.vscode = t.vscode() ? 'debug session: the user sees in VS Code what you execute, and can also step, continue or stop' : 'no debug session';
    if (t.loading) s.state = 'loading';
    else if (!FX_INFO) s.state = 'no FX selected';
    else if (!MYFX || !MYFX.couldStart) s.state = CODERPARSER_SINGLETON && CODERPARSER_SINGLETON.errors.length ? 'does not assemble' : 'could not start';
    else if (t.isStopped()) s.state = 'stopped by an error';
    else if (t.isPaused()) s.state = 'paused in the debugger';
    else if (PAUSED) s.state = 'paused between two frames';
    else s.state = 'running';
    if (CODERPARSER_SINGLETON && CODERPARSER_SINGLETON.errors.length)
      s.errors = CODERPARSER_SINGLETON.errors.map(MCPLink.toText);
    const messages = t.messages.filter(m => !s.errors || !m.startsWith('Errors while assembling')); // already in s.errors
    if (messages.length) s.messages = messages;
    t.messages = [];
    if (MYFX && MYFX.couldStart) {
      s.frame = MYFX.updatedFramesCount || 0;
      if (t.isPaused()) {
        if (t.isInThePast()) s.past = 'The user went back in time with the debugger: registers and memory are those of the past';
        if (DEBUGGER_lastError && s.state != 'running') s.lastError = MCPLink.toText(DEBUGGER_lastError);
        const js = JSTRACE.frames();
        if (RUN.waiting == 'js') {
          s.nextStatement = { file: js[0].file, line: js[0].line, function: js[0].name, source: (JSTRACE.source[js[0].line - 1] || '').trim() };
          s.variables = Object.fromEntries(JSTRACE.variables(0).map(v => [v.name, v.text]));
        } else s.nextInstruction = t.position(t.lineAt(M68K_IP));
        if (js.length) s.calledByJavaScript = js.slice(RUN.waiting == 'js' ? 1 : 0).map(f => `${f.name}, ${f.file}:${f.line}`);
        s.registers = t.registers();
      }
      if (t.cycles) s.cyclesPerFrame = t.cycles;
      if (BENCHMARKS && BENCHMARKS.entries.length)
        s.benchmarks = BENCHMARKS.entries.map(e => e.error ? { name: e.name, error: e.error } : { name: e.name, last: e.last_measured, min: e.min_cycles, max: e.max_cycles });
    }
    return s;
  }

  oneFrame() { main_mainLoop(); }

  // Executes until the debugger waits for the user
  untilPaused() {
    for (let i = 0; i < 4 && !RUN.isWaiting() && !this.isStopped(); i++) this.oneFrame();
  }

  closeBox() {
    const modal = document.getElementById('myModal');
    if (modal && modal.style.display == 'block') document.getElementById('modalclose').onclick();
  }

  // ------------------------------------------------------------ commands

  cmd_list_fx() {
    return user_fx.map(f => ({ name: f.fxName || f.classname, platform: f.platform, source: f.source ? (f.rootPath ? f.rootPath.replace(/\/$/, '') + '/' : '') + f.source : undefined, js: f.js, asmInit: f.asmInit, asmUpdate: f.asmUpdate }));
  }

  // The page is loaded again, so that the sources are read again. The server then waits for the event 'loaded'
  cmd_run_fx(args) {
    let t = this;
    const name = args.name || (FX_INFO && FX_INFO.fxName) || localStorage.getItem(LOCALSTORAGE_FX_NAME);
    if (!name) throw new Error('Which FX? Use list_fx to know their names');
    const fx = user_fx.find(f => (f.fxName || f.classname).toUpperCase() == name.toUpperCase());
    if (!fx) throw new Error('No FX called "' + name + '" in user_fx.js. Known names: ' + user_fx.map(f => f.fxName || f.classname).join(', '));
    localStorage.setItem(LOCALSTORAGE_FX_NAME, fx.fxName || fx.classname);
    localStorage.removeItem(LOCALSTORAGE_FX_PAUSED);
    const vscode = t.vscode();
    if (t.withVSCode) sessionStorage.setItem('mcp_run_fx', JSON.stringify({ name: fx.fxName || fx.classname, debugged: !!vscode }));
    if (vscode) vscode.restartPage(fx.fxName || fx.classname);
    else setTimeout(() => window.location.reload(), 20); // let the answer go first
    return { reloading: true };
  }

  cmd_get_status() { return this.status(); }

  // Amiga: cycles that the CPU waited, since the beginning, because the display and the blitter use the memory
  lostCycles() { return MACHINE && MACHINE.dma && MACHINE.dma.isOn() ? { toDisplay: MACHINE.dma.lostToDisplay, toBlitter: MACHINE.dma.lostToBlitter } : null; }

  cmd_run_frames(args) {
    let t = this;
    t.needsFX();
    if (t.isPaused()) return Object.assign({ note: 'No frame was executed: the program is already paused in the debugger. Use continue or step' }, t.status());
    t.closeBox(); // "click to start"
    if (PAUSED) SET_PAUSE(false);
    const count = Math.min(Math.max(1, args.count || 1), 10000);
    const start = Date.now();
    let i = 0, min = Infinity, max = 0, total = 0, last = 0;
    const lost = t.lostCycles();
    if (!MYFX.SYS_initialized) t.oneFrame();  // init
    const first = MYFX.updatedFramesCount;
    for (let calls = 0; i < count && calls < count * 4 + 10 && !t.isPaused() && !t.isStopped(); calls++) {
      const before = M68K_CYCLES;
      t.oneFrame();
      const done = MYFX.updatedFramesCount - first;
      const cycles = M68K_CYCLES - (DEBUGGER_SHOWCPUCYCLES ? 0 : before);
      total += cycles;
      last += cycles;
      if (done > i || t.isPaused()) { // a frame interrupted by the VBL takes several calls
        min = Math.min(min, last); max = Math.max(max, last);
        i = done;
        if (i < count && !t.isPaused()) last = 0;
      }
      if (Date.now() - start > 20000) break;
    }
    if (i > 0) t.cycles = { last, min, max, average: Math.round(total / i), frames: i, available: M68K_TICKS_PER_FRAME };
    if (i > 0 && lost) t.cycles.averageLost = { toDisplay: Math.round((t.lostCycles().toDisplay - lost.toDisplay) / i), toBlitter: Math.round((t.lostCycles().toBlitter - lost.toBlitter) / i) };
    if (args.pause_after && !t.isPaused()) SET_PAUSE(true);
    return t.status();
  }

  cmd_pause() {
    let t = this;
    t.needsAsm();
    if (!t.isPaused()) {
      if (PAUSED) SET_PAUSE(false);
      RUN.breakIn();
      t.untilPaused();
    }
    return t.status();
  }

  cmd_continue(args) {
    let t = this;
    t.needsFX();
    t.closeBox();
    if (PAUSED) SET_PAUSE(false);
    if (t.isPaused()) {
      DEBUGGER_lastError = null;
      DEBUGGER_run();
      t.oneFrame();
    }
    if (!t.isPaused() && !t.isStopped()) return t.cmd_run_frames({ count: args.frames || 1 });
    return t.status();
  }

  cmd_step(args) {
    let t = this;
    t.needsAsm();
    t.closeBox();
    if (!t.isPaused()) return t.cmd_pause();
    DEBUGGER_lastError = null;
    const count = Math.min(Math.max(1, args.count || 1), 1000);
    const trace = [], vscode = t.vscode();
    for (let i = 0; i < count && t.isPaused() && !t.isStopped(); i++) {
      const ln = t.lineAt(M68K_IP);
      if (vscode) vscode.silent = i < count - 1; // VS Code only needs the last position
      if (RUN.waiting == 'js') { const f = JSTRACE.frames()[0]; if (trace.length < 100) trace.push(`js ${f.line}  ` + (JSTRACE.source[f.line - 1] || '').trim()); }
      else if (ln && trace.length < 100) trace.push(MCPLink.hex(M68K_IP) + '  ' + (ln.filtered || '').trim());
      RUN.resume(args.mode == 'out' || args.mode == 'over' ? args.mode : 'into');
      t.oneFrame();
      if (DEBUGGER_tracing && !t.isPaused()) t.untilPaused(); // end of the routine: go to the first instruction of the next one
      if (args.mode == 'out') break;
    }
    if (vscode && vscode.silent) {
      vscode.silent = false;
      if (t.isPaused() || t.isStopped()) Plugin_GotoCurIP(t.isStopped() ? 'exception' : 'step', MCPLink.toText(DEBUGGER_lastError || ''));
    }
    const s = t.status();
    s.executed = trace;
    return s;
  }

  findBreakpointLines(b) {
    if (b.address !== undefined) {
      const adrs = this.parseAddress(b.address);
      const ln = this.lineAt(adrs);
      return ln ? [ln] : [];
    }
    const file = b.file.replace(/\\/g, '/').toUpperCase();
    const inFile = PARSER_lines.filter(l => l && l.path && l.isInstr && l.instrBytes > 0 &&
      (l.path.replace(/\\/g, '/').toUpperCase().endsWith(file) || file.endsWith(l.path.replace(/\\/g, '/').toUpperCase())));
    let line = Infinity; // first instruction on this line or after
    for (const l of inFile) if (l.line + 1 >= b.line && l.line + 1 < line) line = l.line + 1;
    return line - b.line > 20 ? [] : inFile.filter(l => l.line + 1 == line);
  }

  setLineBreakpoint(ln) {
    ln.breakpoint = true;
    ln.breakpointInfo = null; // no condition
    if (!this.breakpointLines.includes(ln)) this.breakpointLines.push(ln);
  }

  setMemoryBreakpoint(b) {
    const index = [0, 1, 2, 3].find(i => i < DEBUGGER_CONFIG.MAX_HW_BPT && !(DEBUGGER_HWBpts[i * 2] > 0));
    if (index === undefined) throw new Error('No more memory breakpoint available. Use clear_breakpoints');
    DEBUGGER_HWBreakpoint(index, b.address, b.size);
  }

  // Also called after VS Code has changed its own breakpoints
  applyBreakpoints() {
    if (!CODERPARSER_SINGLETON) return;
    for (const b of this.breakpoints) {
      try { for (const ln of this.findBreakpointLines(b)) this.setLineBreakpoint(ln); }
      catch (e) { this.addMessage('Breakpoint ' + (b.address || b.file + ':' + b.line) + ': ' + e.message); }
    }
    for (const b of this.memoryBreakpoints) {
      if ([0, 1, 2, 3].some(i => DEBUGGER_HWBpts[i * 2] == b.address)) continue;
      try { this.setMemoryBreakpoint(b); } catch (e) { this.addMessage(e.message); }
    }
  }

  cmd_set_breakpoint(args) {
    let t = this;
    t.needsAsm();
    if (args.on_write !== undefined) {
      const adrs = t.parseAddress(args.on_write);
      const watch = { address: adrs, size: args.size || 2 };
      t.setMemoryBreakpoint(watch);
      t.memoryBreakpoints.push(watch);
      return { onWrite: MCPLink.hex(adrs), size: args.size || 2 };
    }
    if (args.address === undefined && !(args.file && args.line)) throw new Error('Give an address (or a label), or a file and a line');
    const b = args.address !== undefined ? { address: args.address } : { file: args.file, line: args.line };
    const lines = t.findBreakpointLines(b);
    if (lines.length == 0) throw new Error('There is no instruction there');
    for (const ln of lines) t.setLineBreakpoint(ln);
    t.breakpoints.push(b);
    sessionStorage.setItem('mcp_breakpoints', JSON.stringify(t.breakpoints));
    return lines.map(l => Object.assign({ address: MCPLink.hex(l.codeSectionOfs) }, t.position(l)));
  }

  // Only those of the assistant: VS Code keeps its own ones
  cmd_clear_breakpoints() {
    let t = this;
    const lines = t.withVSCode ? t.breakpointLines : (PARSER_lines || []);
    let count = 0;
    for (const l of lines) if (l && l.breakpoint) { l.breakpoint = false; count++; }
    count += t.memoryBreakpoints.length;
    for (let i = 0; i < DEBUGGER_CONFIG.MAX_HW_BPT * 2; i++) DEBUGGER_HWBpts[i] = -1;
    t.breakpoints = [];
    t.memoryBreakpoints = [];
    t.breakpointLines = [];
    sessionStorage.removeItem('mcp_breakpoints');
    if (t.withVSCode && pluginInterfaceSingleton && pluginInterfaceSingleton.ready) pluginInterfaceSingleton.applyBreakpoints();
    return { removed: count };
  }

  cmd_get_registers() { this.needsFX(); return this.registers(); }

  cmd_set_registers(args) {
    this.needsFX();
    for (const name in args.values) {
      const m = name.toLowerCase().match(/^([ad])([0-7])$/);
      if (!m) throw new Error('Unknown register: ' + name);
      regs[m[1]][parseInt(m[2])] = this.parseAddress(args.values[name]) | 0;
    }
    DebugChecks.registersChanged();
    return this.registers();
  }

  readByte(adrs) {
    if (typeof AMIGA_customregs !== 'undefined' && AMIGA_customregs && custom_isCustomAdrs(adrs)) { // no side effect, unlike CPU_getCustom_B
      const v = AMIGA_customregs[(adrs - AMIGA_CUSTOM_START) >> 1];
      return (adrs & 1) ? v & 255 : v >>> 8;
    }
    return MACHINE.ram[adrs];
  }

  cmd_read_memory(args) {
    this.needsFX();
    const adrs = this.parseAddress(args.address);
    const size = { b: 1, w: 2, l: 4 }[args.size || 'w'];
    if (!size) throw new Error('size must be b, w or l');
    const count = Math.min(Math.max(1, args.count || 16), 4096);
    const perLine = 16 / size;
    const lines = [];
    let cur = '';
    for (let i = 0; i < count; i++) {
      const a = adrs + i * size;
      let v = '';
      for (let k = 0; k < size; k++) {
        const b = this.readByte(a + k);
        v += b === undefined ? '??' : (b & 255).toString(16).padStart(2, '0');
      }
      if (i % perLine == 0) { if (cur) lines.push(cur); cur = MCPLink.hex(a) + ':'; }
      cur += ' ' + v;
    }
    lines.push(cur);
    return lines.join('\n');
  }

  cmd_write_memory(args) {
    this.needsFX();
    const adrs = this.parseAddress(args.address);
    const size = { b: 1, w: 2, l: 4 }[args.size || 'w'];
    if (!size) throw new Error('size must be b, w or l');
    const values = args.values.map(v => this.parseAddress(v));
    if (adrs < 0 || adrs + values.length * size > MACHINE.ram.length && !CPU_isCustomAdrs(adrs)) throw new Error('This address is out of the memory');
    MACHINE.pauseMemCheck();
    try { values.forEach((v, i) => MACHINE.setRAMValue(v, adrs + i * size, size)); }
    finally { MACHINE.unpauseMemCheck(); }
    return { address: MCPLink.hex(adrs), written: values.length * size };
  }

  cmd_find_symbols(args) {
    this.needsAsm();
    const cp = CODERPARSER_SINGLETON;
    const text = (args.text || '').toUpperCase();
    const max = args.max || 100;
    const labels = cp.labels.filter(l => l.label.toUpperCase().includes(text));
    const constants = args.constants ? cp.constants.filter(c => c.name.toUpperCase().includes(text)) : [];
    return {
      labels: labels.slice(0, max).map(l => {
        const ln = cp.strings.lines[l.index];
        const adrs = MCPLink.labelAddress(l);
        return `${l.label} = ${adrs === undefined || adrs === null ? '?' : MCPLink.hex(adrs)} (${l.dcData ? 'data' : 'code'}, ${ln ? ln.path + ':' + (ln.line + 1) : '?'})`;
      }),
      constants: constants.slice(0, max).map(c => `${c.name} = ${c.value}`),
      total: labels.length + constants.length
    };
  }

  cmd_list_code(args) {
    this.needsAsm();
    let adrs = args.address === undefined ? M68K_IP : this.parseAddress(args.address);
    const count = Math.min(Math.max(1, args.count || 20), 500);
    const names = {};
    for (const l of CODERPARSER_SINGLETON.labels) if (!l.dcData) names[l.codeSectionOfs] = (names[l.codeSectionOfs] ? names[l.codeSectionOfs] + ', ' : '') + l.label;
    const out = [];
    for (let i = 0; i < count && adrs >= M68K_VECTORS_ZONE_SIZE && adrs < MACHINE.maxCodeAdrs; i++) {
      if (names[adrs]) out.push(names[adrs] + ':');
      const ln = this.lineAt(adrs);
      let size, text;
      if (ln && ln.instrBytes > 0) {
        size = ln.instrBytes;
        text = (ln.jsString || ln.filtered || '').trim() + `   ; ${ln.path}:${ln.line + 1}` + (ln.cycles ? `, ${ln.cycles} cycles` : '') + (ln.breakpoint ? ', BREAKPOINT' : '');
      } else if (MACHINE.isDataInCode && MACHINE.isDataInCode(adrs, 1)) {
        size = 2;
        text = 'dc.w $' + ((MACHINE.ram[adrs] << 8) | MACHINE.ram[adrs + 1]).toString(16).padStart(4, '0');
      } else { size = 2; text = '?'; }
      let bytes = '';
      for (let k = 0; k < size; k++) bytes += MACHINE.ram[adrs + k].toString(16).padStart(2, '0');
      out.push(`${adrs == M68K_IP && this.isPaused() ? '>' : ' '} ${MCPLink.hex(adrs)}  ${bytes.padEnd(20)} ${text}`);
      adrs += size;
    }
    if (out.length == 0) throw new Error(`There is no code at ${MCPLink.hex(adrs)}. The code goes from ${MCPLink.hex(M68K_VECTORS_ZONE_SIZE)} to ${MCPLink.hex(MACHINE.maxCodeAdrs)}`);
    return out.join('\n');
  }

  cmd_call_routine(args) {
    let t = this;
    t.needsAsm();
    if (t.isPaused()) throw new Error('The program is paused in the debugger. Use continue first');
    if (!t.findLabel(args.label)) throw new Error('Unknown label: ' + args.label);
    if (!MYFX.SYS_initialized && !args.before_init) t.oneFrame();
    if (args.registers) t.cmd_set_registers({ values: args.registers });
    const before = M68K_CYCLES, instr = M68K_EXECUTED, lost = t.lostCycles();
    invoke68K(args.label);
    const s = t.status();
    s.completed = !t.isPaused() && !t.isStopped();
    s.cycles = M68K_CYCLES - before;
    if (lost) s.cyclesLost = { toDisplay: t.lostCycles().toDisplay - lost.toDisplay, toBlitter: t.lostCycles().toBlitter - lost.toBlitter };
    s.instructions = M68K_EXECUTED - instr;
    s.registers = t.registers();
    return s;
  }

  cmd_run_javascript(args) {
    const r = (0, eval)(args.code); // indirect eval: global scope, so MACHINE, regs, TOOLS and MYFX are visible
    if (r === undefined) return 'undefined';
    if (typeof r == 'string') return r;
    try { return JSON.stringify(r, (k, v) => typeof v == 'bigint' ? v.toString() : (ArrayBuffer.isView(v) ? Array.from(v).slice(0, 4096) : v), 1).slice(0, 50000); }
    catch (e) { return String(r); }
  }

  cmd_screenshot() {
    this.needsFX();
    if (!BACKBUF_CVS) throw new Error('Nothing is displayed yet');
    return { png: BACKBUF_CVS.toDataURL('image/png').split(',')[1], width: BACKBUF_CVS.width, height: BACKBUF_CVS.height,
      firstPixel: [DEBUGPRIM.startScreenX * (FX_INFO.platform == 'OCS' ? AMIGA_screenScaleX : 1), DEBUGPRIM.startScreenY], frame: MYFX.updatedFramesCount || 0 };
  }
}

if (/[?&]mcp\b/.test(window.location.search)) {
  MCP_LINK = new MCPLink();
  MCP_LINK.connect();
} else if (VSCODE_CONFIG.AUTO_CONNECT && VSCODE_CONFIG.MCP_URL && !(TEST_CONFIG && TEST_CONFIG.RUN_CHAIN)) {
  MCP_LINK = new MCPLink(true);
  MCP_LINK.connect();
}
