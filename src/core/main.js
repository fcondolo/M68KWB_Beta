const LOCALSTORAGE_FX_NAME = "fxname";
const LOCALSTORAGE_FX_PREV = "fxprev";
const LOCALSTORAGE_BREAKPOINTS = "breakpoints";
const LOCALSTORAGE_FX_PAUSED = "paused";
const LOCALSTORAGE_FX_ZOOM = "zoom";
const LOCALSTORAGE_LAST_PLUGIN_FX_NAME = "lastpluginfx";


var SIMU_DEFAULT_WIDTH, PAL_VIDEO_LINES_COUNT, PAL_PLAYFIELD_LINES_COUNT;
var SIMU_START_BITPLANE, SIMU_END_BITPLANE;
var PLAYFIELD_LINES_COUNT;

var showModalBox_count = 0;
var MAIN_ALERTS_LIST = [];
var MAIN_ALERTS_ALLLOWED = true;

var GLOBAL_MOUSEX = 0;
var GLOBAL_MOUSEY = 0;

var FRAME = 0;
var ANIM_FRAME_WAIT = 0;
var ANIM_FRAME_LAST_TIME = 0;

var FX_INFO = null;
var PLATFORM_OFSX = 0;
var PLATFORM_OFSY = 0;

var MODAL_closeCallback = null;

var PAUSED = false;

var cvs, ctx, smallRenderCtx, smallRenderCvs;

var play = true;

let DisplayWindowStart_x = 0;
let DisplayWindowStart_y = 0;
let DisplayWindowStop_x = 1000;
let DisplayWindowStop_y = 255;

var CANVAS_DISPLAY_WIDTH = SIMU_DEFAULT_WIDTH;
var CANVAS_DISPLAY_HEIGHT = PAL_VIDEO_LINES_COUNT;
var BACKBUF_CVS;
var BACKBUF_CTX;
var CANVAS_SCALE = 1;
var M68KWB_STOPALL = false;

var MYFX = {};  // don't set to null, keep as an empty struct


function SET_PAUSE(_p) {
  if (PAUSED != _p) {
    PAUSED = _p;
    var elm = document.getElementById('paused').style;
    if (PAUSED) {
      elm.left = 0;
      elm.top = 0;
      elm.display="block";
    } else {
      elm.display="none";
    }
  }
}

function REGISTER_FX(_info) {
  if (!_info.fxName)
    _info.fxName = _info.className;
  user_fx.push(_info);
}

function get2DContext(_cvs) {
  _cvs.style.cssText = 'image-rendering: optimizeSpeed;' + // FireFox < 6.0
 'image-rendering: -moz-crisp-edges;' + // FireFox
 'image-rendering: -o-crisp-edges;' +  // Opera
 'image-rendering: -webkit-crisp-edges;' + // Chrome
 'image-rendering: crisp-edges;' + // Chrome
 'image-rendering: -webkit-optimize-contrast;' + // Safari
 'image-rendering: pixelated; ' + // Future browsers
 '-ms-interpolation-mode: nearest-neighbor;'; // IE
  let c = _cvs.getContext('2d', { willReadFrequently: true });
  c.imageSmoothingQuality = "low";
  c.imageSmoothingEnabled = false; 
  c.webkitImageSmoothingEnabled = false;
  c.mozImageSmoothingEnabled = false;
  c.msImageSmoothingEnabled = false;
 return c;
}

// First task: what is executed once
function* main_init() {
  MYFX.SYS_initialized = true;
  MYFX.updatedFramesCount = 0;
  if (DEBUGGER_PAUSEUPDATE) RUN.breakIn();
  if (MYFX.FX_Init) yield* main_callFX('FX_Init');
  if (FX_INFO.asmInit) yield* invoke68K_task(FX_INFO.asmInit);
}

// Calls a function of the FX, converted or not
function* main_callFX(_name, ..._args) {
  const v = MYFX[_name](..._args);
  return FXRunner.isTask(v) ? yield* v : v;
}

