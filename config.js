// -----------------------------------------------------------------------
// ------------------ ASSEMBLER / DISASSEMBLER SETTINGS ------------------
// -----------------------------------------------------------------------
const ASSEMBLER_CONFIG = {
    // --------------------------------------------------
    // CORE SETTINGS
    // --------------------------------------------------

    // bytes reserved to assemble the code in memory. Automatically increased if the code section contains more data than this
    CPU_CODE_SECTION_BYTES : 64*1024,

    // true: data (dc, ds, dcb, blk, incbin) declared in a code section stays between the instructions in memory, as on the real machine.
    //       A source file without any section directive is a code section.
    //       Data declared in data and bss sections is stored after the code section.
    // false: all the data is stored after the code section, wherever it is declared
    data_in_code_section : true,


    // --------------------------------------------------
    // ASSEMBLER COMPATIBILITY SETTINGS
    // --------------------------------------------------
    // This section lists issues I had trying to compile with different options using vasm. Especially, "-devpac" mode on vasm to generate Atari executables is less permissive than vasm for Amiga for example.
    // So the below flags allow additional checks to ensure real assembler compatibility.

    // forbid things like "move.w #3* 2,d0" and forces no spaces after an operator.
    no_space_after_operator : true,

    // forbid things like "move.w #42, d0" and forces no spaces after the coma separating source and dest args.
    no_space_after_coma : true,

    // when defining constants using "EQU" or "=", vasm (at least in devpac mode) needs to have the constant (label) name start at the beginning of the line (1st column).
    // otherwise, you'll get a "unknown mnemonic" error.
    no_space_before_EQU : true,

    // Throw a blocking error if a word or long is declared at an odd address using dc.x, e.g:
    // dc.b v1  ; next address will be odd
    // dc.w v2  ; declaring a word at an odd address ==> throw error!
    check_dc_align : true,

    // If true, logs in your browser's console all the evaluations of conditional expressions.
    // It will also log constants that are registered as the assembly goes on (EQU, =)
    // Can be used to understand what is assembed and what isn't
    // e.g. IFD,IFND,IFEQ, etc.
    log_conditional_blocks : false,

    // If true, logs in your browser's console all the registered labels
    log_labels : false,

    // --------------------------------------------------
    // MISC SETTINGS
    // --------------------------------------------------
    
    // the below array lists constants that will be automatically defined when assembling code.
    // this can be useful to have specific code assembled only on the real emulator/machine and vice-versa.
    // e.g. IFD M68KWB .... ELSE ... ENDC
    defines : [
        {name: "M68KWB", value: 1}, // DO NOT REMOVE THIS ONE!!!!! same as "M68KWB EQU 1" in a .asm file
        //... add your own defines here
    ],

    overrideIncludes : [
        {override: "ldos_atari.inc", with: null}    // ignore inclusions of LDOS
    ],

    // true: the same file can be included several times, as vasm does.
    //       Each include inserts the file again. If the file declares labels, protect it with an include guard:
    //       IFND MYFILE_I
    //       MYFILE_I EQU 1
    //       ... content of the file ...
    //       ENDC
    // false: including the same file twice is an error
    allow_duplicate_includes : true,

    // verify that the destination address is within range when using short branches (e.g. bcc.s, bcc.b)
    check_branch_size : true,

    // number of instructions that can be rewound (about 100 bytes of memory each)
    time_machine : 10000,

    // Allow ds.x 0, e.g: "ds.l 0". Not allowed by default, avoids stupid mistakes when wanting to tyoe "dc.l 0" and typing "ds.l 0" instead 
    allow_ds_0 : false,

    // if true (recommended), for a given macro, the MACRO and ENDM keywords will need to be in the same file. This avoids declaring MACRO and forgetting the ENDM
    force_same_file_macro : true,

    // Useful for generated code and modified code. Forces instr data to be a certain size.
    // for example, if force_instr_dataLen is 0, then
    // or.w d6,0(a4) wil translate to $8D54, which is or.w d6,(a4).
    // But if force_instr_dataLen is 2, or.w d6,0(a4) wil translate to $8D6C.0000, which is or.w d6,$0000(a4).
    force_instr_dataLen : 0
};


