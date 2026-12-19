const { parse } = require('@babel/parser');
const _traverse = require('@babel/traverse');
const traverse = _traverse.default || _traverse;
const _generate = require('@babel/generator');
const generate = _generate.default || _generate;
const t = require('@babel/types');
const { readFileSync, writeFileSync } = require('fs');
/**
 * Akamai V3 SBSD Deobfuscator
 * 
 * Transform pipeline:
 * 1. Decode JSFuck-style numeric constants (UYc)
 * 2. Evaluate polynomial opcode values (Tpc)
 * 3. Inline trivial helper functions (ZF, O4, T1, sP, qV, etc.)
 * 4. Resolve string lookup chains (kS()[dS(N)] → actual property name)
 * 5. Simplify expressions and constant-fold
 * 6. Flatten VM switch cases with resolved opcodes
 */


const inputFile = process.argv[2] || '/tmp/sbsd_script.js';
const outputFile = process.argv[3] || '/tmp/sbsd_deobfuscated.js';

console.log(`[DEOB] Loading ${inputFile}...`);
const src = readFileSync(inputFile, 'utf8');
console.log(`[DEOB] Parsing (${src.length} bytes)...`);
const ast = parse(src, { sourceType: 'script' });

// ─── Phase 1: Find and evaluate UYc() numeric constants ────────────────

console.log('[DEOB] Phase 1: Decoding numeric constants...');

// UYc sets: W0=8, EC=5, nk=2, wS=1, Hz=6, mL=0, jv=10, L0=3, nL=9, zl=7, vC=4
// We need to find these by evaluating the JSFuck expressions
const digitMap = {};
let uysFunctionBody = null;

traverse(ast, {
    FunctionDeclaration(path) {
        const name = path.node.id?.name;
        if (!name) return;
        
        const code = generate(path.node, { compact: true }).code;
        // UYc pattern: assigns multiple vars using +!+[] patterns
        if (code.includes('+!+[]') && code.includes('[+!+[]]') && code.length < 500) {
            console.log(`  Found JSFuck init: ${name}`);
            uysFunctionBody = code;
            
            // Extract assignments
            for (const stmt of path.node.body.body) {
                if (!t.isExpressionStatement(stmt)) continue;
                const expr = stmt.expression;
                // Handle comma-separated assignments: a=X, b=Y, c=Z
                const assignments = t.isSequenceExpression(expr) ? expr.expressions : [expr];
                
                for (const assign of assignments) {
                    if (!t.isAssignmentExpression(assign)) continue;
                    if (!t.isIdentifier(assign.left)) continue;
                    
                    const varName = assign.left.name;
                    const valueCode = generate(assign.right, { compact: true }).code;
                    try {
                        const value = eval(valueCode);
                        if (typeof value === 'number' && value >= 0 && value <= 10) {
                            digitMap[varName] = value;
                        }
                    } catch(e) {}
                }
            }
        }
    }
});

console.log(`  Decoded ${Object.keys(digitMap).length} digit constants:`, 
    Object.entries(digitMap).map(([k,v]) => `${k}=${v}`).join(', '));

// ─── Phase 2: Evaluate Tpc() polynomial opcodes ────────────────────────

console.log('[DEOB] Phase 2: Computing opcode values...');

const opcodeMap = {};
let tpcCount = 0;