// One frame of the FX. It can be suspended at each "yield", when the program is paused: see Runner.js
function* main_frame() {
  if (MACHINE && MACHINE.dma && !CPU_CONFIG.vbl_from_cycles) MACHINE.dma.onNewFrame();
  if (PROFILER.on) PROFILER.frame();
  if (DEBUGGER_SHOWCPUCYCLES) M68K_CYCLES = 0;
  const lostCycles = MACHINE && MACHINE.dma ? MACHINE.dma.lostToDisplay + MACHINE.dma.lostToBlitter : 0;
  if (SOUND.on) SOUND.beginFrame();
  if ((!MACHINE) || (!MACHINE.stop)) {
    if (DEBUGGER_PAUSEUPDATE) RUN.breakIn();
    MYFX.updateInvokedAsm = false;
    ctx.save();
    ctx.translate(SIMU_START_BITPLANE, DisplayWindowStart_y);
    try {
      if (MYFX.FX_Update) yield* main_callFX('FX_Update');
    } finally {
      ctx.restore();
    }
    if (FX_INFO.asmUpdate) yield* invoke68K_task(FX_INFO.asmUpdate);

    if ((!MYFX.updateInvokedAsm || (SOUND.on && SOUND.vblPending)) && FX_INFO.source) { // do not call if no asm at all. With sound: each frame has its VBL
      M68K_INTERRUPT_COUNTER += 4; // simulate some 4 cycles instruction
      if (CPU_EvaluateVBL(null) && M68K_INTERRUPT_STATE) { // need to update something with the CPU at every frame, otherwise interrupts won' trigger (especially vbl)
        DEBUGGER_insideInvoke = "VBL"; // only if the program has a VBL routine, else the CPU would execute anything
        yield* CPU_task();
      }
    }
    MYFX.updatedFramesCount++;
  }
  if (DEBUGGER_SHOWCPUCYCLES) {
    if (M68K_MINCYCLES == -1 || M68K_CYCLES < M68K_MINCYCLES) M68K_MINCYCLES = M68K_CYCLES;
    if (M68K_MAXCYCLES == -1 || M68K_CYCLES > M68K_MAXCYCLES) M68K_MAXCYCLES = M68K_CYCLES;
    const waited = MACHINE && MACHINE.dma ? MACHINE.dma.lostToDisplay + MACHINE.dma.lostToBlitter - lostCycles : 0;
    ShowDebugLog("cycles: " + M68K_CYCLES + (waited ? "<br>of which waiting for the display and the blitter: " + waited : "") + "<br>min: " + M68K_MINCYCLES + "<br>max: " + M68K_MAXCYCLES);
  }
  BENCHMARKS.update();

  if (MACHINE.displayTask) yield* MACHINE.displayTask();
  else MACHINE.customUpdate();
  if (SOUND.on) SOUND.endFrame();

  if (MYFX.FX_DrawDebug) {
    BACKBUF_CTX.save();
    BACKBUF_CTX.translate(DEBUGPRIM.startScreenX, DEBUGPRIM.startScreenY);
    try { yield* main_callFX('FX_DrawDebug', BACKBUF_CTX); }
    finally { BACKBUF_CTX.restore(); }
  }

  DEBUGPRIM.draw(BACKBUF_CTX);
  imgDataToScreen();
}

function main_mainLoop() {
  if (M68KWB_STOPALL)
    return;

  if (PAUSED || RUN.isWaiting()) {
    WATCHES.update();
    return;
  }

  let action = "executing";
  if (!RUN.task) {
    if (!play) return;
    action = MYFX.SYS_initialized ? "updating" : "initializing";
    RUN.task = MYFX.SYS_initialized ? main_frame() : main_init();
  }
  if (!DEBUGGER_tracing) JSTRACE.hide();
  try {
    RUN.advance(); // until the end of the frame, or until the program is paused
  } catch (err) {
    let msg = "Exception occurred while " + action + " the FX:\n" + err.message;
    if (err.stack) msg += "\ncallstack:\n" + err.stack;
    main_Alert(msg, false, true);
  }
  if (RUN.waiting == 'asm') JSTRACE.show(); // the JavaScript that called this asm
  WATCHES.update();
}


function main_startAll() {
  if (!WATCHES)
    new M68K_Watches(true); // in case no asm files
  if (!BENCHMARKS)
    new M68K_Benchmark(true); // in case no asm files
  if (!TOOLBOX) new Toolbox();
  if (FX_INFO.zoom) {
    try {
      setZoom(FX_INFO.zoom);
    } catch(e) {
      main_Alert("REGISTER_FX: zoom failed:\n" + e);
    }
  }
  if (FX_INFO.hasAudio) {
    try {
      new Audio();
      SOUND.start();
      SOUND.connect(AUDIO_SINGLETON.audioCtx).catch(e => main_Alert("Could not start the sound:\n" + e, false, true));
    } catch(e) {
      main_Alert("Could not create Audio:\n" + e);
    }
  }

  TOOLBOX.onFXStart(FX_INFO);

  MYFX.SYS_initialized = false;

  var rAF_ID;
  var rAFCallback = function () {
    if (ANIM_FRAME_WAIT > 0) {
      const curTime = Date.now();
      const deltaTime = curTime - ANIM_FRAME_LAST_TIME;
      if (deltaTime >= ANIM_FRAME_WAIT*100) {
        ANIM_FRAME_LAST_TIME =  curTime;
      } else {
        if (!M68KWB_STOPALL)
          rAF_ID = requestAnimationFrame(rAFCallback);
        return;
      }
    }
    if (SOUND.on) SOUND.pace(main_mainLoop);
    else main_mainLoop();
    if (!M68KWB_STOPALL)
      rAF_ID = requestAnimationFrame(rAFCallback);
  }

  if (!M68KWB_STOPALL)
    rAF_ID = requestAnimationFrame(rAFCallback);
}

