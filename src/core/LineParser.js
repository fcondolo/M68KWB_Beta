const PARSE_FAIL_OK = 0;
const PARSE_FAIL_ERROR = 1;
const PARSE_FAIL_REWIND = 2;

var PARSEJSNUMBER_ALLOWDCDATA = false;
var PARSEJSNUMBER_CODEADDRESS_COUNT = 0; // incremented each time the address of a label of the code section is used to compute a number
var ALLLINES_FILES = [];

class LineParser {

  constructor(_path, _line, _text, _originalIndex) {
    // WARNING! UPDATE THE clone() METHOD WHEN ADDING/REMOVING A FIELD HERE!!!!!
    let t = this;
    t.ofs = 0;      // current read offset (used by parser only)
    t.path = _path;  // original file
    t.line = _line;  // original line in original file
    t.text = _text   // original string 
    t.filtered = null;   // filtered (work) string
    t.isLabel = false;   // line contains a label, not an instruction
    t.isInstr = true;   // line contains an instruction
    t.instr = null;   // name of the instruction (MOVE, DC, etc.)
    t.instrSize = 2;      // byte = 1, word = 2, long = 4. All instructions default to word
    t.parsingOK = true;   // parsing could properly decode this line (used to know if a 2md parsing pass is needed for this line)
    t.attachedLabel = null; // used by dc.x/ds.x to know to which label they are attached (nearrest label before them)
    t.dcData = null;  // used by labels to point to the address of the data they may contain
    t.dcLen = null;  // used by labels to indicate the size of the data they may contain
    t.finalLine = NaN; // line number in the fully deployed string table 
    t.jsString = null; // Javascript to execute on this lline (if any)
    t.originalIndex = _originalIndex; // index of the line in the original file
    t.endLabelIndex = -100;
    t.filter();
    t.lastFoundNumberIndex = NaN;
    t.IP = NaN;
    t.updateImmunityflag();
    t.labelScope = undefined; // number of the block of local labels (.label) this line belongs to. See CodeParser.process_labels()
    t.inMacroBody = false; // between MACRO and ENDM
    t.inMacroCondition = false; // between MACRO and ENDM, in a conditional block
    t.includedBy = null; // line of the include directive that loaded this file (null for the main file)
    let shortPath =  _path.split(/[/\\]/).pop();
    shortPath = shortPath.toLowerCase();
    if (!ALLLINES_FILES[shortPath])
      ALLLINES_FILES[shortPath] = [];
    let af = ALLLINES_FILES[shortPath];
    af[_line] = this;
  }

  clone() {
    const t = this;
    let ret = new LineParser(t.path, t.line, t.text, t.originalIndex);

    ret.ofs = t.ofs;
    ret.path = t.path;
    ret.line = t.line;
    ret.text = t.text;
    ret.filtered = t.filtered;
    ret.isLabel = t.isLabel;
    ret.instr = t.instr;
    ret.parsingOK = t.parsingOK;
    ret.attachedLabel = t.attachedLabel;
    ret.dcData = t.dcData;
    ret.dcLen = t.dcLen;
    ret.finalLine = t.finalLine;
    ret.jsString = t.jsString;
    ret.isInstr = t.isInstr;
    ret.instr = t.instr;
    ret.originalIndex = t.originalIndex;
    ret.IP = t.IP;
    ret.endLabelIndex = t.endLabelIndex;
    ret.isErrorImmune = t.isErrorImmune;
    ret.includedBy = t.includedBy;
    ret.labelScope = t.labelScope;
    ret.inMacroBody = t.inMacroBody;
    ret.inMacroCondition = t.inMacroCondition;
    ret.fromMacro = t.fromMacro;
    ret.macroDepth = t.macroDepth;
    return ret;
  }

