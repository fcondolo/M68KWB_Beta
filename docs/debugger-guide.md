---
title: M68KWB debugger guide
subtitle: For the VS Code extension M68KWB Debug 0.9.0, 31 December 2026
---

This guide explains how to look at your program, how to **add a watch**, how to **add an M68K check** (lock a register, protect memory), and how to let an AI assistant debug with you through **MCP**.

All the examples use the FX "Amiga sprites" of M68KWB (`fx/tutorials/AmigaSprites.asm`), so you can try them as you read. The screenshots come from that FX.

# Start a debug session

1. In VS Code, open the folder `M68KWB_Beta`, then the `.asm` or `.js` file of an FX that is declared in `user_fx.js`.
2. Click in the margin, left of a line number, to set a breakpoint (or press F9).
3. Press F5.
4. Open `index.html` with Live Preview, if it isn't open already.

The program stops at your breakpoint. Everything below is in the **Run and Debug** side bar (Ctrl+Shift+D) or in the **Debug Console** (Ctrl+Shift+Y).

If nothing happens, check that `VSCODE_CONFIG.AUTO_CONNECT` is `true` in `config.js`, and that the folder is really called `M68KWB_Beta`.

# Add a watch

A watch is an expression whose value is displayed each time the program stops. Use it for the values that you want to follow while you step.

![The Watch view. The values with a blue background have changed since the last stop.](images/watch.png)

## Three ways to add one

- **In the Watch view:** put the mouse over its title, click **+** (Add Expression), type the expression and press Enter.
- **From the source:** right click on a register or a label, then **Add to Watch**. To watch a whole operand such as `4(a0,d1.w)`, select it first.
- **From the Variables view:** right click on a register or a variable, then **Add to Watch**.

To change an expression, double click on it. To remove it, click the cross at the end of its line. Watches are kept when you restart the program.

## What you can write

| Expression | What it displays |
| --- | --- |
| `d1` `d1.w` `d1.b` | The register, or its low word or byte |
| `(a0)` `4(a0).w` `4(a0,d1.w).l` | The memory at this address. Without a size: a word |
| `time` | The value of the variable `time`. Its size is the one of its `dc` or `ds` |
| `ball+4.w` | The word 4 bytes after the label `ball` |
| `#ball` | The address of the label `ball` |
| `[#ball+d2*68].w` | The memory at an address that you compute. Here, the start of ball number d2, as each one takes 68 bytes |
| `$dff180.w` | A hardware register |
| `d2.w == 2 && time > 10` | A comparison: 1 if it is true, 0 if not |

A value is displayed in hexadecimal, then in decimal, then as a negative number if it can be one, then with its address: `$07e0  2016   at $100c8`.

## Good to know

- `time` is the value of the variable, and `#time` is its address, as in an instruction.
- In a watch, `d1.w = 5` compares, it does not change d1. To change a value, right click on the watch and choose **Set Value**, or type `d1.w = 5` in the Debug Console.
- Watches are only calculated when the program stops. To see values move while it runs, use the **M68K Memory** panel.
- "Unknown name" means that no label or constant has this name in the program that is running.
- In a `.js` file, a watch can be any JavaScript expression.

## Stop when a value changes

Right click on a watch, then choose:

- **Break on Value Change**: stops on the instruction that changes it. It also works on a register, from the Variables view.
- **Break on Value Read**: stops on the instruction that reads it.
- **Break on Value Access**: stops for both.

They then appear in the Breakpoints view, where you can remove them. An instruction such as `addq.w #1,time` reads and writes, so it also stops a "Read" breakpoint. Writes of the Amiga blitter are seen too.

## Watches written in the source

This line adds a watch from the program itself. Put it in your init routine:

```
 ;>JS WATCHES.add("time", label("time"), WATCH_WORD, WATCH_HEX)
```

It is displayed in **Variables > Watches and benchmarks**, and in the Toolbox of the M68KWB page (Shift+T). For the other assemblers, this line is only a comment.

# Add an M68K check

A check is a rule that your program must respect. When an instruction breaks it, the program stops on this instruction and tells you what happened. There are three kinds:

| Check | It stops when | Use it when |
| --- | --- | --- |
| **Lock a register** | The register changes | A routine destroys a register that you need |
| **Protect memory** | Something writes there (or reads, if you ask) | A table or a copper list is overwritten |
| **Keep an address register in a buffer** | The register is used to access memory outside of the buffer | A loop goes too far |

The program must be stopped to add one. The **M68K Checks** panel lists them all, including those that your program sets with `lock()` or `protect()`. The cross at the end of a line removes it.

![The M68K Checks panel: a locked register, two protected zones, and the form to protect memory.](images/checks-panel.png)

## Lock a register

1. In the **M68K Registers** panel, click the **name** of the register (clicking its value changes the value).
2. If you want, type a reason. It is displayed when the program stops.
3. Click the part to lock: `.l` the whole register, `.w` the low word, `.b` the low byte, `.h` the high word. **until return** locks the whole register until the end of the current routine.