function setTooltipPos(e, d) {
	d.left = (e.clientX + 10).toString()+"px";
	d.top = (e.clientY + 10).toString()+"px";
  d.display="block";
}

function showMouseCoord(event) {
  let x = (event.pageX - this.offsetLeft) * 100 / CANVAS_SCALE;
  let y = (event.pageY - this.offsetTop) * 100 / CANVAS_SCALE;
  x -= DEBUGPRIM.startScreenX;
  y -= DEBUGPRIM.startScreenY;
  let px = Math.floor(x);
  let py = Math.floor(y);
  cvs.style.cursor = "crosshair";
  document.getElementById("mouseCoordLabel").innerHTML = px + ", " + py;

  var elm = document.getElementById('mouseFollow').style;
  setTooltipPos(event,elm);
  if (MYFX) {
    MYFX.mouseX = px;
    MYFX.mouseY = py;
  }
}


function failedStartingFX(_fxName) {
  if (pluginInterfaceSingleton)
    return;
  MYFX.couldStart = false;
  // could not instanciate FX: show a modal box to choose from a list
  if (CODERPARSER_SINGLETON && CODERPARSER_SINGLETON.stopGlobalCompilation) {
    hideModalBox();
    return;
  }
  let fxList = "";
  if (_fxName)
    fxList += "FX " + _fxName + " from last session could not be started<br>";
  fxList += '<center>Please select a FX from the below list:<br><br>';
  fxList += '<select name="fxListSelect" id="fxListSelect">';
  let prevName = localStorage.getItem(LOCALSTORAGE_FX_PREV);
  for (let i = 0; i < user_fx.length; i++) {
    if (user_fx[i].hide)
      continue;
    const name = user_fx[i].fxName;
    let fullName = name + " (" + user_fx[i].platform + ")";
    if (name == prevName)
      fxList += '<option value="' + name + '" selected="selected">' + fullName + '</option>';
    else
      fxList += '<option value="' + name + '">' + fullName + '</option>';
  }
  fxList += '</select>';
  fxList += '<br><hr><br>Filter by name:<br><br><input type="text" id="searchfx" name="searchfx" oninput="updateFxList()"><br><br>';
  showModalBox(fxList, onFxChosen);
  document.getElementById("searchfx").focus();
}

// Values of config.js for a single FX, from its fields 'config' and 'watchdog' in user_fx.js:
// config: { ASSEMBLER_CONFIG: { check_branch_size: false }, OCS_CONFIG: { RAMSIZE: 1024*1024 } }
// Lists (defines, overrideIncludes) are added to the ones of config.js, everything else replaces the value of config.js
let main_configUndo = []; // when another FX is chosen without loading the page again
function main_applyFXConfig(_fx) {
  while (main_configUndo.length) main_configUndo.pop()();
  const set = (section, key, value) => {
    const previous = section[key];
    main_configUndo.push(() => { section[key] = previous; });
    section[key] = value;
  };
  const sections = { ASSEMBLER_CONFIG, DEBUGGER_CONFIG, CPU_CONFIG, OCS_CONFIG, ST_CONFIG, STE_CONFIG, SOUND_CONFIG };
  for (const name in _fx.config || {}) {
    const section = sections[name];
    if (!section) {
      main_Alert("user_fx.js, FX '" + _fx.fxName + "': unknown section '" + name + "' in 'config'. Known sections: " + Object.keys(sections).join(", "));
      continue;
    }
    for (const key in _fx.config[name]) {
      if (section[key] === undefined) {
        main_Alert("user_fx.js, FX '" + _fx.fxName + "': unknown option '" + key + "' in 'config." + name + "'. See config.js");
        continue;
      }
      const value = _fx.config[name][key];
      set(section, key, Array.isArray(section[key]) ? section[key].concat(value) : value);
    }
  }
  if (_fx.watchdog !== undefined) set(CPU_CONFIG, 'watchdog_maxInstr', _fx.watchdog);
}

function main_startChosenFx(_fxName) {
  hideModalBox();

  FX_INFO = null;
  let _index = -1;

  const upName = _fxName.toUpperCase();
  for (let i = 0; i < user_fx.length; i++) {
    const thisName = user_fx[i].fxName.toUpperCase();
    if (thisName == upName) {
      _index = i;
      break;
    }
  }

  if (_index < 0 ||_index >= user_fx.length) {
    return failedStartingFX(_fxName);
  }

  try {
    FX_INFO = user_fx[_index];
  } catch(_err) {
    main_Alert(_err);
    return failedStartingFX(_fxName);
  }
  if (!FX_INFO) {
    return failedStartingFX(_fxName);
  }

  main_applyFXConfig(FX_INFO);

  if (FX_INFO.js)
    loadScript(FX_INFO.js);
  else
    main_onFXJSLoaded();
}