traverse(ast, {
    FunctionDeclaration(path) {
        const name = path.node.id?.name;
        if (!name) return;
        
        const code = generate(path.node, { compact: true }).code;
        // Tpc pattern: lots of polynomial assignments using digit vars
        // Check if function body uses the digit variable names heavily
        const digitNames = Object.keys(digitMap);
        if (digitNames.length === 0) return;
        
        let digitRefCount = 0;
        for (const dName of digitNames) {
            const re = new RegExp('\\b' + dName + '\\b', 'g');
            digitRefCount += (code.match(re) || []).length;
        }
        
        // Tpc has hundreds of references to digit vars
        if (digitRefCount > 100 && code.length > 5000) {
            console.log(`  Found opcode init: ${name} (${digitRefCount} digit refs)`);
            
            // Extract and evaluate each assignment
            for (const stmt of path.node.body.body) {
                if (!t.isExpressionStatement(stmt)) continue;
                const expr = stmt.expression;
                const assignments = t.isSequenceExpression(expr) ? expr.expressions : [expr];
                
                for (const assign of assignments) {
                    if (!t.isAssignmentExpression(assign)) continue;
                    if (!t.isIdentifier(assign.left)) continue;
                    
                    const varName = assign.left.name;
                    const valueCode = generate(assign.right, { compact: true }).code;
                    
                    // Replace digit variable names with their values
                    let evalCode = valueCode;
                    for (const [dName, dVal] of Object.entries(digitMap)) {
                        evalCode = evalCode.replace(new RegExp('\\b' + dName + '\\b', 'g'), String(dVal));
                    }
                    // Also replace already-resolved opcodes
                    for (const [oName, oVal] of Object.entries(opcodeMap)) {
                        evalCode = evalCode.replace(new RegExp('\\b' + oName + '\\b', 'g'), String(oVal));
                    }
                    
                    try {
                        const value = eval(evalCode);
                        if (typeof value === 'number' && isFinite(value)) {
                            opcodeMap[varName] = value;
                            tpcCount++;
                        }
                    } catch(e) {}
                }
            }
        }
    }
});

console.log(`  Computed ${tpcCount} opcode/constant values`);

// ─── Phase 3: Replace all resolved constants in AST ─────────────────────

console.log('[DEOB] Phase 3: Replacing constants in AST...');

const allConstants = { ...digitMap, ...opcodeMap };
let replacements = 0;

traverse(ast, {
    Identifier(path) {
        const name = path.node.name;
        if (!(name in allConstants)) return;
        
        // Don't replace in declarations or assignments (left side)
        if (path.parentPath.isAssignmentExpression() && path.parentPath.node.left === path.node) return;
        if (path.parentPath.isVariableDeclarator() && path.parentPath.node.id === path.node) return;
        if (path.parentPath.isFunctionDeclaration() && path.parentPath.node.id === path.node) return; if (path.parentPath.isFunctionExpression() && path.parentPath.node.id === path.node) return; if (path.parent.type === "LabeledStatement") return; if (path.key === "label") return;
        if (path.parentPath.isObjectProperty() && path.parentPath.node.key === path.node) return;
        if (path.parentPath.isMemberExpression() && path.parentPath.node.property === path.node && !path.parentPath.node.computed) return; if (path.listKey === 'params') return; if (path.parentPath.isCatchClause() && path.parentPath.node.param === path.node) return; if (path.parentPath.isForInStatement() && path.parentPath.node.left === path.node) return;
        
        const value = allConstants[name]; if (typeof value !== "number" || !isFinite(value)) return;
        if (value < 0) {
            path.replaceWith(t.unaryExpression('-', t.numericLiteral(-value)));
        } else {
            path.replaceWith(t.numericLiteral(value));
        }
        replacements++;
    }
});

console.log(`  Replaced ${replacements} constant references`);

// ─── Phase 4: Inline trivial helper functions ───────────────────────────

console.log('[DEOB] Phase 4: Inlining helper functions...');

// Find and inline: ZF(x)→-x, O4(x)→!x, T1(a,b)→a+b, sP(a,b)→a===b, qV(a,b)→a!==b
// Also: mR(a,b)→a^b, kB(a,b)→a|b, V2(a,b)→a%b, etc.
const inlineFunctions = {};

