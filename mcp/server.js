#!/usr/bin/env node
/*
MCP server of M68KWB: lets an AI assistant (Claude Code, Claude Desktop...) assemble, run and debug the FX in the browser page.
It needs Node.js 18 or more, and nothing else. See README.md to install it.

  AI assistant  <-- stdin/stdout (MCP) -->  this server  <-- http + websocket -->  M68KWB page in the browser

Options:
  --port 9230       first port to try
  --no-open         do not open the browser automatically
The page is only reachable from this computer.
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const option = name => { const i = process.argv.indexOf('--' + name); return i < 0 ? null : (process.argv[i + 1] || true); };
const FIRST_PORT = parseInt(option('port')) || 9230;
const OPEN_BROWSER = !process.argv.includes('--no-open');
const VERSION = '1.0.0';
let port = 0;

const log = msg => process.stderr.write('[m68kwb] ' + msg + '\n'); // stdout is reserved to MCP messages
const wait = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ web server: gives the files of M68KWB to the browser

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf' };

// The parser asks for its files in upper case: outside of Windows, look for the real name
function findFile(rel) {
  const full = path.resolve(ROOT, rel);
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) return null;
  if (fs.existsSync(full)) return full;
  let cur = ROOT;
  for (const part of path.relative(ROOT, full).split(path.sep)) {
    let names;
    try { names = fs.readdirSync(cur); } catch (e) { return null; }
    const name = names.find(n => n.toUpperCase() == part.toUpperCase());
    if (!name) return null;
    cur = path.join(cur, name);
  }
  return cur;
}

const isLocalHost = h => h == 'localhost:' + port || h == '127.0.0.1:' + port;

const web = http.createServer((req, res) => {
  const fail = (code, msg) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(msg); };
  if (!isLocalHost(req.headers.host)) return fail(403, 'forbidden'); // protects from other web sites pretending to be this one
  if (req.method != 'GET' && req.method != 'HEAD') return fail(405, 'not allowed');
  let rel;
  try { rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, ''); } catch (e) { return fail(400, 'bad url'); }
  let file = findFile(rel || 'index.html');
  try { if (file && fs.statSync(file).isDirectory()) file = findFile(path.join(rel, 'index.html')); } catch (e) { file = null; }
  if (!file || path.relative(ROOT, file).split(path.sep).some(p => p.startsWith('.'))) return fail(404, 'not found: ' + rel);
  fs.readFile(file, (err, data) => {
    if (err) return fail(404, 'not found: ' + rel);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).substring(1).toLowerCase()] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
    res.end(req.method == 'HEAD' ? undefined : data);
  });
});

// ------------------------------------------------------------------ websocket: talks to the page

let page = null;        // {socket, loaded, loading}
let nextId = 1;
const pending = new Map();
let onPageEvent = [];   // functions waiting for something new from the page

function sendFrame(socket, text) {
  const data = Buffer.from(text);
  let head;
  if (data.length < 126) head = Buffer.from([0x81, data.length]);
  else if (data.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
  socket.write(Buffer.concat([head, data]));
}

web.on('upgrade', (req, socket) => {
  // The page can come from another web server of this computer (Live Preview, when it is debugged with VS Code), never from another site
  let origin = '';
  try { origin = new URL(req.headers.origin).hostname; } catch (e) { }
  const key = req.headers['sec-websocket-key'];
  if (req.url != '/mcp' || !key || !isLocalHost(req.headers.host) || !['localhost', '127.0.0.1', '[::1]'].includes(origin)) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  if (page) sendFrame(page.socket, JSON.stringify({ cmd: 'replaced' }));
  const me = page = { socket, loaded: false, loading: false };

  let buf = Buffer.alloc(0), parts = [];
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      let len = buf[1] & 127, ofs = 2;
      if (len == 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); ofs = 4; }
      else if (len == 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); ofs = 10; }
      const masked = buf[1] & 128;
      if (!masked || len > 64 * 1024 * 1024) { socket.destroy(); return; }
      if (buf.length < ofs + 4 + len) return;
      const mask = buf.subarray(ofs, ofs + 4);
      const data = Buffer.from(buf.subarray(ofs + 4, ofs + 4 + len));
      for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
      const opcode = buf[0] & 15, last = buf[0] & 128;
      buf = buf.subarray(ofs + 4 + len);
      if (opcode == 8) { socket.end(); return; }
      if (opcode == 9) { socket.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; }
      if (opcode > 2) continue;
      parts.push(data);
      if (last) { const text = Buffer.concat(parts).toString(); parts = []; try { onPageMessage(me, JSON.parse(text)); } catch (e) { log('bad message from the page: ' + e.message); } }
    }
  });
  const closed = () => {
    if (page !== me) return;
    page = null;
    for (const [id, p] of pending) p.reject(new Error('The page was closed or reloaded'));
    pending.clear();
    pageEvent();
  };
  socket.on('close', closed);
  socket.on('error', closed);
});

function pageEvent() { const l = onPageEvent; onPageEvent = []; l.forEach(f => f()); }

function onPageMessage(from, msg) {
  if (msg.event) {
    if (msg.event == 'hello') { from.loaded = msg.loaded; from.loading = msg.loading; }
    if (msg.event == 'loaded') { from.loaded = true; from.loading = false; }
    pageEvent();
    return;
  }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error !== undefined) p.reject(new Error(msg.error)); else p.resolve(msg.result);
}

// Waits until the condition is true. Returns false after the timeout
async function waitFor(condition, timeout) {
  const end = Date.now() + timeout;
  while (!condition()) {
    const left = end - Date.now();
    if (left <= 0) return false;
    let done;
    const event = new Promise(r => { done = r; onPageEvent.push(r); });
    await Promise.race([event, wait(Math.min(left, 500))]);
    onPageEvent = onPageEvent.filter(f => f !== done);
  }
  return true;
}

const pageURL = () => `http://localhost:${port}/?mcp`;

function openBrowser() {
  const [cmd, args] = process.platform == 'win32' ? ['cmd', ['/c', 'start', '', pageURL()]] : process.platform == 'darwin' ? ['open', [pageURL()]] : ['xdg-open', [pageURL()]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', e => log('could not open the browser: ' + e.message));
  child.unref();
}

async function needsPage() {
  if (page) return;
  await waitFor(() => page, 1500); // it may be reconnecting
  if (page) return;
  if (OPEN_BROWSER) { openBrowser(); await waitFor(() => page, 20000); }
  if (!page) throw new Error('M68KWB is not open in the browser. Please open ' + pageURL());
  await waitFor(() => page && !page.loading, 20000);
}

function send(cmd, args = {}, timeout = 60000) {
  return new Promise((resolve, reject) => {
    if (!page) return reject(new Error('The page is not connected'));
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('The page did not answer. It may be blocked by an endless loop in JavaScript: reload it')); }, timeout);
    pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    sendFrame(page.socket, JSON.stringify({ id, cmd, args }));
  });
}

async function command(cmd, args) {
  await needsPage();
  return send(cmd, args);
}

async function runFX(args) {
  await needsPage();
  const before = page;
  await send('run_fx', args);
  if (!await waitFor(() => page && page !== before, 20000)) throw new Error('The page did not come back after being reloaded');
  if (!await waitFor(() => page && page.loaded, 60000)) return Object.assign({ warning: 'The FX is not loaded after 60 seconds' }, await send('get_status'));
  const status = await send('get_status');
  if (status.state == 'does not assemble' || status.state == 'could not start' || args.frames === 0) return status;
  const after = await send('run_frames', { count: args.frames || 1, pause_after: args.pause_after });
  if (status.messages) after.messages = status.messages.concat(after.messages || []);
  return after;
}

// ------------------------------------------------------------------ tools

const ADDRESS = { type: ['string', 'integer'], description: 'Number, $hexadecimal, label, label+4, register (a0) or 4(a0)' };
const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };
const args = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const READ = { readOnlyHint: true };

const TOOLS = [
  { name: 'list_fx', description: 'Lists the FX (programs) declared in user_fx.js: name, platform (OCS = Amiga 500, ST, STE = Atari), source file.', inputSchema: NO_ARGS, annotations: READ },
  { name: 'run_fx', description: 'Assembles and starts an FX, after reading all its files again: use it after each change of the source. Returns the assembly errors with file and line, or the state after the first frames.',
    inputSchema: args({ name: { type: 'string', description: 'Name of the FX. Default: the last one' }, frames: { type: 'integer', minimum: 0, description: 'Number of frames to run before answering. Default: 1' }, pause_after: { type: 'boolean', description: 'Stop after these frames instead of continuing in the browser' } }), run: runFX },
  { name: 'get_status', description: 'State of the FX: running, paused in the debugger, stopped, errors, messages, frame number, CPU cycles per frame, benchmarks. When paused: registers and next instruction.', inputSchema: NO_ARGS, annotations: READ },
  { name: 'screenshot', description: 'Picture displayed by the FX, as a PNG with the border of the monitor. Also returns the position of the first pixel of the bitplanes in this picture.', inputSchema: NO_ARGS, annotations: READ,
    run: async () => {
      const s = await command('screenshot');
      return { content: [{ type: 'image', data: s.png, mimeType: 'image/png' }, { type: 'text', text: `${s.width}x${s.height}, frame ${s.frame}. The pixel 0,0 of the bitplanes is at ${s.firstPixel.join(',')}` }] };
    } },
  { name: 'run_frames', description: 'Runs a number of frames as fast as possible, and measures the CPU cycles of each frame (last, min, max, average, and how many are available in a frame). On the Amiga, they include the cycles lost because the display and the blitter use the memory (averageLost).',
    inputSchema: args({ count: { type: 'integer', minimum: 1, description: 'Default: 1' }, pause_after: { type: 'boolean', description: 'Stop after these frames instead of continuing in the browser' } }) },
  { name: 'pause', description: 'Stops the program in the debugger, at the next instruction.', inputSchema: NO_ARGS },
  { name: 'continue', description: 'Continues after a pause, a breakpoint or an error, for some frames. Stops before if a breakpoint is reached.', inputSchema: args({ frames: { type: 'integer', minimum: 1, description: 'Default: 1' } }) },
  { name: 'step', description: 'Executes one or several instructions, then returns the registers and the next instruction.',
    inputSchema: args({ mode: { type: 'string', enum: ['into', 'over', 'out'], description: 'into (default): one instruction. over: a BSR or JSR is executed as a whole. out: goes to the RTS of the current routine, without executing it' }, count: { type: 'integer', minimum: 1, maximum: 1000, description: 'Default: 1' } }) },
  { name: 'set_breakpoint', description: 'Stops the program when it reaches an instruction (address, or file and line), or when it writes in memory (on_write). Breakpoints on instructions are kept when the FX is started again.',
    inputSchema: args({ address: ADDRESS, file: { type: 'string', description: 'Name of the source file' }, line: { type: 'integer', minimum: 1 }, on_write: ADDRESS, size: { type: 'integer', enum: [1, 2, 4], description: 'Number of bytes watched by on_write. Default: 2' } }) },
  { name: 'clear_breakpoints', description: 'Removes all the breakpoints.', inputSchema: NO_ARGS },
  { name: 'get_registers', description: 'Values of the CPU registers and flags.', inputSchema: NO_ARGS, annotations: READ },
  { name: 'set_registers', description: 'Changes CPU registers.', inputSchema: args({ values: { type: 'object', description: 'For example {"d0": 5, "a0": "myTable"}', additionalProperties: ADDRESS } }, ['values']) },
  { name: 'read_memory', description: 'Reads the memory or the custom registers ($dff000...). Hexadecimal result.',
    inputSchema: args({ address: ADDRESS, size: { type: 'string', enum: ['b', 'w', 'l'], description: 'Default: w' }, count: { type: 'integer', minimum: 1, maximum: 4096, description: 'Number of values. Default: 16' } }, ['address']), annotations: READ },
  { name: 'write_memory', description: 'Writes values in the memory or in the custom registers.',
    inputSchema: args({ address: ADDRESS, size: { type: 'string', enum: ['b', 'w', 'l'], description: 'Default: w' }, values: { type: 'array', items: ADDRESS, minItems: 1 } }, ['address', 'values']) },
  { name: 'find_symbols', description: 'Finds labels, and constants if asked, whose name contains a text. Gives their address or value, file and line.',
    inputSchema: args({ text: { type: 'string', description: 'Default: everything' }, constants: { type: 'boolean', description: 'Also look for constants (EQU)' }, max: { type: 'integer', minimum: 1, description: 'Default: 100' } }), annotations: READ },
  { name: 'list_code', description: 'Lists the assembled code: address, bytes, instruction, file and line, CPU cycles.',
    inputSchema: args({ address: ADDRESS, count: { type: 'integer', minimum: 1, maximum: 500, description: 'Number of instructions. Default: 20' } }), annotations: READ },
  { name: 'call_routine', description: 'Calls an assembler routine until its RTS, with the given registers. Returns the registers, and the number of cycles and instructions. On the Amiga, cyclesLost is the part of the cycles lost because the display and the blitter use the memory: it depends on the position of the beam. Useful to test or measure a routine alone.',
    inputSchema: args({ label: { type: 'string' }, registers: { type: 'object', description: 'For example {"d0": 5, "a0": "myTable"}', additionalProperties: ADDRESS } }, ['label']) },
  { name: 'run_javascript', description: 'Evaluates JavaScript in the page and returns the result. Useful objects: MACHINE (ram, getRAMValue(address, size, signed), allocRAM), regs (d[], a[], x, n, z, v, c), TOOLS, MYFX (the FX), CODERPARSER_SINGLETON.',
    inputSchema: args({ code: { type: 'string' } }, ['code']) }
];

const INSTRUCTIONS = `M68KWB is a development environment for Amiga (OCS) and Atari ST/STE demos. It assembles 68000 sources and runs them in a browser page.
- The source files are in ${ROOT}: edit them directly, then call run_fx, which assembles again and returns the errors with file and line.
- The FX keeps running in the browser between two commands, unless pause_after is used or the debugger is paused.
- When the user debugs with VS Code, you share the page and its debugger: they see each step in their editor, and their breakpoints also stop your commands. get_status tells it. run_fx starts their debug session again.
- FX are declared in user_fx.js (fxName, platform, rootPath, source, js, asmInit, asmUpdate). asmInit is called once, asmUpdate once per frame.
- A comment that starts with ;>JS contains JavaScript which is executed at this point of the program, e.g:  ;>JS if (regs.d[0] > 10) debug("too big");
- The assembler syntax is close to vasm and Devpac. Memory protection stops the program when it reads or writes outside of its data.
- To check a result: screenshot for the display, call_routine for a routine alone, set_breakpoint then step and read_memory to investigate.`;

async function callTool(name, a) {
  const tool = TOOLS.find(t => t.name == name);
  if (!tool) return null;
  try {
    for (const r of tool.inputSchema.required || []) if (a[r] === undefined) throw new Error('Missing argument: ' + r);
    const res = tool.run ? await tool.run(a) : await command(name, a);
    if (res && res.content) return res;
    return { content: [{ type: 'text', text: typeof res == 'string' ? res : JSON.stringify(res, null, 1) }] };
  } catch (e) {
    return { content: [{ type: 'text', text: e.message }], isError: true };
  }
}

// ------------------------------------------------------------------ MCP protocol on stdin/stdout
// Two generations of the protocol: with an initialize handshake (up to 2025-11-25), and without it (2026-07-28)

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const META = 'io.modelcontextprotocol/';
const SERVER_INFO = { name: 'm68kwb', title: 'M68KWB', version: VERSION };

const output = msg => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\n');
const cancelled = new Set();

async function onRequest(msg) {
  const { id, method } = msg;
  const params = msg.params || {};
  if (id === undefined || id === null) { // notification
    if (method == 'notifications/cancelled') cancelled.add(params.requestId);
    return;
  }
  const version = params._meta && params._meta[META + 'protocolVersion'];
  if (version && version != MODERN && !LEGACY.includes(version))
    return output({ id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: [MODERN, ...LEGACY], requested: version } } });
  const modern = version == MODERN || method == 'server/discover';
  const reply = (result, cache) => {
    if (cancelled.delete(id)) return;
    if (modern) {
      result = Object.assign({ resultType: 'complete' }, result, cache ? { ttlMs: 3600000, cacheScope: 'private' } : {});
      result._meta = { [META + 'serverInfo']: SERVER_INFO };
    }
    output({ id, result });
  };
  switch (method) {
    case 'server/discover': return reply({ supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, instructions: INSTRUCTIONS }, true);
    case 'initialize': return reply({ protocolVersion: LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0], capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS.map(({ run, ...t }) => t) }, true);
    case 'tools/call': {
      const res = await callTool(params.name, params.arguments || {});
      if (!res) return output({ id, error: { code: -32602, message: 'Unknown tool: ' + params.name } });
      return reply(res);
    }
  }
  output({ id, error: { code: -32601, message: 'Unknown method: ' + method } });
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  let i;
  while ((i = input.indexOf('\n')) >= 0) {
    const line = input.substring(0, i).trim();
    input = input.substring(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { output({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    ready.then(() => onRequest(msg)).catch(e => { if (msg.id !== undefined) output({ id: msg.id, error: { code: -32603, message: e.message } }); });
  }
});
process.stdin.on('end', () => process.exit(0));

// ------------------------------------------------------------------ start

const ready = new Promise((resolve, reject) => {
  port = FIRST_PORT;
  web.on('error', e => {
    if (e.code == 'EADDRINUSE' && port < FIRST_PORT + 10) web.listen(++port, '127.0.0.1');
    else { log(e.message); reject(e); }
  });
  web.on('listening', () => { log('M68KWB page: ' + pageURL()); resolve(); });
  web.listen(port, '127.0.0.1');
});
ready.catch(() => process.exit(1));