![Click d2, type a reason, then click .w](images/lock-menu.png)

A locked register has a coloured frame. To unlock it, click its name again, then **Unlock**.

In the Debug Console: `lock d2.w index of the ball`, `lock d2 return`, `unlock d2`, `unlock all`.

## Protect memory

1. In the form of the **M68K Checks** panel, type a label or an address: `ball`, `4(a0)`, `$20000`.
2. Type a size in bytes, or leave it empty to protect everything up to the next label.
3. Choose what stops the program: **write**, **read** or **both**.
4. Type a reason if you want, then click **Protect**.

A faster way, against writes only: right click on a label in the source, **M68KWB > Protect Memory**.

![Right click on attached_even in the source. Add to Watch is in the same menu.](images/editor-menu.png)

In the Debug Console: `protect ball`, `protect ball 68 all first ball`, `unprotect ball`, `unprotect all`. Here, `68` is the size, `all` means reads and writes, and the rest is the reason.

## Keep an address register in a buffer

1. In **M68K Registers**, click the name of an address register, such as a0.
2. Type the label of the buffer, then click **Keep in buffer**.

The register may point outside of the buffer. The program only stops if it uses it to read or write there.

In the Debug Console: `keep a0 in ball`, `keep a0 ball attached_even` (start and end), `free a0`.

## Example: who destroys d2?

In "Amiga sprites", a loop uses d2 as the index of the ball. Suppose that somebody changes the routine `setSprite`, and uses d2 in it by mistake (to try it, write d2 instead of d4 on lines 102, 107 and 114). The program then stops with "writing outside of...", far from the real error. To find it:

1. Set a breakpoint on line 69, `bsr setSprite`, and start with F5.
2. When it stops, click `d2` in M68K Registers, type "index of the ball" and click `.w`.
3. Press F5 to continue.

![The program stops on the instruction that changes d2.](images/lock-stop.png)

The program stops in `setSprite`, on `move.w d1,d2`, with the message "Register D2.W is locked for: index of the ball. It was $0, it is now $4a". The routine should have used d4.

## Find who changed a value, afterwards

You don't always think of the check before the problem. **Go Back to Last Change** goes back in time to the last instruction that changed a register or a variable. Right click on it, or type `back d1` or `back time` in the Debug Console:

```
back d1
d1: $5 becomes $4f with "ADD.W   #SCREEN_Y+30,D1"
```

Continue comes back to the present. You can't lock a register while you are in the past.

## Good to know

- When a lock, a protection or a buffer check stops the program, F5 continues. After "writing outside of..." or another error of M68KWB itself, you have to restart.
- After a restart, protected memory stays protected, but locks and buffers are gone: they depend on where the program is.
- If your init routine fills the memory that you protect, a restart will stop there. Continue, or remove the protection.
- The four check boxes of the Breakpoints view switch off one kind of check without removing anything.
- An interrupt may use a register locked by the main program, if it puts its value back before the RTE.
- To allow one instruction to break the rules, write `M68KWB_NOERROR` in its comment.
- To keep a check for good, write it in the source: `;>JS lock("d2", 0xffff, "index of the ball")` and `;>JS protect(label("ball"), 68, "first ball")`. Write `;>JS unlock("d2")` where the register may change again: locking it twice is an error.

# The other features

## See the state of the program

- **M68K Registers**: always visible. Values that changed since the last stop are in colour. Click a value to change it, click a flag to invert it. It also shows the cycles since the last stop.
- **M68K Memory**: type an address, a label or a register such as `a0`. It is refreshed while the program runs. Click a value to change it.
- **Values in the source**: they are at the end of the current line. Put the mouse over any register, operand or label to see its value.
- **Variables**: registers, variables of the program, watches and benchmarks, and **Hardware**, which has the registers of the machine and the decoded copper list.
- **Call Stack**: the routines being executed, then the last branches.
- **Disassembly**: right click in the source, **Open Disassembly View**. Shows opcodes and cycles.

## Breakpoints

| To stop | Do this |
| --- | --- |
| On a line | Click in the margin, or F9 |
| Only in some cases | Right click on the breakpoint, Edit Breakpoint, Expression: `d2.w == 2` |
| After some passages | The same, Hit Count: `5` from the 5th time, `== 5` only the 5th, `% 5` every 5 times |
| Never, but display a message | The same, Log Message: `x is {d0.w}` |
| At the start of a routine | **+** in the title of the Breakpoints view, then the name of the label |
| When a value changes or is read | Right click on the watch or the variable, Break on Value... |

## Move in the program

| Button | Key | What it does |
| --- | --- | --- |
| Continue | F5 | Runs until the next breakpoint |
| Step Over | F10 | Executes one line. A routine called by BSR or JSR is executed as a whole |
| Step Into | F11 | Goes inside the routine |
| Step Out | Shift+F11 | Finishes the routine and goes back to the caller |
| Step Back | | Undoes the last instruction, memory included |
| Reverse | | Goes back to the previous breakpoint |
| Restart | Ctrl+Shift+F5 | Loads the files again and starts again |