traverse(ast, {
    VariableDeclarator(path) {
        if (!t.isIdentifier(path.node.id)) return;
        const init = path.node.init;
        if (!t.isFunctionExpression(init) && !t.isArrowFunctionExpression(init)) return;
        
        const params = init.params;
        const body = init.body;
        
        // Single return statement functions
        if (t.isBlockStatement(body) && body.body.length === 1 && t.isReturnStatement(body.body[0])) {
            const ret = body.body[0].argument;
            if (!ret) return;
            
            const name = path.node.id.name;
            
            // Unary: function(x) { return -x; } or function(x) { return !x; }
            if (params.length === 1 && t.isUnaryExpression(ret) && t.isIdentifier(ret.argument) && ret.argument.name === params[0].name) {
                inlineFunctions[name] = { type: 'unary', op: ret.operator };
            }
            // Binary: function(a, b) { return a OP b; }
            else if (params.length === 2 && t.isBinaryExpression(ret) && 
                     t.isIdentifier(ret.left) && t.isIdentifier(ret.right) &&
                     ret.left.name === params[0].name && ret.right.name === params[1].name) {
                inlineFunctions[name] = { type: 'binary', op: ret.operator };
            }
            // typeof comparison: function(a, b) { return a === b; } or !== 
            else if (params.length === 2 && (t.isBinaryExpression(ret) && (ret.operator === '===' || ret.operator === '!=='))) {
                if (t.isIdentifier(ret.left) && t.isIdentifier(ret.right) &&
                    ret.left.name === params[0].name && ret.right.name === params[1].name) {
                    inlineFunctions[name] = { type: 'binary', op: ret.operator };
                }
            }
            // instanceof: function(a, b) { return a instanceof b; }
            else if (params.length === 2 && t.isBinaryExpression(ret) && ret.operator === 'instanceof') {
                if (t.isIdentifier(ret.left) && t.isIdentifier(ret.right) &&
                    ret.left.name === params[0].name && ret.right.name === params[1].name) {
                    inlineFunctions[name] = { type: 'binary', op: 'instanceof' };
                }
            }
        }
    }
});

console.log(`  Found ${Object.keys(inlineFunctions).length} inlinable functions:`,
    Object.entries(inlineFunctions).map(([k,v]) => `${k}(${v.op})`).join(', '));

// Now inline them
let inlineCount = 0;
traverse(ast, {
    CallExpression(path) {
        if (!t.isIdentifier(path.node.callee)) return;
        const name = path.node.callee.name;
        const info = inlineFunctions[name];
        if (!info) return;
        
        const args = path.node.arguments;
        
        if (info.type === 'unary' && args.length === 1) {
            path.replaceWith(t.unaryExpression(info.op, args[0]));
            inlineCount++;
        } else if (info.type === 'binary' && args.length === 2) {
            path.replaceWith(t.binaryExpression(info.op, args[0], args[1]));
            inlineCount++;
        }
    }
});

console.log(`  Inlined ${inlineCount} function calls`);

// ─── Phase 5: Constant folding ──────────────────────────────────────────

console.log('[DEOB] Phase 5: Constant folding...');

let foldCount = 0;
let changed = true;
let passes = 0;

