# M68KWB MCP server

Lets an AI assistant assemble, run, look at and debug your FX in the M68KWB browser page.
It needs Node.js 18 or more. There is nothing to install: it has no dependency.

## With Claude Code

In a terminal, once (replace the path by yours):

    claude mcp add --scope user m68kwb -- node C:\path\to\M68KWB_Beta\mcp\server.js

Then start `claude` in the M68KWB folder and ask, for example: "run Amiga sprites and show me a screenshot".

## With Claude Desktop, or another MCP client

Add this to its MCP configuration file:

    {
      "mcpServers": {
        "m68kwb": {
          "command": "node",
          "args": ["C:\\path\\to\\M68KWB_Beta\\mcp\\server.js"]
        }
      }
    }

## How it works

- The assistant starts the server, which opens http://localhost:9230/?mcp in your browser. No other web server is needed.
- With `?mcp` in its address, the page can be controlled by the assistant. You see everything it does, and the page still works as usual. Alert boxes are not displayed: their text goes to the assistant.
- `run_fx` reloads the page, so your last changes are always taken.
- Only one page at a time is controlled: the last one opened.
- Everything stays on your computer: the server refuses connections from other machines and from other web sites.
- `run_javascript` lets the assistant execute any JavaScript in the page.

## With a VS Code debug session

Nothing to set: when M68KWB is open in Live Preview for the VS Code debugger, the assistant uses this page instead of opening its own one.

- Both see and control the same program. When the assistant steps, continues or stops, VS Code follows: source line, registers, memory.
- Your breakpoints also stop the assistant. It has its own ones, which are not in the list of VS Code, and can only remove these.
- You can ask for example "why is d3 wrong here?" when the program is stopped at a breakpoint.
- When the assistant changes a source and starts the FX again, the debug session starts again with the new files.
- It needs the version 0.3.0 or more of the M68KWB Debug extension. With an older one, the debug session ends when the assistant starts the FX again.
- The page looks for the server at `VSCODE_CONFIG.MCP_URL` (`config.js`). Set it to `''` to keep the assistant out of your debug sessions.

Options: `--port 9230` first port to try, `--no-open` to open the page yourself.

## Tools

| Tool | Use |
| --- | --- |
| list_fx, run_fx | list the FX of user_fx.js, assemble and start one, get the errors with file and line |
| get_status | running, paused, stopped by an error, messages, cycles per frame, benchmarks |
| screenshot | what is displayed |
| run_frames | run some frames, and measure their CPU cycles |
| pause, continue, step | debugger, step into / over / out |
| set_breakpoint, clear_breakpoints | on a label, an address, a file and line, or when a variable is written |
| get_registers, set_registers | CPU registers |
| read_memory, write_memory | by address, label (`table+4`) or register (`4(a0)`), custom registers included |
| find_symbols, list_code | labels and constants, assembled code with addresses, bytes and cycles |
| call_routine | call one routine with chosen registers, and get its result and its cycles |
| run_javascript | evaluate JavaScript in the page |

Tests: `node tests/test_mcp.js`