// -----------------------------------------------------------------------
// -------------------------- DEBUGGER SETTINGS --------------------------
// -----------------------------------------------------------------------
const DEBUGGER_CONFIG = {
    // Maximum hardware breakpoints count (set from the command line). The more, the slower ;)
    MAX_HW_BPT: 4,

    // Tells whether the debugger should show DC.B/W/L lines or not
    SHOW_DC: true,

    // --------------------------------------------------
    // SYNTAX COLORING SETTINGS
    // HTML web colors (#rrggbb, check on the web if you don't know what HTML colors are)
    // Why is it not in the .css file? Because.
    // if you want to change the lne highlight color when tracing or placing a break point, look for .highlight_row in soundy.css
    // --------------------------------------------------
    sytax_coloring: {
        defaultCol      : '#389edb',
        InstrSizeCol    : '#187ebb',
        LabelCol        : '#78cfdb',
        JSCol           : '#d8cfdb',
        CommentCol      : '#489fab',
        arg_imm_col     : '#00c5ff',
        arg_abs_col     : '#c500ff',
        arg_reg_col     : '#889efb',
        arg_ind_col     : '#dda500'
    },

    // if set to true, the JavaScript of the FX can be traced line by line, like its asm. It makes this JavaScript slower.
    // Same as pressing alt + j in the page. VS Code does it by itself when there is a breakpoint in the JavaScript
    trace_js: false,

    // if set to true, all alert boxes will be directed to the console instead
    NO_ALERT:false,

    // the preview canvas will automatically fill the whole width of the browser's window
    // whenever the browser's window width is lower than MAX_PREVIEW_AUOTOSCALE.
    // The other ways around, the render canvas will automatically scale whenever the
    // browser's window width is below MAX_PREVIEW_AUOTOSCALE.
    // The web page's elements also re-organize to fit a more vertical display
    MAX_PREVIEW_AUOTOSCALE:800
};


// -----------------------------------------------------------------------
// ---------------------------- CPU SETTINGS -----------------------------
// -----------------------------------------------------------------------
let CPU_CONFIG = {
    // infers a breakpoint at runtime if there's a division overflow
    check_div_overflow : true,

    // This setting is used to detect infinite loops
    // If a frame executes more than watchdog_maxInstr CPU instructions, the execution pauses (the system enters the debugger in step mode).
    // Note that you can change this value at runtime (for example when you need to precalc huge tables at init):
    // From ASM code:
    // ;>JS CPU_CONFIG.watchdog_maxInstr = 0
    // From JS code:
    // CPU_CONFIG.watchdog_maxInstr = 0;
    // Setting this param to 0 disables the watchdog feature
    watchdog_maxInstr : 400000,
    // if true, will forbid writing outside of fx data or custom regs
    auto_write_protect : true,
    // if true, will forbid reading outside of fx data or custom regs
    auto_read_protect : true,
    // false: the VBL routine is called every 16 ms, with the clock of your computer.
    // true: it is called each time the CPU has executed the cycles of a frame, so that two runs are always the same.
    // While tracing, the cycles are always used
    vbl_from_cycles : false
}

// -----------------------------------------------------------------------
// ------------------------- AMIGA OCS SETTINGS --------------------------
// -----------------------------------------------------------------------
const OCS_CONFIG = {
    RAMSIZE                 : 512 * 1024,
    STACKSIZE               : 4 * 1024,
    // ticks per second is used to trigger VBL interrupts
    M68K_TICKS_PER_SECOND   : 7093790,
    // 2: exact durations of the 68000 (Motorola). 4: as on the ST, the CPU waits for a multiple of 4 cycles before each access to the bus.
    CPU_BUS_ALIGN           : 2,
    // true: counts the cycles that the 68000 loses because the display (bitplanes, sprites, copper), the sound and the blitter use the memory,
    //       and the time taken by the blitter. This is what happens on an Amiga 500.
    // false: only counts the instructions, as if the program was in fast memory, and the blitter takes no time
    count_dma               : true,
    // Horizontal position of a copper WAIT whose next MOVE shows from the leftmost pixel of the image, border included.
    // 1 unit = 2 low resolution pixels: a standard screen (DIWSTRT = $2c81) begins 36 pixels further, at $3c ($3d in a copperlist).
    COPPER_SCREEN_LEFT_X    : 0x2a,
    // Avoid drawing insanely long lines and freeze your browser 8below value is max dx or dy in pixels)
    AMIGA_line_maxLen       : 1000,
    // Tries to force you to wait for blitter before any write to BLTSIZE.
    // Blitter operations are executed immediately and entierely, so in M68KWB, there is no need to wait for Blitter.
    // Still, to help avoid issues on the real Amiga, a flag is set when the blitter starts. 
    // This flag is cleared whenever an instruction reads DMACONR (not even bit 6, just any bus read access to DMACONR).
    // When the blitter starts, it checks if the flag is cleared, and raises a breakpoint otherwise.
    force_blitter_wait      : true
}

