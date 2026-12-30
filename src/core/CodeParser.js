
var CODERPARSER_SINGLETON = null;

/* unused so far
function _asm(_str) {
  let l = new LineParser("_asm instr", 0, _str, 0);
  l.codeSectionOfs = M68K_VECTORS_ZONE_SIZE;
  if (CODERPARSER_SINGLETON == null) CODERPARSER_SINGLETON = new CodeParser();
  CODERPARSER_SINGLETON.process_oneLineInstr(l);
  let out = { tab: new Uint8Array(16), ofs: 0 };
  asmbl_go(l, out);
  const err = l.call(l);
  if (err) {
    console.error(err);
    debuggger;
  }
}
*/


function checkNumberSize(_n, _size) {
  let res = null;
  if (_n >= 0) {
    switch(_size) {
      case 1 : if (_n > 255) res = "unsigned byte is > 255"; break;
      case 2 : if (_n > 65535) res = "unsigned word is > 65535"; break;
    }
  } else {
    switch(_size) {
      case 1 : if (_n < -128) res = "signed byte is < -128"; break;
      case 2 : if (_n < -32768) res = "signed word is < -32768"; break;
    }
  }
  return res;
}



class CodeParser {

  constructor() {
    let t = this;
    CODERPARSER_SINGLETON = this;
    t.strings = new StringParser();
    t.labels = [];
    t.fastLabels = [];
    t.adrsToLabel = [];
    t.includes = [];
    t.labelByName = [];
    t.constants = [];
    t.fastConst = [];
    t.errors = [];
    t.errorContext = [];
    t.firstPass = true;
    t.lastPass = true;
    t.rsOffset = 0;
    t.set = [];
    t.macros = [];
    t.unresolvedEQU = []; // EQU that could not be evaluated: {ln, name, ofs}
    t.labelEQU = [];      // EQU using the address of a label: {name, expr, regExp, line, path}
    t.labelToAddress = [];
    t.lateArgs = [];
    t.lateAsmbl = [];
    t.stopGlobalCompilation = false;
    t.macroCounter = 0;
    t.reptn = -1; // REPTN is -1 outside of any repeat block. See https://github.com/prb28/m68k-instructions-documentation/blob/master/directives/rept.md
    t.showCompilMsg( "starting build process...");
  }
  
  showCompilMsg(_msg) {
    let t = this;
    let e = document.getElementById('liner')
    t.compilMsg = _msg;
    if (_msg)
      e.innerHTML = "Building: " + t.compilMsg;
    else
      e.innerHTML = null;
  }  

  ascii68k_loadfile(_path, _fromStringArray = null) {
    let t = this;
    const max_pass = 3;
    let watchdog = 0;

    let elm = document.getElementById('oneLiner');
    elm.style.display = 'inline-block';
  
    if (_path) {
      t.errorContext.push("root file: " + _path);
      if (!t.strings.insertTextFile(_path, 0)) {
        CODERPARSER_SINGLETON.push_error("failed loading " + _path);
        CODERPARSER_SINGLETON.Error("failed loading " + _path);
        return;
      }
    } else if (_fromStringArray) {
      for (let i = 0; i < _fromStringArray.length; i++) {
        t.strings.lines.push(new LineParser("", i, _fromStringArray[i], t.strings.original.length));
        t.strings.original.push(_fromStringArray[i]);  
      }
    }

    // set constant for target plartorm
    t.constants.push({ name: "TARGET_"+FX_INFO.platform, value: 1, path: "", line: "" });

    // set default constants from config
    for (let ic = 0; ic < ASSEMBLER_CONFIG.defines.length; ic++) {
      t.constants.push({ name: ASSEMBLER_CONFIG.defines[ic].name, value: ASSEMBLER_CONFIG.defines[ic].value, path: "ASSEMBLER_CONFIG", line: "" });
    }
    // set default constants from MACHINE
    for (let ic = 0; ic < MACHINE.constants.length; ic++) {
      t.constants.push({ name: MACHINE.constants[ic].name, value: MACHINE.constants[ic].value, path: "MACHINE", line: "" });
    }    
    new M68K_Watches(); // important here to push the proper constants
    new M68K_Benchmark();


    // includes are done first
    t.incdir = "";
    t.trySimpleEq(0,_path); // check first EQU in casethere are conditional includes
    if (!t.startPass()) return false;
    // include default platform code to allow basic simulation of system functions
    switch (FX_INFO.platform) {
      case "OCS": 
        t.process_oneInclude("./src/amiga/Amiga_Default.asm", null, t.strings.lines.length);
      break;
      case "ST" :
      case "STE" :
        t.process_oneInclude("./src/atari/atariST_Default.asm", null, t.strings.lines.length);
      break;
    }
    // process FX extra includes
    if (FX_INFO.xtraInclude) {
        let pth = t.get_incxx_path(FX_INFO.xtraInclude, FX_INFO.rootPath);
        if (pth.err) {
          main_Alert("xtraInclude: error building full path.\npath: " + FX_INFO.xtraInclude + "\nerror: " + pth.err);
          return false;
        }

        if (!t.process_oneInclude(pth.final, null, t.strings.lines.length)) {
          return false;
        }
    }

    // load the included files, from top to bottom, respecting the conditional blocks
    if (!t.startPass()) return false;
    t.showCompilMsg("processing includes...");
    t.process_includes();

    if (!t.startPass()) return false;
    t.showCompilMsg("processing labels...");
    t.process_labels(true); // preprocess labels to avoid having label + instruction on the same line


    // try to fix all constants - multiple passes needed as one EQU may depend on the value of another EQU
    t.firstPass = true;
    t.lastPass = false;
    if (!t.startPass()) return false;
    t.showCompilMsg("processing EQU...");
    let processLst = t.list_EQU(0);

  if (!t.stopGlobalCompilation) {
    for (let passIt = 0; passIt < max_pass; passIt++) {
      if (passIt == max_pass - 1)
        t.lastPass = true;
      if (t.process_EQU(processLst)) break;
    }
    t.process_labelEQU();
  }



  // process conditional compilation directives, right after EQU as it may rely on it
//    if (!t.startPass()) return false;
//    t.showCompilMsg("processing conditional compilation...");
//    t.process_conditionalComp();

    // process RS.x
    if (!t.startPass()) return false;
    t.showCompilMsg("processing rs.x...");
    t.process_rs();

    // try to fix all REPT - multiple passes needed
    t.firstPass = true;
    t.lastPass = false;
    watchdog = 0;
    for (let passIt = 0; passIt < max_pass; passIt++) {
      if (passIt == max_pass - 1)
        t.lastPass = true;

      watchdog = 0;
      t.showCompilMsg("processing rept...");
      do {
        if (!t.startPass()) return false;
        watchdog++;
      } while (t.process_REPT() && (watchdog < 50));
    }

    // try to fix all macros - single pass
    if (!t.startPass()) return false;
    t.showCompilMsg("processing macros...");
    t.collect_macro();

    if (!t.startPass()) return false;
    t.process_macro();
    watchdog = 0;
    do { // REPT inside macros
      if (!t.startPass()) return false;
      watchdog++;
    } while (t.process_REPT() && (watchdog < 5000));

    if (!t.startPass()) return false;
    t.replace_labelEQU();

    // try to fix all SET : all lines must have been generated before
    if (!t.startPass()) return false;
    t.showCompilMsg("processing sets...");
    t.process_SET();

    // try to fix all labels. Single pass : labels won't infer other labels
    // CODE labels must be processed AFTER anything that impacts line numbers:
    // ==> REPT 
    // ==> include
    // ==> MACRO
    // DATA labels must be processed BEFORE anything that will define their data address (.dcData)
    // ==> dc.x
    // ==> ds.x
    // ==> incbin
    // so that labels addresses are correct
    if (!t.startPass()) return false;
    t.showCompilMsg("processing labels (pass2)...");
    t.process_labels(false);

    /*
    if (!t.startPass()) return false;
    t.showCompilMsg("processing incbin...");
    t.process_incbin();
*/
    if (!t.startPass()) return false;
    t.showCompilMsg("processing dc.x...");
    t.collectDC();
/*
    t.firstPass = true;
    t.lastPass = false;
    for (let passIt = 0; passIt < max_pass; passIt++) {
      if (passIt == max_pass - 1)
        t.lastPass = true;

      if (!t.startPass()) return false;
      t.process_dx();
    }
*/
  

    if (!t.startPass()) return false;
    t.showCompilMsg("processing js instructions...");
    t.process_JS();


    t.firstPass = false;

    // Instructions
    if (!t.startPass()) return false;
    t.showCompilMsg("processing instructions...");
    t.process_instr();

    if (!t.startPass()) return false;
    t.showCompilMsg("solving branch labels...");
    t.process_banchLabels();

    if (!t.startPass()) return false;
    t.showCompilMsg("processing branch labels (pass 2)...");
    t.process_banchLabels();

    t.showCompilMsg("processing branch labels (pass 3)...");
    t.process_lateArgs();

    if (!t.startPass()) return false;
    t.showCompilMsg("assembling instructions...");
    const compiledCodeBytes = t.process_assemble();
    if (compiledCodeBytes == -1) {
      main_Alert(t.showParsingErrors());
      return false;
    }

    t.process_lateAsmbl();

    if (!t.startPass()) return false;
    t.showCompilMsg("processing branch labels (pass 4)...");
    t.process_banchLabels(true);

    MACHINE.maxCodeAdrs = compiledCodeBytes;
    
    console.info("assembled " + (compiledCodeBytes-M68K_VECTORS_ZONE_SIZE) + " bytes (" + t.strings.lines.length + " lines)");

    t.showCompilMsg("fill RAM with DC.x values...");
    t.fillDC();

    if (!t.startPass()) return false;
    t.showCompilMsg("bind asm instructions with their js implementation...");
    t.process_executionCallbacks();


    if (!t.startPass()) return false;
    t.showCompilMsg("loading breakpoints...");
    t.process_loadBreakpoints();
    t.showCompilMsg("initializing debugger (generating HTML)...");
    DEBUGGER_initFile();

    for (const e of t.labelEQU) { // now that the addresses are known: for the debugger
      PARSEJSNUMBER_ALLOWDCDATA = true;
      const value = t.strings.lines[0].parseJSNumber(e.expr, 0, true);
      PARSEJSNUMBER_ALLOWDCDATA = false;
      if (!isNaN(value)) t.addConstant({filtered: ' ', line: e.line, path: e.path}, e.name, value);
    }

    t.fastConst = new Array(t.constants.length);
    for (let i = 0; i < t.constants.length; i++) {
      t.fastConst[t.constants[i].name] = i;
    }

    t.fastLabels = new Array(t.labels.length);
    for (let i = 0; i < t.labels.length; i++) {
      t.fastLabels[t.labels[i].label] = i;
    }

    t.adrsToLabel = new Array(t.labels.length);
    for (let i = 0; i < t.labels.length; i++) {
      if (t.labels[i].codeSectionOfs)
      t.adrsToLabel[t.labels[i].codeSectionOfs] = t.labels[i].label;
    }


    t.showParsingErrors();

    t.showCompilMsg(null);
    HideDebugLog();
/*
    for (let i = 0; i < t.constants.length; i++) {
      console.log(t.constants[i].name + ": " + t.constants[i].value + " (" + t.constants[i].path + ", " + t.constants[i].line + ")");
    }
*/
    //document.getElementById("log").innerHTML = log;
    if (pluginInterfaceSingleton) {
      pluginInterfaceSingleton.codeParserIsReady();
    }
    return true;
  }

  getConditionalComp(_instr) {
    switch (_instr) {
        case 'IFEQ': return {type:'start', f:eval_ifeq};
        case 'IF': // same as IFNE
        case 'IFNE': return {type:'start', f:eval_ifne};
        case 'IFD': return {type:'start', f:eval_ifd};
        case 'IFND': return {type:'start', f:eval_ifnd};
        case 'IFC': return {type:'start', f:eval_ifc};
        case 'IFNC': return {type:'start', f:eval_ifnc};
        case 'IFGE': return {type:'start', f:eval_ifge};
        case 'IFGT': return {type:'start', f:eval_ifgt};
        case 'IFLE': return {type:'start', f:eval_ifle};
        case 'IFLT': return {type:'start', f:eval_iflt};
        case 'ELSE': return {type:'mid'};
        case 'ENDC': return {type:'end'};
        case 'ENDIF': return {type:'end'};
        default: return null;
    }
  }

    showParsingErrors() {
    let t = this;
    // dump parsing errors
    let errDump = "";
    if (t.errors.length) {
      for (let i = 0; i < t.errors.length; i++) {
        errDump += t.errors[i];
        errDump += '<br>';
      }
    }
    showHTMLError(errDump);
    t.errorContext.pop();
    return errDump;
  }

  getNearestLabelUp(_index) {
    let t = this;
    for (let i = t.labels.length - 1; i >= 0; i--) {
      const l = t.labels[i];
      if (l.index <= _index) {
        return l;
      }
    }
    return null;
  }

  trySimpleEq(_startIndex=0, _file=null) {
 //   console.log("========== NEW FILE : :" + _file + " index:" + _startIndex);
    let t = this;
    const lnCount = t.strings.lines.length;
    let condLst = [];
    let condCompStacked = 0;
    for (let i = _startIndex; i < lnCount; i++) {
      let ln = t.strings.lines[i];
      if (!ln.filtered || ln.jsString ||  ln.filtered[0] == ';')
        continue;

      if (ln.path.toUpperCase() != _file.toUpperCase()) {
   //    console.log("========= FUCK OFF, WE REACHED " + ln.path);
        return;
      }
      const wrd1 = ln.readNextWord();
      // ignore anything inside a conditionbal comp for simple eq.
      // we don't want to efine something based on an unknown condition
      let condComp = t.getConditionalComp(wrd1);
      if (condComp) {
          condComp.line = i;
          switch (condComp.type) {
            case 'start':
              //console.log("start on:" + ln.filtered + " at:" + ln.getFileLineStr());
              condLst.push({msg:"open", line:ln});
              condCompStacked++;
            break;
            case 'mid':
              condLst.push({msg:"middle", line:ln});
              //console.log("middle on:" + ln.filtered + " at:" + ln.getFileLineStr());
            break;
            case 'end':
              condLst.push({msg:"close", line:ln});
              //console.log("end on:" + ln.filtered + " at:" + ln.getFileLineStr());
              condCompStacked--;
              if (condCompStacked < 0) {
                let errStr = "Too many ENDC/ENDIF while parsing: " + _file + "<br>Last conditions:";
                let start = Math.max(condLst.length-8,0);
                while (start > 0 && condLst[start].msg != "open") start--;
                for (let k = start; k < condLst.length; k++) {
                  errStr += "<br>" + condLst[k].msg + ": " + condLst[k].line.filtered + "  " + condLst[k].line.getFileLineStr();
                }
                ln.Failed(errStr);
                this.stopGlobalCompilation = true;
                return;
              }
            break;
          }
          continue;
      }
      if (condCompStacked == 0) { // don't rocess if we are inside a conditional block
        const wrd2 = ln.readNextWord();
        if (wrd2 == "EQU" || wrd2 == "=") {
          if (ASSEMBLER_CONFIG.no_space_before_EQU) {
            if (ln.isSpace(ln.text[0])) { // ln.text, not ln.filtered because filtered already removed heading spaces
              ln.Failed("found space at the beginning of the line, but 'no_space_before_EQU' option is set in config.js.");
              this.stopGlobalCompilation = true;
              return;
            }
          }
          ln.isInstr = false;
          let val = ln.readNextNumber(PARSE_FAIL_OK); // can fail, we are in try simple here...
          if (!isNaN(val))
            t.addConstant(ln, wrd1,val);
        }
      }
    }
   }

  rewind() {
    let t = this;
    // stop if previous step generated an error
    if (t.stopGlobalCompilation) {
      let elm = document.getElementById("errors");
      elm.innerHTML = "";
      let str = "";
      for (let i = 0; i < t.errors.length; i++) {
        elm.innerHTML += '<br>' + t.errors[i];
        str += '\n' + t.errors[i];
      }
      hideModalBox();
      if (!pluginInterfaceSingleton)
        main_Alert("Errors while assembling:" + str);
      return false;
    }
    // rewind line interpretation values
    t.rsOffset = 0;
    const lnCount = t.strings.lines.length;
    for (let i = 0; i < lnCount; i++) {
      t.strings.lines[i].ofs = 0;
      t.strings.lines[i].finalLine = i;
    }
    return true;
  }