while (changed && passes < 5) {
    changed = false;
    passes++;
    
    traverse(ast, {
        BinaryExpression(path) {
            const { left, right, operator } = path.node;
            
            // Number OP Number
            if (t.isNumericLiteral(left) && t.isNumericLiteral(right)) {
                let result;
                switch(operator) {
                    case '+': result = left.value + right.value; break;
                    case '-': result = left.value - right.value; break;
                    case '*': result = left.value * right.value; break;
                    case '/': if (right.value !== 0) result = left.value / right.value; break;
                    case '%': if (right.value !== 0) result = left.value % right.value; break;
                    case '|': result = left.value | right.value; break;
                    case '&': result = left.value & right.value; break;
                    case '^': result = left.value ^ right.value; break;
                    case '>>': result = left.value >> right.value; break;
                    case '>>>': result = left.value >>> right.value; break;
                    case '<<': result = left.value << right.value; break;
                    default: return;
                }
                if (result !== undefined && isFinite(result)) {
                    if (result < 0) {
                        path.replaceWith(t.unaryExpression('-', t.numericLiteral(-result)));
                    } else {
                        path.replaceWith(t.numericLiteral(result));
                    }
                    foldCount++;
                    changed = true;
                }
            }
            
            // String + String
            if (t.isStringLiteral(left) && t.isStringLiteral(right) && operator === '+') {
                path.replaceWith(t.stringLiteral(left.value + right.value));
                foldCount++;
                changed = true;
            }
            
            // Comparison with identical literals
            if (operator === '===' && t.isStringLiteral(left) && t.isStringLiteral(right)) {
                path.replaceWith(t.booleanLiteral(left.value === right.value));
                foldCount++;
                changed = true;
            }
            if (operator === '!==' && t.isStringLiteral(left) && t.isStringLiteral(right)) {
                path.replaceWith(t.booleanLiteral(left.value !== right.value));
                foldCount++;
                changed = true;
            }
        },
        
        UnaryExpression(path) {
            const { operator, argument } = path.node;
            if (operator === '-' && t.isNumericLiteral(argument)) {
                // Double negation: -(-N) → N
                if (t.isUnaryExpression(path.parent) && path.parent.operator === '-') {
                    // handled by parent
                }
            }
            if (operator === '!' && t.isBooleanLiteral(argument)) {
                path.replaceWith(t.booleanLiteral(!argument.value));
                foldCount++;
                changed = true;
            }
            if (operator === '!' && t.isNumericLiteral(argument)) {
                path.replaceWith(t.booleanLiteral(!argument.value));
                foldCount++;
                changed = true;
            }
            // ![] → false, !{} → false
            if (operator === '!' && (t.isArrayExpression(argument) || t.isObjectExpression(argument))) {
                path.replaceWith(t.booleanLiteral(false));
                foldCount++;
                changed = true;
            }
        },
        
        // typeof X === 'undefined' where X is known
        ConditionalExpression(path) {
            const test = path.node.test;
            if (t.isBooleanLiteral(test)) {
                path.replaceWith(test.value ? path.node.consequent : path.node.alternate);
                foldCount++;
                changed = true;
            }
        },
        
        IfStatement(path) {
            const test = path.node.test;
            if (t.isBooleanLiteral(test)) {
                if (test.value) {
                    path.replaceWith(path.node.consequent);
                } else if (path.node.alternate) {
                    path.replaceWith(path.node.alternate);
                } else {
                    path.remove();
                }
                foldCount++;
                changed = true;
            }
        }
    });
}

console.log(`  Folded ${foldCount} expressions (${passes} passes)`);

// ─── Phase 6: Decode hex string literals ────────────────────────────────

console.log('[DEOB] Phase 6: Decoding hex strings...');

let hexCount = 0;
traverse(ast, {
    StringLiteral(path) {
        const raw = path.node.extra?.raw;
        if (raw && /\\x[0-9a-f]{2}/i.test(raw)) {
            // The parser already decodes hex strings, but extra.raw preserves the original
            // Just ensure the value is the decoded version
            hexCount++;
        }
    }
});
console.log(`  ${hexCount} hex strings (already decoded by parser)`);



// ─── Phase 7: Resolve string lookup keys ────────────────────────────────

console.log('[DEOB] Phase 7: Resolving string lookup keys...');

// Load pre-computed index variables (from separate analysis)
const indexVarsJson = require('fs').readFileSync('/tmp/index_vars.json', 'utf8');
const indexVars = JSON.parse(indexVarsJson);
console.log('  Loaded ' + Object.keys(indexVars).length + ' index variables');

// Resolve index variable references in resolver function arguments
let indexResolved = 0;
traverse(ast, {
    CallExpression(path) {
        if (!t.isIdentifier(path.node.callee)) return;
        const fnName = path.node.callee.name;
        if (!['dS', 'jd', 'O2', 'pM', 'EG'].includes(fnName)) return;
        if (path.node.arguments.length === 0) return;
        const arg = path.node.arguments[0];
        if (t.isIdentifier(arg) && arg.name in indexVars) {
            const val = indexVars[arg.name];
            if (typeof val === 'number' && isFinite(val) && val >= 0) {
                path.node.arguments[0] = t.numericLiteral(val);
                indexResolved++;
            }
        }
    }
});
console.log('  Resolved ' + indexResolved + ' index variable args to numbers');