  filter() {
    let t = this;
    let len = t.text.length;

    // determine if we want to keep comments or not
    let keepComments = false;
    const jsCmd = t.text.indexOf('>JS');
    if (jsCmd >= 0)
      keepComments = true;

    // get rid of comments
    if (!keepComments) {
      // a comment doesn't begin inside quotes
      let hidden = hideQuotedTexts(t.text);
      const beginComment = (_at, _mark) => {
        t.text = t.text.substring(0, _at) + _mark + t.text.substring(_at + _mark.length);
        hidden = hidden.substring(0, _at) + _mark + hidden.substring(_at + _mark.length);
      };
      // hack for comments using '*' instead of ';'
      const comment1 = hidden.indexOf('/*');
      if (comment1 >= 0) beginComment(comment1, ";;");
      const comment2 = hidden.indexOf('*');
      if (comment2 == 0 || (comment2 > 0 && (hidden[comment2+1] == ' ' || hidden[comment2+1] == '\t')))
        beginComment(comment2, ";");
      const comment = hidden.indexOf(';');
      if (comment >= 0)
        len = comment;
    }

    while ((len > 0) && ((t.text[len - 1] == '\r')||(t.text[len - 1] == '\n')||(t.text[len - 1] == '\t')))
      len--;

    if (len <= 0) {
      t.filtered = "";
      return;
    }
    t.filtered = t.text.substring(0, len);
    t.updateLabelStatus();
    let upperCase = true;
    if (t.isLabel)
      upperCase = false;
    if (t.filtered.indexOf('>JS') >= 0)
      upperCase = false;
    if (upperCase)
      t.filtered = upperCaseOutsideQuotes(t.filtered);
    if (t.filtered.indexOf('>JS') < 0)
      t.filtered = replaceOutsideQuotes(t.filtered, /\(SP(?=[),])/gi, '(A7'); // (sp) or (sp,d0.w)
    t.filtered = t.filtered.trim();
  }


  // update this.isLabel and return the index of the last character of the label's name
  updateLabelStatus(_allowMacros = false) {
    let t = this;
    if (!_allowMacros) {
      if (t.isMacroDef) {
        t.isLabel = false;
        return -1;
      }  
    }

    let saveOfs = t.ofs;
    const wrd1 = t.readNextWord();
    const wrd2 = t.readNextWord();
    t.ofs = saveOfs;
    if (wrd2 == "EQU" || wrd2 == "=") {
      t.isLabel = false;
      return -1;
    }

    if ((t.endLabelIndex > -100) && (!t.isLabel))
      return -1;

    t.endLabelIndex = -1;


    t.isLabel = false;
    const f = t.filtered.toUpperCase();
    const l = f.length;
    // use "text" instead of "filtered" to check for a space as first character (resists the "trim")
    if ((l == 0) || (t.text[0] == ' ') || (t.text[0] == '\t') || (f[0] == ';'))
      return -1;

    if (t.isReservedName(f))
      return -1;

    t.isLabel = true;
    let ret = 0;
    while (ret < l) {
      t.endLabelIndex = ret;
      switch (f[ret]) {
        case ' ':
        case '\n':
        case '\r':
        case '\t':
          return ret;
      }
      ret++;
    } 
    return ret;
  }

  getFileLineStr() {
    let t = this;
    if (t.fromMacro)
      return "from macro: " + t.fromMacro.name + ", inferred from " + t.fromMacro.fileLine;
    return "file: " + t.path + ", line " + (t.line + 1).toString();
  }

  updateImmunityflag() {
    if (this.text.includes("M68KWB_NOERROR"))
      this.isErrorImmune = true;
    else
      this.isErrorImmune = false;
  }

  getFailString(_err) {
    let t = this;
    CODERPARSER_SINGLETON.stopGlobalCompilation = true;
    t.parsingOK = false;
    let ret = t.getFileLineStr();
    if (_err)
      ret += "<br>" + _err;
    ret += "<br>instr: " + t.filtered;
    return ret;
  }