function findFxIndexFromName(_name) {
  if (_name) {
    for (let i = 0; i < user_fx.length; i++) {
      if (user_fx[i].fxName == _name) {
        return i;
      }
    }
  }
  return -1;
}

function onFxChosen() {
  let isChain = false;
  if (TEST_CONFIG && TEST_CONFIG.RUN_CHAIN)
    isChain = true;
  if (document.getElementById("searchfx").value.toUpperCase() == "CHAIN")
    isChain = true;
  if (isChain) {
    localStorage.setItem(LOCALSTORAGE_CHAININDEX, 1);
    window.location.reload(true);
  }
  hideModalBox();
  let sel = document.getElementById("fxListSelect");
  const name = sel.options[sel.selectedIndex].value;
  main_startChosenFx(name);
}

function findFxIndexFromName(_name) {
  if (_name) {
    for (let i = 0; i < user_fx.length; i++) {
      if (user_fx[i].fxName == _name) {
        return i;
      }
    }
  }
  return -1;
}


function updateFxList() {
  let fxList = document.getElementById("fxListSelect");
  while (fxList.length > 0) {
    fxList.remove(0);
  }  
  let search = document.getElementById("searchfx").value.toUpperCase();
  let firstDone = false;
  for (let i = 0; i < user_fx.length; i++) {
    if (user_fx[i].hide)
      continue;
    if (!user_fx[i].fxName) {
      if (user_fx[i].className) {
        user_fx[i].fxName = user_fx[i].className;
      } else {
        continue;
      }
    }
    const name = user_fx[i].fxName.toUpperCase();
    if (name.includes(search)) {
      const name = user_fx[i].fxName;
      if (!name) {
        main_Alert("error parsing 'user_fx'. Index '" + i + "' has no 'fxName' field.");
        continue;
      }
      let objOption = document.createElement("option");
      objOption.text = name;
      objOption.value = name;
      if (!firstDone) {
        objOption.selected="selected";
        firstDone = true;
      }
      fxList.options.add(objOption);
    }
  }
}


function main_onload() {
  window.addEventListener('beforeunload', () => {
    if (pluginInterfaceSingleton) {
      pluginInterfaceSingleton.reportTerminated();
    }
  });

  if (TEST_CONFIG && TEST_CONFIG.RUN_CHAIN) {
    VSCODE_CONFIG.AUTO_CONNECT = false;
    pluginInterfaceSingleton = null;
  }

  if (VSCODE_CONFIG.AUTO_CONNECT) {
    ShowDebugLog("<b>VSCode Extension mode</b><br>Start debugging a .js, .s or .asm file<br>or set VSCODE_CONFIG.AUTO_CONNECT to false in <i>config.js</i> to exit that mode.");
    if (pluginInterfaceSingleton == null) new PluginInterface();
      pluginInterfaceSingleton.connect();
    if (MCP_LINK) MCP_LINK.startRequestedFX();
    return;
  }
  for (let i = 0; i < user_fx.length; i++) {
    if (!user_fx[i].fxName) {
      if (user_fx[i].classname) {
        user_fx[i].fxName = user_fx[i].classname;
      }
      else {
        main_Alert("user_fx: entry #" + i + " has no 'fxName' or 'classname' field");
        return;
      }
    }
    switch (user_fx[i].platform) {
      case "OCS": 
      case "ST":
      case "STE":
      break;
      default:
        main_Alert("user_fx: entry #" + i + " has no or bad 'platform' field");
      return;
    }
  }




  // First try to start the FX in URL params
  const queryString = window.location.search;
  const urlParams = new URLSearchParams(queryString);
  let FXName = urlParams.get('fx');
  if (FXName) {
    FXName = FXName.toUpperCase();
    if (FXName == "RESET") {
      localStorage.setItem(LOCALSTORAGE_CHAININDEX, null);
      localStorage.clear();
    }
  }

  if (Check_Chain())
    return;


  // Try to run previous session's FX stored in localStorage
  if (FXName != "RESET")
  {
    FXName = localStorage.getItem(LOCALSTORAGE_FX_NAME);
    if (FXName) {
      return main_startChosenFx(FXName);
    } else {
      failedStartingFX();
    }
  } else {
    window.location.replace(
      window.location.origin + window.location.pathname + window.location.hash
    );
  }
}

// _zoom : 100..200
function setZoom(_zoom) {
  if (_zoom < 100) {
    main_Alert("setZoom: argument must be in [100..200] range (you passed: " + _zoom + ")");
    _zoom = 100;
  }
  if (_zoom > 200) {
    main_Alert("setZoom: argument must be in [100..200] range (you passed: " + _zoom + ")");
    _zoom = 200;
  }
  document.getElementById("outpuResolution").value = _zoom;
  onNewOutputResolution();
}