**Jump to Cursor**, in the right click menu of the source, changes the next instruction to execute. What the blitter and the hardware registers did can't be undone. The number of instructions remembered is `time_machine` in `config.js`.

## Debug Console

It accepts any expression of a watch, plus `d0 = $1234` to change a value and these commands:

| Command | Use |
| --- | --- |
| `lock` `unlock` | Lock a register |
| `protect` `unprotect` | Protect memory |
| `keep` `free` | Keep an address register in a buffer |
| `checks` | List everything that is locked or protected |
| `back` | Go back to the last change of a value |
| `js` | Execute JavaScript, as in a `;>JS` line: `js label("ball")` |
| `help` | List the commands |

## Debug the JavaScript of an FX

Set a breakpoint in its `.js` file. Step Into goes from the JavaScript to the assembly called by `invoke68K`, and comes back. The first breakpoint in the file asks you to restart the session. The program can't stop in a callback (`forEach`), a constructor or an `async` function.

## Profile a frame

Click the dial at the end of the debug toolbar. The **M68K Profiler** panel records 50 frames and shows where the cycles of the longest one go: by routine, by label and by source line. On the Amiga, the cycles include the time lost because the display, the sound and the blitter use the memory; the blits are drawn under the timeline. The JavaScript is not counted.

# Debug with an AI assistant (MCP)

MCP is a standard way to give tools to an AI assistant. The M68KWB server lets it do what you do in the debugger: assemble, run, take screenshots, set breakpoints, step, read registers and memory, or call one routine and count its cycles. It can then check its own changes instead of guessing.

## Install it once

You need Node.js 18 or later. For Claude Code, type this in a terminal, with your own path:

```
claude mcp add --scope user m68kwb -- node C:\path\to\M68KWB_Beta\mcp\server.js
```

For Claude Desktop, or another MCP client, add this to its MCP configuration file:

```json
{
  "mcpServers": {
    "m68kwb": {
      "command": "node",
      "args": ["C:\\path\\to\\M68KWB_Beta\\mcp\\server.js"]
    }
  }
}
```

Then start the assistant in the M68KWB folder, and ask in your own words. The page opens by itself in your browser.

## What you can ask

- "Run Amiga sprites and show me a screenshot."
- "My FX stops with an error. Find why and correct it."
- "How many cycles does setSprite take? Make it faster, and check that the result is the same."
- "Which instruction writes in my copper list?"

## Example: find and correct a bug

This is the same bug as above: `setSprite` destroys d2. You ask:

> Amiga sprites stops with an error. Find why and correct it.

These are the tools that lead to the solution, with the real answers of the server, shortened:

| Step | Tool | Answer |
| --- | --- | --- |
| 1. Run the FX | `run_fx` "Amiga sprites" | Stopped by an error: "writing outside of...". a0 is `$12a34`, after the end of the data, and d2 is `$70ce`, but the loop should stop at 3 |
| 2. Stop before the call | `set_breakpoint` AmigaSprites.asm, line 69, then `run_fx` | Paused on `bsr setSprite`, d2 = `$0` |
| 3. Execute the routine | `step` over | d2 = `$4a`: the routine has destroyed it |
| 4. Read the routine | `list_code` setSprite | `$612  MOVE.W D1,D2`, line 102 |
| 5. Correct the source | The assistant edits the file: d4 instead of d2, on 3 lines | |
| 6. Run it again | `clear_breakpoints`, then `run_fx` for 50 frames | Running, no error, 1,822 cycles per frame out of 141,875 |
| 7. Test the routine alone | `call_routine` setSprite with d2 = 1 | d2 is still `$1`, 168 cycles |
| 8. Look at the result | `screenshot` | The picture below |

![The screenshot that the assistant receives at the end.](images/mcp-screenshot.png)

An assistant may take another path to the same result. These calls were made one by one to write this guide.

## With your VS Code debug session

There is nothing to set. If you are debugging in VS Code, the assistant uses the same page. You see what it does in your editor, and your breakpoints stop it too. It has its own breakpoints and can't remove yours.

This is useful when you are stuck. In the example of the locked register, stop there and ask "why does it stop here?". The assistant calls `get_status` and receives:

```
state: paused in the debugger
lastError: Register D2.W is locked for: index of the ball. It was $0, it is now $4a
```

The reason that you type in a lock therefore helps the assistant too.

## Good to know

- Everything stays between your computer and your assistant: the server refuses connections from other machines.
- The assistant can change your source files and execute JavaScript in the page. Commit your work before you ask for changes.
- `call_routine` needs a program that is running, not paused.
- To keep the assistant out of your debug sessions, set `VSCODE_CONFIG.MCP_URL` to `''` in `config.js`.
- `mcp/README.md` lists all the tools.