  isReservedName(f) {
    const words = [
      'RS.B',4,
      'RS.W',4,
      'RS.L',4,
      'SET',3,
      'EQU',3,
      '=',1,
      'MACRO',5,
      'ENDM',4,
      'REPT',4,
      'ENDR',4,
      'REPTN',5,
      'IFEQ',4,
      'IFNE',4,
      'IFD',3,
      'IFND',4,
      'ENDC',4,
      'ELSE',4,
      'ENDIF',5
      ];
    let t = this;
    // conditional directives not in the above list: only check the first word (e.g: 'IF' could be found inside a text)
    switch (f.split(/\s/, 1)[0]) {
      case 'IF':
      case 'IFC':
      case 'IFNC':
      case 'IFGE':
      case 'IFGT':
      case 'IFLE':
      case 'IFLT':
      case 'SECTION':
        return true;
    }
    if (/^(CODE|DATA|BSS)_(C|F|ANY)\s*(;|$)/.test(f)) return true; // section directive in the first column
    let keyword = -1;
    let klen = 0;
    let foundWord = null;
    for (let i = 0; i < words.length; i += 2) {
      keyword = f.indexOf(words[i]);
      if (keyword >= 0) {
        foundWord = words[i];
        klen = words[i+1];
        let spaceBefore = true;
        let spaceAfter = true;
        if (keyword > 0) {
          if ((f[keyword-1] != ' ') && (f[keyword-1] != '\t'))
            spaceBefore = false;
        }
        if (keyword+klen < f.length) {
          if ((f[keyword+klen] != ' ') && (f[keyword+klen] != '\t'))
          spaceAfter = false;
        }
        if (spaceBefore && spaceAfter) // did we find one of the forbidden words for labels?
          return true;
      }
    }
    return false;
  }


  getWarningString(_msg) {
    let t = this;
    let ret = t.getFileLineStr() + " : - warning - ";
    if (_msg)
      ret += _msg;
    ret += " (" + t.filtered + " )";
    return ret;
  }
  

  Failed(_err) {
    let t = this;
    t.parsingOK = false;
    CODERPARSER_SINGLETON.stopGlobalCompilation = true;
    if (CODERPARSER_SINGLETON.errors.length == 0)
      CODERPARSER_SINGLETON.push_error(t.getFileLineStr() + " :<br>" + _err + "<br>" + t.filtered + "<br>");
    if (pluginInterfaceSingleton) {
      CODERPARSER_SINGLETON.stopGlobalCompilation = true;
      let file, line;
      if (t.path) {
        file = t.path;
        line = t.line;
      }
      if (t.fromMacro) {
        if (file && line) {
          _err += "\nmacro included by:\n" + file;
        }
        file = t.fromMacro.ln.path;
        line = t.fromMacro.ln.line;
      }
      if (file && line)
        pluginInterfaceSingleton.reportStopped(file, line+1, 'exception', _err, _err);
    } 
    else {
      CODERPARSER_SINGLETON.Error(t.getFileLineStr() + " :<br>" + _err + "<br>" + t.filtered + "<br>");
    }
  }

  applyFailBhv(_failBhv, _err, _originalOfs) {
    let t = this;
    switch (_failBhv) {
      case null: break;
      case PARSE_FAIL_OK: break;
      case PARSE_FAIL_ERROR: t.Failed(_err);
      case PARSE_FAIL_REWIND: t.ofs = _originalOfs; break;
    }
  }

  skipNextComa() {
    let t = this;
    t.findNextComa();
    t.skipSpaces();
    if (t.ofs < t.filtered.length) {
      if (t.filtered[t.ofs] == ',')
        t.ofs++;
      t.skipSpaces();
    }
  }

  findNextComa(_failBhv) {
    let t = this;
    const saveOfs = t.ofs;
    const len = t.filtered.length;
    while (t.ofs < len) {
      if (t.filtered[t.ofs] == ',')
        return;
      t.ofs = Math.max(t.ofs, endOfQuotedText(t.filtered, t.ofs)) + 1;
    }
    t.applyFailBhv(_failBhv, "failed looking for ',' ", saveOfs);
  }


  isRegisterName(_str,_index) {
    if (_index+1 >= _str.length)
      return false;
      switch (_str[_index]) {
        case 'A':
        case 'D':
        case 'a':
        case 'd':
        break;
        default: return false;
      }
      switch (_str[_index+1]) {
        case '0':
        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
        case '6':
        case '7':
        return true;
        default: return false;
      }
  }

  isConstantSeparator(_c) {
    let t = this;
    switch (_c) {
      case ' ':
      case '\t':
      case '\r':
      case '\n':
      case '*':
      case '/':
      case '+':
      case '-':
      case '(':
      case ')':
      case '<':
      case '>':
      case '!':
      case '?':
      case '&':
      case '~':
      case '=':
      case '|':
      case '"':
      case "'":
      case '^':
      case null:
      return true;

      default:
      return false;
    }
  }