// Now load EO/HG tables from original script
const origSrc2 = readFileSync('/tmp/sbsd_script.js', 'utf8');
const origAst2 = parse(origSrc2, { sourceType: 'script' });
function extractArr(fnName) {
    let arr = null;
    traverse(origAst2, {
        FunctionDeclaration(p) {
            if (p.node.id?.name === fnName) {
                const c = generate(p.node, { compact: true }).code;
                const m = c.match(/var\s+\w+\s*=\s*(\[.*?\]);/s);
                if (m) try { arr = eval(m[1]); } catch(e) {}
            }
        }
    });
    return arr;
}
const eoArr = extractArr('EO');
const hgArr = extractArr('HG');
console.log('  EO: ' + (eoArr?.length || 0) + ', HG: ' + (hgArr?.length || 0));

// Replace dS(N) → string key from EO[N]
let keysResolved = 0;
traverse(ast, {
    CallExpression(path) {
        if (!t.isIdentifier(path.node.callee)) return;
        const fnName = path.node.callee.name;
        const isEO = ['dS', 'jd', 'O2', 'pM'].includes(fnName);
        const isHG = fnName === 'EG';
        if (!isEO && !isHG) return;
        if (path.node.arguments.length === 0) return;
        const arg = path.node.arguments[0];
        if (!t.isNumericLiteral(arg)) return;
        const table = isHG ? hgArr : eoArr;
        if (!table || arg.value < 0 || arg.value >= table.length) return;
        path.replaceWith(t.stringLiteral(table[arg.value]));
        keysResolved++;
    }
});
console.log('  Resolved ' + keysResolved + ' calls to EO/HG keys');

