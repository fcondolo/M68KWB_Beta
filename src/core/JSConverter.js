/*
  Turns the functions of an FX that call asm into generator functions, when its JavaScript is loaded. See Runner.js for the reason.

    FX_Update() { invoke68K("update"); this.draw(); }
  becomes
    *FX_Update() { (yield* JS_call(invoke68K_task("update"),0,12)); this.draw(); }

  Only the functions that call asm, directly or through another function of the same file, are changed. The lines do not move.
  With the option "trace", all the functions are changed, and there is a possible stop before each statement.

  JavaScript can not suspend a callback (an arrow function), a constructor, a getter or an async function. They are not changed: asm can be called
  from there, but if the program is paused in this asm, the JavaScript that called it is abandoned.
  A function which is also used as a value (list.forEach(this.draw)) is not changed either, because whoever calls it does not know that it is a generator.
*/
class JSConverter {

  // Returns {code, functions: [{name, line, vars}], lines: lines where the program can stop, refused: [text]}. Throws an error if it can't be converted
  static convert(source, options = {}) {
    const parse = text => acorn.parse(text, { ecmaVersion: 'latest', locations: true });
    const ast = parse(source);
    const functions = new Map(); // node: {node, name, id, method, refused, insert (where to write the *)}
    const calls = [];            // {node, name, method, owner}
    const used = { method: new Set(), function: new Set() }; // names used as values
    const isFunction = n => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n.type);

