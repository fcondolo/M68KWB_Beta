/*
  Execution of the FX: runs, pauses, resumes.

  JavaScript can not wait in the middle of a function, but a generator function can: it stops at a "yield", and next() makes it
  continue from there, with all its variables. So a frame of the FX is a generator, called a task:
    - execCPU() returns CPU_PAUSED when the program must stop before an instruction, and CPU_task() then does a "yield"
    - the functions of the FX that call asm are turned into generators when they are loaded: see JSConverter.js
    - main_mainLoop() calls RUN.advance() at each frame of the browser. When the program is paused, the page stays alive,
      and once the user steps or runs, the task goes on from the place where it stopped, in the asm or in the JavaScript.

  All that decides when the program stops is here. To control the program:
    RUN.resume('run')     continue
    RUN.resume('into')    one instruction, or one statement of JavaScript
    RUN.resume('over')    the same, without stopping in the routine or the function that is called
    RUN.resume('out')     until the end of the routine or of the function
    RUN.breakIn()         stop at the next instruction (or statement)
*/
const CPU_PAUSED = 'paused';

// The program stops in asm called by JavaScript that can't be suspended, a callback of forEach() for example.
// This JavaScript is abandoned, and only the asm can go on
class JSInterrupted extends Error {
  constructor(task, why, callers) {
    super('The program is paused in a routine called from JavaScript that can not be suspended (callback, constructor, getter...)');
    this.task = task;
    this.why = why;
    this.callers = callers;
  }
}

class FXRunner {
  constructor() { this.reset(); }

  reset() {
    this.task = null;       // what is being executed. null: between two frames
    this.queue = [];        // tasks to execute after this one
    this.frame = 0;         // number of the task
    this.waiting = null;    // what is paused: 'asm', 'js' (see JSTracer.js), or null
    this.waitingSince = 0;
    this.active = false;    // true while a task is executed
    this.sync = 0;          // above 0: in JavaScript that can't be suspended
    this.callers = [];      // JavaScript functions that led to the current position: {f, line, ev}
    this.sameInstr = false; // the program was paused before this instruction: its breakpoint is already done
    this.canStep = false;   // while tracing: one instruction or statement can be executed
    this.clearTargets();
  }

  clearTargets() {
    this.targetIP = null;     // step over: address where to stop
    this.untilRTS = false;    // step out: stop at the next RTS
    this.targetA7 = NaN;      // only if the stack pointer is not below this value (recursive calls)
    this.jsTarget = null;     // same for JavaScript: {depth, frame}
  }

  // the program is paused, and the user has not asked to go on yet
  isWaiting() { return !!this.waiting && DEBUGGER_tracing && !this.canStep; }

  breakIn() {
    this.clearTargets();
    this.canStep = false;
    setTraceMode(true);
  }

  // anyBranch: with 'over', also runs until the instruction that follows a branch. It executes a loop as a whole
  resume(mode, anyBranch) {
    if (mode == 'run') return DEBUGGER_run();
    if (!DEBUGGER_tracing || !this.waiting) return this.breakIn(); // running: stop as soon as possible
    this.clearTargets();
    if (mode != 'into' && this.waiting == 'js') {
      this.jsTarget = { depth: this.callers.length - (mode == 'out' ? 1 : 0), frame: this.frame };
      setTraceMode(false);
      return;
    }
    const line = PARSER_lines[ASMBL_ADRSTOLINE ? ASMBL_ADRSTOLINE[M68K_IP] : -1];
    if (mode == 'out') {
      this.untilRTS = true;
      this.targetA7 = regs.a[7];
      setTraceMode(false);
    } else if (mode == 'over' && line && (line.instr == 'BSR' || line.instr == 'JSR' || (anyBranch && line.isBranchInstr))) {
      this.targetIP = M68K_IP + line.instrBytes;
      this.targetA7 = regs.a[7];
      setTraceMode(false);
    } else this.canStep = true;
  }

  // The CPU is about to execute an instruction, while tracing. Returns true if it must stop there
  mustPauseCPU() {
    if (!this.canStep) {
      this.waiting = 'asm';
      this.waitingSince = Date.now();
      if (pluginInterfaceSingleton) pluginInterfaceSingleton.onWaiting(); // may set canStep
      if (!this.canStep) {
        this.sameInstr = true;
        return true;
      }
      this.waiting = null;
    }
    this.canStep = false;
    return false;
  }

  // Executes the current task until it is finished or paused. Returns true if it is finished
  advance() {
    const t = this;
    if (t.isWaiting() || !t.task) return false;
    if (t.waiting) {
      if (t.waiting == 'js') t.canStep = false; // the statement is this step
      CPU_LAST_INTERRUPT_TIME += Date.now() - t.waitingSince; // the time spent by the user does not count
      t.waiting = null;
    }
    t.active = true;
    t.result = undefined;
    let state;
    try { state = t.task.next(); }
    catch (err) {
      if (!(err instanceof JSInterrupted)) { t.abandon(); throw err; }
      console.warn(err.message + '\n' + err.stack);
      t.task = err.task; // the end of the routine
      t.callers = err.callers;
      t.waiting = err.why;
      return false;
    }
    finally { t.active = false; t.sync = 0; }
    if (state.done) {
      t.result = state.value;
      t.end();
      return true;
    }
    if (state.value == 'stopped') t.end(); // after an error, nothing goes on
    return false;
  }

  end() {
    this.task = this.queue.shift() || null;
    this.callers = [];
    this.frame++;
  }

  // An exception stopped the task: the CPU must be able to execute something else
  abandon() {
    if (DEBUGGER_insideInvoke) {
      DEBUGGER_insideInvoke = null;
      M68K_INTERRUPT_STATE = null;
      MACHINE.super = false;
      MACHINE.superStack = MACHINE.endSuperStack;
      regs.a[7] = MACHINE.endUserStack;
    }
    this.waiting = null;
    this.sameInstr = false;
    this.end();
  }

  static isTask(v) { return v instanceof Object && v[Symbol.toStringTag] === 'Generator'; }

  // Called from JavaScript that can not be suspended: an event, a callback, the console of the browser...
  // v: a task, or the result of a function that was not converted, which is returned
  launch(v) {
    const t = this;
    if (!FXRunner.isTask(v)) return v;
    if (!t.active) {
      if (t.task) { // the program is paused: do it later
        t.queue.push(v);
        return undefined;
      }
      t.task = v;
      t.advance();
      return t.result;
    }
    t.sync++;
    const state = v.next();
    t.sync--;
    if (state.done) return state.value;
    if (state.value == 'stopped') return undefined;
    throw new JSInterrupted(v, state.value, t.callers.slice());
  }
}

var RUN = new FXRunner();
