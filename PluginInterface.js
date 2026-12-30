
  var pluginInterfaceSingleton = null;

  class PluginInterface {
  constructor() {
    if (pluginInterfaceSingleton !== null) {
      return;
    }
    pluginInterfaceSingleton = this;
    let t = this;
    t.ROOTFOLDER = VSCODE_CONFIG.ROOT_FOLDER;
    t.ws = null;
    t.breakpoints = new Map();   // file → Set<number>
    t.currentFile = '';
    t.currentLine = 1;
    t.manualDisconnect = false;
    t.m68kwbBreakpts = [];     // instructions that have a breakpoint set by VS Code
    t.requestedBreakpoints = { files: {}, functions: [], instructions: [], data: [], zones: [], off: {} };
    t.pendingReason = null;    // why the program is going to stop
    t.steppingOut = false;
    t.lastCycles = 0;
    DebugTools.onLog = (text) => t.send({ event: 'output', category: 'console', text });
    t.callsWhenReady = [];
    t.stopped = false;
    t._waitForResume = null;
    t._resumeResolve = null;
    t.ready = false;
    t.stopReason = "";
  }

  printStatus(_msg) {
    console.log("pluginInterface STATUS msg: " + _msg);
  }

  printCurrent(_msg) {
    console.log("pluginInterface CURRENT msg: " + _msg,);
  }

  printLog(_msg) {
    console.log("pluginInterface LOG msg: " + _msg,);
  }


  normalizePath(p) {
    let t = this;
    if (!p) {
      alert("PluginInterface: can't normalize null path");
      debugger;
      return null;
    }
    return p.replace(/\\/g, '/').toLowerCase();
  }

  getLocalPath(_fullPath, _startFolder) {
    let t = this;
    if (!_fullPath) {
      alert("PluginInterface: getLocalPath : null _fullPath");
      debugger;
      return null;
    }
    if (!_startFolder) {
      alert("PluginInterface: getLocalPath : null _startFolder");
      debugger;
      return null;
    }

    _fullPath = _fullPath.toLowerCase();
    _startFolder = _startFolder.toLowerCase();
    const full = _fullPath.replace(/\\/g, '/');
    const base = _startFolder.replace(/\\/g, '/');

    const index = full.indexOf(base);

    if (index === -1) {
        alert("can't debug a file that is not a child of '" + t.ROOTFOLDER + "' folder");
        return full;
    }

    // 3. Extract the part after the base folder
    let relative = full.substring(index + base.length);

    // 4. Clean up leading slashes so we don't get "/subfolder/file.js"
    if (relative.startsWith('/')) {
        relative = relative.substring(1);
    }

    this.workingDirectory = full.slice(0,index);

    return relative;
  }

  getFileName(_path) {
    let t = this;
    if (!_path) {
      alert("PluginInterface: getFileName : null _path");
      debugger;
      return null;
    }
    _path = _path.toLowerCase();
    return _path.replace(/\\/g, '/').split('/').pop();
  }

  getDirectoryPath(_path) {
    let t = this;
    // Normalize slashes to forward slashes
    const normalizedPath = _path.replace(/\\/g, '/');
    
    // Find the last slash
    const lastSlashIndex = normalizedPath.lastIndexOf('/');

    // If no slash is found, there is no directory part
    if (lastSlashIndex === -1) return '';

    // Return everything up to (but not including) the last slash
    return normalizedPath.substring(0, lastSlashIndex);
  }

    // Called by the main loop when it pauses; returns a promise
  // that resolves when the user clicks Continue or Step.
  waitForResume() {
    let t = this;
    // If a previous resume is still pending, return it. Otherwise create a new one.
    if (!this._waitForResume) {
      this._waitForResume = new Promise(resolve => {
        this._resumeResolve = resolve;
      });
    }
    return this._waitForResume;
  }


  // Called by the bridge's onContinue / onStep handlers
  _resume(mode) {
    let t = this;
    if (this._resumeResolve) {
      const resolve = this._resumeResolve;
      this._waitForResume = null;
      this._resumeResolve = null;
      resolve(mode);   // 'continue' or 'step'
    }
  }

  // Loads the page again, so that the files are read again. The debug session goes on: VS Code sends its commands again.
  // fxName: FX to start instead of the one of the debug session
  restartPage(fxName) {
    this.restarting = true;
    this.send({ event: 'restarting', fx: fxName });
    setTimeout(() => window.location.reload(), 50);
  }

  isConnected() { return !!this.ws && this.ws.readyState === WebSocket.OPEN; }

  // The AI assistant is going to execute something
  onAssistantResumes(reason) {
    this.stopped = false;
    this.steppingOut = false;
    this.stoppedIP = -1;
    this.pendingReason = reason || null;
  }

  // The AI assistant has executed something: when the program is paused, VS Code already knows it
  onAssistantDone() {
    if (!this.stopped) {
      this.pendingReason = null;
      this.send({ event: 'continued' });
    }
  }

  // The AI assistant has changed registers or memory
  onAssistantChange() {
    if (this.stopped) this.send({ event: 'changed', registers: this.fakeRegisters() });
  }

  reportTerminated() {
    let t = this;
    if (t.restarting) return;
    t.send({ event: 'terminated' });
  }

  findExactSameFX(_path, _ext) {
    let t = this;
    for (let i = 0; i < user_fx.length; i++) {
      const fx = user_fx[i];
      let src ;
      if (_ext == 'js')
        src = fx.js;
      else
        src = fx.source;
      if (src) {
        let p  = "";
        if (fx.rootPath && !src.includes(fx.rootPath)) 
          p += fx.rootPath;
        if (p.length > 0 && p[p.length-1] != '/' && p[p.length-1] != '\\') {
          p += "/";
        }
        p += src;
        p = p.toLowerCase(); // useful at least for js
        if (p == _path)
          return fx.fxName;
      }
    }
    return null;
  }

  findAllFXInThisFolder(folder) {
    let t = this;
    let ret = [];
    for (let i = 0; i < user_fx.length; i++) {
      let p  = user_fx[i].rootPath;
      if (p) {
        p = p.replace(/\\/g, '/');
        p = p.toLowerCase();
        if (p[p.length-1] !== '/') p += '/';
        if (p == folder) {
          ret.push(user_fx[i]);
        }
      }
    }
    return ret;
  }


  // ─── Your emulator hooks ─────────────────────────────────────────────────
  // Replace these STUBS with real calls into your emulator.

  // The page is open since before a new FX was declared in user_fx.js: it has to be loaded again
  async isFXListOld() {
    try {
      const text = await (await fetch('user_fx.js', { cache: 'no-store' })).text();
      const name = fx => fx.fxName || fx.classname;
      const known = user_fx.map(name);
      return new Function(text + '\nreturn user_fx;')().some(fx => !known.includes(name(fx)));
    } catch (err) { return false; }
  }

  async emulatorLoad(programPath) {
    let t = this;
    t.stopped = false;
    t.printLog(`[STUB] load: ${programPath}`);
    // TODO: your emulator: fetch/load the assembled program
    // TODO: load source map (PC → file,line)
    // After loading, report "stopped at entry":
    try {
      console.log('[emulator] onLoad called, program=', programPath);
      console.log('[emulator] about to call reportStopped');
    // don't stop on entry  t.reportStopped(t.normalizePath(programPath), 1, 'entry');
    //  console.log('[emulator] reportStopped returned');
    } catch (err) {
      console.error('[emulator] onLoad threw:', err);
    }
    let diagnosis = "started debugging file: " + programPath;
    let localPath = t.getLocalPath(programPath, t.ROOTFOLDER);
    diagnosis += "\nlocalPath: " + localPath; 
    let fileName = t.getFileName(localPath);
    diagnosis += "\nfileName: " + fileName; 
    let fileExt =  (fileName.split('.').pop()).toLowerCase();
    let folder = t.getDirectoryPath(localPath);
    if (folder[folder.length-1] !== '/') folder += '/';
    diagnosis += "\nfolder: " + folder; 
    let foundName = t.findExactSameFX(localPath,fileExt);
    let sameFolder = [];
    if (foundName)
      diagnosis += "\nexact same file found in user_fx.js for FX: " + foundName; 
    else {
      sameFolder = t.findAllFXInThisFolder(folder);
      // if there's only 1 fx in the same folder, launch the fx
      if (sameFolder.length == 1) {
        foundName = sameFolder[0].fxName;
        diagnosis += "\nExact same file not found in user_fx.js but found 1 FX in the same folder: " + foundName; 
      } else if (sameFolder.length == 0) {
        diagnosis += "\nExact same file not found in user_fx.js, and no FX declared '" + folder + "' as its 'rootPath' property"; 
      } else {
        diagnosis += "\nExact same file not found in user_fx.js, but multiple FX were found in the same folder"; 
      }
    }
    if (foundName == null && await t.isFXListOld()) return t.restartPage();
    if (foundName == null) {
      // if there's several fx in the same folder, launch the one with the same asm source file
      for (let i = 0; i < sameFolder.length; i++) {
        let src = sameFolder[i].source;
        if (src) {
          let source = t.getFileName(src);
          if (sameFolder[i].fxName == fileName) {
            foundName = sameFolder[i].fxName;
            diagnosis += "\nSame asm file name found in user_fx.js: " + foundName; 
            break;
          }
        }
      }
    }
    if (foundName == null) {
      diagnosis += "\nCould not find the file in the same folder. Trying to find the file in another folder"; 
      // if the folder could not be found, launch the one with the same asm source file, no matter the folder
      for (let i = 0; i < user_fx.length; i++) {
        let src = user_fx[i].source;
        if (src) {
          let source = t.getFileName(src);
          if (source == fileName) {
            if (user_fx[i].fxName)
              foundName = user_fx[i].fxName;
            else if (user_fx[i].classname)
              foundName = user_fx[i].classname;
            break;
          }
        }
      }
    }

    let canLoad = false;
    if (foundName != null) canLoad = true;
    let allgood = false;
    if (canLoad) {
      localStorage.setItem(LOCALSTORAGE_FX_NAME, foundName);
      localStorage.setItem(LOCALSTORAGE_LAST_PLUGIN_FX_NAME, foundName);
      main_startChosenFx(foundName);
      allgood = true;
    } else {
      let prevName = localStorage.getItem(LOCALSTORAGE_LAST_PLUGIN_FX_NAME);
      if (prevName) {
        main_startChosenFx(prevName)
        allgood = true;
      }
    }
    if (!allgood)
      alert("The FX you want to debug must be declared in 'user_fx.js', and have a 'source' property.\n Currently trying to debug '" + programPath + "' but no matching entry could be found in 'user_fx.js'\nFull diagnosis of what happened:\n" + diagnosis);
  }

  emulatorContinue() {
    let t = this;
    if (!t.ready) {
      t.callsWhenReady.push('emulatorContinue');
      return;
    } 
    if (TIME_MACHINE && !TIME_MACHINE.isPresent()) {
      // replays until a breakpoint, or until the present, then really runs
      t.stopped = false;
      if (TIME_MACHINE.travel(true, () => t.onBreakpointLine()) || (MACHINE && MACHINE.stop)) { DEBUGGER_onTimeMachine(); return; }
    }
    if (!t.beforeResume()) return;
    DEBUGGER_run();
    t._resume('continue');
  }

  // Returns false if the program can't go on
  beforeResume() {
    let t = this;
    if (MACHINE && MACHINE.stop) {
      t.stopped = false;
      t.send({ event: 'output', category: 'stderr', text: 'The program can not continue after this error. Restart it.' });
      t.reportStopped(t.currentFile, t.currentLine, 'exception', t.lastDescription, t.lastDescription);
      return false;
    }
    t.stopped = false;
    t.steppingOut = false;
    t.pendingReason = null;
    return true;
  }

  // In the past, steps replay what is remembered. Returns false in the present
  replay(mode) {
    let t = this;
    if (!TIME_MACHINE || TIME_MACHINE.isPresent()) return false;
    const a7 = regs.a[7];
    const ln = PARSER_lines[ASMBL_ADRSTOLINE[M68K_IP]];
    const call = ln && (ln.instr == 'BSR' || ln.instr == 'JSR');
    if (mode == 'over' && call) TIME_MACHINE.travel(true, () => regs.a[7] >= a7);
    else if (mode == 'out') TIME_MACHINE.travel(true, () => regs.a[7] > a7 && t.previousWasRTS());
    else TIME_MACHINE.move(true);
    DEBUGGER_onTimeMachine();
    return true;
  }

  previousWasRTS() {
    const tm = TIME_MACHINE;
    const ln = PARSER_lines[ASMBL_ADRSTOLINE[tm.regs[((tm.cur - 1) % tm.len) * tm.regsSize + 16]]];
    return !!ln && (ln.instr == 'RTS' || ln.instr == 'RTE' || ln.instr == 'RTR');
  }

  // mode: 'into' or 'over'. The new position is sent by onWaiting(), once the instruction is executed
  emulatorStep(mode) {
    let t = this;
    if (!t.ready) return;
    if (TIME_MACHINE && !TIME_MACHINE.isPresent()) { t.stopped = false; t.replay(mode); return; }
    if (!t.beforeResume()) return;
    RUN.resume(mode);
    t._resume('step');
  }

  emulatorPause() {
    let t = this;
    if (!t.ready || t.stopped) return;
    t.pendingReason = 'pause';
    RUN.breakIn(); // stops at the next instruction, see onWaiting(), or at the next statement, see onJSWaiting()
    setTimeout(() => { // no instruction is executed: the FX is in JavaScript only, or paused
      if (t.pendingReason == 'pause' && !t.stopped) {
        t.pendingReason = null;
        t.reportStopped(t.currentFile || (FX_INFO.source ? CODERPARSER_SINGLETON.strings.lines[0].path : FX_INFO.js), t.currentLine || 1, 'pause', 'No instruction is being executed', '');
      }
    }, 1000);
  }

  // Called when the CPU is paused before executing an instruction
  onWaiting() {
    let t = this;
    if (t.stopped || t.silent) return;
    if (t.steppingOut) { // now on the RTS: execute it, to be back in the calling routine
      t.steppingOut = false;
      RUN.canStep = true;
      return;
    }
    const reason = t.pendingReason || 'step';
    t.pendingReason = null;
    Plugin_GotoCurIP(reason, '');
  }

  // Called when the JavaScript of the FX is paused before a statement
  onJSWaiting(reason, text) {
    let t = this;
    if (t.silent) return;
    t.steppingOut = false;
    if (reason == 'step' && t.pendingReason) reason = t.pendingReason;
    t.pendingReason = null;
    t.reportJS(reason, text);
  }

  // The program is paused in JavaScript: sends its position
  reportJS(reason, text) {
    const here = JSTRACE.frames()[0];
    this.reportStopped(this.makeFullPath(here.file), here.line, reason, text, text);
  }

  // JavaScript functions of the call stack. js: number of the function, for the variables
  jsStack() {
    return JSTRACE.frames().map((f, i) => ({ name: f.name, file: this.makeFullPath(f.file), line: f.line, pc: 0, js: i }));
  }

  // Is there a breakpoint in the JavaScript of the FX, or does the user debug it?
  wantsJSTrace() {
    let t = this;
    if (!FX_INFO || !FX_INFO.js) return false;
    if (t.program && /\.js$/i.test(t.program)) return true;
    return Object.keys(t.requestedBreakpoints.files).some(f => t.requestedBreakpoints.files[f].length && DebugTools.samePath(t.localPath(f), FX_INFO.js));
  }

  // Breakpoints in the JavaScript. Returns their real position
  applyJSBreakpoints(file, list) {
    let t = this;
    const isFX = FX_INFO && FX_INFO.js && DebugTools.samePath(t.localPath(file), FX_INFO.js);
    return list.map(b => {
      if (!isFX) return { id: b.id, verified: false, message: 'This file is not the JavaScript of the FX' };
      if (!JSTRACE.traced) return { id: b.id, verified: false, message: 'Restart the debug session (Ctrl+Shift+F5) to stop in the JavaScript' };
      const line = JSTRACE.lineFrom(b.line);
      if (line === undefined) return { id: b.id, verified: false, message: 'The program can not stop there' };
      JSTRACE.breakpoints.set(line, { condition: b.condition, hits: b.hitCondition, log: b.logMessage, count: 0 });
      return { id: b.id, verified: true, file: t.makeFullPath(FX_INFO.js), line };
    });
  }

  fakeRegisters() {
      let d = [];
      let a = [];
      for (let i = 0; i < 8; i++) {
        d[i] = regs.d[i];
        a[i] = regs.a[i];
      }

    return {
      d: d,
      a: a,
      pc: M68K_IP,
      sr: DebugTools.getSR(),
      symbols: a.map(v => DebugTools.symbolAt(v)),
      checks: DebugChecks.state(),
      x: regs.x,
      n: regs.n,
      z: regs.z,
      v: regs.v,
      c: regs.c
    };
  }

  // ─── Bridge plumbing ─────────────────────────────────────────────────────

 makeFullPath(path) {
  let t = this;
  if (!path) {
    alert("PluginInterface: makeFullPath : null path");
    debugger;
    return null;
  }
  path = path.toLowerCase();
  path = t.normalizePath(path);
  if ((t.workingDirectory) && (!path.includes(t.workingDirectory))) {
    path = t.workingDirectory + t.ROOTFOLDER + "/" + path;
  }
  return path;
 }

 // Calling routines, then the last branches that were taken
 getStack() {
    let t = this;
    let stack = [];
    if (RUN.waiting == 'js' && !(TIME_MACHINE && !TIME_MACHINE.isPresent())) return t.jsStack();
    if (!DEBUGGER_insideInvoke) return stack;
    for (const f of DebugTools.callStack())
      stack.push({ name: f.name, file: f.file ? t.makeFullPath(f.file) : '', line: f.line || 0, pc: f.address });

    stack.push(...t.jsStack()); // who called this asm
    stack.push({ name: 'last branches', label: true, file: '', line: 0, pc: 0 });
    let index = M68K_lastBranchIndex - 1;
    let tab = M68K_lastBranches;
    if (M68K_INTERRUPT_STATE != null) {
      index = M68K_lastBranchIndexInterrupt - 1;
      tab = M68K_lastBranchesInterrupt;
    }

    for (let i = 0; i < 32; i++) {
      if (index < 0) index = 1023;
      const adrs = tab[index];
      let count = 1;
      if (adrs > 0) {
        let next = i + 1;
        let nextIndex = index - 1;
        while (next < 1024) {
          if (nextIndex < 0) nextIndex = 1023;
          const nextAdrs = tab[nextIndex];
          if (nextAdrs == adrs) {
            next++;
            nextIndex--;  
            count++;
            i++;
            index--;
            if (index < 0) index = 1023;
          }
          else break;
        }
      let entry = {name:'unknown', file:'', line:0, pc:0, branch:true};
      entry.pc = adrs;
      const lineIndex = ASMBL_ADRSTOLINE[adrs];
      const ln = PARSER_lines[lineIndex];
      if (ln && ln.path) {
        entry.name = ln.filtered;
        if (count > 1) {
          entry.name += "\t(x" + count + ")";
        }
        entry.file = t.makeFullPath(ln.path);
        entry.line = ln.line + 1;
      }
      stack.push(entry);
    }
    index--;
    }

  return stack;
}

  reportStopped(file, line, reason, description = null, text = null) {
    /*
    POSSIBLE VALUES FOR 'reason' :
"step" — Paused after a step operation. Yellow arrow on the gutter. Call Stack shows "Paused on step".
"breakpoint" — Paused at a breakpoint. Yellow arrow. Call Stack shows "Paused on breakpoint".
"exception" — A runtime fault. Red arrow on the gutter, floating overlay with description/text. Most attention-grabbing. Use this for divide-by-zero, illegal instruction, etc.
"pause" — User clicked the pause button. Yellow arrow. "Paused on pause".
"entry" — Stopped at program entry (the very first instruction). Yellow arrow. "Paused on entry".
"goto" — Paused after a "Jump to Cursor" / "Set Next Statement" operation. Rare.
"function breakpoint" — Paused at a function-name breakpoint (you'd need setFunctionBreakpoints support). Yellow arrow.
"data breakpoint" — Paused at a memory/data watchpoint (you'd need dataBreakpoints support). Yellow arrow.
"instruction breakpoint" — Paused at an instruction-address breakpoint (disassembly view feature). Yellow arrow.    
    */
    let t = this;
    if (t.silent) return; // the AI assistant is executing several steps
    if (t.stopped && t.stopReason != "step" && reason == "step")
      return; // already stopped, for a better reason
    if (reason == "step" && t.pendingReason) reason = t.pendingReason;
    if (reason == "step" && t.steppingOut && !RUN.canStep) return; // see onWaiting()
    const position = RUN.waiting == 'js' ? 'js' + RUN.waitingSince : M68K_IP;
    if (reason == "step" && t.stopped && t.stoppedIP === position) return; // already sent
    if (reason == "step" && !RUN.waiting && !(TIME_MACHINE && !TIME_MACHINE.isPresent())) return; // not finished yet, onWaiting() will send it
    t.stoppedIP = position;
    t.stopped = true;
    t.stopReason = reason;
    file = t.makeFullPath(file);
    t.currentFile = file; // full path, normalized
    t.currentLine = line; // 1st line is 1, not 0
    t.printCurrent("file: " + file + ", line: " + line);
    if (!text) text = reason;
    if (!description) description = reason;
    text = t.toText(text);
    description = t.toText(description);
    if (description != reason) t.lastDescription = description;
    
    // get call stack
    let stack = t.getStack();


    if (!stack.length) stack.push({ name: ASSEMBLER_CURLINE || !DEBUGGER_insideInvoke ? 'source' : 'program', file: file, line: line, pc: 0 });
    else if (reason == 'exception' && !DEBUGGER_insideInvoke) stack.unshift({ name: 'source', file: file, line: line, pc: 0 });

    // benchmarks and watches
    let vars = [];
    if (BENCHMARKS && BENCHMARKS.entries)
      for (const e of BENCHMARKS.entries)
        vars.push({ name: e.name, value: e.error ? 0 : e.last_measured, text: e.error ? String(e.error) : e.last_measured + ' cycles', type: 'long' });
    if (WATCHES && WATCHES.entries && MACHINE)
      for (const e of WATCHES.entries) {
        const f = WATCHES.format[e.type];
        const value = DebugTools.readValue(e.adrs, f.b);
        const prefix = e.base == WATCHES.WATCH_BIN ? '%' : e.base == WATCHES.WATCH_HEX ? '$' : '';
        vars.push({ name: e.name, value, text: prefix + value.toString(e.base), type: f.b == 1 ? 'byte' : f.b == 2 ? 'word' : 'long', address: e.adrs });
      }
    const current = DEBUGGER_insideInvoke ? DebugTools.lineAt(M68K_IP) : null;
    const cycles = M68K_CYCLES - t.lastCycles;
    t.lastCycles = M68K_CYCLES;

    t.send({ 
      event: 'stopped',
      reason,
      file,
      line,
      description,
      text,
      registers: t.fakeRegisters(),
      stack:stack,
      variables: vars,
      cycles: cycles >= 0 ? cycles : 0,      // since the last stop
      instruction: current ? (current.filtered || '').trim() : '',
      instructionCycles: current ? current.cycles || 0 : 0
    });
  }

  send(obj) {
    console.log('[PluginInterface] readyState:', this.ws?.readyState,
    '(0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED)');    
    let t = this;

    const payload = JSON.stringify(obj);
    console.log('[PluginInterface] sending:', payload);

    if (t.ws && t.ws.readyState === WebSocket.OPEN) {
      t.ws.send(payload);
    } else {
      console.warn('[PluginInterface] cannot send, ws not open');
    }
  }

  // removes the HTML tags of a message
  toText(html) {
    return String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/\n\s*\n+/g, '\n').trim();
  }

  codeParserIsReady() {
    let t = this;
    t.ready = true;
    t.send({ event: 'breakpoints', breakpoints: t.applyBreakpoints() });
    if (t.stopOnEntry) {
      t.pendingReason = 'entry';
      setTraceMode(true);
    }
    for (let i = 0; i < t.callsWhenReady.length; i++) {
      switch(t.callsWhenReady[i]) {
        case 'emulatorContinue':
          t.emulatorContinue();
        break;
      }
    }
    t.callsWhenReady = [];
  }

  // Sets the breakpoints requested by VS Code on the assembled code. Returns their real position:
  // [{id, verified, file, line, message}]
  applyBreakpoints() {
    let t = this;
    for (const ln of t.m68kwbBreakpts) {
      ln.breakpoint = false;
      ln.breakpointInfo = null;
    }
    t.m68kwbBreakpts = [];
    const req = t.requestedBreakpoints, ret = [];
    const set = (b, lines, message) => {
      const info = b.condition || b.hitCondition || b.logMessage ? { condition: b.condition, hits: b.hitCondition, log: b.logMessage, count: 0 } : null;
      for (const ln of lines) {
        ln.breakpoint = true;
        ln.breakpointInfo = info;
        t.m68kwbBreakpts.push(ln);
      }
      const r = { id: b.id, verified: lines.length > 0 };
      if (lines.length) { r.file = t.makeFullPath(lines[0].path); r.line = lines[0].line + 1; }
      else r.message = message;
      if (info && info.condition) {
        try { DebugTools.evaluate(info.condition); } catch (e) { r.message = e.message; }
      }
      ret.push(r);
    };
    JSTRACE.breakpoints.clear();
    for (const file in req.files)
      if (/\.js$/i.test(file)) ret.push(...t.applyJSBreakpoints(file, req.files[file]));
      else for (const b of req.files[file]) set(b, DebugTools.findLines(t.localPath(file), b.line), 'No instruction there');
    for (const b of req.functions) {
      const l = DebugTools.findLabel(b.name.trim());
      const ln = l && !l.dcData ? DebugTools.lineAt(l.codeSectionOfs) : null;
      set(b, ln ? [ln] : [], 'Unknown routine: ' + b.name);
    }
    for (const b of req.instructions) {
      const ln = DebugTools.lineAt(b.address);
      set(b, ln ? [ln] : [], 'No instruction there');
    }
    for (let i = 0; i < DEBUGGER_CONFIG.MAX_HW_BPT; i++) DEBUGGER_HWBpts[i * 2] = -1;
    // breakpoints on memory and registers, protected memory
    const counts = {}; // the hit counts go on
    for (const b of DebugChecks.zones.concat(DebugChecks.watches)) if (b.info) counts[b.id] = b.info;
    DebugChecks.removeZones(z => z.source == 'vscode');
    DebugChecks.watches = [];
    for (const b of req.data) {
      const common = { id: b.id, condition: b.condition, hits: b.hitCondition, info: counts[b.id] };
      if (b.register) {
        const w = Object.assign(common, { register: b.register });
        w.val = DebugChecks.watchValue(w);
        DebugChecks.watches.push(w);
      } else DebugChecks.addZone(Object.assign(common, { start: b.address, size: b.size, read: b.access == 'read' || b.access == 'readWrite', write: b.access != 'read', onChange: b.access != 'readWrite', breakpoint: true, source: 'vscode' }));
      const r = { id: b.id, verified: true };
      if (b.condition) try { DebugTools.evaluate(b.condition); } catch (e) { r.message = e.message; }
      ret.push(r);
    }
    for (const z of req.zones) {
      try { DebugChecks.addZone(Object.assign(DebugChecks.resolve(z.expression, z.size), { id: z.id, read: z.read, write: z.write, reason: z.reason, source: 'vscode' })); }
      catch (e) { t.send({ event: 'output', category: 'stderr', text: 'Protected memory ' + z.expression + ': ' + e.message }); }
    }
    DebugChecks.off = req.off;
    if (MCP_LINK) MCP_LINK.applyBreakpoints(); // those of the AI assistant
    return ret;
  }

  // Path in the M68KWB folder, from a full path
  localPath(file) {
    const full = file.replace(/\\/g, '/').toLowerCase(), root = '/' + this.ROOTFOLDER.toLowerCase() + '/';
    const i = full.lastIndexOf(root);
    return i < 0 ? full : full.substring(i + root.length);
  }

  // Requests of the extension (since its version 0.2). The result is sent back
  request(name, args) {
    let t = this;
    if (name == 'setBreakpoints') {
      Object.assign(t.requestedBreakpoints, args);
      return t.ready ? t.applyBreakpoints() : null; // null: the program is not assembled yet, sent later
    }
    if (!MACHINE || !t.ready) throw new Error('No program is running');
    const adrs = v => typeof v == 'number' ? v : DebugTools.evaluate('#' + v).value;
    switch (name) {
      case 'evaluate': return DebugTools.describe(args.expression);
      case 'address': { // address designated by an expression, for the memory view
        const r = DebugTools.evaluate(args.expression);
        const v = r.address !== undefined ? r.address : r.value;
        return { address: (v >>> 0) & 0xffffff, size: r.size, symbol: DebugTools.symbolAt(v) };
      }
      case 'assign':
        DebugTools.assign(args.target, args.value);
        return DebugTools.describe(/^[xnzvc]$/i.test(args.target) ? (regs[args.target.toLowerCase()] ? '1' : '0') : args.target);
      case 'registers': return t.fakeRegisters();
      // JavaScript. frame: number of the function in the call stack
      case 'jsVariables': return args.ref ? JSTRACE.children(args.ref) : JSTRACE.variables(args.frame);
      case 'jsEvaluate': return JSTRACE.preview(args.expression, JSTRACE.evaluate(args.frame, args.expression));
      case 'jsAssign': return JSTRACE.assign(args.frame, args.name, args.value);
      case 'command': { // of the debug console
        const r = DebugChecks.command(args.text);
        if (r && r.moved) t.showPast();
        return r || null;
      }
      case 'hardware': return DebugChecks.hardware();
      case 'copper': return DebugChecks.copperList();
      case 'lock': DebugChecks.lockRegister(args.register, args.reason, args.untilReturn); return null;
      case 'range': {
        const z = DebugChecks.resolve(args.expression, args.size);
        DebugChecks.setRange(args.register, z.start, z.start + z.size);
        return null;
      }
      case 'protect': { // what the extension must remember
        const z = DebugChecks.resolve(args.expression, args.size);
        return DebugChecks.request(args.expression, args.size, z, args.read, args.write, args.reason);
      }
      case 'removeCheck': DebugChecks.remove(args); return null;
      case 'back': {
        const text = DebugChecks.goBackToChange(args.expression);
        t.showPast();
        return { text };
      }
      case 'readMemory': {
        const bytes = [];
        for (let i = 0; i < args.count; i++) {
          const b = DebugTools.readByte(args.address + i);
          if (b === undefined) break;
          bytes.push(b);
        }
        return { bytes, symbol: DebugTools.symbolAt(args.address) };
      }
      case 'writeMemory':
        args.bytes.forEach((b, i) => DebugTools.writeValue(args.address + i, b, 1));
        return null;
      case 'disassemble':
        return DebugTools.disassemble(args.address, args.before, args.count).map(c => { if (c.file) c.file = t.makeFullPath(c.file); return c; });
      case 'operands': { // values to display next to a line
        const lines = DebugTools.findLines(t.localPath(args.file), args.line);
        return lines.length && lines[0].line + 1 == args.line ? DebugTools.operandValues(lines.find(l => l === DebugTools.lineAt(M68K_IP)) || lines[0]) : [];
      }
      case 'names': { // labels and constants, for the completion
        const text = args.text.toUpperCase();
        const all = CODERPARSER_SINGLETON.labels.map(l => ({ name: l.label, type: l.dcData ? 'data' : 'code' })).concat(CODERPARSER_SINGLETON.constants.map(c => ({ name: c.name, type: 'constant' })));
        return all.filter((n, i) => n.name.toUpperCase().startsWith(text)).slice(0, args.max || 100);
      }
      case 'data': { // variables: data labels
        return DebugTools.sortedLabels().filter(l => l.data).map(l => {
          const size = DebugTools.labelSize(l.label);
          return { name: l.name, address: l.address, size, text: DebugTools.format(DebugTools.readValue(l.address, size), size) };
        });
      }
      case 'profileStart': PROFILER.start(args.frames); return PROFILER.state();
      case 'profileStop': PROFILER.stop(); return PROFILER.state();
      case 'profileState': return PROFILER.state();
      case 'profile': return PROFILER.result(args.frame, p => t.makeFullPath(p));
      case 'gotoTargets': {
        const ln = DebugTools.findLines(t.localPath(args.file), args.line)[0];
        return ln ? { address: ln.codeSectionOfs, line: ln.line + 1, text: (ln.filtered || '').trim() } : null;
      }
      case 'goto':
        DebugTools.setNextInstruction(args.address);
        t.stopped = false;
        setTimeout(() => Plugin_GotoCurIP('goto', ''), 0);
        return null;
    }
    throw new Error('Unknown request: ' + name);
  }

  onBreakpointLine() {
    const ln = PARSER_lines[ASMBL_ADRSTOLINE[M68K_IP]];
    if (!ln || !ln.breakpoint) return false;
    const info = ln.breakpointInfo;
    if (!info) return true;
    if (info.log) return false;
    if (!info.condition) return true;
    try { return !!DebugTools.evaluate(info.condition).value; } catch (e) { return true; }
  }

  emulatorStepBack() {
    this.goBack(() => true);
  }

  // back to the previous breakpoint, or as far as possible
  emulatorReverseContinue() {
    this.goBack(() => this.onBreakpointLine());
  }

  goBack(stop) {
    let t = this;
    if (!t.ready) return;
    let text = '';
    if (!TIME_MACHINE) text = "The time machine is disabled. Set 'time_machine' in ASSEMBLER_CONFIG (config.js)";
    else if (!TIME_MACHINE.travel(false, stop)) text = "This is the oldest instruction remembered. See 'time_machine' in ASSEMBLER_CONFIG (config.js)";
    if (text) t.send({ event: 'output', category: 'console', text });
    t.stopped = false;
    t.stoppedIP = -1;
    DEBUGGER_onTimeMachine();
    if (!t.stopped) { t.stopReason = ''; Plugin_GotoCurIP('pause', ''); }
  }

  // The time machine has moved: sends the new position, once the current request is answered
  showPast() {
    let t = this;
    setTimeout(() => {
      t.stopped = false;
      t.stoppedIP = -1;
      DEBUGGER_onTimeMachine();
    }, 0);
  }

  emulatorStepOut() {
    let t = this;
    if (!t.ready) return;
    if (TIME_MACHINE && !TIME_MACHINE.isPresent()) { t.stopped = false; t.replay('out'); return; }
    if (!t.beforeResume()) return;
    if (RUN.waiting == 'js') { RUN.resume('out'); t._resume('step'); return; }
    const curLine = PARSER_lines[ASMBL_ADRSTOLINE[M68K_IP]];
    if (!curLine || curLine.instr == 'RTS' || curLine.instr == 'RTE') { t.emulatorStep('into'); return; }
    t.steppingOut = true;
    RUN.resume('out');
    t._resume('step');
  }

  handleCommand(msg) {
    let t = this;
    if (t.restarting) return; // this page is about to be loaded again
    t.printLog(`<< ${msg.cmd}`);
    switch (msg.cmd) {
      case 'request': {
        const reply = { event: 'reply', requestId: msg.requestId };
        try { reply.result = t.request(msg.name, msg.args || {}); }
        catch (err) { reply.error = t.toText(err.message); }
        t.send(reply);
      }
      break;
      case 'load':
        t.stopOnEntry = msg.stopOnEntry === true;
        t.program = msg.fx ? null : msg.program;
        if (FX_INFO) { t.restartPage(msg.fx); return; } // started by the AI assistant before the debug session
        if (msg.fx) main_startChosenFx(msg.fx);
        else t.emulatorLoad(msg.program);
      break;
      case 'stepOut':
        t.emulatorStepOut();
      break;
      case 'setBreakpoints':
        t.requestedBreakpoints.files[t.normalizePath(msg.file)] = msg.lines.map(line => ({ line }));
        if (t.ready)
          t.applyBreakpoints();
        t.printLog(`  breakpoints for ${t.normalizePath(msg.file)}: [${msg.lines.join(', ')}]`);
      break;
      case 'continue':
        t.emulatorContinue();
      break;
      case 'stepOver':
        t.emulatorStep('over');
      break;
      case 'stepIn':
        t.emulatorStep('into');
      break;
      case 'pause':
        t.emulatorPause();
      break;
      case 'stop':
        window.location.reload();
      break;            
      case 'readMemory': {
        const bytes = [];
        let adrs = msg.addr;
        for (let i = 0; i < msg.count; i++, adrs++) {
          let v = 0;
          if (CPU_isCustomAdrs(adrs))
            v = CPU_getCustom_B(adrs - CPU_CUSTOM_START);
          else
            v = MACHINE.ram[adrs];
          bytes.push(v ?? 0);
        }
        this.send({
          event: 'reply',
          requestId: msg.requestId,
          bytes,
        });
        break;
      }

      case 'stepBack':
        this.emulatorStepBack();
        break;
      case 'reverseContinue':
        this.emulatorReverseContinue();
        break;

      case 'writeMemory': {
        let adrs = msg.addr;
        for (let i = 0; i < msg.bytes.length; i++, adrs++) {
          if (CPU_isCustomAdrs(adrs))
            CPU_setCustom_B(adrs - CPU_CUSTOM_START, msg.bytes[i]);
          else
            MACHINE.ram[adrs] =  msg.bytes[i];
        }
        this.send({
          event: 'reply',
          requestId: msg.requestId,
        });
        break;
      }
    }
  }


    connect() {
    let t =this;
    if (t.ws && (t.ws.readyState === WebSocket.CONNECTING || t.ws.readyState === WebSocket.OPEN)) {
      console.log('[bridge] connect() called but already connecting/open, skipping');
      return;
    }

    console.log('[bridge] creating new WebSocket');
    this.ws = new WebSocket(VSCODE_CONFIG.URL);

    t.ws.onopen = () => {
      console.log('[bridge] open');
      t.send({ event: 'hello', version: 2 });
      pluginInterfaceSingleton.printStatus('VSCode Plugin connected to debug adapter<br>Start debugging a .js, .s or .asm file.');
    };
    t.ws.onmessage = (ev) => {
      try { pluginInterfaceSingleton.handleCommand(JSON.parse(ev.data)); }
      catch (err) { 
        pluginInterfaceSingleton.printLog('Parse error: ' + err); 
      }
    };
    t.ws.onclose = () => {
      console.log('[bridge] closed, retrying in 1s');
      setTimeout(() => this.connect(), 1000);
    };
    t.ws.onerror = (e) => {
      console.log('[ws] error', e);
    };

  }