function setNewwindowSize(width) {
  let elm1 = document.getElementById("debugger-left");
  let elm2 = document.getElementById("rightPane");
  let elm3 = document.getElementById("smallrender");
  let elm4 = document.getElementById("layoutlab");
  let elm5 = document.getElementById("layout");
  let elm6 = document.getElementById("outpuResolution"); // zoom slider
  let elm7 = document.getElementById("zoomLabel"); // zoom label
  
  
  
  if (width > DEBUGGER_CONFIG.MAX_PREVIEW_AUOTOSCALE) {
    elm1.className = "col_8 column";
    elm2.className = "col_4 column";
    elm3.style.visibility = "visible";
    elm4.style.visibility = "visible";
    elm5.style.visibility = "visible";
    elm6.style.visibility = "visible";
    elm7.style.visibility = "visible";
    // update width for canvas rendering
    width = Math.floor(width * document.getElementById("outpuResolution").value / 300);
    width = Math.min(width, DEBUGGER_CONFIG.MAX_PREVIEW_AUOTOSCALE);
  } else {
    elm1.className = "col_12 column";
    elm2.className = "col_12 column";
    elm3.style.visibility = "hidden";
    elm4.style.visibility = "hidden";
    elm5.style.visibility = "hidden";
    elm6.style.visibility = "hidden";
    elm7.style.visibility = "hidden";
  }
    
    switch (FX_INFO.platform) {
      case "OCS":
        width -= 40; // screen bitmap borders
        CANVAS_DISPLAY_WIDTH = Math.floor(width);
        CANVAS_DISPLAY_HEIGHT = Math.floor((width * 470)/483);
      break;    
      case "ST":
        width -= 40; // screen bitmap borders
        CANVAS_DISPLAY_WIDTH = Math.floor(width);
        CANVAS_DISPLAY_HEIGHT = Math.floor((width * 312)/390);
      break;    
      case "STE":
        width -= 40; // screen bitmap borders
        CANVAS_DISPLAY_WIDTH = Math.floor(width);
        CANVAS_DISPLAY_HEIGHT = Math.floor((width * 312)/390);
      break;    
    }
    cvs.width =  CANVAS_DISPLAY_WIDTH;
    cvs.height =  CANVAS_DISPLAY_HEIGHT;
    CANVAS_SCALE = Math.floor(CANVAS_DISPLAY_WIDTH*100/483);
}

function onNewOutputResolution() {
  setNewwindowSize(window.innerWidth);
  /*
  // default resolution: 100
  let rez = document.getElementById("outpuResolution").value;
  CANVAS_SCALE = rez;
  switch (FX_INFO.platform) {
    case "OCS":
      setNewwindowSize(Math.floor((rez * 483)/100));
    break;    
    case "ST":
      setNewwindowSize(Math.floor((rez * 390)/100));
    break;    
    case "STE":
      setNewwindowSize(Math.floor((rez * 390)/100));
    break;    
  }*/
}


function onNewRunningSpeed(_forceVal) {
  if (_forceVal)
    document.getElementById("runningSpeed").value = _forceVal;
  let rez = document.getElementById("runningSpeed").value;
  ANIM_FRAME_WAIT = (100-rez)/40;
  ANIM_FRAME_LAST_TIME =  Date.now();
}


function imgDataToScreen(imagedata) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0); // the FX may be paused in the middle of its drawing
  ctx.imageSmoothingEnabled = false;
  BACKBUF_CTX.font = "20px Arial";
  switch (FX_INFO.platform) {
    case "OCS" :
    case "ST" :
      BACKBUF_CTX.fillText(FX_INFO.fxName,10,450);
    break;
    case "STE" :
      BACKBUF_CTX.fillText(FX_INFO.fxName,100,300);
    break;
  }
  const isAmigaHires = FX_INFO.platform == 'OCS' && AMIGA_screenScaleX == 2;
  if (isAmigaHires && CANVAS_DISPLAY_WIDTH < BACKBUF_CVS.width) ctx.imageSmoothingEnabled = true; // not enough pixels to show high resolution: mix them
  if (CANVAS_SCALE == 100 && !isAmigaHires)
    ctx.drawImage(BACKBUF_CVS, 0, 0);
  else
    ctx.drawImage(BACKBUF_CVS, 0, 0, BACKBUF_CVS.width, BACKBUF_CVS.height, 0, 0, CANVAS_DISPLAY_WIDTH, CANVAS_DISPLAY_HEIGHT);
  ctx.restore();

    smallRenderCtx.drawImage(BACKBUF_CVS, 0, 0, BACKBUF_CVS.width, BACKBUF_CVS.height, 0, 0, smallRenderCvs.width, smallRenderCvs.height);
}


function hideModalBox(_content, _closeCallback) {
  var modal = document.getElementById("myModal");
  modal.style.display = "none";
  if (_closeCallback) _closeCallback();
}


function getDebugCanvas(_width, _height) {
  if (!_width) _width = 512;
  if (!_height) _height = 256;
  let modal = document.getElementById("modalContent");
  modal.innerHTML = "<canvas id='modalCvs' width='" + _width + "' height='" + _height + "'></canvas>";
  let c = document.getElementById('modalCvs');
  return c;
}