    const walk = (node, visit, path = []) => {
      if (visit(node, path) === false) return;
      path.push(node);
      for (const key in node) {
        const v = node[key];
        if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type == 'string') walk(c, visit, path); }
        else if (v && typeof v.type == 'string') walk(v, visit, path);
      }
      path.pop();
    };

    // ------------------------------------------------------------ what is in the file

    const describe = (n, path) => {
      const up = path[path.length - 1] || {}, f = { node: n, name: null, method: false, refused: null, insert: -1 };
      const cls = [...path].reverse().find(p => /^Class(Declaration|Expression)$/.test(p.type));
      const keyword = () => n.start + 8; // after "function"
      if (n.type == 'ArrowFunctionExpression') f.refused = 'arrow function';
      else if (n.type == 'FunctionDeclaration') { f.name = n.id && n.id.name; f.insert = keyword(); }
      else if (up.type == 'MethodDefinition' || (up.type == 'Property' && up.value === n)) {
        f.method = true;
        f.name = up.computed ? null : up.key.name;
        if (up.type == 'MethodDefinition' || up.method) f.insert = up.key.start;
        else f.insert = keyword();
        if (up.kind == 'constructor' || up.kind == 'get' || up.kind == 'set') f.refused = up.kind == 'constructor' ? 'constructor' : 'getter or setter';
      } else if (up.type == 'AssignmentExpression' && up.right === n) {
        f.method = up.left.type == 'MemberExpression';
        f.name = f.method ? (up.left.computed ? null : up.left.property.name) : up.left.name;
        f.insert = keyword();
      } else if (up.type == 'VariableDeclarator') { f.name = up.id.name; f.insert = keyword(); }
      else f.refused = 'function given to another one';
      if (!f.refused && !f.name) f.refused = 'function without a fixed name';
      if (!f.refused && (n.async || n.generator)) f.refused = n.async ? 'async function' : 'generator';
      if (/^(toString|valueOf|toJSON|then|constructor)$/.test(f.name || '')) f.refused = 'called by JavaScript itself';
      f.title = (cls && cls.id && f.method ? cls.id.name + '.' : '') + (f.name || (up.kind == 'constructor' ? 'constructor' : 'function'));
      return f;
    };

    walk(ast, (n, path) => {
      const up = path[path.length - 1] || {};
      if (isFunction(n)) functions.set(n, describe(n, path));
      else if (n.type == 'CallExpression') {
        const c = n.callee, method = c.type == 'MemberExpression';
        const name = c.type == 'Identifier' ? c.name : method && !c.computed ? c.property.name : null;
        // function that contains this call. A default value of a parameter or a field of a class can not be suspended
        let owner = null;
        for (let i = path.length - 1; i >= 0; i--) {
          if (/^(PropertyDefinition|StaticBlock)$/.test(path[i].type)) break;
          if (isFunction(path[i])) { if ((path[i + 1] || n) === path[i].body) owner = path[i]; break; }
        }
        calls.push({ node: n, name, method, owner });
      }
      else if (n.type == 'MemberExpression' && !n.computed) {
        if (!(up.type == 'CallExpression' && up.callee === n) && !(up.type == 'AssignmentExpression' && up.left === n)) used.method.add(n.property.name);
      } else if (n.type == 'Identifier') {
        const isName = (up.type == 'CallExpression' && up.callee === n) || (up.type == 'MemberExpression' && up.property === n && !up.computed) ||
          (/^(MethodDefinition|PropertyDefinition|Property)$/.test(up.type) && up.key === n && !up.shorthand) || isFunction(up) || /^Class/.test(up.type) ||
          (up.type == 'VariableDeclarator' && up.id === n) || (up.type == 'AssignmentExpression' && up.left === n);
        if (!isName) used.function.add(n.name);
      }
    });
    for (const f of functions.values())
      if (!f.refused && used[f.method ? 'method' : 'function'].has(f.name)) f.refused = 'also used as a value';

    // ------------------------------------------------------------ which functions must be converted

    const names = { method: new Set(), function: new Set() };
    const own = new Set([...functions.values()].filter(f => !f.method).map(f => f.name));
    const isAsm = c => !c.method && c.name == 'invoke68K' && !own.has('invoke68K');
    const isBreak = c => !c.method && /^(debug|breakpoint)$/.test(c.name) && !own.has(c.name);
    const isConverted = c => !!c.name && names[c.method ? 'method' : 'function'].has(c.name);
    const converted = new Set(), blocked = new Map();
    const add = f => { converted.add(f); names[f.method ? 'method' : 'function'].add(f.name); };
    // two functions with the same name: both, or none
    const siblings = f => [...functions.values()].filter(x => x.name === f.name && x.method === f.method);
    const request = f => {
      if (converted.has(f)) return false;
      const all = f.refused ? [f] : siblings(f), bad = all.find(x => x.refused);
      if (bad) { blocked.set(f.node, `${f.title}, line ${f.node.loc.start.line}: ${bad.refused}`); return false; }
      all.forEach(add);
      return true;
    };
    if (options.trace) for (const f of functions.values()) if (!f.refused) request(f);
    for (let changed = true; changed;) {
      changed = false;
      for (const c of calls)
        if (c.owner && !blocked.has(c.owner) && (isAsm(c) || isBreak(c) || isConverted(c)) && request(functions.get(c.owner))) changed = true;
    }

    // ------------------------------------------------------------ new text

    const edits = []; // {pos, order, text}: at the same position, the lowest order is written first
    const insert = (pos, order, text) => edits.push({ pos, order, text });
    const list = [...converted];
    list.forEach((f, i) => f.id = i);
    const lines = new Set();
    const evaluator = options.trace ? ',$$=>eval($$)' : '';

    for (const f of list) {
      insert(f.insert, 0, '*');
      if (!options.trace) continue;
      const stop = n => {
        const line = n.loc.start.line;
        lines.add(line);
        return `if(JS_at(${line}))yield*JS_stop(${f.id},${line}${evaluator});`;
      };
      walk(f.node.body, (n, path) => {
        if (isFunction(n) || /^Class/.test(n.type)) return false;
        if (n.type == 'LabeledStatement') return; // the stop is before the label
        const up = path[path.length - 1];
        const isStatement = /Statement$|^VariableDeclaration$/.test(n.type) && n.type != 'BlockStatement' && n.type != 'EmptyStatement';
        if (!isStatement || !up || n.directive) return;
        if (up.type == 'BlockStatement' || (up.type == 'SwitchCase' && up.test !== n)) { insert(n.start, 2, stop(n)); return; }
        const isBody = (/^(For|While|DoWhile|With)/.test(up.type) && up.body === n) || (up.type == 'IfStatement' && (up.consequent === n || up.alternate === n));
        if (isBody) { // a statement without braces
          insert(n.start, 2, '{' + stop(n));
          insert(n.end, -2, '}');
        }
      });
    }

    // without semicolons, a line that begins with ( would be the end of the previous line
    const starts = new Set();
    walk(ast, (n, path) => { if (n.type == 'ExpressionStatement' && /^(BlockStatement|SwitchCase)$/.test(path[path.length - 1].type)) starts.add(n.start); });
    const before = n => starts.has(n.start) && !options.trace ? ';' : '';

    for (const c of calls) {
      const f = c.owner && functions.get(c.owner), inside = f && converted.has(f);
      if (!isAsm(c) && !isBreak(c) && !isConverted(c)) continue;
      const n = c.node, line = n.loc.start.line;
      if (!inside) { // can't be suspended
        if (isConverted(c)) { insert(n.start, 3, 'RUN.launch('); insert(n.end, -3, ')'); }
        continue;
      }
      if (isBreak(c)) {
        insert(n.start, 3, `${before(n)}(yield* JS_break(${f.id},${line},${options.trace ? '$$=>eval($$)' : 'null'}${n.arguments.length ? ',' : ''}`);
        edits.push({ pos: n.start, order: 4, text: '', skip: n.arguments.length ? n.arguments[0].start : n.end - 1 });
        insert(n.end, -3, ')');
        continue;
      }
      insert(n.start, 3, before(n) + '(yield* JS_call(');
      if (isAsm(c)) insert(n.callee.end, 0, '_task');
      insert(n.end, -3, `,${f.id},${line}${evaluator}))`);
    }

    edits.forEach((e, i) => { e.index = i; });
    edits.sort((a, b) => a.pos - b.pos || a.order - b.order || a.index - b.index);
    let code = '', pos = 0;
    for (const e of edits) {
      if (e.pos > pos) { code += source.slice(pos, e.pos); pos = e.pos; }
      code += e.text;
      if (e.skip) pos = e.skip;
    }
    code += source.slice(pos);
    parse(code); // throws an error if the result is wrong

    const info = list.map(f => ({ name: f.title, line: f.node.loc.start.line, vars: options.trace ? JSConverter.variables(f.node, walk, isFunction) : [] }));
    return { code, functions: info, lines: [...lines].sort((a, b) => a - b), refused: [...blocked.values()] };
  }

  // Variables declared in a function, with the lines where they exist
  static variables(fn, walk, isFunction) {
    const list = [];
    const names = (p, from, to) => {
      if (!p) return;
      switch (p.type) {
        case 'Identifier': list.push({ name: p.name, from, to }); break;
        case 'ObjectPattern': p.properties.forEach(x => names(x.value || x.argument, from, to)); break;
        case 'ArrayPattern': p.elements.forEach(x => names(x, from, to)); break;
        case 'AssignmentPattern': names(p.left, from, to); break;
        case 'RestElement': names(p.argument, from, to); break;
      }
    };
    const range = n => [n.loc.start.line, n.loc.end.line];
    fn.params.forEach(p => names(p, ...range(fn)));
    walk(fn.body, (n, path) => {
      if (isFunction(n)) return false;
      if (n.type == 'CatchClause') names(n.param, ...range(n));
      if (n.type != 'VariableDeclaration') return;
      const block = n.kind == 'var' ? fn : [...path].reverse().find(p => /^(BlockStatement|For|SwitchStatement)/.test(p.type)) || fn;
      n.declarations.forEach(d => names(d.id, ...range(block)));
    });
    return list;
  }
}