  replaceFullWordByValue(_e, _w, _v) {
    let t = this;
    if (!_w) return _e;
    const v = _v.toString();
    let i = _e.indexOf(_w);
    while (i >= 0) { // loop in case the same constant is used multiple times in a same expression
      const end = i + _w.length;
      const isFullWord = (i == 0 || t.isConstantSeparator(_e[i-1])) && (end >= _e.length || t.isConstantSeparator(_e[end]));
      if (isFullWord) {
        _e = _e.substring(0, i) + v + _e.substring(end);
        i = _e.indexOf(_w, i + v.length);
      } else i = _e.indexOf(_w, i + 1);
    }
    return _e;
  }

  parseJSNumber(_str = null, _ofs = NaN, _tryLabels = true) {
    let t = this;
    let fromStr = t.filtered;
    let fromOfs = t.ofs;

    if (_str)
      fromStr = _str;

    if (!isNaN(_ofs))
      fromOfs = _ofs;

    const len = fromStr.length;
    
    let exprStr = fromStr.slice(fromOfs, len);
    t.skipSpaces();

    // the characters inside quotes are not part of the syntax: hide them to look for ',' and '('
    const hidden = hideQuotedTexts(exprStr);

    // if a coma is found, stop right before it
    const coma = hidden.indexOf(',');
    if (coma >= 0)
      exprStr = exprStr.substring(0, coma);

    // if a ( followed by a register is found, stop right before it
    const parenthesis = hidden.lastIndexOf('(', exprStr.length - 1);
    if (parenthesis >= 0) {
      if (t.isRegisterName(exprStr, parenthesis+1))
        exprStr = exprStr.substring(0, parenthesis);
    }

    t.lastFoundNumberIndex = exprStr.length;

    // replace the texts of 1 to 4 characters by their value: 'YM6!' is $594d3621. In a dc.b, longer texts are strings, see collectArgs()
    const maxChars = t.instrSize == 1 && (t.isDC || t.isDCB) ? 1 : 4;
    exprStr = exprStr.replace(/"([^"]*)"|'([^']*)'/g, (all, a, b) => {
      const text = a === undefined ? b : a;
      if (text.length < 1 || text.length > maxChars) return all;
      let value = 0;
      for (let i = 0; i < text.length; i++) value = value * 256 + (text.charCodeAt(i) & 255);
      return value;
    });

      // convert from asm to js conventions
    exprStr = exprStr.replaceAll('$-', '-0x');
    exprStr = exprStr.replaceAll('%-', '-0b');
    exprStr = exprStr.replaceAll('$', '0x');
    exprStr = exprStr.replaceAll('%', '0b');
    exprStr = exprStr.replaceAll('#', ' ');
    exprStr = exprStr.replaceAll('!', '|');
    exprStr = exprStr.trimEnd();
    if ((exprStr[exprStr.length-1] == 'W' || exprStr[exprStr.length-1] == 'L') && exprStr[exprStr.length-2] == '.') { // handle move.l a0,$70.w
      exprStr = exprStr.substring(0, exprStr.length-2);
    }



    // replace any constant by its value
    for (let i = 0; i < CODERPARSER_SINGLETON.constants.length; i++) {
      exprStr = t.replaceFullWordByValue(exprStr, CODERPARSER_SINGLETON.constants[i].name, CODERPARSER_SINGLETON.constants[i].value.toString());
      exprStr = t.replaceFullWordByValue(exprStr, CODERPARSER_SINGLETON.constants[i].name.toUpperCase(), CODERPARSER_SINGLETON.constants[i].value.toString());
    }
    for (let i = 0; i < MACHINE.constants.length; i++) {
      exprStr = t.replaceFullWordByValue(exprStr, MACHINE.constants[i].name, MACHINE.constants[i].value.toString());
      exprStr = t.replaceFullWordByValue(exprStr, MACHINE.constants[i].name.toUpperCase(), MACHINE.constants[i].value.toString());
    }

    if (_tryLabels) {
      // replace any label by its data address
      for (let i = 0; i < CODERPARSER_SINGLETON.labels.length; i++) {
        if (!isLabelVisible(CODERPARSER_SINGLETON.labels[i], t))
          continue;
        const beforeLabel = exprStr;
        if (CODERPARSER_SINGLETON.labels[i].dcData != null) {
          exprStr = t.replaceFullWordByValue(exprStr, CODERPARSER_SINGLETON.labels[i].label, CODERPARSER_SINGLETON.labels[i].dcData.toString());
          exprStr = t.replaceFullWordByValue(exprStr, CODERPARSER_SINGLETON.labels[i].label.toUpperCase(), CODERPARSER_SINGLETON.labels[i].dcData.toString());
        } else if (PARSEJSNUMBER_ALLOWDCDATA) {
          const csofs = CODERPARSER_SINGLETON.labels[i].codeSectionOfs;
          if (csofs) {
            const csstr = csofs.toString();
            exprStr = t.replaceFullWordByValue(exprStr, CODERPARSER_SINGLETON.labels[i].label, csstr);
            exprStr = t.replaceFullWordByValue(exprStr, CODERPARSER_SINGLETON.labels[i].label.toUpperCase(), csstr);
          }
        }
        if (exprStr != beforeLabel && (CODERPARSER_SINGLETON.labels[i].inCode || CODERPARSER_SINGLETON.labels[i].dcData == null))
          PARSEJSNUMBER_CODEADDRESS_COUNT++;
      }
    }

    // replace any SET by its value
    for (let i = 0; i < CODERPARSER_SINGLETON.set.length; i++) {
      const set = CODERPARSER_SINGLETON.set[i];
      for (let k = set.values.length - 1; k >= 0; k--) {
        if (set.values[k].line <= t.finalLine) {
          exprStr = t.replaceFullWordByValue(exprStr, set.name, set.values[k].value);
          break;
        }
      }
    }


    //warn in case of spaces
    if ((ASSEMBLER_CONFIG.no_space_after_operator) && (!this.isDC)) {
      const elen = exprStr.length;
      for (let i = 0; i < elen; i++) {
        const c = exprStr[i];
        let forbidSpace = false;
        switch(c) {
          case  '+':
          case  '-':
          case  '*':
          case  '/':
          case  '>>':
          case  '<<':
          case  '&':
          case  '|':
          case  '^':
          case  '~':
              forbidSpace = true;
          break;
        }
        if (forbidSpace) {
          if (i > 0) {
            const c2 = exprStr[i-1];
            if (c2 == ' ' || c2 == '\t') {
              this.Failed("vasm won't like spaces before operator '" + c + "'");
              debugger;
            }
          }
          if (i < elen-1) {
            const c2 = exprStr[i+1];
            if (c2 == ' ' || c2 == '\t') {
              this.Failed("vasm won't like spaces after operator '" + c + "'");
            }
          }
        }
      }  
    }

    // now we can let js evaluate the expression
    let expr = NaN;
    try {
      expr = eval(exprStr);
      if (typeof expr == 'string') expr = NaN; // a text is not a number, even '12'
    //  console.log("parseJSNumber succeeded parsing: " + fromStr + ", resolved to: " + exprStr + ", obtained: " + expr);
    } catch (error) {
    //  console.log("parseJSNumber failed parsing: " + fromStr + ", resolved to: " + exprStr);
      expr = NaN;
    }
    return expr;
  }

  
  readNextNumber(_failBhv) {
    let t = this;
    t.lastFoundNumberIndex = NaN;
    const saveOfs = t.ofs;
    let jsnum = t.parseJSNumber();
    if (!isNaN(jsnum))
      return jsnum;

    t.applyFailBhv(_failBhv, "wrong number ", t.ofs);
    return NaN;
    /* this code proved to ignore errors when the user is suing a combination of valid and invalid defines
    e.g: move.w d0,undefined+4(a0) ==> will transform undefined+4 to just 4.
  t.ofs = saveOfs;

    let s = '';
    let base = 10;
    let sign = 1;
    t.skipSpaces();
    t.lastFoundNumberIndex = t.ofs;
    const c = t.filtered[t.ofs];
    if (c == '$') {
      base = 16;
      t.ofs++;
    }
    else if (c == '%') {
      base = 2;
      t.ofs++;
    }
    const len = t.filtered.length;
    while (t.ofs < len) {
      const c = t.filtered[t.ofs];
      switch (c) {
        case '-': sign = -1; break;
        case '(':
        case ')':
        case ',':
        case ' ':
        case '\t':
        case '\r':
        case ',':
          if (s.length > 0)
            return Math.floor(parseInt(s, base) * sign);
          else
            return NaN;
        case 'A':
        case 'B':
        case 'C':
        case 'D':
        case 'E':
        case 'F':
          if (base == 16)
            s += c;
          else {
            t.applyFailBhv(_failBhv, "wrong number ", saveOfs);
            return NaN;
          }
          break;
        case '2':
        case '3':
        case '4':
        case '5':
        case '6':
        case '7':
        case '8':
        case '9':
          if (base >= 10)
            s += c;
          else {
            t.applyFailBhv(_failBhv, "wrong number ", saveOfs);
            return NaN;
          }
          break;
        case '0':
        case '1':
          s += c;
          break;
        default:
          t.applyFailBhv(_failBhv, "wrong number ", saveOfs);
          return NaN;
          break;
      }
      t.ofs++;
    }
    let ret = parseInt(s, base);
    if (isNaN(ret))
      t.applyFailBhv(_failBhv, "wrong number ", saveOfs);
    return Math.floor(ret * sign);
    */
  }

  readArg() {
    let ret = "";
    let insideParenthesis = 0;
    let t = this;
    const len = t.filtered.length;
    while (t.ofs < len) {
      const c = t.filtered[t.ofs];
      const endText = endOfQuotedText(t.filtered, t.ofs);
      if (endText >= 0) { // keep the text as it is, with its spaces, comas and parenthesis
        ret += t.filtered.substring(t.ofs, endText + 1);
        t.ofs = endText + 1;
        continue;
      }
      if (c == '(') {
       // if (insideParenthesis) { t.Failed("readArg failed, found multiple opening parenthesis"); return; }
        insideParenthesis++;
      } else if (c == ')') {
        if (insideParenthesis <= 0) { 
          t.Failed("readArg failed, closing parenthesis found with no matching opening parenthesis"); 
          return "READARG-ERROR";
        }
        insideParenthesis--;
      } else if (isSpace(c)) {
        t.ofs++;
        continue;
      } else if (c == ',') {
        if (insideParenthesis == 0) {
          if (ASSEMBLER_CONFIG.no_space_after_coma) {
            const nextC = t.filtered[t.ofs+1];
            if ((nextC == ' ') || (nextC == '\t')) {
              t.Failed("you should avoid spaces or tabs after the ',' separating arguments. This is generally not supported by assemblers"); 
              return "READARG-ERROR";          
            }    
          }
          return ret;
        }
      }
      ret += c;
      t.ofs++;
    }
    return ret;
  }

  isSpace(_t) {
    if (!_t) return true;
    if (_t.length < 1) return true;
    if (_t.length > 1) { main_Alert("function 'isSpace' expects a single character input"); return true; }
    if (_t == ' ') return true;
    if (_t == '\t') return true;
    if (_t == '\n') return true;
    if (_t == '\r') return true;
    return false;
  }

  isStricltySpace(_t) {
    if (_t == ' ') return true;
    if (_t == '\t') return true;
    return false;
  }


  skipSpaces() {
    let t = this;
    const len = t.filtered.length;
    while (t.ofs < len) {
      if (!isSpace(t.filtered[t.ofs]))
        return;
      t.ofs++;
    }
  }

  readUntilSpace() {
    let t = this;
    const len = t.filtered.length;
    let ret = "";
    while (t.ofs < len) {
      const c = t.filtered[t.ofs];
      if (isSpace(c))
        return ret;
      ret += c;
      t.ofs++;
    }
    return ret;
  }

  readNextWord(_stopAt = null) {
    let t = this;
    const len = t.filtered.length;
    let ret = "";
    t.skipSpaces();
    let exit = false;
    while (t.ofs < len) {
      const c = t.filtered[t.ofs];

      if (isSpace(c)) break;
      if (_stopAt) {
        for (let i = 0; i < _stopAt.length; i++) {
          if (c == _stopAt[i]) {
            exit = true;
            break;
          }
        }
        if (exit) {
          t.ofs--;
          break;
        }
      }
      ret += c;
      t.ofs++;
    }
    t.skipSpaces();
    return ret;
  }

  readNextWordBetweenQuotes() {
    let t = this;
    const len = t.filtered.length;
    let ret = "";
    t.skipSpaces();
    let inside = false;
    while (t.ofs < len) {
      const c = t.filtered[t.ofs];
      if ((c == '"') || (c == "'")) {
        if (inside)
          break;
        inside = true;
      } else {
        if (inside) {
          if (!isSpace(c))
            ret += c;
        }
      }
      t.ofs++;
    }
    t.skipSpaces();
    return ret;
  }

  makeComment() {
    let t = this;
    t.filtered = ";@ ==> " + t.filtered;
    t.text = ";@ ==> " + t.text;
    t.isInstr = false;
    t.isLabel = false;
    t.jsString = null;
    t.filtered = t.filtered.replaceAll(">JS", ">-JS");
    t.text = t.text.replaceAll(">JS", ">-JS");
    t.ofs = 0;
  }

  discard() {
    let t = this;
    t.ofs = 0;
    t.filtered = "";
    t.text = "";
    t.isInstr = false;
    t.isLabel = false;
  }

  readDx() {
    let t = this;
    const instr = t.readNextWord(['.']);
    const filtLen = t.filtered.length;
    if ((t.ofs + 2 < filtLen) && (t.filtered[t.ofs + 1] == '.') && ((instr == 'DC') || (instr == 'DS')|| (instr == 'DCB') || (instr == 'BLK'))) {
      t.instr = instr;
      switch (t.filtered[t.ofs + 2]) {
        case 'B': t.instrSize = 1; break;
        case 'W': t.instrSize = 2; break;
        case 'L': t.instrSize = 4; break;
        default: t.Failed("expected 'B', 'W' or 'L' after '.'"); break;
      }
      t.isInstr = false;
      t.ofs += 3;
      t.isDS = false;
      t.isDC = false;
      t.isDCB = false;
      switch (t.instr) {
        case 'DC' : t.isDC = true; break;
        case 'DS' : t.isDS = true; break;
        case 'DCB' : t.isDCB = true; break;
        case 'BLK' : t.isDCB = true; break;
      }
      return true;
    }
    return false;
  }

  
  collectArgs(_lastPass = false) {
    let ln = this;
    const filtLen = ln.filtered.length;
    ln.DxArgs = [];
    ln.DxArgsOfs = ln.ofs;
    while (ln.ofs < filtLen) {
      let whileIterOfs = ln.ofs;
      let numberAdded = false;
      const found = ln.readNextNumber(PARSE_FAIL_OK);
      if (!isNaN(found)) { // it's a number
        if (ln.instr == 'DC') {
          let failMsg = checkNumberSize(Math.floor(found), ln.instrSize);
          if (failMsg != null) {
            ln.Failed("number exceeds instr size: " + Math.floor(found) + ". reason: " + failMsg);
            return false;              
          }  
        }
        ln.DxArgs.push({v:Math.floor(found),dbg:Math.floor(found)});
        numberAdded = true;
      } else { // cant read number, maybe it's a string
        if (ln.instrSize == 1) { // strings can only be dc.b
          let strchar = null;
          if (ln.filtered[ln.ofs] == '"') strchar = '"';
          else if (ln.filtered[ln.ofs] == "'") strchar = "'";
          if (strchar) {
            ln.ofs++;
            let strToAdd = "";
            while ((ln.ofs < filtLen) && (ln.filtered[ln.ofs] != strchar)) {
              strToAdd += ln.filtered[ln.ofs];
              ln.ofs++;
            }
            // find the original string to avoid uper case only strings (for scrolltexts!)
            let originalIndex = ln.text.toUpperCase().indexOf(strToAdd.toUpperCase());
            if (originalIndex >= 0)
              strToAdd = ln.text.substring(originalIndex, originalIndex + strToAdd.length); 
            for (let cpyStr = 0; cpyStr < strToAdd.length; cpyStr++)
            {
              ln.hideDxArgsDbg = true;
              ln.DxArgs.push({v:strToAdd.charCodeAt(cpyStr),dbg:undefined});
              numberAdded = true;
            }
            if (ln.filtered[ln.ofs] == strchar) ln.ofs++;
          }
        }
      }
      if (!numberAdded) {
        if ((_lastPass) && (ln.instr == 'DC')) {
          PARSEJSNUMBER_ALLOWDCDATA = true;
          const found = ln.readNextNumber(PARSE_FAIL_OK);
          PARSEJSNUMBER_ALLOWDCDATA = false;
          if (!isNaN(found)) { // it's a number
            let failMsg = checkNumberSize(Math.floor(found), ln.instrSize);
            if (failMsg != null) {
              ln.Failed("number exceeds instr size: " + Math.floor(found) + ". reason: " + failMsg);
              return false;              
            } 
            ln.DxArgs.push({v:Math.floor(found),dbg:Math.floor(found)});
            numberAdded = true; 
          }
        }
        if (!numberAdded) ln.DxArgs.push({v:NaN,dbg:undefined});
      }
      ln.skipNextComa();
      if (ln.ofs == whileIterOfs) ln.ofs++; // avoid being stuck in an infinite loop
    }

  }


  warn(_msg) {
    showHTMLError(this.getWarningString(_msg));
  }

  getArgDispSize(_d) {
    if (_d >= -128 && _d <= 127) return 8;
    if (_d >= -32768 && _d <= 32767) return 16;
    return 32;
  }
}

  function eval_ifeq(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) {
      if (CODERPARSER_SINGLETON.lastPass)
        ln.Failed("could not evaluate '"+v+"'. Not yet defined at this stage of code parsing?");
      return 3;
    }
    if (r == 0) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_ifne(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) {
      if (CODERPARSER_SINGLETON.lastPass)
        ln.Failed("could not evaluate '"+v+"'. Not yet defined at this stage of code parsing?");
      return 3;
    }
    if (r != 0) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_ifd(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (!isNaN(r)) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_ifnd(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_ifnc(ln) {
    return compareTexts(ln) ? 2 : 1;
  }

  function eval_ifc(ln) {
    return compareTexts(ln) ? 1 : 2;
  }

  // IFC and IFNC: "text1","text2". Quotes are optional
  function compareTexts(ln) {
    const rest = ln.filtered.substring(ln.ofs).trim();
    let texts = splitArguments(rest, true);
    if (texts.length < 2) texts = rest.split(/\s+/);
    const clean = v => { v = (v || '').trim().toUpperCase(); return v.length > 1 && (v[0] == '"' || v[0] == "'") && v[v.length - 1] == v[0] ? v.slice(1, -1) : v; };
    return clean(texts[0]) == clean(texts[1]);
  }

  // Separates arguments, except inside quotes, parentheses and <>. Without _allowSpaces, stops at the first space that does not follow a comma
  function splitArguments(_str, _allowSpaces = false) {
    const ret = [];
    let arg = '', quote = null, depth = 0;
    for (let i = 0; i < _str.length; i++) {
      const c = _str[i];
      if (quote) {
        if (c == quote) quote = null;
        if (quote || c != '>') arg += c;
        continue;
      }
      if (c == '"' || c == "'") quote = c;
      else if (c == '<' && arg.trim() == '') { quote = '>'; continue; } // <text, with a comma>
      else if (c == '(') depth++;
      else if (c == ')') depth--;
      else if (c == ',' && depth <= 0) { ret.push(arg.trim()); arg = ''; continue; }
      else if (isSpace(c) && !_allowSpaces && depth <= 0) {
        if (arg == '') continue;
        if (_str.substring(i).trim()[0] == ',') continue;
        break;
      }
      arg += c;
    }
    if (arg.trim() != '' || ret.length) ret.push(arg.trim());
    return ret;
  }

  function eval_ifge(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) {
      if (CODERPARSER_SINGLETON.lastPass)
        ln.Failed("could not evaluate '"+v+"'. Not yet defined at this stage of code parsing?");
      return 3;
    }
    if (r >= 0) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_ifgt(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) {
      if (CODERPARSER_SINGLETON.lastPass)
        ln.Failed("could not evaluate '"+v+"'. Not yet defined at this stage of code parsing?");
      return 3;
    }
    if (r > 0) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_ifle(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) {
      if (CODERPARSER_SINGLETON.lastPass)
        ln.Failed("could not evaluate '"+v+"'. Not yet defined at this stage of code parsing?");
      return 3;
    }
    if (r <= 0) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }

  function eval_iflt(ln) {
    const v = ln.readNextWord();
    const r = ln.parseJSNumber(v, 0, true);
    if (isNaN(r)) {
      if (CODERPARSER_SINGLETON.lastPass)
        ln.Failed("could not evaluate '"+v+"'. Not yet defined at this stage of code parsing?");
      return 3;
    }
    if (r < 0) contitionCode = 1; else contitionCode = 2;
    return contitionCode;
  }