function showDebugCanvas() {
  showModalBox(null, null);
}

function main_Info(_msg) {
  if (DEBUGGER_CONFIG.NO_ALERT) {
    console.log(_msg);
    return;
  }
  showModalBox(_msg);
}

function main_Alert(_msg, _makeLastMsg = false, _skipAsm = false) {
  if (MAIN_ALERTS_LIST.length >= 3) {
    if (MAIN_ALERTS_ALLLOWED) {
      MAIN_ALERTS_ALLLOWED = false;
      let msg = "Too many alerts, won't show any further error. Please fix the errors you alredy have (also consider the 1st error probably provoked the others):\n";
      for (let i = 0; i < MAIN_ALERTS_LIST.length; i++) {
        msg += "\n- ERROR #" + (i+1).toString() + ": " + MAIN_ALERTS_LIST[i];
      }
      msg += "\n- ERROR #" + (MAIN_ALERTS_LIST.length+1).toString() + ": " + _msg;
      if (DEBUGGER_CONFIG.NO_ALERT)
        console.log(msg);
      else {
        if (MACHINE)
          MACHINE.stop = true;
        M68KWB_STOPALL = true;
        alert(msg);  
      }
    }
    return;
  }
  if (MAIN_ALERTS_ALLLOWED) {
    if (!_skipAsm) {
      let curLine = null;
      if ((typeof PARSER_lines !== 'undefined') && PARSER_lines && ASMBL_ADRSTOLINE) 
        curLine = PARSER_lines[ASMBL_ADRSTOLINE[M68K_IP]];
      if (curLine) {
        _msg += "<br>in file: " + curLine.path + "<br>at line: " + (curLine.line + 1);
      }
    }
    const l = DBGCTX.length;
    if (l > 0) {
      _msg += "<br>Context:<br>";
      for (let i = 0; i < l; i++) {
        let id = "";
        for (let j = 0; j < DBGCTX[i].indent*2; j++) {
          id += "-";
        }
        if (DBGCTX[i].data)
          _msg += id + "> " + DBGCTX[i].data+"\n";
        else if (DBGCTX[i].enter)
          _msg += id + " " + DBGCTX[i].enter+"\n";
      }
    }  
    MAIN_ALERTS_LIST.push(_msg);
    let strippedMsg = _msg.replaceAll("<br>","\n");
    strippedMsg = strippedMsg.replaceAll("\t","\u00A0");
    if (DEBUGGER_CONFIG.NO_ALERT)
      console.log(strippedMsg);
    else {
      const r = confirm(strippedMsg);
      if (!r) {
        if (MACHINE)
          MACHINE.stop = true;
        M68KWB_STOPALL = true;        
        throw new Error("Stopping: user clicked cancel<br>Original error:<br>"+strippedMsg);
      }
    }
  }
  if (_makeLastMsg) {
    MAIN_ALERTS_ALLLOWED = false;
  }
}

function HideDebugLog() {
  document.getElementById('oneLiner').style.display = 'none';
}

function ShowDebugLog(_msg) {
  if (!DEBUGGER_ALLOWONELINER) return;
  let elm = document.getElementById('oneLiner');
  elm.style.display = 'inline-block';
  document.getElementById('liner').innerHTML = _msg.toString();
}

function HideTracingLog() {
  document.getElementById('tracingLog').style.display = 'none';
}

function ShowTracingLog(_msg) {
  let elm = document.getElementById('tracingLog');
  elm.style.display = 'inline-block';
  document.getElementById('tracing').innerHTML = _msg.toString();
}

function AddDebugLog(_msg) {
  if (!DEBUGGER_ALLOWONELINER) return;
  let elm = document.getElementById('oneLiner');
  elm.style.display = 'inline-block';
  let elm2 = document.getElementById('liner');
  if (elm2.innerHTML.length > 1)
    elm2.innerHTML += "<br>" + _msg.toString();
  else
   elm2.innerHTML = _msg.toString();
}

function getDebugLogString() {
  return document.getElementById('liner').innerHTML;
}

// Closes the box, then calls its callback. The callback can open another box, which has its own callback:
// that's why MODAL_closeCallback is cleared before the call
function closeModalBox() {
  document.getElementById("myModal").style.display = "none";
  const callback = MODAL_closeCallback;
  MODAL_closeCallback = null;
  if (callback) callback();
}