// Resolve known property names: kS()[WC] → length, etc.
const knownProps = {
        "B": "-1",
    "BC": "fillText",
    "BE": "gpu2Vendor",
    "Bl": "NY406",
    "Bt": "bm_sc",
    "C0": "join",
    "CE": "usage",
    "CQ": "iterator",
    "Cl": "^",
    "Ct": "Float32Array",
    "D0": "createObjectURL",
    "Db": "gpuRenderer",
    "Dk": "C6AUx9",
    "Dv": "NY954",
    "ED": "8",
    "EL": "debug",
    "ES": "NY657",
    "Ek": "ButtonShadow",
    "El": "Set",
    "Et": "bm_so",
    "F0": "__lastWatirConfirm",
    "FL": "displayName",
    "FQ": "C6kX$A",
    "Fb": "getChannelData",
    "Gl": "availHeight",
    "Gt": "application/json",
    "Gv": "av",
    "Gz": "/_sec/sbsd/params",
    "HL": "(iPhone|iPad).*AppleWebKit(?!.*(Version|CriOS))",
    "HQ": "isNaN",
    "Hk": "status",
    "Hr": "slice",
    "Ht": "NY810",
    "I0": "#069",
    "Il": "watinExpressionError",
    "Jl": "Vv",
    "Jv": "audio/mpeg",
    "K0": "/.well-known/sbsd",
    "Kc": "DW",
    "Lc": "removeChild",
    "Lk": "pixelDepth",
    "Mr": "pdfViewerEnabled",
    "Mv": ":",
    "N": "freqSum",
    "N0": "C6$Ak",
    "NC": "keydown",
    "NQ": "sampleSum",
    "NS": "wz",
    "Nv": "tryEntries",
    "O6": "concat",
    "O9": "C69kkk",
    "OS": "NY277",
    "Ok": "webdriver",
    "Ol": "mousemove",
    "PW": "plugins",
    "QQ": "NY172",
    "QW": "label",
    "Qc": "rval",
    "Qk": "kind",
    "Qr": "parentNode",
    "Qt": "readystatechange",
    "RC": "data",
    "RW": "String",
    "Rc": "OffscreenCanvas",
    "Rl": "createOscillator",
    "Rt": "sbsd_o",
    "Rv": "puppeteer",
    "S0": "display",
    "S6": "tid",
    "SS": ";",
    "Sz": "__$webdriverAsyncExecutor",
    "T": "then",
    "T0": "setPrototypeOf",
    "T6": "platformVersion",
    "T9": "browser",
    "Tr": "NY680",
    "Tz": "calcFingerprint",
    "U": "Hc",
    "U0": "getCd",
    "UL": "Error",
    "Ul": "ts",
    "Uv": "Object",
    "Uz": "6",
    "VL": "message",
    "Vc": "n",
    "Vr": "(orientation: portrait)",
    "W6": "RegExp",
    "WQ": "includes",
    "Wb": "NY650",
    "Wz": "__driver_evaluate",
    "X": "name",
    "Xl": "done",
    "Y9": "InfoBackground",
    "YE": "Canvas",
    "Yb": "close",
    "Z6": "reduce",
    "ZC": "la",
    "b9": "=([^&#]*)",
    "bE": "abrupt",
    "bW": "NY428",
    "bc": "localService",
    "bt": "function",
    "cE": "touchstart",
    "cW": "Gk",
    "ck": "uad",
    "cr": "C6s$x$VVU",
    "d9": "fetch",
    "dQ": "NY403",
    "dv": "dummy",
    "f6": "isChallengeInProgress",
    "f9": "i",
    "fH": "1",
    "fv": "__webdriverFuncgeb",
    "g6": "x",
    "gF": "arguments",
    "hC": "head",
    "hW": "NY101",
    "hb": "colorDepth",
    "hz": "type",
    "j0": "NY476",
    "jb": "init",
    "k6": "; path=/; expires=Thu, 01 Jan 1970 00:00:00 UTC;",
    "kE": "calledSelenium",
    "kL": "t",
    "kz": "ratio",
    "l": "charCodeAt",
    "l6": "NY301",
    "lr": "NY253",
    "mQ": "sort",
    "mc": "video/webm; codecs=\"vp8, vorbis\"",
    "ml": "?",
    "mv": "match",
    "nE": "NY651",
    "nQ": "width",
    "nb": "getOwnPropertyDescriptor",
    "nl": "HighlightText",
    "nt": "sbsd_c",
    "p6": "E",
    "p9": "NY469",
    "pk": "Script.runInContext",
    "pt": "NY383",
    "pv": "Math",
    "qK": "length",
    "qW": "maxTouchPoints",
    "qc": "=; domain=.",
    "qk": "stripProxyFromErrors",
    "ql": "NY781",
    "r9": "ua",
    "rC": "getAttribute",
    "rQ": "NY762",
    "rS": "top",
    "rt": "NY040",
    "rz": "NY461",
    "sr": "resolvedOptions",
    "sv": "url",
    "t9": "NY056",
    "tC": "fillRect",
    "tD": "parseFloat",
    "tr": "open",
    "v0": "throw",
    "v9": "mouseup",
    "vb": "NY493",
    "vr": "console",
    "w0": "gpu2Renderer",
    "wQ": "#f60",
    "wl": "keypress",
    "wr": "cdc_adoQpoasnfa76pfcZLmcfl_Symbol",
    "xv": "NY681",
    "z": "NY129",
    "zS": "cC",
    "zb": "stringify",
    "zv": "ActiveText",
};
let propsResolved = 0;
traverse(ast, {
    MemberExpression(path) {
        const obj = path.node.object;
        const prop = path.node.property;
        if (t.isCallExpression(obj) && t.isIdentifier(obj.callee) &&
            ['kS','SO','HB','ww','H2'].includes(obj.callee.name) &&
            t.isStringLiteral(prop) && prop.value in knownProps) {
            // Don't replace if this is the left side of an assignment
            if (path.parentPath.isAssignmentExpression() && path.parentPath.node.left === path.node) return;
            path.replaceWith(t.stringLiteral(knownProps[prop.value]));
            propsResolved++;
        }
    }
});
console.log('  Resolved ' + propsResolved + ' known property names');

// ─── Generate output ────────────────────────────────────────────────────

console.log('[DEOB] Generating output...');
const output = generate(ast, { compact: false }, src);
writeFileSync(outputFile, output.code);
console.log(`[DEOB] Done! Output: ${outputFile} (${output.code.length} bytes)`);
console.log(`[DEOB] Summary:`);
console.log(`  Constants decoded: ${Object.keys(allConstants).length}`);
console.log(`  AST replacements: ${replacements}`);
console.log(`  Functions inlined: ${inlineCount}`);
console.log(`  Expressions folded: ${foldCount}`);
