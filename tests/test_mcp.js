// Tests of the MCP server alone (mcp/server.js), with a fake page:
//    node tests/test_mcp.js
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const PORT = 9331;
const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'server.js'), '--no-open', '--port', String(PORT)], { stdio: ['pipe', 'pipe', 'pipe'] });
let passed = 0, failed = 0, id = 0, input = '';
const waiting = new Map();
function check(name, cond, got) { if (cond) passed++; else { failed++; console.log('FAILED: ' + name + (got === undefined ? '' : '\n   got: ' + JSON.stringify(got).slice(0, 400))); } }

server.stdout.on('data', d => {
  input += d;
  let i;
  while ((i = input.indexOf('\n')) >= 0) {
    const msg = JSON.parse(input.substring(0, i)); // everything on stdout must be a message
    input = input.substring(i + 1);
    if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  }
});
const started = new Promise(r => server.stderr.once('data', r));
const request = (method, params) => new Promise(r => { waiting.set(++id, r); server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args) => (await request('tools/call', { name, arguments: args || {} })).result;
const get = (url, headers = {}) => new Promise((r, no) => http.get({ host: '127.0.0.1', port: PORT, path: url, headers: Object.assign({ Host: 'localhost:' + PORT }, headers) }, res => { let s = ''; res.on('data', d => s += d); res.on('end', () => r({ code: res.statusCode, text: s })); }).on('error', no));

function connect(origin, onCommand) { // fake page
  return new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/mcp', headers: { Host: 'localhost:' + PORT, Origin: origin, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
    req.on('error', () => resolve(null));
    req.on('upgrade', (res, socket) => {
      const send = obj => {
        const data = Buffer.from(JSON.stringify(obj)), head = Buffer.alloc(8);
        head[0] = 0x81; head[1] = 0x80 | 126; head.writeUInt16BE(data.length, 2); // mask 0,0,0,0
        socket.write(Buffer.concat([head, data]));
      };
      socket.on('error', () => { });
      socket.on('data', d => { const len = d[1] < 126 ? 2 : 4; onCommand(JSON.parse(d.subarray(len).toString()), send); });
      resolve({ accept: res.headers['sec-websocket-accept'], send, close: () => socket.destroy() });
    });
    req.end();
  });
}

(async () => {
  await started;
  let r = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  check('initialize', r.result.protocolVersion == '2025-06-18' && r.result.capabilities.tools, r);
  r = await request('initialize', { protocolVersion: '1990-01-01' });
  check('initialize: unknown version', r.result.protocolVersion == '2025-11-25', r);
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
  r = await request('server/discover', { _meta: meta });
  check('server/discover', r.result.resultType == 'complete' && r.result.supportedVersions.includes('2026-07-28') && r.result.ttlMs > 0, r);
  r = await request('tools/list', { _meta: meta });
  check('tools/list', r.result.resultType == 'complete' && r.result.tools.length > 10 && r.result.tools.every(t => t.name && t.description && t.inputSchema.type == 'object' && !t.run), r);
  r = await request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
  check('unsupported version', r.error && r.error.code == -32022 && r.error.data.supported.length > 0, r);
  check('unknown method', (await request('nothing')).error.code == -32601);
  check('unknown tool', (await request('tools/call', { name: 'nothing' })).error.code == -32602);
  r = await tool('get_status');
  check('no page', r.isError && r.content[0].text.includes('http://localhost:' + PORT), r);

  check('web: index', (await get('/?mcp')).text.includes('MCPLink.js'));
  check('web: upper case path', (await get('/SRC/AMIGA/AMIGA_DEFAULT.ASM')).code == 200);
  check('web: outside of the folder', (await get('/..%2f..%2fetc/passwd')).code == 404);
  check('web: hidden files', (await get('/.git/config')).code == 404);
  check('web: other host name', (await get('/', { Host: 'evil.example' })).code == 403);

  check('page: other web site', await connect('http://evil.example', () => { }) === null);
  check('page: other web site that looks local', await connect('http://localhost.evil.example', () => { }) === null);
  const preview = await connect('http://127.0.0.1:3000', () => { }); // page opened by Live Preview, to debug with VS Code
  check('page: Live Preview', preview !== null);
  if (preview) preview.close();
  const page = await connect('http://localhost:' + PORT, (msg, send) => {
    if (msg.cmd == 'get_status') send({ id: msg.id, result: { state: 'running', args: msg.args } });
    if (msg.cmd == 'read_memory') send({ id: msg.id, error: 'Unknown label' });
    if (msg.cmd == 'screenshot') send({ id: msg.id, result: { png: 'AAAA', width: 1, height: 2, firstPixel: [0, 0], frame: 3 } });
  });
  check('page: handshake', page && page.accept == 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=', page);
  page.send({ event: 'hello', loaded: true, loading: false });
  r = await tool('get_status');
  check('page: answer', JSON.parse(r.content[0].text).state == 'running', r);
  r = await tool('read_memory', { address: 'x' });
  check('page: error', r.isError && r.content[0].text == 'Unknown label', r);
  r = await tool('read_memory');
  check('missing argument', r.isError && /address/.test(r.content[0].text), r);
  r = await tool('screenshot');
  check('image', r.content[0].type == 'image' && r.content[0].mimeType == 'image/png' && r.content[0].data == 'AAAA', r);
  page.close();

  const exited = new Promise(done => server.on('exit', done));
  server.stdin.end();
  check('stops with its client', await exited === 0);
  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.log(e); server.kill(); process.exitCode = 1; });