// -----------------------------------------------------------------------
// -------------------------- ATARI ST SETTINGS --------------------------
// -----------------------------------------------------------------------
const ST_CONFIG = {
    RAMSIZE                 : 512 * 1024,
    STACKSIZE               : 4 * 1024,
    // ticks per second is used to trigger VBL interrupts
    M68K_TICKS_PER_SECOND   : 8012800,
    // The CPU waits for a multiple of 4 cycles before each access to the bus, because it shares the memory with the video. 2: no waiting
    CPU_BUS_ALIGN           : 4
}

// -----------------------------------------------------------------------
// ------------------------- ATARI STe SETTINGS --------------------------
// -----------------------------------------------------------------------
const STE_CONFIG = {
    CHECK_VIDEO_BASE_ADRS   : true,         // make sure that video base address is even (low bit is ignored by the hardware, having this option to true makes sure the lowet bit is no used)
    RAMSIZE                 : 1024 * 1024 * 3, // 3 megs
    STACKSIZE               : 4 * 1024,
    // ticks per second is used to trigger VBL interrupts
    M68K_TICKS_PER_SECOND   : 8012800,
    // The CPU waits for a multiple of 4 cycles before each access to the bus, because it shares the memory with the video. 2: no waiting
    CPU_BUS_ALIGN           : 4
}

// -----------------------------------------------------------------------
// --------------------------- SOUND SETTINGS ----------------------------
// -----------------------------------------------------------------------
// Only used by the FX with hasAudio : true in user_fx.js
const SOUND_CONFIG = {
    // Volume when the page is opened for the first time (0..100). Then the slider of the page is remembered
    VOLUME                  : 70,
    // Delay between the picture and the sound, in milliseconds. If you hear interruptions, increase it
    LATENCY                 : 40,
    // Amiga: 100 = channels 0 and 3 on the left, 1 and 2 on the right, as the real one. 0 = mono. Around 60 is more pleasant with headphones
    AMIGA_STEREO            : 100,
    // Amiga: low pass filter of the Amiga 500, in Hz. 0 = no filter, as on the Amiga 1200
    AMIGA_LOWPASS           : 4900
}

// -----------------------------------------------------------------------
// --------------------- VSCODE PLUGIN SETTINGS --------------------------
// -----------------------------------------------------------------------
const VSCODE_CONFIG = {
    // if true, will connect to the VSCode plugin's debuger
    // if false, will run in standalone mode without counting on vscode for debugging
    AUTO_CONNECT    : true,
    // if true, will keep the focus on the render window
    // if false, will scroll to show the current instruction whie debugging
    RENDER_FOCUS    : true,
    URL             : 'ws://localhost:9229',
    // MCP server (see mcp/README.md): lets an AI assistant use the page that is debugged with VS Code. '' to forbid it
    MCP_URL         : 'ws://localhost:9230/mcp',
    // changing this one can make some fx become not debuggable
    ROOT_FOLDER     : "m68kwb_beta"    
}

// -----------------------------------------------------------------------
// ------------------------------ DEV SETTINGS ---------------------------
// -----------------------------------------------------------------------
// Used only by Soundy for temp tests, you don't need that
const TEST_CONFIG = {
    RUN_CHAIN    : false,
}