  startPass() {
    return this.rewind();
  }

  Error(_str, _ln = null) {
    let t = this;
    if (t.lastPass) {
      t.push_error(_str);
      console.error(_str);
      t.stopGlobalCompilation = true;
      if (pluginInterfaceSingleton) {
        if (_ln)
          pluginInterfaceSingleton.reportStopped(_ln.path, _ln.line+1, 'exception', _str, _str);
        else
          alert(_str);
      }
    } else {
      console.log("temporary error, will try to fix in another pass: " + _str);
    }
  }


  getSetByName(_name) {
    let t = this;
    for (let i = 0; i < t.set.length; i++) {
      if (t.set[i].name == _name) {
        return t.set[i];
      }
    }
    t.set.push({ name: _name, values: [] });
    return t.set[t.set.length - 1];
  }

  addSet(_name, _line, _value) {
    let t = this;
    let set = t.getSetByName(_name);
    set.values.push({ line: _line, value: _value });
  }
  

  process_SET() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let i = 0; i < lnCount; i++) {
      let ln = t.strings.lines[i];
      const keyword = ln.filtered.indexOf('SET');
      if (keyword > 0) {
        const wrd1 = ln.readNextWord();
        if (wrd1.length > 0 && ln.ofs < ln.filtered.length) {
          const wrd2 = ln.readNextWord();
          if (wrd2 == "SET") {
            const value = ln.readNextNumber(PARSE_FAIL_ERROR);
            if (!isNaN(value)) {
              ln.isInstr = false;
              t.addSet(wrd1, i, value);
            }
          }
        }
      }
    }
  }

  process_lateArgs() {
    let t = this;
    for (let i = 0; i < t.lateArgs.length; i++) {
      if (t.lateArgs[i].ofs) t.lateArgs[i].line.ofs = t.lateArgs[i].ofs;
      t.decodeArg(t.lateArgs[i].arg, t.lateArgs[i].line, true);
      if (t.stopGlobalCompilation) return;
    }
  }

  process_loadBreakpoints() {
    let t = this;
    const lnCount = t.strings.lines.length;
    const breakpoints = JSON.parse(localStorage.getItem(LOCALSTORAGE_BREAKPOINTS));
    if (breakpoints) {
      for (let i = 0; i < breakpoints.length; i++) {
        let ln = t.strings.lines[breakpoints[i]];
        if (ln && ln.isInstr) {
          ln.breakpoint = true;
        }
      }
    }
  }

  push_error(_err, _l = null) {
    let t = this;
    const l = t.errors.length;
    if (l > 0) {
      if (t.errors[l-1] == _err)
        return;
    }
    t.errors.push(_err);
    if (_l && pluginInterfaceSingleton) {
      let file = _l.path;
      let line = _l.line;
      pluginInterfaceSingleton.reportStopped(file, line+1, 'exception', _err, _err);
    }
  }

  // Checks if a file can be included. Returns:
  // 'load': the file has to be loaded
  // 'skip': the file has to be ignored
  // 'error': the file was already included, and this is not allowed. The error is already reported
  checkDuplicateInclude(finalPath, ln) {
    if (CODERPARSER_SINGLETON.includes.indexOf(finalPath) < 0)
      return 'load';
    for (let excl = 0; excl < ASSEMBLER_CONFIG.overrideIncludes.length; excl++) {
      const ovrwith = ASSEMBLER_CONFIG.overrideIncludes[excl].with;
      if (ovrwith && finalPath.includes(ovrwith.toUpperCase()))
        return 'skip'; // ignore if overriden includes are included multiple times
    }
    if (ASSEMBLER_CONFIG.allow_duplicate_includes)
      return 'load';
    let str = "<br>file already included:<br>" + finalPath + "<br>(see 'allow_duplicate_includes' in config.js)";
    if (ln)
      str = ln.getWarningString(str);
    console.warn(str);
    showHTMLError(str);
    CODERPARSER_SINGLETON.push_error(str);
    CODERPARSER_SINGLETON.Error(str,ln);
    return 'error';
  }

  // Inserts a file right after the line index i. ln is the line of the include directive (if any)
  process_oneInclude(finalPath, ln = null, i = null) {
    let t = this;
    finalPath = finalPath.toUpperCase();
    switch (t.checkDuplicateInclude(finalPath, ln)) {
      case 'skip': return true;
      case 'error': return false;
    }

    // detect files including each other forever
    const max_include_depth = 32;
    let depth = 0;
    for (let parent = ln; parent; parent = parent.includedBy) depth++;
    if (depth > max_include_depth) {
      ln.Failed("more than " + max_include_depth + " nested includes: does this file include itself?<br>" + finalPath);
      return false;
    }

    if (CODERPARSER_SINGLETON.includes.indexOf(finalPath) < 0)
      CODERPARSER_SINGLETON.includes.push(finalPath);
    
    t.errorContext.push("include: " + finalPath);
    t.showCompilMsg("loading file: " + finalPath);
    const lnCount = t.strings.lines.length;
    if (!t.strings.insertTextFile(finalPath, i + 1)) {
      if (ln) {
        ln.Failed("failed loading " + finalPath);
        return false;
      } else {
        CODERPARSER_SINGLETON.push_error("failed loading " + finalPath);
        CODERPARSER_SINGLETON.Error("failed loading " + finalPath, ln);
        return false;  
      }
    }
    t.errorContext.pop();
    const added = t.strings.lines.length - lnCount;
    for (let k = 0; k < added; k++) {
      const newLn = t.strings.lines[i + 1 + k];
      if (newLn) newLn.includedBy = ln;
    }
    t.trySimpleEq(i+1,finalPath);
    return true;
  }

  // Processes the INCLUDE directive found at line index i
  process_includeLine(ln, i) {
    let t = this;
    ln.isInstr = false;
    let path = ln.readNextWordBetweenQuotes();
    ln.makeComment();

    let upPath = path.toUpperCase();
    for (let excl = 0; excl < ASSEMBLER_CONFIG.overrideIncludes.length; excl++) {
      let upExcl = ASSEMBLER_CONFIG.overrideIncludes[excl].override.toUpperCase();
      if (upPath.includes(upExcl)) {
        if (ASSEMBLER_CONFIG.overrideIncludes[excl].with) {
          path = upPath.replace(upExcl, ASSEMBLER_CONFIG.overrideIncludes[excl].with);
          break;
        }
        else
          return true; // no "with" ==> just ignore this include
      }
    }

    let pth = t.get_incxx_path(t.incdir+path, FX_INFO.rootPath);
    if (pth.err) {
      ln.Failed(pth.err);
      return false;
    }
    return t.process_oneInclude(pth.final, ln, i);
  }

  // Loads all the included files.
  // The source is read from top to bottom, as vasm does: constants and conditional blocks (IFD, IFEQ, etc.) are evaluated on the way,
  // so that nothing is loaded from a block which is not assembled.
  // A condition may depend on a constant defined further down. In this case its block is left untouched, and evaluated again by the next pass.
  process_includes() {
    let t = this;
    const max_include_pass = 100;
    let res;
    let pass = 0;
    t.setNames = {}; // names defined using SET, for IFD and IFND
    const saveLastPass = t.lastPass;
    t.lastPass = false; // conditions that can't be evaluated yet are not errors
    do {
      res = t.process_includesPass();
      pass++;
    } while (!t.stopGlobalCompilation && res.undecided && res.progress && pass < max_include_pass);
    t.lastPass = saveLastPass;
    for (let i = 0; i < t.strings.lines.length; i++) {
      if (t.strings.lines[i].isIncDir) t.strings.lines[i].makeComment();
    }
    if (!t.stopGlobalCompilation && res.blockedInclude)
      res.blockedInclude.Failed("can't tell if this file must be included: the condition of the surrounding block can't be evaluated");
  }

  process_includesPass() {
    let t = this;
    let ret = {progress: false, undecided: false, blockedInclude: null};
    let stack = [];       // currently opened conditional blocks. state: 'on' (assembled), 'off' (discarded), 'unknown' (can't be evaluated yet)
    let maybe = {};       // constants defined inside 'unknown' blocks
    const constCount = t.constants.length;
    let macroDepth = 0;   // conditional blocks opened inside the macro that is being read
    let inMacro = false;
    t.incdir = "";
    for (let i = 0; i < t.strings.lines.length; i++) { // t.strings.lines grows when a file is included
      const ln = t.strings.lines[i];
      const top = stack.length > 0 ? stack[stack.length-1] : null;
      const state = top ? top.state : 'on';
      const isCode = !ln.jsString && ln.filtered && ln.filtered[0] != ';';
      ln.ofs = 0;
      const wrd = isCode ? ln.readNextWord() : "";
      const cond = isCode ? t.getConditionalComp(wrd) : null;

      // conditions inside a macro depend on its arguments: they are evaluated each time that it is used, see process_macro()
      if (isCode && state != 'off') {
        if (inMacro) {
          if (wrd == "ENDM") inMacro = false;
          else {
            ln.inMacroBody = true;
            if (cond) {
              if (cond.type == 'start') macroDepth++;
              else if (cond.type == 'end') macroDepth--;
              continue;
            }
            if (macroDepth > 0) {
              ln.inMacroCondition = true;
              continue;
            }
          }
        } else if (t.isMacroStart(ln, wrd)) {
          inMacro = true;
          macroDepth = 0;
        }
      }

      if (cond && cond.type == 'start') {
        let block = {ln: ln, state: state, evaluated: false, parentState: state};
        if (state == 'on') {
          block.state = 'unknown';
          const name = ln.filtered.substring(ln.ofs).trim();
          const ifDefined = (cond.f == eval_ifd) || (cond.f == eval_ifnd);
          let code;
          if (ifDefined && t.setNames[name])
            code = (cond.f == eval_ifd) ? 1 : 2;
          else {
            code = cond.f(ln);
            const isDefined = (cond.f == eval_ifd) ? (code == 1) : (code == 2);
            if (ifDefined && !isDefined && maybe[name])
              code = 3; // depends on a block that can't be evaluated yet
          }
          if (code == 1 || code == 2) {
            block.state = (code == 1) ? 'on' : 'off';
            block.evaluated = true;
            ret.progress = true;
            if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log("condition " + ln.filtered + " ==> " + (code == 1));
          } else ret.undecided = true;
        }
        if (block.evaluated || state == 'off') ln.makeComment();
        stack.push(block);
        continue;
      }

      if (cond && top) {
        if (cond.type == 'mid') {
          if (top.hasElse) {
            ln.Failed("multiple ELSE statements");
            return ret;
          }
          top.hasElse = true;
          if (top.evaluated)
            top.state = (top.state == 'on') ? 'off' : 'on';
        } else stack.pop();
        if (top.evaluated || top.parentState == 'off') ln.makeComment();
        continue;
      }

      if (state == 'off') {
        ln.makeComment();
        continue;
      }
      if (!isCode || cond) continue;

      if (wrd == "INCDIR" || wrd == "INCLUDE") {
        if (state == 'unknown') {
          if (wrd == "INCLUDE" && !ret.blockedInclude) ret.blockedInclude = ln;
          continue;
        }
        if (wrd == "INCDIR") {
          t.incdir = ln.readNextWordBetweenQuotes();
          if ((t.incdir[t.incdir.length-1] != '/')&&(t.incdir[t.incdir.length-1] != '\\'))
            t.incdir += "/";
          ln.isInstr = false;
          // not turned into a comment: the next passes need it too. See the end of process_includes()
          ln.isIncDir = true;
        } else {
          if (!t.process_includeLine(ln, i)) {
            t.stopGlobalCompilation = true;
            return ret;
          }
          ret.progress = true;
        }
        continue;
      }

      const wrd2 = ln.readNextWord();
      if (wrd2 == "EQU" || wrd2 == "=") {
        if (state == 'unknown') maybe[wrd] = true;
        else {
          const value = ln.readNextNumber(PARSE_FAIL_OK);
          if (!isNaN(value)) t.addConstant(ln, wrd, value);
        }
      } else if (wrd2 == "SET") {
        if (state == 'unknown') maybe[wrd] = true;
        else t.setNames[wrd] = true;
      }
      if (t.stopGlobalCompilation) return ret;
    }
    if (stack.length > 0) {
      stack[stack.length-1].ln.Failed("can't find the end of the conditional block");
      return ret;
    }
    if (t.constants.length != constCount) ret.progress = true;
    return ret;
  }

  // "name MACRO" or "MACRO name"
  isMacroStart(ln, _firstWord) {
    if (ln.filtered.indexOf("MACRO") < 0) return false;
    if (_firstWord == "MACRO") return true;
    const ofs = ln.ofs;
    const wrd2 = this.removeSemiColumn(ln.readNextWord());
    ln.ofs = ofs;
    return wrd2 == "MACRO";
  }

  // Evaluates the conditional blocks of the lines generated by a macro
  // A block that can't be evaluated yet is left untouched, for process_conditionalComp()
  process_macroConditions(_start, _end) {
    let t = this;
    const saveLastPass = t.lastPass;
    t.lastPass = false;
    let stack = [];
    for (let i = _start; i < _end; i++) {
      const ln = t.strings.lines[i];
      if (ln.jsString || !ln.filtered || ln.filtered[0] == ';') continue;
      const top = stack.length > 0 ? stack[stack.length-1] : null;
      const state = top ? top.state : 'on';
      ln.ofs = 0;
      const wrd = ln.readNextWord();
      const cond = t.getConditionalComp(wrd);
      if (!cond) {
        if (state == 'off') ln.makeComment();
        else if (state == 'on') { // a constant defined by the macro
          const wrd2 = ln.readNextWord();
          if (wrd2 == "EQU" || wrd2 == "=") {
            const value = ln.readNextNumber(PARSE_FAIL_OK);
            if (!isNaN(value)) {
              t.addConstant(ln, wrd, value);
              ln.isInstr = false;
            }
          }
        }
        ln.ofs = 0;
        continue;
      }
      if (cond.type == 'start') {
        const block = {ln: ln, state: state, evaluated: false, parentState: state};
        if (state == 'on') {
          const code = cond.f(ln);
          block.state = code == 1 ? 'on' : code == 2 ? 'off' : 'unknown';
          block.evaluated = code == 1 || code == 2;
        }
        if (block.evaluated || state == 'off') ln.makeComment();
        stack.push(block);
      } else if (top) {
        if (cond.type == 'mid') {
          if (top.evaluated) top.state = (top.state == 'on') ? 'off' : 'on';
        } else stack.pop();
        if (top.evaluated || top.parentState == 'off') ln.makeComment();
      }
      ln.ofs = 0;
    }
    t.lastPass = saveLastPass;
    if (stack.length > 0) stack[stack.length-1].ln.Failed("can't find the end of the conditional block of this macro");
  }

  process_REPT() {
    let t = this;
    t.errorContext.push("process 'REPT' directives");
    const lnCount = t.strings.lines.length;
    for (let i = 0; i < lnCount; i++) {
      let ln = t.strings.lines[i];
      const wrd = ln.readNextWord();
      while (wrd == "REPT" && !ln.inMacroBody) { // inside macros: processed each time that the macro is used
        const count = ln.readNextNumber(PARSE_FAIL_ERROR);
        if (isNaN(count)) {
          if (t.lastPass)
            ln.Failed("found 'REPT' but can't find the repetition count. Maybe using an undefined constant.");
          t.errorContext.pop();
          return false;
        }
        else {
          const startIndex = i;
          for (let j = startIndex + 1; j < lnCount; j++) {
            let ln2 = t.strings.lines[j];
            if (ln2.path != ln.path) {
              ln.Failed("could not find ENDR associated to REPT. Make sure REPT and ENDR are in the same file");
              t.stopGlobalCompilation = true;
              return false;
            }
            const wrd2 = ln2.readNextWord();
            if (wrd2 == "REPT") {
              i = j;
              ln = ln2;
              break;
            }
            if (wrd2 == "ENDR") {
              const endIndex = j;
              t.strings.lines.splice(endIndex, 1); // remove ENDR
              t.strings.lines.splice(startIndex, 1); // remove REPT
              let writeIndex = endIndex - 1;
              t.reptn = 1;
              for (let rpt = 0; rpt < count - 1; rpt++) {
                let ns = t.reptn.toString();
                for (let k = startIndex; k < endIndex - 1; k++) {                                    
                  let newstr = t.strings.lines[k].clone();
                  newstr.filtered = newstr.filtered.replaceAll("REPTN",ns);
                  t.strings.lines.splice(writeIndex++, 0, newstr);
                }
                t.reptn++;
              }
              t.reptn = -1;
              // handle REPTN for the cloned line
              for (let k = startIndex; k < endIndex - 1; k++) {                                    
                t.strings.lines[k].filtered = t.strings.lines[k].filtered.replaceAll("REPTN",0);
              }
              t.errorContext.pop();
              return true;
            }
          }
          ln.Failed("could not find ENDR associated to REPT");
          t.stopGlobalCompilation = true;
          return false;
      }
      }
    }
    t.errorContext.pop();
    return false;
  }

  updateLabelStatus_preprocess(ln,lnIt) {
    let t = this;
    let index = ln.updateLabelStatus();
    if (ln.isLabel) {
      const len = ln.filtered.length;
      for (let i = index; i < len; i++) {
        if (!isSpace(ln.filtered[i])) {
          let newLine = ln.clone();
          newLine.filtered = upperCaseOutsideQuotes(newLine.filtered.slice(i));
          newLine.isLabel = false;
          t.strings.lines.splice(lnIt+1, 0, newLine);
          ln.filtered = ln.filtered.slice(0,index);
          break;
        }
      }
    }
  }
  
  process_labels(_preprocess_only = false) {
    let t = this;
    if (_preprocess_only) {
      for (let lnIt = 0; lnIt < t.strings.lines.length; lnIt++) {
        let ln = t.strings.lines[lnIt];
        t.updateLabelStatus_preprocess(ln,lnIt);
      }
      return;
    }

    let labelScope = 0;
    for (let lnIt = 0; lnIt < t.strings.lines.length; lnIt++) {
      let ln = t.strings.lines[lnIt];
      ln.labelScope = labelScope;

      let index = indexOfSingleWord('SECTION', ln.filtered);
      if (index < 0) index = indexOfSingleWord('EVEN', ln.filtered);
      if (index < 0) index = indexOfSingleWord('DATA_C', ln.filtered);
      if (index < 0) index = indexOfSingleWord('DATA_F', ln.filtered);
      if (index < 0) index = indexOfSingleWord('BSS_C', ln.filtered);
      if (index < 0) index = indexOfSingleWord('BSS_F', ln.filtered);
      if (index < 0) index = indexOfSingleWord('CODE_C', ln.filtered);
      if (index < 0) index = indexOfSingleWord('CODE_F', ln.filtered);
      if (index < 0) index = indexOfSingleWord('CODE_ANY', ln.filtered);
      if (index < 0) index = indexOfSingleWord('DATA_ANY', ln.filtered);
      if (index < 0) index = indexOfSingleWord('BSS_ANY', ln.filtered);    
      if (index >= 0) {
        ln.isInstr = false;
        ln.makeDataEven = true;
      } else {
        index = indexOfSingleWord('XDEF', ln.filtered);
        if (index < 0) index = indexOfSingleWord('XREF', ln.filtered);
        if (index >= 0)
          ln.isInstr = false;
      }


      index = ln.updateLabelStatus(); 
      if (ln.isLabel) {
        const len = ln.filtered.length;
        ln.isInstr = false;  
        for (let i = index + 1; i < len; i++) {
          if (!isSpace(ln.filtered[i])) {
            ln.Failed("It sucks, but in this case, the parser does not support anything after ':' on a line. Case 1: if you're defining a label, insert a newline after ':'. Case 2: if you're defining a struct using rs.x, don't use ':' after your label name");
            return;
          }
        }
      }
      if (ln.isLabel && (!_preprocess_only)) {
        ln.skipSpaces();
        let name = ln.filtered.substring(ln.ofs, index);
        if (name[name.length-1] == ':')
          name = name.substring(0, name.length - 1);
        //console.log("adding label: " + name);
        if (name[0] != '.') {
          for (let k = 0; k < t.labels.length; k++) {
            if (t.labels[k].label == name) {
              return ln.Failed("sorry, label " + name + " already exists in file " + t.labels[k].fromFile + " at line " + (t.labels[k].fromLine + 1).toString());
            }
          }
          let uprName = name.toUpperCase();
          for (let k = 0; k < t.constants.length; k++) {
            if (t.constants[k].name == uprName) {
              return ln.Failed("sorry, constant " + name + " already exists in " + t.constants[k].path + " at line " + t.constants[k].line + ", can't declare a label with the same name: " + ln.path + " at line " + ln.line.toString());
            }
          }
        }
        if (!t.isValidLabelName(name)) {
          return ln.Failed("invalid label name: " + name + ". If it's not a label, you probably need to add spaces at the beginning of the line"); 
        } else {
          if (ASSEMBLER_CONFIG.log_labels)
            console.log("Add new label: " + name + " from " + ln.getFileLineStr());
//            if (name.includes("M68KWB_defaultRTE"))
  //            debugger;
            if (name[0] != '.' && !name.startsWith('__HERE_'))
              ln.labelScope = ++labelScope; // a non-local label starts a new block of local labels
            t.labels.push({ label: name, index: lnIt, fromFile: ln.path, fromLine: ln.line, dcData: null, scope: labelScope });
          }
      }
    }
  }

  removeSemiColumn(_s) {
    if (_s[_s.length-1] == ':') 
      return _s.substring(0, _s.length - 1);
    return _s;
  }

  collect_macro() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let ln = t.strings.lines[lnIt];
      const w1 = t.removeSemiColumn(ln.readNextWord());
      const w2 = t.removeSemiColumn(ln.readNextWord());
      let name, wrd;
      if (w1 == "MACRO") {
        name = w2;
        wrd = w1;
      } else if (w2 == "MACRO") {
        name = w1;
        wrd = w2;
      }
      if (wrd == "MACRO") {
        ln.isInstr = false;
        ln.isMacroDef = true;
        t.strings.lines[lnIt].isMacroDef = true;
        let m = { name: name, lines: [], labels: [] };
        const macroFile = ln.path;
        let endmfound = false;
        for (let mIt = lnIt + 1; mIt < lnCount; mIt++) {
          let newLn = t.strings.lines[mIt];
          if (newLn.path != macroFile && ASSEMBLER_CONFIG.force_same_file_macro) {
            ln.Failed("Could not find matching ENDM in:\n" +  macroFile + "\nSee 'ASSEMBLER_CONFIG.force_same_file_macro'");
            return;
          }
          t.strings.lines[mIt].isMacroDef = true;
          newLn.isMacroDef = true;
          const v = newLn.readNextWord();
          if (v == "ENDM") {
            endmfound = true;
            newLn.isInstr = false;
            break;          
          }
          newLn.endLabelIndex = -100;
          newLn.updateLabelStatus(true);
          if (newLn.isLabel) {
            let fromTxt = t.removeSemiColumn(newLn.filtered);
            m.labels.push({from:fromTxt, to:fromTxt});
          }
          m.lines.push(newLn);
        }
        if (!endmfound) {
          ln.Failed("Could not find matching ENDM");
          return;
        }
       t.macros[name] = m;
      }
    }
  }

  process_macro() {
    let t = this;
    let lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let ln = t.strings.lines[lnIt];
      if (ln.isMacroDef)
        continue;
      //if (ln.text.indexOf("interrupt") >= 0)
      //  debugger;
      const wrd = ln.readNextWord();
      const m = t.macros[wrd];
      if (m) { // macro found
        const rest = ln.filtered.substring(ln.ofs);
        if (rest.startsWith('MACRO'))
          continue;
        const args = splitArguments(rest);
        const depth = (ln.macroDepth || 0) + 1;
        if (depth > 100)
          return ln.Failed("macro " + wrd + " uses itself too many times. Is a condition missing to stop it?");
        // insert macro
        t.macroCounter++;
        for (let i = 0; i < m.lines.length; i++) {
          let l = m.lines[i];
          if (l.isLabel) {
            for (let j = 0; j < m.labels.length; j++) {
              const filt = t.removeSemiColumn(l.filtered);
              if (m.labels[j].from == filt) {
                const lnI = lnIt + i + 1;
                m.labels[j].to = m.labels[j].from.replaceAll('\\@', '_' + lnI + '_' + t.macroCounter);
              }
            }
          }
        }

        for (let i = 0; i < m.lines.length; i++) {
          let l = m.lines[i].clone();
          l.isMacroDef = false;
          l.inMacroBody = false;
          l.inMacroCondition = false;
          l.macroDepth = depth;
          l.ofs = 0;
          l.fromMacro = {name: wrd, fileLine: ln.getFileLineStr(), ln:ln};
          const setArgs = str => str.replace(/\\([1-9])/g, (all, n) => args[n - 1] || '').replace(/\bNARG\b/g, args.length); // missing arguments are empty
          l.text = setArgs(l.text);
          l.filtered = setArgs(l.filtered);
          for (let j = 0; j < m.labels.length; j++) {
            l.text = l.text.replaceAll(m.labels[j].from, m.labels[j].to);
            l.filter();
          }
          const lnI = lnIt + i + 1;
          t.strings.lines.splice(lnI, 0, l);
        }
        t.process_macroConditions(lnIt + 1, lnIt + 1 + m.lines.length);
        for (let i = m.lines.length; i > 0; i--) // from the last one: a line can be added after a label
          t.updateLabelStatus_preprocess(t.strings.lines[lnIt + i], lnIt + i);
        t.strings.lines[lnIt].makeComment();
        lnCount = t.strings.lines.length;
      }
    }
  }

  rewind_path(path) {
    let idx = path.length-1;
    if (path[idx] == '/') idx--;
    while (idx>0) {
      if (path[idx] == '/') {
        path = path.slice(0,idx+1);
        break;
      }
      idx--;
    }  
    return path;
  }

  get_incxx_path(path, rootPath) {
    let t = this;

    let ret = {final: "", err: null};

    if (!path) {
      ret.err = "can't load file : null path";
      return ret;
    }
    if (typeof path != 'string') {
      ret.err = "can't load file : path is not a string";
      return ret;
    }

    if (rootPath) {
      if (typeof rootPath != 'string') {
        ret.err = "can't load file : rootPath property is set in user_fx.js, but it's not a string.";
        return ret;
      }
      if (rootPath[rootPath.length-1] != '/')
        rootPath += "/";
    }  

    if (path.length < 2) {
      ret.err = "can't load file : path string is less than 2 characters";
      return ret;
    }
    let finalPath  = "";
    if (path.indexOf("SYSROOT/") == 0) {
      path = path.replaceAll("SYSROOT/","./");
    } else {
      if (rootPath) {
        finalPath = rootPath;
      }  
    }
    if (path.startsWith("../")) {
      if (!rootPath) {
        ret.err = "can't use relative path if rootPath is not set in user_fx.js for your FX";
        return ret;
      }
      path = path.substr(3);
      finalPath = t.rewind_path(finalPath,2);
    }
    finalPath += path;
    ret.final = finalPath;
    return ret;
  }

  /*
  process_incbin() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let ln = t.strings.lines[lnIt];
      const wrd = ln.readNextWord();
      if (wrd == "INCBIN") {
        ln.isInstr = false;
        const prevOfs = ln.ofs;
        let path = ln.readNextWordBetweenQuotes();
        if (!path || path.length == 0) {
          ln.ofs = prevOfs;
          path = ln.readNextWord();
        }
        ln.attachedLabel = t.getNearestLabelUp(lnIt);
        if (!ln.attachedLabel) {
          ln.Failed("The system needs 1 label before incbin, otherwise, it does not know to which address it should load it.");
          return false;
        }
        let pth = t.get_incxx_path(path, FX_INFO.rootPath);
        if (pth.err) {
          ln.Failed(pth.err);
          return false;
        }
        let finalPath  = pth.final;
        t.showCompilMsg("load binary file: " + finalPath);
        const err = load_binary_resource(finalPath, ln.attachedLabel);
        if (err) {
          let errMsg = "'incbin' failed for file: " + path; 
          if (FX_INFO.rootPath)
            errMsg += ", rootPath was set to: " + FX_INFO.rootPath + ", final path is: " + finalPath;
          ln.Failed(errMsg + ", error is: " + err);
          return false;
        }
      }
    }
    return true;
  }*/

  checkForIncBin(ln,lnIt) {
    let t = this;
    let saveOfs = ln.ofs;
      const wrd = ln.readNextWord();
      if (wrd == "INCBIN") {
        ln.isInstr = false;
        const prevOfs = ln.ofs;
        let path = ln.readNextWordBetweenQuotes();
        if (!path || path.length == 0) {
          ln.ofs = prevOfs;
          path = ln.readNextWord();
        }
        ln.attachedLabel = t.getNearestLabelUp(lnIt);
        if (!ln.attachedLabel) {
          ln.Failed("The system needs 1 label before incbin, otherwise, it does not know to which address it should load it.");
          ln.ofs = saveOfs;
          return false;
        }
        let pth = t.get_incxx_path(path, FX_INFO.rootPath);
        if (pth.err) {
          ln.Failed(pth.err);
          ln.ofs = saveOfs;
          return false;
        }
        let finalPath  = pth.final;
        t.showCompilMsg("load binary file: " + finalPath);
        const err = load_binary_resource(finalPath, ln.attachedLabel, ln);
        if (err) {
          let errMsg = "'incbin' failed for file: " + path; 
          if (FX_INFO.rootPath)
            errMsg += ", rootPath was set to: " + FX_INFO.rootPath + ", final path is: " + finalPath;
          ln.Failed(errMsg + ", error is: " + err);
          ln.ofs = saveOfs;
          return false;
        }
        return true;
      }
      ln.ofs = saveOfs;
      return false;
  }

  // Tells if a line changes the current section. Returns 'code', 'data' (data and bss), or null if this line is not a section directive
  getSectionType(ln) {
    if (ln.isLabel || ln.jsString || !ln.filtered) return null;
    const m = ln.filtered.toUpperCase().match(/^\s*(SECTION|\.?(?:CODE|TEXT|DATA|BSS)|(?:CODE|DATA|BSS)_(?:C|F|ANY))(?:\s+(.*))?$/);
    if (!m) return null;
    let type = m[1];
    if (type == 'SECTION') {
      const params = (m[2] || "").replace(/["'\s]/g, '').split(',');
      type = params.length > 1 ? params[1] : params[0]; // section name,type or section type
      if (params.length > 1) this.sectionTypes[params[0]] = type;
      else if (this.sectionTypes[type]) type = this.sectionTypes[type]; // back to a section already declared
    } else if (m[2]) return null;
    if (/^\.?(DATA|BSS)(_|$)/.test(type)) return 'data';
    return 'code';
  }

  // number of bytes declared by a dc, ds, dcb or incbin line. -1 in case of error
  getDxSize(ln) {
    if (ln.incbinData) return ln.incbinData.length;
    if (ln.isDCB) return ln.instrSize * ln.DxArgs[0].v;
    if (!ln.isDS) return ln.DxArgs.length * ln.instrSize;
    let amount = 0;
    for (let cpy = 0; cpy < ln.DxArgs.length; cpy++) {
      const argVal = ln.DxArgs[cpy].v;
      let err = null;
      if (isNaN(argVal)) err = "unsupported argument #" + (cpy+1);
      else if (argVal < 0) err = "negative argument #" + (cpy+1);
      if (err) {
        ln.Failed("DS: can't calculate size to alloc, " + err);
        return -1;
      }
      if ((argVal == 0) && (!ASSEMBLER_CONFIG.allow_ds_0)) {
        ln.Failed("DS: null size for argument #" + (cpy+1) + " (you can allow it in config.js, ASSEMBLER_CONFIG.allow_ds_0)");
        return -1;
      }
      amount += argVal;
    }
    return amount * ln.instrSize;
  }

  // Lists all the data declarations (dc, ds, dcb, incbin), and gives an address to their labels.
  // ==> data found in a data or bss section: memory is allocated above the code section
  // ==> data found in a code section: ln.inCode is true. It stays where it is, between the instructions.
  //     Its final address is only known once the instructions are assembled, see process_layout().
  collectDC() {
    let t = this;
    CODERPARSER_SINGLETON.DxLines = [];
    let section = ASSEMBLER_CONFIG.data_in_code_section ? 'code' : 'data';
    t.sectionTypes = {}; // type of each section name already found
    let pending = [];         // labels waiting to know what follows them
    let pendingJS = [];       // javascript lines waiting to know what follows them
    let curLabel = null;      // label owning the current data
    let prevItem = null;      // last thing found in the code section: 'instr' or 'data'
    let codeSize = 0;         // maximum size of the code section
    let codeOfs = M68K_VECTORS_ZONE_SIZE; // estimated position in the code section
    const lnCount = t.strings.lines.length;
    const labelAtLine = [];
    for (let i = 0; i < t.labels.length; i++) labelAtLine[t.labels[i].index] = t.labels[i];

    const endDataLabels = () => { // labels at the end of a data section, e.g: "table_end:" 
      if (section == 'data' && curLabel) {
        for (let i = 0; i < pending.length; i++) pending[i].endOf = curLabel;
      }
      pending = [];
    };

    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      const ln = t.strings.lines[lnIt];
      if (ln.isMacroDef)
        continue;

      const newSection = ASSEMBLER_CONFIG.data_in_code_section ? t.getSectionType(ln) : null;
      if (newSection && newSection != section) {
        endDataLabels();
        section = newSection;
        curLabel = null;
      }
      if (newSection) ln.isInstr = false;
      const inCode = (section == 'code');

      if (ln.makeDataEven) {
        if (inCode) ln.alignCode = true;
        else CODERPARSER_SINGLETON.DxLines.push("MAKEDATAEVEN");
      }

      const label = labelAtLine[lnIt];
      if (label) {
        label.codeSectionOfs = codeOfs;
        pending.push(label);
        continue;
      }

      const isIncbin = t.checkForIncBin(ln,lnIt);
      if (t.stopGlobalCompilation) return false;
      if (isIncbin || ln.readDx()) {
        if (!isIncbin) ln.collectArgs(false);
        const bufLen = t.getDxSize(ln);
        if (bufLen < 0 || t.stopGlobalCompilation) return false;
        if (pending.length > 0)
          curLabel = pending[pending.length-1];
        else if (!curLabel || (inCode && prevItem == 'instr'))
          curLabel = {label: "(no label)", index: lnIt, fromFile: ln.path, fromLine: ln.line, dcData: null, scope: ln.labelScope};
        for (let i = 0; i < pending.length - 1; i++) {
          pending[i].sameAs = curLabel; // several labels for the same data
          pending[i].dcLen = 0;
        }
        curLabel.dcLen = (curLabel.dcLen || 0) + bufLen;
        ln.attachedLabel = curLabel;
        if (inCode) {
          // javascript placed between data is never executed. It would shift the data as it uses 2 bytes in the code section
          for (let i = 0; i < pendingJS.length; i++) {
            if (prevItem != 'instr' || pendingJS[i].afterLabel) pendingJS[i].ln.isInsideData = true;
          }
          for (let i = 0; i < pending.length; i++) {
            pending[i].inCode = true;
            pending[i].dcData = codeOfs;
          }
          ln.inCode = true;
          ln.dcBytes = bufLen;
          codeSize += bufLen + 1;
          codeOfs += bufLen;
          if ((ln.instrSize > 1) && !isIncbin) codeOfs += codeOfs & 1;
          prevItem = 'data';
          pendingJS = [];
        }
        pending = [];
        CODERPARSER_SINGLETON.DxLines.push(ln);
        continue;
      }

      if (ln.filtered.indexOf('>JS') >= 0) {
        if (inCode) pendingJS.push({ln: ln, afterLabel: pending.length > 0});
        codeSize += 2;
        codeOfs += 2;
        continue;
      }

      if (ln.isInstr && ln.filtered.trim().length > 0) {
        pending = [];
        pendingJS = [];
        prevItem = 'instr';
        codeSize += 10; // biggest instruction
        codeOfs += (codeOfs & 1) + 4;
      }
    }
    endDataLabels();

    if (!t.reserveCodeSection(codeSize + M68K_VECTORS_ZONE_SIZE + 32)) return false;

    // ALLOCATE RAM
    const lncount = CODERPARSER_SINGLETON.DxLines.length;
    for (let i = 0; i < lncount; i++) {
      let ln = CODERPARSER_SINGLETON.DxLines[i];
      if (ln == "MAKEDATAEVEN" || ln.inCode)
        continue;
      if (!ln.attachedLabel.dcData) {
        let lblPrefix = "@DC.@";
        if (ln.isDS)
          lblPrefix = "@DS.@";
        if (ln.isDCB)
          lblPrefix = "@DCB.@";
        let align = 1;
        if (ln.incbinData)
          lblPrefix = "@INC.@";
        else if (ln.instrSize > 1)
          align = 2;
        if ( (i > 0) && (CODERPARSER_SINGLETON.DxLines[i-1] == "MAKEDATAEVEN")) {
          MACHINE.makeDataEven();
          align = 2;
        }
          if ((ln.attachedLabel.dcLen <= 0) || isNaN(ln.attachedLabel.dcLen) || (ln.attachedLabel.dcLen == undefined)) {
            this.stopGlobalCompilation = true;
            return ln.Failed("can't evaluate the bytes count to alloc");
          }
          let adrs = MACHINE.allocRAM(ln.attachedLabel.dcLen, 1, lblPrefix+ln.filtered);
          if (adrs == 0) {
            this.stopGlobalCompilation = true;
            return ln.Failed("not enough RAM");            
          }
      //  console.log("allocating " + ln.attachedLabel.dcLen + " bytes for " + ln.attachedLabel.label + " at " + adrs);
        if (ASSEMBLER_CONFIG.check_dc_align) {
          if ((align > 1) && ((adrs % 2) !== 0)) {
            ln.Failed("needs to be aligned on an even address");
            return;
          }  
        }
        ln.attachedLabel.dcData = adrs;
      }
    }
    for (let i = 0; i < t.labels.length; i++) {
      const l = t.labels[i];
      if (l.inCode) continue;
      if (l.sameAs) l.dcData = l.sameAs.dcData;
      if (l.endOf) {
        l.dcData = l.endOf.dcData + l.endOf.dcLen;
        l.dcLen = 0;
      }
    }
    return true;
  }

  // Makes sure that the code section is big enough, moving the start of the data section if needed
  reserveCodeSection(_bytes) {
    if (_bytes <= MACHINE.codeSectionEnd) return true;
    const end = (_bytes + 255) & ~255;
    if (MACHINE.ramIndex != MACHINE.codeSectionEnd)
      return true; // memory was already allocated above the code section, can't move it. process_layout() will tell if the code section is really too small
    MACHINE.setCodeSectionEnd(end);
    return true;
  }

  fillDC() {
    let t = this;
    if (!CODERPARSER_SINGLETON.loadedFiles)
      CODERPARSER_SINGLETON.loadedFiles = [];
    const lncount = CODERPARSER_SINGLETON.DxLines.length;
    for (let i = 0; i < lncount; i++) {
      let ln = CODERPARSER_SINGLETON.DxLines[i];
      if (ln == "MAKEDATAEVEN")
        continue;
      if (!ln.isDS) {
        if (!ln.incbinData) {
          ln.ofs = ln.DxArgsOfs;
          ln.collectArgs(true);
        }
//        if (ln.attachedLabel.label.toUpperCase().includes("GRADIENT")) {
//          debugger;
//        }
        let adrs = ln.attachedLabel.dcData;
        if (ln.inCode)
          adrs = ln.codeSectionOfs;
        else if (!ln.attachedLabel.writtenDCBytes)
          ln.attachedLabel.writtenDCBytes = 0;
        else
          adrs += ln.attachedLabel.writtenDCBytes;
        let iter;
        if (ln.incbinData) {
          ln.dcAddress = adrs;
          iter = ln.incbinData.length;
          CODERPARSER_SINGLETON.loadedFiles.push({name:ln.incbinFile.toUpperCase(), size:iter, adrs:adrs});
          for (let cpi = 0; cpi < iter; ++cpi) {
            adrs = MACHINE.setRAMValue(ln.incbinData.charCodeAt(cpi) & 0xff, adrs, 1);
          }
          ln.attachedLabel.writtenDCBytes += iter;
          ln.incbinData = null;
        }
        else {
          if (ln.isDCB)
            iter = ln.DxArgs[0].v;
          else
            iter = ln.DxArgs.length;

            for (let cpy = 0; cpy < iter; cpy++) {
              ln.dcAddress = adrs;
              let val;
              if (ln.isDCB) {
                ln.hideDxArgsDbg = true;
                if (ln.DxArgs.length > 1)
                  val = ln.DxArgs[1].v;
                else
                  val  = 0;
              }
              else
                val = ln.DxArgs[cpy].v;
              if (val == null || isNaN(val)) {
                ln.Failed("can't evaluate DC.x arg #" + (cpy+1));
                return;
              }
              else {
                if ((!ln.hideDxArgsDbg) && (ln.DxArgs[cpy].dbg != undefined))
                  ln.filtered += " ($" + ln.DxArgs[cpy].dbg.toString(16) + ")"
                adrs = MACHINE.setRAMValue(val, adrs, ln.instrSize);
              }
              ln.attachedLabel.writtenDCBytes += ln.instrSize;
            }
          }
      }
    }
  }

  /*
  process_dx() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      const ln = t.strings.lines[lnIt];
      if (ln.makeDataEven) {
        MACHINE.makeDataEven();
      }
      if (ln.attachedLabel && !t.firstPass)
        continue;
      let finishLine = true;
      // read instruction name
      const instr = ln.readNextWord(['.']);
      const filtLen = ln.filtered.length;
      if ((ln.ofs + 2 < filtLen) && (ln.filtered[ln.ofs + 1] == '.') && ((instr == 'DC') || (instr == 'DS'))) {
        ln.instr = instr;
        switch (ln.filtered[ln.ofs + 2]) {
          case 'B': ln.instrSize = 1; break;
          case 'W': ln.instrSize = 2; break;
          case 'L': ln.instrSize = 4; break;
          default: return ln.Failed("expected 'B', 'W' or 'L' after '.'"); break;
        }
        ln.isInstr = false;
        ln.ofs += 3;
        ln.isDS = false;
        ln.isDC = true;
        if (ln.instr == 'DS') 
          ln.isDS = true;
        // STEP 1 : COLLECT DATA
        let nums = [];
        while (ln.ofs < filtLen) {
          let whileIterOfs = ln.ofs;
          let numberAdded = false;
          const found = ln.readNextNumber(PARSE_FAIL_OK);
          if (!isNaN(found)) { // it's a number
            let failMsg = checkNumberSize(Math.floor(found), ln.instrSize);
            if ((instr == 'DC') && (failMsg != null)) {
              ln.Failed("number exceeds instr size: " + Math.floor(found) + ". reason: " + failMsg);
              return false;              
            }
            nums.push(Math.floor(found));
            numberAdded = true;
          } else { // cant read number, maybe it's a string
            if (ln.instrSize == 1) { // strings can only be dc.b
              let strchar = null;
              if (ln.filtered[ln.ofs] == '"') strchar = '"';
              else if (ln.filtered[ln.ofs] == "'") strchar = "'";
              if (strchar) {
                ln.ofs++;
                while ((ln.ofs < filtLen) && (ln.filtered[ln.ofs] != strchar)) {
                  nums.push(ln.filtered.charCodeAt(ln.ofs));
                  numberAdded = true;
                  ln.ofs++;
                }
                if (ln.filtered[ln.ofs] == strchar) ln.ofs++;
              }
            }
          }
          if (!numberAdded) {
            if (t.lastPass)
              return ln.Failed("unknown number in dc.x/ds.x statement.");
            else {
              finishLine = false;
              break;
            }
          }
          ln.skipNextComa();
          if (ln.ofs == whileIterOfs) ln.ofs++; // avoid being stuck in an infinite loop
        }
        if (!finishLine)
          continue;
        ln.attachedLabel = t.getNearestLabelUp(lnIt);
        if (!ln.attachedLabel) {
          ln.Failed("can't parse dc.x / ds.x as there's no label before");
          return false;
        }
        // STEP 1 : ALLOC MEMORY & COPY DATA
        let bufLen = 0;
        let lblPrefix = "@DC.@";
        if (ln.isDS) {
          lblPrefix = "@DS.@";
          let amount = 0;
          for (let cpy = 0; cpy < nums.length; cpy++) {
            amount += nums[cpy];
          }
          bufLen = amount * ln.instrSize;
        } else {
          bufLen = nums.length * ln.instrSize;
        }
        let align = 1;
        if (ln.instrSize > 1)
          align = 2;
        let adrs = MACHINE.allocRAM(bufLen, 1, lblPrefix+ln.filtered);
        if (ASSEMBLER_CONFIG.check_dc_align) {
          if ((align > 1) && ((adrs % 2) !== 0)) {
            ln.Failed("needs to be aligned on an even address");
            return;
          }  
        }
        let endBuffer = adrs + bufLen;
        if ((!ln.attachedLabel.dcData) || (adrs < ln.attachedLabel.dcData))
          ln.attachedLabel.dcData = adrs;
        if (!ln.isDS) {
          for (let cpy = 0; cpy < nums.length; cpy++) {
            adrs = MACHINE.setRAMValue(nums[cpy], adrs, ln.instrSize);
          }
        }
        ln.attachedLabel.dcLen = Math.max(ln.attachedLabel.dcLen, bufLen);
      }
    }
  }
*/

  addConstant(_ln, _name, _value) {
    if (_ln.filtered[0] == ';')
      return;
    let t = this;
    let c = t.constants;
    const l = c.length;
    const o = _name.length;
    let i = 0;
    // sort by name length otherwise string replace won't work
    for (i = 0; i < l; i++) {
      const n = c[i].name;
      if (n == _name) {
        if (c[i].line == _ln.line && c[i].path == _ln.path) {
          c[i].value = Math.floor(_value);
          if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log(_name + " already there, just updating/confirming value: " + _value);
          return; // same entry, due to multi-pass EQU solving
        }
        if (c[i].path == "MACHINE" || c[i].path == "ASSEMBLER_CONFIG") {
          c[i].value = Math.floor(_value); // override default value
          if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log(_name + " overriding with: " + _value);
          return;
        }
        _ln.Failed("constant '" + _name + "' already defined in '" + c[i].path + "' at line " + c[i].line);
        return;
      }
      // this one is tricky: constants are stored by increasing name length.
      // the reason is that there are many string replace occurring, especially for ;>JS instructions
      // processing string replace starting with the shortest strings will avoid bad replacements
      // e.g.: if you have MY_NUMBER and MY_NUMBER_2, you don't want the "MY_NUMBER" part of "MY_NUMBER_2"
      // to be replaced by the value of "MY_NUMBER".
      if (n.length < o)
        break;
    }
    c.splice(i, 0, { name: _name, value: Math.floor(_value), path: _ln.path, line: _ln.line });
    if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log("new constant: " + _name + ": " + _value + " (" + _ln.path + ", " + _ln.line + ")");
  }


  // t.condCompLst[]
  // entries are: {.start, .mid, .end} .mid is optional, handling 'ELSE' statements
  // each entry contains:
  // ==> .line : line index in CODEPARSER.strings.lines
  // ==> .type : 'equ','start', 'mid' or 'end'
  // ==> .f: function to execute to evaluate 'start' condition
  // ==> .processed : already done, don't re-process
  list_EQU(_start = 0) {
    let t = this;
    let lst = [];
    t.condCompLst = [];
    const lnCount = t.strings.lines.length;
    for (let i = _start; i < lnCount; i++) {
      let ln = t.strings.lines[i];
      if (ln.jsString ||  ln.filtered[0] == ';')
        continue;
      const wrd1 = ln.readNextWord();
      let condComp = t.getConditionalComp(wrd1);
      if (ln.inMacroCondition || (ln.inMacroBody && condComp))
        continue;
      let found;
      if (condComp) {
          condComp.line = i;
          switch (condComp.type) {
            case 'start':
              condComp.ln = ln;
              t.condCompLst.push({start:condComp});
              lst.push({cond:i});
            break;
            case 'mid':
              found = false;
              for (let j = t.condCompLst.length-1; j >= 0; j--) {
                if (t.condCompLst[j].start.type == 'start' && !t.condCompLst[j].end) {
                  if (t.condCompLst[j].mid) {
                    ln.Failed("multiple ELSE statements");
                    this.stopGlobalCompilation = true;
                    return [];
                  }
                  found = true;
                  condComp.ln = ln;
                  t.condCompLst[j].mid = condComp;
                  break;
                }
              }
              if (!found) {
                ln.Failed("can't find block start related to this line");
                this.stopGlobalCompilation = true;
                return [];
              }
            break;
            case 'end':
              found = false;
              for (let j = t.condCompLst.length-1; j >= 0; j--) {
                if (t.condCompLst[j].start.type == 'start' && !t.condCompLst[j].end) {
                  found = true;
                  condComp.ln = ln;
                  t.condCompLst[j].end = condComp;
                  break;
                }
              }
              if (!found) {
                ln.Failed("can't find block start related to this line");
                this.stopGlobalCompilation = true;
                return [];
              }
            break;
          }
          continue;
      }
      const wrd2 = ln.readNextWord();
      if (wrd2 == "EQU" || wrd2 == "=") {
        if (ASSEMBLER_CONFIG.no_space_before_EQU) {
          if (ln.isSpace(ln.text[0])) { // ln.text, not ln.filtered because filtered already removed heading spaces
            ln.Failed("found space at the beginning of the line, but 'no_space_before_EQU' option is set in config.js.");
            this.stopGlobalCompilation = true;
            return [];
          }
        }
        ln.isInstr = false;
        lst.push({ln:ln, w:wrd1, v:i, ofs:ln.ofs, cond:-1});
        t.condCompLst.push({start:{type:'equ',w:wrd1, v:i, ofs:ln.ofs, cond:-1}, end:{type:'equ'}});
      }
    }
    
    return lst;
  }



  // EQU using the address of a label, or the current address, e.g:
  // LAST equ buffer+100
  // SIZE equ *-table
  // The addresses are not known yet, so the name is replaced by its expression wherever it is used
  process_labelEQU() {
    let t = this;
    if (t.unresolvedEQU.length == 0) return;
    const labels = {};
    for (const ln of t.strings.lines)
      if (ln.isLabel && ln.filtered && ln.filtered[0] != '.') labels[t.removeSemiColumn(ln.filtered.trim().split(/\s/)[0]).toUpperCase()] = true;
    let list = t.unresolvedEQU, count;
    do { // an EQU can use another one
      count = list.length;
      list = list.filter(e => {
        let usesLabel = false;
        let expr = e.ln.filtered.substring(e.ofs).trim();
        let here = null;
        expr = expr.replace(/(^|[-+*\/(&|~])\s*\*(?!\*)/g, (all, before) => {
          here = here || '__HERE_' + e.ln.finalLine;
          usesLabel = true;
          return before + here;
        });
        for (const name of expr.replace(/\$[0-9A-F]+/g, '').match(/[A-Z_@.][\w@.]*/g) || []) {
          if (name == here) continue;
          if (labels[name]) { usesLabel = true; continue; }
          const other = t.labelEQU.find(o => o.name == name);
          if (other) { usesLabel = true; expr = t.replaceEQUName(expr, other); continue; }
          if (!t.constants.some(c => c.name == name)) return true; // unknown
        }
        if (!usesLabel) return true;
        const escaped = e.name.replace(/[^\w]/g, '\\$&');
        t.labelEQU.push({name: e.name, expr: expr, regExp: new RegExp('(?<![\\w.@$])' + escaped + '(?![\\w@])', 'g'), line: e.ln.line, path: e.ln.path});
        if (here) { // this line becomes a label
          e.ln.text = e.ln.filtered = here + ':';
          e.ln.isLabel = true;
        } else e.ln.makeComment();
        return false;
      });
    } while (list.length && list.length != count);
    for (const e of list) { // real errors
      e.ln.ofs = e.ofs;
      e.ln.readNextNumber(PARSE_FAIL_ERROR);
    }
  }

  replaceEQUName(_str, _equ) {
    return replaceOutsideQuotes(_str, _equ.regExp, (all, ofs, str) => {
      const before = str.substring(0, ofs).trim().slice(-1), after = str.substring(ofs + all.length).trim()[0];
      const simple = !/[-+*\/&|~<>%]/.test(_equ.expr) || (!/[*\/&|~%<>-]/.test(before) && !/[*\/&|%<>]/.test(after || ''));
      return simple ? _equ.expr : '(' + _equ.expr + ')';
    });
  }

  replace_labelEQU() {
    let t = this;
    if (t.labelEQU.length == 0) return;
    for (const ln of t.strings.lines) {
      if (ln.jsString || ln.isLabel || !ln.filtered || ln.filtered[0] == ';' || ln.filtered.indexOf('>JS') >= 0) continue;
      for (const e of t.labelEQU) {
        if (ln.filtered.indexOf(e.name) >= 0) ln.filtered = t.replaceEQUName(ln.filtered, e);
      }
    }
  }

  process_EQU(_equlst) {
  // t.condCompLst[]
  // ==> .processed : already done, don't re-process
  // entries are: {.start, .mid, .end} .mid is optional, handling 'ELSE' statements
  // each entry contains:
  // ==> .line : line index in CODEPARSER.strings.lines
  // ==> .type : 'equ','start', 'mid' or 'end'
  // ==> .f: function to execute to evaluate 'start' condition
    let t = this;
    _equlst = t.condCompLst;
    let allDone = true;
    const lnCount = _equlst.length;
    for (let i = 0; i < lnCount; i++) {
      let e = _equlst[i];
      if (e.processed)
        continue;
      if (e.start == null) {
        if (e.ln) {
          e.ln.Failed("error defining constant in conditional block");
          return;
        }
      }
      switch (e.start.type) {
        case 'equ': {
          let ln = t.strings.lines[e.start.v];
          let discard = true;
          if (ln.text[0] == ';' && ln.text[1] == '@')
            discard = false; // line may have been discarded by process_conditionalComp just above
          if (discard) { 
            ln.ofs = e.start.ofs;
            const value = ln.readNextNumber(PARSE_FAIL_OK);
            if (!isNaN(value)) {
              t.addConstant(ln, e.start.w, value);
              e.processed = true;
            } else if (t.lastPass) {
              t.unresolvedEQU.push({ln:ln, name:e.start.w, ofs:e.start.ofs}); // see process_labelEQU()
              e.processed = true;
            } else allDone = false;
          }
        }
        break;
        case 'start': {
          //console.log("eval: " + t.strings.lines[e.start.line].filtered);
          e.processed = true;
          let sln = t.strings.lines[e.start.line];
          let conditionCode = e.start.f(sln);
          let needDiscard, startDiscard, endDiscard;
          if (conditionCode == 1) {
            if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log("condition " + sln.filtered + " ==> true");
            needDiscard = false;
            if (e.mid) {
              needDiscard = true;
              startDiscard = e.mid.line + 1;
              endDiscard = e.end.line;
            }
          } else if (conditionCode == 2) {
              if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log("condition " + sln.filtered + " ==> false");
              needDiscard = true;
              startDiscard = e.start.line + 1;
              endDiscard = e.end.line;
              if (e.mid) {
                endDiscard = e.mid.line;
              }
          } else if (conditionCode == 3) { // can't process yet, try later
            if (ASSEMBLER_CONFIG.log_conditional_blocks) console.log("condition " + sln.filtered + " ==> undefined");
            e.processed = false;
            continue;
          } else {
            ln.Failed("internal error: could not evaluate contition code.");
            continue;
          }
          if (needDiscard) {
            for (let k = 0; k < lnCount; k++) {
              if (_equlst[k].start.line >= startDiscard && _equlst[k].start.line < endDiscard) {
                _equlst[k].processed = true;
             //console.log("--> discarding: " + t.strings.lines[_equlst[k].start.line].filtered);
                t.strings.lines[_equlst[k].start.line].makeComment();
                t.strings.lines[_equlst[k].end.line].makeComment();
                if (_equlst[k].mid) {
                  t.strings.lines[_equlst[k].mid.line].makeComment();
                }
              }
            }

          //   console.log("--> discarding from: " + (startDiscard-1) + "(" + t.strings.lines[startDiscard-1].filtered + ")" + ", " + t.strings.lines[startDiscard-1].getFileLineStr());
          //   console.log("--> discarding first " + startDiscard + "(" + t.strings.lines[startDiscard].filtered + ")");
            while (startDiscard < endDiscard) {
             //console.log("--> discarding: " + t.strings.lines[startDiscard].filtered);
              t.strings.lines[startDiscard].makeComment();
              startDiscard++;
            }
          }
          t.strings.lines[e.start.line].makeComment();
          if (e.end == null) {
            let foundLn = null;
            if (e.start.line != null)
              foundLn = t.strings.lines[e.start.line];
            if (foundLn == null)
              foundLn = e.ln;
            if (foundLn)
              foundLn.Failed("can't find the end of the conditional block");
            else
              main_Alert("can't find the end of a conditional block");
            return true;
          }
          t.strings.lines[e.end.line].makeComment();
          if (e.mid) t.strings.lines[e.mid.line].makeComment();
        }
        break;
        default:
          main_Alert("bad EQU/IFD start type. No further info sorry. Contact Soundy");
          debugger;
        break;
      }
    }
    return allDone;
  }

  process_rs() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let i = 0; i < lnCount; i++) {
      let ln = t.strings.lines[i];

      const wrd = ln.readNextWord();
      if (wrd == "RSRESET") {
        ln.isInstr = false;
        t.rsOffset = 0;
        continue;
      }

      let rsIndex = indexOfSingleWord('RS.B', ln.filtered);
      if (rsIndex < 0) rsIndex = indexOfSingleWord('RS.W', ln.filtered);
      if (rsIndex < 0) rsIndex = indexOfSingleWord('RS.L', ln.filtered);
      if (rsIndex >= 0) {
        ln.isInstr = false;
        let rsSize = 0;
        switch (ln.filtered[rsIndex + 3]) {
          case 'B': rsSize = 1; break;
          case 'W': rsSize = 2; break;
          case 'L': rsSize = 4; break;
            break;
          default:
            ln.Failed("expecting 'b', 'w' or 'l' after 'rs.'");
            return false;
        }

        if (rsSize > 0) {
          ln.ofs = rsIndex + 4;
          ln.skipSpaces();
          const found = ln.readNextNumber(PARSE_FAIL_ERROR);
          if (found != NaN) {
            ln.ofs = 0;
            let name = ln.readNextWord();
            if (name == 'RS.B' || name == 'RS.W' || name == 'RS.L')
              return ln.Failed("'rs.x:' bad name. Please write rs.x label and value on the same line");
            name = "";
            let ofs = 0;
            while (ln.text[ofs] == ' ' || ln.text[ofs] == '\t') ofs++;
            while (ln.text[ofs] != ' ' && ln.text[ofs] != '\t' && ln.text[ofs] != '\n') name += ln.text[ofs++];
            t.addConstant(ln, name, t.rsOffset);
            t.rsOffset += found * rsSize;
            continue;
          }
        }
      }
    }
  }

  process_JS() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let i = 0; i < lnCount; i++) {
      let ln = t.strings.lines[i];
      let jsIn = ln.filtered.indexOf('>JS');
      if (jsIn >= 0) {
        jsIn += 4;
        ln.jsString = '';
        while (jsIn < ln.filtered.length) {
          ln.jsString += ln.filtered[jsIn];
          jsIn++;
        }

        t.translateJS(ln);
        ln.filtered = ln.jsString;
        ln.isInstr = false;
      }
    }
  }

  // JavaScript of a ;>JS line: d0.w, label("name"), print()... are replaced by what they mean
  translateJS(ln) {
    let t = this;
    for (let rr = 0; rr <= 7; rr++) {
      ln.jsString = ln.jsString.replaceAll("lock(d"+rr,"lock('d"+rr+"'");
      ln.jsString = ln.jsString.replaceAll("lock(D"+rr,"lock('d"+rr+"'");
      ln.jsString = ln.jsString.replaceAll("lock(a"+rr,"lock('a"+rr+"'");
      ln.jsString = ln.jsString.replaceAll("lock(A"+rr,"lock('a"+rr+"'");

      ln.jsString = ln.jsString.replaceAll("d"+rr+".ub","(regs.d["+rr+"]&0xff)");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".uw","(regs.d["+rr+"]&0xffff)");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".ul","regs.d["+rr+"]");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".uh","((regs.d["+rr+"]>>>16)&0xffff)");

      ln.jsString = ln.jsString.replaceAll("d"+rr+".b","TOOLS.toInt8(regs.d["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".w","TOOLS.toInt16(regs.d["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".l","TOOLS.toInt32(regs.d["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".h","TOOLS.toInt16((regs.d["+rr+"]>>16)&0xffff)");

      ln.jsString = ln.jsString.replaceAll("d"+rr+".ib","TOOLS.toInt8(regs.d["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".iw","TOOLS.toInt16(regs.d["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".il","TOOLS.toInt32(regs.d["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("d"+rr+".ih","TOOLS.toInt16((regs.d["+rr+"]>>16)&0xffff)");

      ln.jsString = ln.jsString.replaceAll("a"+rr+".ub","(regs.a["+rr+"]&0xff)");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".uw","(regs.a["+rr+"]&0xffff)");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".ul","regs.a["+rr+"]");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".uh","((regs.a["+rr+"]>>>16)&0xffff)");

      ln.jsString = ln.jsString.replaceAll("a"+rr+".b","TOOLS.toInt8(regs.a["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".w","TOOLS.toInt16(regs.a["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".l","TOOLS.toInt32(regs.a["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".h","TOOLS.toInt16((regs.a["+rr+"]>>16)&0xffff)");

      ln.jsString = ln.jsString.replaceAll("a"+rr+".ib","TOOLS.toInt8(regs.a["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".iw","TOOLS.toInt16(regs.a["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".il","TOOLS.toInt32(regs.a["+rr+"])");
      ln.jsString = ln.jsString.replaceAll("a"+rr+".ih","TOOLS.toInt16((regs.a["+rr+"]>>16)&0xffff)");
    }
    ln.jsString = ln.jsString.replaceAll("label(\"","TOOLS.getLabelAdrs(\"");
    ln.jsString = ln.jsString.replaceAll("label('","TOOLS.getLabelAdrs('");
    ln.jsString = ln.jsString.replaceAll("const(\"","TOOLS.getConstValue(\"");
    ln.jsString = ln.jsString.replaceAll("const('","TOOLS.getConstValue('");
    ln.jsString = ln.jsString.replaceAll("variable(","TOOLS.getVariable(");
    ln.jsString = ln.jsString.replaceAll("setram(","MACHINE.setRAMValue(");
    ln.jsString = ln.jsString.replaceAll("getram(","MACHINE.getRAMValue(");
    ln.jsString = ln.jsString.replaceAll("print(","DEBUGGER_LOG(");
    ln.jsString = ln.jsString.replaceAll("struct(","TOOLS.getStructField(");
    ln.jsString = ln.jsString.replaceAll("limitRead(", "TOOLS.limitRead(");
    ln.jsString = ln.jsString.replaceAll("freeRead(", "TOOLS.freeRead(");
    ln.jsString = ln.jsString.replaceAll("limitWrite(", "TOOLS.limitWrite(");
    ln.jsString = ln.jsString.replaceAll("freeWrite(", "TOOLS.freeWrite(");
    ln.jsString = ln.jsString.replace(/(?<![.\w])(un)?protect\(/g, "TOOLS.$1protect(");
    
    for (let rr = 0; rr < t.constants.length; rr++) {
      const ind = ln.jsString.indexOf(t.constants[rr].name);
      if (ind >= 0) {
        let replace = true;
        if (ind > 0) {
          switch (ln.jsString[ind-1]) {
            case '"':
            case "'":
            case ".":
              replace = false;
            break;
            default:
            break;
          }
        }
        if (replace)
          ln.jsString = ln.jsString.replaceAll(t.constants[rr].name, t.constants[rr].value);
      }
    }
  }

  process_conditionalComp(_jutThisLineIndex = -1) {
    let t = this;
    const lnCount = t.strings.lines.length;
    let contitionCode = 0; // 0 : outside block. 1: inside accepted block, 2: inside discarded block
    const setTrue = ' ==> true';
    const setFalse = ' ==> false';
    let startIndex = 0;
    if (_jutThisLineIndex >= 0)
      startIndex = _jutThisLineIndex;
    for (let i = startIndex; i < lnCount; i++) {
      let ln = t.strings.lines[i];
      ln.ofs = 0;
      let w = ln.readNextWord();
      if (contitionCode > 0) {
        if (w == 'ELSE') {
          if (contitionCode == 1) contitionCode = 2;
          else contitionCode = 1;
          ln.isInstr = false;
        }
        if ((w == 'ENDC') || (w == 'ENDIF')) {
          ln.isInstr = false;
          contitionCode = 0;
          if (_jutThisLineIndex >= 0) 
            return;
        }
        else {
          if (contitionCode == 2) {
            t.filtered = t.filtered.replaceAll(">JS", ">-JS");
            t.text = t.text.replaceAll(">JS", ">-JS");
            ln.text = ';@DISCARDED: ';//'; ' + ln.text;
            ln.filtered = ';@DISCARDED: ';//'; ' + ln.filtered;
            ln.isInstr = false;
            ln.jsString = null;
            //ln.filtered = ln.filtered.replace('>JS', '<--');
          }
        }
        continue;
      }
      const cond = t.getConditionalComp(w);
      if (cond) {
          ln.isInstr = false;
          contitionCode = cond.f(ln);
          if (contitionCode == 1)
            ln.text += setTrue;
          else
            ln.text += setFalse;
      }
    }
  }

  // Recognizes PC-relative arguments: label(pc) label(pc,Xn) (label,pc) (label,pc,Xn)
  // Only the label (or the expression) is kept in _arg.str, the rest is described by: 
  // ==> .pcRel : true
  // ==> .indReg, .indTab, .indInd, .indLong : index register, if any
  // returns false in case of error
  decodePCArg(_arg, _l, _isDest) {
    const str = _arg.str;
    if (str[0] == '#' || str.indexOf('PC') < 0)
      return true;
    let expr, index;
    let m = str.match(/^(.*)\(PC(?:,([^,()]+))?\)$/);
    if (m && m[1][m[1].length-1] != ',') {
      expr = m[1];
      index = m[2];
    } else {
      m = str.match(/^\((.+),PC(?:,([^,()]+))?\)$/);
      if (!m) return true;
      expr = m[1];
      index = m[2];
    }

    if (index) {
      if (index == 'SP' || index.startsWith('SP.')) index = 'A7' + index.substring(2);
      const reg = index.match(/^([AD][0-7])(\.[WL])?$/);
      if (!reg) {
        _l.Failed("wrong index register: " + index);
        return false;
      }
      const r = registerFromName(reg[1]);
      _arg.indReg = reg[1];
      _arg.indTab = r.tab;
      _arg.indInd = r.ind;
      _arg.indLong = (reg[2] == '.L');
    }
    if (_l.path != 'disassembly' && (expr == '' || !isNaN(_l.parseJSNumber(expr, 0, false)))) {
      _l.Failed("PC-relative addressing needs a label: instructions may not have the same size on the real machine, so a number can't be used here");
      return false;
    }
    if (_isDest) {
      _l.Failed("PC-relative addressing is read only on 68000, it can't be used as a destination");
      return false;
    }
    _arg.pcRel = true;
    _arg.str = expr;
    return true;
  }

  // tells if this argument is written by the instruction (or not supported by it), so that it can't be PC-relative
  isPCArgForbidden(_l, _isArg2) {
    switch (_l.instr) {
      case 'JMP': case 'JSR': case 'PEA': case 'BTST': return false;
    }
    if (this.isRelativeBranch(_l.instr)) return false; // branches: always relative
    return _isArg2 || !_l.arg2;
  }

  isRelativeBranch(_instr) {
    return /^(B|DB)(RA|SR|F|HI|LS|CS|CC|NE|EQ|VC|VS|PL|MI|GE|LT|GT|LE)$|^DBT$/.test(_instr);
  }

  decodeArg(_arg, _l, _lastChance = false, _isArg1 = false) {
    if (_l.text.includes("COMPILER_DEBUG_ARGS")) debugger;
    const codeAddressCount = PARSEJSNUMBER_CODEADDRESS_COUNT;
    this.decodeArgContent(_arg, _l, _lastChance, _isArg1);
    if (PARSEJSNUMBER_CODEADDRESS_COUNT != codeAddressCount)
      _l.usesCodeAddress = true; // has to be decoded again when the final addresses are known
  }

  decodeArgContent(_arg, _l, _lastChance, _isArg1) {
    _arg.isLabelIndex = NaN;

    if (_arg.str == 'CCR' || _arg.str == 'SR' || _arg.str == 'USP') {
      _arg.type = _arg.str.toLowerCase();
      if (_arg.type == 'usp') _l.instrSize = 4;
      return;
    }

    let isMovem = false;
    if (_l && _l.instr && _l.instr == "MOVEM") {
      isMovem = true;
    }

    let parenthesis = _arg.str.lastIndexOf('(');
    let r = 0;
    let processed = false;
    _arg.predecrement = false;
    _arg.postincrement = false;
    _arg.disp = null;

    // determine if number as an expression with parenthesis or indirect addressing
    if (_arg.str[r] == '#') {
      // NOTE: having '#' and '(' in the same argument is possible,
      // it's just that '(' does not refer to indirect adressing. 
      // example: #(320-FONT32_W)/8 contains both.
      parenthesis = -1; // discard indirect adressing
      if (isMovem)
        return _l.Failed("MOVEM argument containing '#', I'm confused");
    }

    // CASE 1: INDIRECT ADSRESSING --> register between parenthesis
    if (parenthesis >= 0) {
      if (_arg.str[parenthesis+1] != 'A') 
        parenthesis = -1;
      else if ((_arg.str[parenthesis+2] < '0') || (_arg.str[parenthesis+2] > '7'))
        parenthesis = -1;
    }
    if (parenthesis >= 0) {
      _arg.type = 'ind';
      // check if displacement before
      let found = _l.readNextNumber(PARSE_FAIL_OK);
      if (!isNaN(found)) {
        r = _l.lastFoundNumberIndex;
        _arg.disp = Math.floor(found);
        if (_arg.disp > 0)
          _arg.disp = castWord(_arg.disp);
        if (_arg.disp > 32767 || _arg.disp < -32767) {
          return _l.Failed("displacement is limited to signed 16 bits, value: " + _arg.disp);
        }
        processed = true;
      }
      r = skipSpaces(r, _arg.str);

      // check predecrement
      if (_arg.str[r] == '-') {
        _arg.predecrement = true;
        r++;
      }
      if (_arg.str[r] != '(') {
        if (!_lastChance) {
          this.lateArgs.push({arg:_arg, line:_l, ofs:_l.ofs});
          return;
        }
        return _l.Failed("can't evaluate expression: " + _arg.str);
      }
      // read inside the parenthesis
      r++;
      let reg = readNextRegister(_arg.str, r, true, isMovem, _l);
      if (reg) {
        _arg.reg = reg.reg;
        r = reg.index;
        _arg.tab = reg.tab;
        _arg.ind = reg.ind;
        processed = true;
      }
      if (_arg.str[r] == ',') {
        r++;
        let reg = readNextRegister(_arg.str, r, true, isMovem, _l);
        if (reg) {
          r = reg.index;
        //  if ((_l.instr == 'LEA') || ((_arg.str.charAt(r) == '.') && (_arg.str.charAt(r + 1) == 'W'))) {
            _arg.indReg = reg.reg;
            _arg.indTab = reg.tab;
            _arg.indInd = reg.ind;
            _arg.indLong = (_arg.str[r] == '.' && _arg.str[r + 1] == 'L');
            if (_arg.str[r] == '.') r += 2;
            processed = true;
          //  }
         // else return _l.Failed("expected '.w' after register name");
        } else return _l.Failed("expected register name after ','");
      }
      if (_arg.str[r] == ')') {
        r++;
        if (_arg.str[r] == '+') {
          _arg.postincrement = true;
          r++;
          processed = true;
        }
      }
      if (!processed)
        return _l.Failed('could not parse indirect adressing');
    }

    parenthesis = _arg.str.indexOf('(');

    while (r < _arg.str.length) {
      let reg = readNextRegister(_arg.str, r, false, isMovem, _l);
      if (reg) {
        _arg.type = 'reg';
        if (isMovem) {
          if (!_arg.movem)
            _arg.movem = [];
          _arg.movem.push({ reg: reg.reg, tab: reg.tab, ind: reg.ind });
          r = reg.index;
          while (r < _arg.str.length) {
            let op = 0;
            switch (_arg.str[r]) {
              case '-': op = 1; r++; break;
              case '/': op = 2; r++; break;
              default: return _l.Failed("could not parse movem arg, expected '-' or '/' after register"); break;
            }
            reg = readNextRegister(_arg.str, r, false, isMovem, _l);
            if (!reg)
              return _l.Failed("could not parse movem arg, expected register after '-' or '/'");
            r = reg.index;
            switch (op) {
              case 1: { // add all registers between _arg.movem[_arg.movem.length-1] and reg
                if (_arg.movem.length <= 0) {
                  return _l.Failed("movem syntax error");
                }
                let prev = _arg.movem[_arg.movem.length - 1];
                let rname = prev.reg[0];
                if (rname == 'D' && reg.reg[0] == 'A') { // movem.l d0-a6
                  // finish all D
                  for (let ri = prev.ind + 1; ri <= 7; ri++) {
                    _arg.movem.push({ reg: 'D' + ri, tab: regs.d, ind: ri });
                  }
                  // add A until index reached
                  for (let ri = 0; ri <= reg.ind; ri++) {
                    _arg.movem.push({ reg: 'A' + ri, tab: regs.a, ind: ri });
                  }
                } else {
                  for (let ri = prev.ind + 1; ri <= reg.ind; ri++) {
                    _arg.movem.push({ reg: rname + ri, tab: prev.tab, ind: ri });
                  }
                }
              } 
              break;
              case 2: { // add reg
                _arg.movem.push({ reg: reg.reg, tab: reg.tab, ind: reg.ind });
              } break;
              default: break;
            }
          }
        }
        r = reg.index;
        _arg.reg = reg.reg;
        _arg.tab = reg.tab;
        _arg.ind = reg.ind;
        r = reg.index;
        processed = true;
/*        if (_arg.movem) {
          let msg = "arg:" + _arg.str + ", regs: ";
          for (let i = 0; i < _arg.movem.length; i++) msg += _arg.movem[i].reg + ", "; 
          main_Alert(msg);
        } */
        return;
      }
      if (_arg.str[r] == '#') {
        _arg.type = 'imm';
        let found = _l.parseJSNumber(_arg.str, r + 1, true);
        if (isNaN(found)) {
          PARSEJSNUMBER_ALLOWDCDATA = true;
          found = _l.parseJSNumber(_arg.str, r + 1, true); // maybe an expression using labels of the code section
          PARSEJSNUMBER_ALLOWDCDATA = false;
        }
        if (!isNaN(found)) {
          _arg.value = Math.floor(found)
          processed = true;
        } else {

          if (_arg.type == 'imm') {
            if  (_lastChance) {
              // try further below, maybe it's a label
            }
            else {
              this.lateArgs.push({arg:_arg, line:_l, ofs:_l.ofs});
              return;
            }
          }
          _arg.isLabelIndex = NaN;
          found = readNextLabel(_arg.str, r + 1, _l);
          if (found && found.index < _arg.str.length) found = null; // expression that can't be evaluated
          if (found) {
            _arg.isLabelIndex = found.num;
            _arg.isImmLabel = true;
            _arg.type = 'labl';
            processed = true;
          } else {
            found = readNextConstant(_arg.str, r + 1);
            if (found) {
              _arg.value = Math.floor(found.num);
              processed = true;
            } else {
              return _l.Failed("can't interpret value after '#'");
            }
          }
        }
        if (found)
          r = found.index;
        return;
      }
      _arg.isLabelIndex = NaN;
      let found = null;
      if (r == 0) { // label alone: label, (label), label.w or label.l. Anything else is an expression, see below
        const alone = _arg.str.match(/^\(?([^()+\-*\/<>&|^~! ]+?)\)?(\.[WL])?$/);
        if (alone) found = readNextLabel(alone[1], 0, _l);
      }
      if (found) {
        _arg.isLabelIndex = found.num;
        _arg.type = 'labl';
        processed = true;
        return;
      }
      r++;
    }

    if (!processed) {
      PARSEJSNUMBER_ALLOWDCDATA = true;
      let isconst = _l.parseJSNumber(_arg.str, 0, true);
      PARSEJSNUMBER_ALLOWDCDATA = false;
      if (isNaN(isconst)) {
        if (!_lastChance) this.lateArgs.push({arg:_arg, line:_l});
      }
      else {
        isconst = Math.floor(isconst);
        if (_isArg1) {
          _l.updateImmunityflag();
          if ((_l.instr != "LEA") && !/\.[WL]$/.test(_arg.str) && (_l.arg2) && (!_l.isErrorImmune) && (isconst < M68K_VECTORS_ZONE_SIZE)) {
            let doError = true;
            if (FX_INFO && FX_INFO.platform) {
              switch (FX_INFO.platform) {
                  case "OCS" : break;
                  case "ST" : 
                  case "STE" :
                  if (ST_isVectorAdrs(isconst))
                    doError = false;
                  break;
              }
            }
            if (doError && _l.path != 'disassembly') {
              this.stopGlobalCompilation = true;
              return _l.Failed("arg1 is an address, missing '#' ?. Add 'M68KWB_NOERROR' in this line's comments to disable this error");
            }
          }
        }
        _arg.type = 'adrs';
        _arg.value = isconst;
        return;
      }
    }
  }

  process_oneLineInstr(ln) {
    if (ln.isMacroDef) {
      return;
    }
    let t = this;
    // read instruction
    let instr = ln.readNextWord();
    ln.skipSpaces();
    if (instr.length > 0) {
      if (instr == "EVEN") {
        ln.isInstr = false;
        ln.instr = null;
      } else {
        ln.isInstr = true;
        ln.instr = instr;
      }
      ln.instrSize = 2; // default size is word
      // get instruction size
      let defaultSizeUsed = true;
      if (instr.length > 2) {
        if (instr[instr.length - 2] == '.') {
          const s = instr[instr.length - 1];
          let validMoveQSize = true; // no size is valid
          let validSccSize = true; // no size is valid
          switch (s) {
            case 'S':
            case 'B': ln.instrSize = 1; validSccSize = true; validMoveQSize = false; break;
            case 'W': ln.instrSize = 2; validSccSize = false; validMoveQSize = false; break;
            case 'L': ln.instrSize = 4; validSccSize = false; validMoveQSize = true; break;
            default: ln.Failed("can't parse instruction size, expected '.b', '.w' or '.l'"); return false;
          }
          defaultSizeUsed = false;
          ln.instr = instr.substring(0, instr.length - 2);
          if (ln.instr == "MOVEQ" && !validMoveQSize)
            ln.Failed("moveq is long only, no .w or .b");
          if (!validSccSize) {
            switch (ln.instr) {
              case 'SEQ':
              case 'SNE':
              case 'SPL':
              case 'SMI':
              case 'SVC':
              case 'SVS':
              case 'ST':
              case 'SF':
              case 'SCC':
              case 'SCS':
              case 'SHI':
              case 'SLS':
              case 'SGE':
              case 'SGT':
              case 'SLE':
              case 'SLT':          
                    ln.Failed("Scc (set according to condition cc) is .b only");
                break;
              default: break;
            }
          }
        }
      }
      switch (ln.instr) {
        case "BLO" : ln.instr = "BCS"; ln.filtered.replace("BLO", "BCS"); break; 
        case "BHS" : ln.instr = "BCC"; ln.filtered.replace("BHS", "BCC");  break; 
      }
      // read args
      let ofsBeforeArg1 = ln.ofs;
      let arg1 = ln.readArg();
      if (arg1 == "READARG-ERROR") {
        t.stopGlobalCompilation = true;
        return;
      }
      let ofsAfterArg1 = ln.ofs;
      ln.ofs = ofsAfterArg1;
      ln.skipNextComa();
      let ofsBeforeArg2 = ln.ofs;
      let arg2 = ln.readArg();
      if (arg2 == "READARG-ERROR") {
        t.stopGlobalCompilation = true;
        return;
      }
      let ofsAfterArg2 = ln.ofs;
      if (ln.instr == "PEA" || ln.instr == "LINK")
        ln.intentionallyWritingToStack = true;
      if (arg1.length > 0) ln.arg1 = { str: arg1 };
      if (arg2.length > 0) ln.arg2 = { str: arg2 };

      if (ln.arg1 && !t.decodePCArg(ln.arg1, ln, t.isPCArgForbidden(ln, false))) return;
      if (ln.arg2 && !t.decodePCArg(ln.arg2, ln, t.isPCArgForbidden(ln, true))) return;

      if (arg1.length > 0) {
        ln.ofs = ofsBeforeArg1;
        if (ln.text.includes("COMPILER_DEBUG_ARG1")) debugger;
        t.decodeArg(ln.arg1, ln, false, true);
        if (t.stopGlobalCompilation) return;
      }

      if (arg2.length > 0) {
        ln.ofs = ofsBeforeArg2;
        if (ln.text.includes("COMPILER_DEBUG_ARG2")) debugger;
        t.decodeArg(ln.arg2, ln);
        if (ln.arg2.reg == "A7") {
            ln.intentionallyWritingToStack = true;  
        }
      } else if (arg1.length > 0 && ln.arg1.reg == "A7") {
        ln.intentionallyWritingToStack = true; // clr.w -(sp), st -(sp), etc.
      }
      ln.ofs = ofsAfterArg2;
      if (ln.arg1 && ln.arg2 && ln.arg1.type == 'imm' && ln.arg1.value === 1 && /^(AS|LS|RO|ROX)[LR]$/.test(ln.instr) && asmbl_isEffectiveAddress(ln.arg2)) {
        ln.arg1 = ln.arg2; // asl.w #1,(a0) is another way of writing asl.w (a0)
        delete ln.arg2;
      }
      if (defaultSizeUsed) {
        switch (ln.instr) {
          case 'BTST':
          case 'BSET':
          case 'BCLR':
          case 'BCHG':
                if (asmbl_argIsDataReg(ln.arg2)) ln.instrSize = 4;
            else if (asmbl_isEffectiveAddress(ln.arg2) || (ln.instr == 'BTST' && ln.arg2.type == 'imm')) ln.instrSize = 1;
            else ln.Failed(ln.instr + " : can't guess expected instruction size, destination does not seem to be a data register or an effctive address. Please use .b or .l");
          break;
          default: break;
        }
      }
    }
  }

  process_instr() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let ln = t.strings.lines[lnIt];
      /*
      let index = indexOfSingleWord('ASSEMBLY_ERROR', ln.filtered);
      if (index >=0) {
        let index2 = ln.filtered.indexOf(';');
        if (index2 <0 || index2 > index) {
          ln.isInstr = false;
          ln.Failed(ln.text);
          t.stopGlobalCompilation = true;
          return false;  
        }
      }
      */
      if (!ln.isInstr)
        continue;
      ln.isInstr = false;
      if (ln.jsString)
        continue;
      if (ln.isLabel)
        continue;
      t.process_oneLineInstr(ln);
      if (t.stopGlobalCompilation) return false;
    }
  }

  process_banchLabels(_final = false) {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let line = t.strings.lines[lnIt];
      if (!line.isInstr)
        continue;
      if (line.isMacroDef)
        continue;
      let _label = null;
      switch (line.instr) {
        case 'BHI':
        case 'BLS':
        case 'BCS':
        case 'BCC':
        case 'BNE':
        case 'BEQ':
        case 'BVC':
        case 'BVS':
        case 'BPL':
        case 'BMI':
        case 'BGE':
        case 'BLT':
        case 'BGT':
        case 'BLE':
        case 'BSR':
        case 'BRA':
        case 'JSR':
        case 'JMP':
          line.isBranchInstr = true;
          _label = line.arg1.str;
          break;
        case 'DBF':
        case 'DBRA':
        case 'DBT':
        case 'DBHI':
        case 'DBLS':
        case 'DBCS':
        case 'DBCC':
        case 'DBNE':
        case 'DBEQ':
        case 'DBVC':
        case 'DBVS':
        case 'DBPL':
        case 'DBMI':
        case 'DBGE':
        case 'DBLT':
        case 'DBGT':
        case 'DBLE':
          line.isBranchInstr = true;
          _label = line.arg2.str;
        break;
        default: continue;
      }
      line.branchIP = -1;
      line.branchLineIndex = null;
      const isJump = (line.instr == 'JMP' || line.instr == 'JSR');
      if (_label && isJump) _label = _label.replace(/^\((.+)\)(\.[WL])$/, '$1').replace(/\.[WL]$/, ''); // jmp label.l
      if (_label) {
        let nearIndex = NaN;
        let nearDist = 100000;
        for (let j = 0; j < t.labels.length; j++) {
          const l = t.labels[j].label.toUpperCase();
          if (l == _label) {
            let eligible = true;
            if (_label[0] == '.') {
              if (t.labels[j].index < lnIt) { // destination label is before branch
                for (let k = j + 1; k < t.labels.length; k++) {
                  if (t.labels[k].index >= lnIt)
                    break;
                  if (t.labels[k].label[0] != '.') {
                    eligible = false;
                    break;
                  }
                }
              } else {
                for (let k = j - 1; k >= 0; k--) {
                  if (t.labels[k].index <= lnIt)
                    break;
                  if (t.labels[k].label[0] != '.') {
                    eligible = false;
                    break;
                  }
                }
              }
            }
            if (eligible) {
              let delta = Math.abs(t.labels[j].index - lnIt);
              if (delta < nearDist) {
                nearDist = delta;
                nearIndex = j;
              }
            }
          }
        }
        line.branchAx = NaN;
        line.branchIndirect = null;
        if (isNaN(nearIndex)) {
          if (isJump && t.solveIndirectJump(line, line.arg1)) {
          }
          else if (isJump && line.arg1.type == 'adrs' && !isNaN(line.arg1.value))
            line.branchIP = line.arg1.value; // jmp label+4, jsr $1000.w
          else {
            let allLabels = "\n\nKnown labels:\n";
            for (let j = 0; j < t.labels.length; j++) {
              const l = t.labels[j].label.toUpperCase();
              allLabels += l + '\n';
            }
    
            line.Failed("could not solve branch, label not found: " + _label);// + allLabels);
            return;
          }
        }
        else {
          const labelIP  = t.labels[nearIndex].codeSectionOfs;
          if (!isNaN(labelIP) && typeof labelIP != 'undefined')
            line.branchIP = labelIP;
          line.branchLineIndex = t.labels[nearIndex].index;
          if (ASSEMBLER_CONFIG.check_branch_size) {
            if (line.branchIP != -1 && line.instrSize < 2) {
              const jumpLen = line.branchIP-line.codeSectionOfs;
              if (_final && !isNaN(jumpLen) && (jumpLen < -126 || jumpLen > 129)) {
                line.Failed("Branch destination is too far, don't use short branch");
                return;
              }
            }  
          }
        }
        if (_final && line.branchIP == -1 && isNaN(line.branchAx) && (line.branchIndirect == null)) {
          line.Failed("can't find jump destination label");
          return;
        }
      }
    }
  }

  
  getLabelCodeSectionOffset(_name, canFail = false) {
    let t = this;
    _name = _name.toUpperCase();
    const len = t.labels.length;
    for (let k = 0; k < len; k++) {
      const lb = t.labels[k];
      if (lb.label.toUpperCase() == _name) {
        const ln = t.strings.lines[lb.index];
        if (ln)
          return ln.codeSectionOfs;
        else if (!canFail)
          debugger;
      }
    }
    if (!canFail)
      debugger;
    return -1;
  }

  assertEven(n) {
    if (n % 2 == 0) return;
    debugger;
  }

  process_lateAsmbl() {
    let t = this;
    for (let i = 0; i < t.lateAsmbl.length; i++) {
      let out = { tab: new Uint8Array(16), ofs: 0 };
      let ln = t.lateAsmbl[i];
      if (ln.arg1) t.decodeArg(ln.arg1, ln, true, true);
      if (this.stopGlobalCompilation) return;
      if (ln.arg2) t.decodeArg(ln.arg2, ln, true);
      let ret = asmbl_go(ln, out);
      if (ret.solveError != null) {
        ln.Failed(ret.solveError);
        return;
      }
      else if (out.ofs > 0) {
        let csofs = t.lateAsmbl[i].codeSectionOfs;
        ASMBL_ADRSTOLINE[csofs] = ln.finalLine; // index in CODERPARSER_SINGLETON.strings.lines[]
        let len = out.ofs;
        ln.instrBytes = len;
        let bytes = out.tab;
        if (len & 1) main_Alert("assembly process should output words only");
        for (let c = 0; c < len; c++) {
          CPU_CODE_SECTION[csofs++] = bytes[c];
        }
      }
    }
  }

  // Assembles one line. The result is stored in line.asmBytes, its address is not known yet
  assembleLine(line) {
    let t = this;
    line.asmBytes = null;
    line.asmCount = (line.asmCount || 0) + 1;
    if (!line.isInstr || !line.instr || line.isMacroDef)
      return;
    const firstLabel = t.labelToAddress.length;
    let out = { tab: new Uint8Array(16), ofs: 0 };
    asmbl_go(line, out);
    if (out.ofs & 1) main_Alert("assembly process should output words only");
    if (out.ofs > 0)
      line.asmBytes = out.tab.subarray(0, out.ofs);
    for (let i = firstLabel; i < t.labelToAddress.length; i++)
      t.labelToAddress[i].asmCount = line.asmCount; // see process_assemble: ignore the labels of a previous assembly of the same line
  }

  // Gives an address to everything in the code section: instructions, data and labels.
  // Returns the end of the code section, or -1 in case of error. t.layoutChanged tells if a label moved since the previous call
  process_layout() {
    let t = this;
    const lines = t.strings.lines;
    let ofs = M68K_VECTORS_ZONE_SIZE;
    let waiting = 0; // first line waiting for its address: a label has the address of what follows it
    t.layoutChanged = false;
    const setAddress = (last) => {
      for (; waiting <= last; waiting++) lines[waiting].codeSectionOfs = ofs;
    };
    for (let lnIt = 0; lnIt < lines.length; lnIt++) {
      const line = lines[lnIt];
      if (line.alignCode) {
        setAddress(lnIt);
        ofs += ofs & 1;
      }
      let bytes = 0;
      if (line.inCode) {
        if ((ofs & 1) && !line.incbinData && line.instrSize > 1 && ASSEMBLER_CONFIG.check_dc_align) {
          line.Failed("needs to be aligned on an even address");
          return -1;
        }
        bytes = line.dcBytes;
      } else if (line.jsString) {
        if (!line.isInsideData) bytes = 2;
      } else if (line.asmBytes)
        bytes = line.asmBytes.length;
      if (bytes == 0) continue;
      if (!line.inCode) ofs += ofs & 1; // instructions are always aligned
      setAddress(lnIt);
      ofs += bytes;
      if (ofs > MACHINE.codeSectionEnd - 18) { // 18: see M68K_singleLine
        line.Failed("Can't assemble instruction: Code section is too small. Please increase CPU_CODE_SECTION_BYTES in struct ASSEMBLER_CONFIG found in config.js");
        return -1;
      }
    }
    setAddress(lines.length - 1);
    for (let i = 0; i < t.labels.length; i++) {
      const lab = t.labels[i];
      const adrs = lines[lab.index].codeSectionOfs;
      if (lab.codeSectionOfs != adrs) t.layoutChanged = true;
      lab.codeSectionOfs = adrs;
      if (lab.inCode) lab.dcData = adrs;
    }
    return ofs;
  }

  // decodes again an instruction, when the value of its arguments depends on the address of a label of the code section, e.g: move.w #end-start,d0
  redecodeLine(line) {
    let t = this;
    line.ofs = 0;
    line.arg1 = undefined;
    line.arg2 = undefined;
    t.lateArgs = [];
    t.process_oneLineInstr(line);
    if (!t.stopGlobalCompilation) t.process_lateArgs();
  }

  // sets the destination of a branch that was read from memory, where it is an address instead of a label. See reAssemble()
  solveDisassembledBranch(_line) {
    const isJump = (_line.instr == 'JMP' || _line.instr == 'JSR');
    if (!isJump && !this.isRelativeBranch(_line.instr)) return;
    const arg = _line.instr.startsWith('DB') ? _line.arg2 : _line.arg1;
    _line.isBranchInstr = true;
    _line.branchIP = -1;
    _line.branchAx = NaN;
    _line.branchIndirect = null;
    if (arg.type == 'adrs') _line.branchIP = arg.value;
    else this.solveIndirectJump(_line, arg);
  }

  // jmp and jsr to an address that is in a register: (a0), 4(a0), (a0,d0.w), 4(a0,d0.l)...
  solveIndirectJump(_line, _arg) {
    if (_arg.type != 'ind' || _arg.tab != regs.a) return false;
    if (_arg.predecrement || _arg.postincrement) return false;
    if (_arg.disp || _arg.indReg) _line.branchIndirect = _arg;
    else _line.branchAx = _arg.ind;
    return true;
  }

  // Writes the extension word of a PC-relative argument.
  // _pc: address of this extension word. _tab, _ofs: where to write it
  solvePCRelative(_line, _arg, _pc, _tab, _ofs) {
    const distance = _arg.value - _pc;
    const max = _arg.indReg ? 127 : 32767;
    if (!(distance >= -max-1 && distance <= max)) {
      let msg = "PC-relative: " + _arg.str + " is too far (" + distance + " bytes). The 68000 can reach " + (max+1) + " bytes" + (_arg.indReg ? " with an index register." : ".");
      if (_arg.value >= MACHINE.codeSectionEnd) msg += " This data is stored after the code, because it is declared in a data or bss section.";
      _line.Failed(msg);
      return false;
    }
    if (_arg.indReg) {
      let code = _arg.indInd << 4;
      if (_arg.indTab == regs.a) code |= 0x80;
      if (_arg.indLong) code |= 0x08;
      _tab[_ofs] = code;
    } else _tab[_ofs] = (distance >> 8) & 0xff;
    _tab[_ofs+1] = distance & 0xff;
    return true;
  }

  process_assemble() {
    let t = this;
    const lnCount = t.strings.lines.length;
    if (!ASMBL_ADRSTOLINE) ASMBL_ADRSTOLINE = [];

    // assemble instructions
    t.labelToAddress = [];
    t.lateAsmbl = [];
    for (let lnIt = 0; lnIt < lnCount; lnIt++)
      t.assembleLine(t.strings.lines[lnIt]);

    // give an address to instructions, data and labels.
    // Some arguments are computed from these addresses, and may change the size of their instruction, so this is done until nothing moves
    let codeSectionOfs = t.process_layout();
    for (let pass = 0; codeSectionOfs >= 0 && t.layoutChanged && pass < 20; pass++) {
      for (let lnIt = 0; lnIt < lnCount; lnIt++) {
        const line = t.strings.lines[lnIt];
        if (!line.usesCodeAddress) continue;
        t.redecodeLine(line);
        if (t.stopGlobalCompilation) return -1;
        t.assembleLine(line);
      }
      codeSectionOfs = t.process_layout();
    }
    if (codeSectionOfs < 0) return -1;
    if (t.layoutChanged) {
      CODERPARSER_SINGLETON.Error("can't find a stable address for all the labels");
      return -1;
    }

    // write instructions
    MACHINE.codeDataMap = new Uint8Array(MACHINE.codeSectionEnd);
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let line = t.strings.lines[lnIt];
      const adrs = line.codeSectionOfs;
      if (line.inCode) {
        MACHINE.codeDataMap.fill(1, adrs, adrs + line.dcBytes);
        line.dcAddress = adrs;
        continue;
      }
      if (line.jsString) {
        if (line.isInsideData) continue;
        line.filtered = line.jsString;
        line.assembledIP = adrs;
        ASMBL_ADRSTOLINE[adrs] = line.finalLine;
        CPU_CODE_SECTION[adrs] = 0b01001010; // ILLEGAL OPCODE
        CPU_CODE_SECTION[adrs+1] = 0b11111100;
        line.filtered = 'ILLEGAL';
        line.isInstr = true;
        line.instrBytes = 2;
        line.call = ILLEGAL;
        line.cycles = 0;
        continue;
      }
      if (!line.asmBytes) continue;
      line.assembledIP = adrs;
      ASMBL_ADRSTOLINE[adrs] = line.finalLine; // index in CODERPARSER_SINGLETON.strings.lines[]
      line.instrBytes = line.asmBytes.length;
      for (let c = 0; c < line.asmBytes.length; c++)
        CPU_CODE_SECTION[adrs + c] = line.asmBytes[c];
    }

    // build labels table
    for (let i = 0; i < t.labels.length; i++) {
      let lab = t.labels[i];
      t.labelByName[lab.label] = lab;
    }


    // solve labels addresses
    const tab = t.labelToAddress;
    const tablen = tab.length;
    for (let i = 0; i < tablen; i++) {
      const e = tab[i];
      let l = e.l;
      if (e.asmCount != l.asmCount) continue; // this line was assembled again since
      //console.log(l.instr);
      let wofs = l.codeSectionOfs + 2; // skip opcode (always 2 bytes)      
      wofs += e.dataStart;
      let arg = e.arg;
      if (e.pcRel && arg.type == 'adrs') { // address already known
        if (!t.solvePCRelative(l, arg, wofs, CPU_CODE_SECTION, wofs)) return -1;
        continue;
      }
      let targetOffset = NaN;
      if (!isNaN(arg.isLabelIndex)) {
        const l_label = t.labels[arg.isLabelIndex];
        const l_line = t.strings.lines[l_label.index];
        if (l_label.dcData)
          targetOffset = l_label.dcData;
        else
          targetOffset = l_line.codeSectionOfs;
      }
      else
        targetOffset = t.getLabelCodeSectionOffset(arg.str);
      arg.type = 'adrs';
      arg.value = targetOffset;
      if (e.pcRel) {
        if (!t.solvePCRelative(l, arg, wofs, CPU_CODE_SECTION, wofs)) return -1;
        continue;
      }
      let   offset = targetOffset 
      const isRelativeBranch = l.isBranchInstr && l.instr != 'JMP' && l.instr != 'JSR';
      if (isRelativeBranch) {
        offset -= l.codeSectionOfs + 2; // branches are relative to the address of their opcode + 2
        if (offset < -32768 || offset > 32767) {
          l.Failed("Branch destination is too far, please use JMP or JSR");
          return -1;
        }
        if (e.dataLen == 1 && offset == 0) { // 0 means: 16 bits distance in the next word
          if (l.instr == 'BSR') {
            l.Failed("BSR.S can't call the next instruction, please use BSR.W");
            return -1;
          }
          CPU_CODE_SECTION[l.codeSectionOfs] = 0x4e; // same size and same effect: NOP
          CPU_CODE_SECTION[l.codeSectionOfs + 1] = 0x71;
          continue;
        }
      } else {
        if (arg.isImmLabel)
          arg.isFetchingCodeLabel = true; // #label: the value is the address itself
      }
      const b1 = (offset >> 24) & 0xff;
      const b2 = (offset >> 16) & 0xff;
      const b3 = (offset >> 8) & 0xff;
      const b4 = offset & 0xff;
      if (isRelativeBranch && e.dataLen == 1) {
        wofs--;  // by te branch : offset is stored in opcide
        CPU_CODE_SECTION[wofs++] = b4;
      } else {
        if (e.dataLen > 2) {
          t.assertEven(wofs);
          CPU_CODE_SECTION[wofs++] = b1;
          CPU_CODE_SECTION[wofs++] = b2;
        }
        t.assertEven(wofs);
        CPU_CODE_SECTION[wofs++] = b3;
        CPU_CODE_SECTION[wofs++] = b4;
      }
    }

    // solve labels addresses
    for (let i = 0; i < t.labels.length; i++) {
      let lab = t.labels[i];
      const l = t.strings.lines[lab.index];
      lab.codeSectionOfs = l.codeSectionOfs;
      l.assembledIP = l.codeSectionOfs;
    }

    // solve branches addreses
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      let line = t.strings.lines[lnIt];
      if (line.isBranchInstr) {
        if ((line.branchLineIndex == null) && (line.branchAx == null) && (line.branchIndirect == null)) {
          line.Failed("can't solve branch label");
          return -1;
        }
        else if (line.branchLineIndex)
          line.branchIP = t.strings.lines[line.branchLineIndex].codeSectionOfs;
      }
      if (line.asmBytes && !line.jsString && !line.inCode) M68K_Cycles.setLine(line, line.codeSectionOfs);
    }

    return codeSectionOfs;
  }


  process_executionCallback_oneLine(line) {
    let t = this;
    if (!line.isInstr)
      return;
    if (line.instr) {      
      if (line.instrSize == 1) { // do not allow .b instructions on address registers
        if (line.arg1 && line.arg1.tab == regs.a && line.arg1.type == 'reg') {
          line.Failed("can't use .b instructions when arg1 is an address register");
          return;
        }
        if (line.arg2 && line.arg2.tab == regs.a && line.arg2.type == 'reg') {
          line.Failed("can't use .b instructions when arg2 is an address register");
          return;
        }
      }
      if (line.instrSize < 1 || line.instrSize > 4) line.instrSize = 2;
      line.cycles = 0;

      switch (line.instr) {
        case 'LSL':
        case 'LSR':
        case 'ASL':
        case 'ASR':
        case 'ROL':
        case 'ROR':
        case 'ROXL':
        case 'ROXR':
          if (!line.arg2) {
            if (line.instrSize != 2) {
              line.Failed("single parameter shifts/rotations are word size only, and effective address param only");
              return;
            }
          }
        break;
        default:
        break;
      }

      const special = a => a && (a.type == 'ccr' || a.type == 'sr' || a.type == 'usp') ? a.type : null;
      const from = special(line.arg1), to = special(line.arg2);
      if (from == 'ccr') return line.Failed("MOVE CCR,ea does not exist on the 68000. Use a conditional instruction such as SCS");
      if (from || to) {
        const isAn = a => a.type == 'reg' && a.tab == regs.a;
        if (from == 'usp' || to == 'usp') {
          if (line.instr != 'MOVE' || !isAn(from ? line.arg2 : line.arg1)) return line.Failed("USP can only be used with MOVE An,USP and MOVE USP,An");
          line.call = from ? MOVE_FROM_USP : MOVE_TO_USP;
        } else if (from) {
          if (line.instr != 'MOVE' || line.arg2.type == 'imm' || to || isAn(line.arg2)) return line.Failed("SR can only be read with MOVE SR,ea");
          line.call = MOVE_FROM_SR;
        } else {
          const isMove = line.instr == 'MOVE', name = to.toUpperCase();
          const calls = to == 'ccr' ? {MOVE: MOVE_TO_CCR, ANDI: ANDI_CCR, ORI: ORI_CCR, EORI: EORI_CCR} : {MOVE: MOVE_TO_SR, ANDI: ANDI_SR, ORI: ORI_SR, EORI: EORI_SR};
          line.call = calls[line.instr] || calls[line.instr + 'I'];
          if (!line.call || (isMove ? isAn(line.arg1) : line.arg1.type != 'imm')) return line.Failed(name + " can only be used with MOVE ea," + name + " and ANDI, ORI, EORI #value," + name);
        }
        return;
      }

      switch (line.instr) {
        case 'ABCD': line.call = ABCD; return;
        case 'SBCD': line.call = SBCD; return;
        case 'NBCD': line.call = NBCD; return;
        case 'TAS': line.call = TAS; return;
        case 'CHK': line.call = CHK; return;
        case 'LINK': line.call = LINK; return;
        case 'UNLK': line.call = UNLK; return;
        case 'RTR': line.call = RTR; return;
        case 'TRAPV': line.call = TRAPV; return;
        case 'STOP': line.call = STOP; return;
        case 'RESET': line.call = RESET; return;
        case 'CMPM': line.call = CMP; return;
        case 'ADD':
        case 'ADDI':
          line.call = ADD; 
        break;
        case 'ADDA': 
          if (line.arg2.tab != regs.a) line.Failed("should not be ADDA if arg2 is not an address register");
          line.call = ADDA; 
        break;
        case 'ADDQ': 
          if (line.arg1.value > 8) line.Failed("ADDQ arg1 cannot be greater than 8");
          if (line.arg1.value < 1) line.Failed("ADDQ arg1 cannot be lower than 1");
          line.call = ADD; 
          break;
        case 'ADDX': 
          line.call = ADDX; 
        return;
        case 'AND':
        case 'ANDI':
          if (line.arg2.type == 'reg' && line.arg2.tab == regs.a) return line.Failed("can't AND an address register");
          line.call = AND; 
        break;
        case 'ASL': 
          line.call = ASL; 
        break;
        case 'ASR': 
          line.call = ASR; 
        break;
        case 'BHI': line.call = BHI; return;
        case 'BLS': line.call = BLS; return;
        case 'BCS': line.call = BCS; return;
        case 'BCC': line.call = BCC; return;
        case 'BNE': line.call = BNE; return;
        case 'BEQ': line.call = BEQ; return;
        case 'BVC': line.call = BVC; return;
        case 'BVS': line.call = BVS; return;
        case 'BPL': line.call = BPL; return;
        case 'BMI': line.call = BMI; return;
        case 'BGE': line.call = BGE; return;
        case 'BLT': line.call = BLT; return;
        case 'BGT': line.call = BGT; return;
        case 'BLE': line.call = BLE; return;
        case 'BCHG':
          if (line.arg1.type == 'reg' && line.arg1.tab == regs.a) return line.Failed("can't BCHG an address register");
          line.call = BCHG; 
        break;
        case 'BCLR':
          if (line.arg1.type == 'reg' && line.arg1.tab == regs.a) return line.Failed("can't BCLR an address register");
          line.call = BCLR; 
        break;
        case 'BSET': 
          if (line.arg1.type == 'reg' && line.arg1.tab == regs.a) return line.Failed("can't BSET an address register");
          line.call = BSET; 
        break;
        case 'BSR': line.call = BSR; break;
        case 'BTST':
          if (line.arg1.type == 'reg' && line.arg1.tab == regs.a) return line.Failed("can't BTST an address register");
          line.call = BTST;
        break;
        case 'BRA': 
          line.call = BRA; 
        return;
        case 'CLR': 
          line.call = CLR; 
        break;
        case 'CMP': 
        case 'CMPI': 
        case 'CMPA':
          line.call = CMP; 
        break;
        case 'DBF': line.call = DBF; return;
        case 'DBRA': line.call = DBF; return;
        case 'DBT': line.call = DBT; return;
        case 'DBHI': line.call = DBHI; return;
        case 'DBLS': line.call = DBLS; return;
        case 'DBCS': line.call = DBCS; return;
        case 'DBCC': line.call = DBCC; return;
        case 'DBNE': line.call = DBNE; return;
        case 'DBEQ': line.call = DBEQ; return;
        case 'DBVC': line.call = DBVC; return;
        case 'DBVS': line.call = DBVS; return;
        case 'DBPL': line.call = DBPL; return;
        case 'DBMI': line.call = DBMI; return;
        case 'DBGE': line.call = DBGE; return;
        case 'DBLT': line.call = DBLT; return;
        case 'DBGT': line.call = DBGT; return;
        case 'DBLE': line.call = DBLE; return;
        case 'DIVS': line.call = DIVS; return;
        case 'DIVU': line.call = DIVU; return;
        case 'EOR': 
        case 'EORI': 
          line.call = EOR; 
        break;
        case 'EXG': 
          line.call = EXG;
        return;
        case 'EXT': 
          line.call = EXT;
        return;
        case 'EVEN': line.call = EVEN; break;
        case 'ILLEGAL': line.call = ILLEGAL; break;
        case 'JMP': line.call = BRA; break;
        case 'JSR': line.call = BSR; break;
        case 'LEA': line.call = LEA; break;
        case 'LSL': 
          line.call = LSL; 
        break;
        case 'LSR': 
          line.call = LSR; 
        break;
        case 'MOVE': 
          line.call = MOVE; 
        break;
        case 'MOVEA': line.call = MOVEA_X; break;
        case 'MOVEM':
          // the CPU always transfers D0..D7 then A0..A7, whatever the order in the source code is
          for (const arg of [line.arg1, line.arg2]) {
            if (!arg.movem) continue;
            const order = r => (r.tab == regs.a ? 8 : 0) + r.ind;
            arg.movem = arg.movem.filter((r, i) => arg.movem.findIndex(o => order(o) == order(r)) == i).sort((a, b) => order(a) - order(b));
          }
          line.call = MOVEM; 
        return;
        case 'MOVEP': 
          line.call = MOVEP; 
        return;
        case 'MOVEQ': 
          if (line.arg2.tab != regs.d) line.Failed("arg2 of MOVEQ must be a data register");
          if (line.arg1.value > 127) line.Failed("MOVEQ arg1 cannot be greater than 127");
          if (line.arg1.value < -128) line.Failed("MOVE arg1 cannot be lower than -128");
          line.call = MOVE_L; 
        return;
        case 'MULS': line.call = I_MULS; break;
        case 'MULU': line.call = I_MULU; break;
        case 'NEG': 
          line.call = NEG; 
        break;
        case 'NEGX': 
          line.call = NEGX; 
        break;
        case 'NOP': line.call = NOP; break;
        case 'NOT':
          line.call = NOT;
        break;
        case 'OR': 
        case 'ORI': 
          if (line.arg2.type == 'reg' && line.arg2.tab == regs.a) return line.Failed("can't OR an address register");
          line.call = OR; 
        break;
        case 'PEA': 
          line.call = PEA; 
        break;
        case 'ROL': 
          line.call = ROL; 
        break;
        case 'ROR': 
          line.call = ROR;
        break;
        case 'ROXL': 
          line.call = ROXL; 
        break;
        case 'ROXR': 
          line.call = ROXR;
        break;
        case 'RTS': 
          line.call = RTS;
        return;
          case 'RTE': 
          line.call = RTE; 
        return;
        case 'SEQ':
          line.call = SEQ;
        break;
        case 'SNE':
          line.call = SNE;
        break;
        case 'SPL':
          line.call = SPL;
        break;
        case 'SCC':
          line.call = SCC;
        break;
        case 'SCS':
          line.call = SCS;
        break;
        case 'SMI':
          line.call = SMI;
        break;
        case 'SVC':
          line.call = SVC;
        break;
        case 'SVS':
          line.call = SVS;
        break;
        case 'SHI':
          line.call = SHI;
        break;
        case 'SLS':
          line.call = SLS;
        break;
        case 'SGE':
          line.call = SGE;
        break;
        case 'SGT':
          line.call = SGT;
        break;
        case 'SLE':
          line.call = SLE;
        break;
        case 'SLT':
          line.call = SLT;
        break;
        case 'ST':
          line.call = ST;
        break;
        case 'SF':
          line.call = SF;
        break;
        case 'SUB': 
        case 'SUBI':
          line.call = SUB; 
        break;
        case 'SUBA': 
          if (line.arg2.tab != regs.a) line.Failed("should not be SUBA if arg2 is not an address register");
          line.call = SUB; 
        break;
        case 'SUBQ': 
          if (line.arg1.value > 8) line.Failed("SUBQ arg1 cannot be greater than 8");
          if (line.arg1.value < 1) line.Failed("SUBQ arg1 cannot be lower than 1");
          line.call = SUB; 
        break;
        case 'SUBX': 
          line.call = SUBX;
        return;
        case 'SWAP':
          line.call = I_SWAP; 
        return;
        case 'TRAP': line.call = TRAP; break;
        case 'TST':
          if (line.arg1.type == 'reg' && line.arg1.tab == regs.a) return line.Failed("can't TST an address register");
          line.call = TST; 
        return;
        default: line.Failed('instruction not recognized: ' + line.instr); break;
      }
    }
  }

  process_executionCallbacks() {
    let t = this;
    const lnCount = t.strings.lines.length;
    for (let lnIt = 0; lnIt < lnCount; lnIt++) {
      t.process_executionCallback_oneLine(t.strings.lines[lnIt]);
    }
  }

  isValidLabelName(name) {
    switch(name) {
      case "INCLUDE":
      case "INCBIN":
      case "SECTION":
      case "EVEN":
      case "DATA_C":
      case "DATA_F":
      case "BSS_C":
      case "BSS_F":
      case "CODE_C":
      case "CODE_F":
      case "CODE_ANY":
      case "DATA_ANY":
      case "BSS_ANY":
      case "XDEF":
      case "XREF":
      case "MACRO":
        return false;
    }
    return true;
  }
}