function showModalBox(_content, _closeCallback=null) {
  // Get the modal
  var modal = document.getElementById("myModal");
  if (modal.style.display == "block") { // already shown? ==> append message
    if (showModalBox_count > 2)
      return;
    if (_content) // content may already be filled outside of this function (by the caller)
      document.getElementById("modalContent").innerHTML += "<br>"+_content;
    showModalBox_count++;
    if (showModalBox_count > 2) {
      main_Alert("Too many info messages:<br>"+document.getElementById("modalContent").innerHTML, false, true);
    }
    return;
  }
  showModalBox_count = 0;
  MODAL_closeCallback = _closeCallback;
  if (_content) // content may already be filled outside of this function (by the caller)
    document.getElementById("modalContent").innerHTML = _content;

  // Get the <span> element that closes the modal
  var span = document.getElementsByClassName("close")[0];
  var closeb = document.getElementById("modalclose");

  modal.style.display = "block";

  // When the user clicks on <span> (x), close the modal
  span.onclick = closeModalBox;
  closeb.onclick = closeModalBox;



  // When the user clicks anywhere outside of the modal, close it
  window.onclick = function(event) {
    if (event.target == modal) closeModalBox();
  }  
}

function showChunky(_srcAdrs,_w,_h) {
  var ckycvs = document.getElementById("chunkyDraw");
  var ckyctx = get2DContext(ckycvs);
  ckycvs.width = _w;
  ckycvs.height = _h;
  ckyctx.width = _w;
  ckyctx.height = _h;
	let ckydata = ckyctx.getImageData(0, 0, _w, _h);
  let dat = ckydata.data;
  let ofs = 0;
  for (let y = 0; y < _h; y++) {
    for (let x = 0; x < _w; x++) {
      let v = MACHINE.getRAMValue(_srcAdrs, 1, false);
      dat[ofs++] = v;
      dat[ofs++] = v;
      dat[ofs++] = v;
      dat[ofs++] = 255;
      _srcAdrs++;
    }  
  }
  ckyctx.imageSmoothingEnabled = false;
  ckyctx.putImageData(ckydata,0,0);
  var showcvs = document.getElementById("chunkyShow");
  showctx = get2DContext(showcvs);
  let rez = document.getElementById("outpuResolution").value;
  let showW  = Math.floor((rez * _w)/100);
  let showH  = Math.floor((rez * _h)/100);

  showcvs.width = showW;
  showcvs.height = showH;
  showctx.width = showW;
  showctx.height = showH;
  showcvs.style.visibility = 'visible';
  showctx.imageSmoothingEnabled = false;
  showctx.drawImage(ckycvs, 0, 0, ckycvs.width, ckycvs.height, 0, 0, showW, showH);
  ckycvs.style.visibility = 'hidden';
}

var SCRIPT_LOG_MSG = [];
function SCRIPT_LOG(_msg) {
  /*
  let str = "";
  if (SCRIPT_LOG_MSG.length > 0) {
    SCRIPT_LOG_MSG.push(_msg);
    str += SCRIPT_LOG_MSG[0]; // title
    for (let i = 1; i < SCRIPT_LOG_MSG.length; i++) {
      str += "<br>--> " + SCRIPT_LOG_MSG[i]; // content
    }
    ShowDebugLog(str);
    MACHINE.errorContext.script = str;
  } else {
    ShowDebugLog(_msg);
    MACHINE.errorContext.script = _msg;
  }
  */
}

function SCRIPT_LOG_STARTLIST(_msg) {
  SCRIPT_LOG_MSG.push(_msg);
}

function SCRIPT_LOG_ENDLIST() {
  SCRIPT_LOG_MSG = [];
}