/*
  connect() {
    let t =this;
    if (t.ws && (t.ws.readyState === WebSocket.CONNECTING || t.ws.readyState === WebSocket.OPEN)) {
      this.printLog('[already connected or connecting]');
      return;
    }

    console.log('[bridge] connect() called, current ws state:', this.ws?.readyState);
    t.ws = new WebSocket(VSCODE_CONFIG.URL);
    t.ws.onopen = () => {
      pluginInterfaceSingleton.printStatus('VSCode Plugin connected to debug adapter<br>Start debugging a .s or .asm file.');
    };
    t.ws.onmessage = (ev) => {
      try { pluginInterfaceSingleton.handleCommand(JSON.parse(ev.data)); }
      catch (err) { pluginInterfaceSingleton.printLog('Parse error: ' + err); }
    };
    t.ws.onclose = () => {
      console.log('[bridge] ws closed:', ev.code, ev.reason, '(was open?)');
      console.log('[ws] closed, retrying in 1s');
      setTimeout(pluginInterfaceSingleton.connect, 1000);
    };
    t.ws.onerror = (e) => {
      console.log('[ws] error', e);
    };
  }*/


  disconnect() {
    let t = this;
    t.manualDisconnect = true;
    t.stopped = false;
    t.ws.close();
  }
}