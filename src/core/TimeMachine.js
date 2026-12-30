var TIME_MACHINE = null;

// Remembers the last instructions executed, so that they can be undone and redone.
// Before each instruction, the registers are saved. During the instruction (and the JavaScript that follows it),
// the previous value of each piece of memory written by setRAMValue() is saved.
// What the blitter writes, and the hardware registers, are not remembered.
class M68K_TimeMachine {
    constructor(
    ) {
        let t = this;

        // check if the time_machine option is present and correct in config.js
        if (
            (!ASSEMBLER_CONFIG.time_machine) ||
            isNaN(ASSEMBLER_CONFIG.time_machine) ||
            (ASSEMBLER_CONFIG.time_machine <= 0) 
        ) {
            return;
        }

        t.len               = Math.max(2, Math.floor(ASSEMBLER_CONFIG.time_machine));
        t.regsSize          = 23;
        t.regs              = new Uint32Array(t.len * t.regsSize); // registers before each instruction
        t.writes            = new Array(t.len);                    // memory written by each instruction: address, size, value, address, size, value...
        t.presentRegs       = new Uint32Array(t.regsSize);
        t.maxWrites         = 3 * 4096; // per instruction, JavaScript included. Above that, the past is forgotten
        t.paused            = false;
        t.travelling        = false;
        t.clear();
        TIME_MACHINE        = t;
    }

    // forgets the past
    clear() {
        let t = this;
        t.first = 0; // oldest instruction that can be undone
        t.count = 0; // number of instructions executed
        t.cur   = 0; // number of instructions executed at the moment that is displayed. Same as count: present
    }

    saveRegs(e, o) {
        for (let i = 0; i < 8; i++) {
            e[o + i] = regs.d[i];
            e[o + 8 + i] = regs.a[i];
        }
        e[o + 16] = M68K_IP;
        e[o + 17] = regs.x;
        e[o + 18] = regs.n;
        e[o + 19] = regs.z;
        e[o + 20] = regs.v;
        e[o + 21] = regs.c;
        e[o + 22] = regs.sr;
    }

    restoreRegs(e, o) {
        for (let i = 0; i < 8; i++) {
            regs.d[i] = e[o + i];
            regs.a[i] = e[o + 8 + i];
        }
        M68K_IP = e[o + 16];
        regs.x = e[o + 17];
        regs.n = e[o + 18];
        regs.z = e[o + 19];
        regs.v = e[o + 20];
        regs.c = e[o + 21];
        regs.sr = e[o + 22];
    }

    // called before each instruction
    onCPUInstr() {
        let t = this;
        const i = t.count % t.len;
        t.saveRegs(t.regs, i * t.regsSize);
        t.writes[i] = null;
        t.count++;
        t.cur = t.count;
        if (t.count - t.first > t.len) t.first = t.count - t.len;
    }

    // called before each write. _val is the value that is about to be replaced
    onMemoryWrite(_adrs, _val, _size) {
        let t = this;
        if (t.paused || t.travelling || t.count == t.first || t.cur != t.count || CPU_isCustomAdrs(_adrs))
            return;
        const i = (t.count - 1) % t.len;
        let w = t.writes[i];
        if (!w) w = t.writes[i] = [];
        if (w.length >= t.maxWrites) {
            t.clear();
            return;
        }
        w.push(_adrs, _size, _val);
    }

    isPresent() {
        return this.cur == this.count;
    }

    // exchanges the memory and the values remembered for an instruction
    swapWrites(i, forwards) {
        const w = this.writes[i];
        if (!w) return;
        const ram = MACHINE.ram;
        const n = w.length / 3;
        for (let k = 0; k < n; k++) {
            const j = (forwards ? k : n - 1 - k) * 3;
            const a = w[j], size = w[j + 1];
            let v = w[j + 2], old = 0;
            for (let b = 0; b < size; b++) old = ((old << 8) | ram[a + b]) >>> 0;
            for (let b = size - 1; b >= 0; b--) { ram[a + b] = v & 0xff; v >>>= 8; }
            w[j + 2] = old;
        }
    }

    // Moves by one instruction, without refreshing the display. Returns false if there is nothing further
    move(forwards) {
        let t = this;
        if (forwards) {
            if (t.isPresent()) return false;
            t.swapWrites(t.cur % t.len, true);
            t.cur++;
        } else {
            if (t.cur <= t.first) return false;
            if (t.isPresent()) t.saveRegs(t.presentRegs, 0);
            t.cur--;
            t.swapWrites(t.cur % t.len, false);
        }
        if (t.isPresent()) t.restoreRegs(t.presentRegs, 0);
        else t.restoreRegs(t.regs, (t.cur % t.len) * t.regsSize);
        return true;
    }

    // Moves until stop() returns true, or until the end. Returns true if stop() did
    travel(forwards, stop) {
        while (this.move(forwards)) {
            if (stop()) return true;
        }
        return false;
    }

    traceForwards() {
        if (this.move(true)) DEBUGGER_onTimeMachine();
        else main_Info("Time machine: can't go further in the future");
    }

    traceBackwards() {
        if (this.move(false)) DEBUGGER_onTimeMachine();
        else main_Info("Time machine: can't go further in the past. See 'time_machine' in ASSEMBLER_CONFIG (config.js)");
    }

    restorePresent() {
        this.travel(true, () => false);
    }
}