function main_onFXJSLoaded() {
  hideModalBox();

  const className = FX_INFO.classname;
  const FXName = FX_INFO.fxName;

  MAIN_ALERTS_LIST = [];
  MAIN_ALERTS_ALLLOWED = true;

  console.log("launching FX: " + FX_INFO.fxName + ", platform:" + FX_INFO.platform);

  if (className) { // instanciate JS class
    try {
      eval("MYFX = new " + className + "();");
    } catch (e) {
      main_Alert("could not create FX class: " + className + ". Error: " + e);
      return;
    }
  } else {
    MYFX = {};
  }

  const prevFx = localStorage.getItem(LOCALSTORAGE_FX_NAME);
  if (prevFx != FXName) {
    localStorage.setItem(LOCALSTORAGE_FX_NAME, FXName);
  }

  document.addEventListener('mousemove', function(event) {
    GLOBAL_MOUSEX = event.pageX;
    GLOBAL_MOUSEY = event.pageY;
  });

  window.addEventListener('resize', () => {
    const width = window.innerWidth;
    //const height = window.innerHeight;
    setNewwindowSize(width);
  });

  // Create canvases
  cvs = document.getElementById("mycvs");
  ctx = get2DContext(cvs);
  ctx.font = "50px Arial";
  ctx.fillStyle = "white";
  ctx.fillText(FXName, 10, 100);

  cvs.addEventListener('mouseover', showMouseCoord );
  cvs.addEventListener('mousemove', showMouseCoord );

  cvs.addEventListener('mouseout', function (event) {
    cvs.style.cursor = "default";
    var elm = document.getElementById('mouseFollow').style;
    elm.display = "none";

  });

  let backbufw = SIMU_DEFAULT_WIDTH;
  let backbufh = PAL_VIDEO_LINES_COUNT;
  switch (FX_INFO.platform) {
    case "OCS" : AMIGA_start(); backbufw = 483; backbufh = 470; break;
    case "ST" : ST_start(); backbufw = 390; backbufh = 312; break;
    case "STE" : STE_start(); backbufw = 390; backbufh = 312; break;
    default: main_Alert("'platform' field must be 'OCS', 'ST', or 'STE'"); break;
  }
  
  if (!TOOLS) new JS_ASM_Tools();
  new M68K_TimeMachine();
  new DebugPrimitives();
  
  DEBUGGER_AllocsList.push({ label: "Code Section", adrs: 0, size: MACHINE.codeSectionEnd });

  // now that machine is started, we can create the backbuff of the right resolution
  BACKBUF_CVS = document.getElementById('backBuffer');
  BACKBUF_CVS.width = backbufw;
  BACKBUF_CVS.height = backbufh;
	BACKBUF_CTX = get2DContext(BACKBUF_CVS);
  BACKBUF_CVS.style.display = "none";
  SIMU_START_BITPLANE = ((SIMU_DEFAULT_WIDTH - 320) / 2);
  SIMU_END_BITPLANE = (SIMU_DEFAULT_WIDTH - SIMU_START_BITPLANE);
  PLAYFIELD_LINES_COUNT = PAL_PLAYFIELD_LINES_COUNT;
  CANVAS_DISPLAY_WIDTH = SIMU_DEFAULT_WIDTH;
  CANVAS_DISPLAY_HEIGHT = PAL_VIDEO_LINES_COUNT;
  smallRenderCvs = document.getElementById("smallrender");
  smallRenderCvs.width = Math.floor(BACKBUF_CVS.width * 0.7);
  smallRenderCvs.height = Math.floor(BACKBUF_CVS.height * 0.7);
  smallRenderCtx = smallRenderCvs.getContext('2d');


  if (FX_INFO.source) {
    let finalPath  = "";
    if (FX_INFO.rootPath) {
      finalPath = FX_INFO.rootPath;
      if (FX_INFO.rootPath[FX_INFO.rootPath.length-1] != '/')
        finalPath += "/";
    }
    finalPath += FX_INFO.source;

    let cp = new CodeParser();
    if (!cp.ascii68k_loadfile(finalPath)) {
      if (MAIN_ALERTS_LIST.length == 0) {
        if (!pluginInterfaceSingleton || (!pluginInterfaceSingleton.stopped))
          main_Alert("could not load/process asm file: " + finalPath);
      }
      return failedStartingFX();
    }
  }

  let item = localStorage.getItem(LOCALSTORAGE_FX_PAUSED);
  if (item == true) SET_PAUSE(true);
  if (FX_INFO.startPaused) SET_PAUSE(FX_INFO.startPaused);
  let zoom = localStorage.getItem(LOCALSTORAGE_FX_ZOOM);
  if (zoom) {
    document.getElementById("outpuResolution").value = zoom;
  }
  onNewOutputResolution();  
  onNewRunningSpeed();
  setNewwindowSize(window.innerWidth);

  if (CODERPARSER_SINGLETON)  // some FX have no asm
    invoke68K("M68KWB_TargetPlatformInit");
  else if (pluginInterfaceSingleton) pluginInterfaceSingleton.codeParserIsReady();

  if (FX_INFO.clickToStart || FX_INFO.hasAudio)
    showModalBox("close (or click outside) to start", main_startAll);
  else main_startAll();
  
  window.scrollTo(0,0);
  MYFX.couldStart = true;
}


// Loads the JavaScript of the FX, and converts it so that it can be paused: see JSConverter.js
async function loadScript(file) {
  const newScript = document.createElement('script');
  let source = null;
  try {
    const response = await fetch(file, { cache: 'no-cache' });
    if (response.ok) source = await response.text();
  } catch (err) { } // page opened without a web server: use the original script

  if (source !== null) {
    try {
      const traced = JSTracer.isWanted();
      const converted = JSConverter.convert(source, { trace: traced });
      JSTRACE.load(file, source, converted, traced);
      if (converted.refused.length)
        console.log("JavaScript functions that can't be paused:\n" + converted.refused.join("\n"));
      newScript.textContent = converted.code + "\n//# sourceURL=" + new URL(file, window.location.href).href;
      document.head.appendChild(newScript); // executed at once
      main_onFXJSLoaded();
      return;
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      console.warn(file + " can't be converted: " + err.message); // the browser will display the error, with its line
    }
  }

  newScript.setAttribute('src', file);
  newScript.setAttribute('async', 'true');

  newScript.onload = () => {
      main_onFXJSLoaded();
  };

  newScript.onerror = () => {
    main_Alert(`Error loading script: ${file}`, 'error');
  };

  document.head.appendChild(newScript);
}


