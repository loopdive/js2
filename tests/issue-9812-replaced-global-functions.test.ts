// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9812) Programs that delete, replace or declare a global function, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9812 a deleted global function", () => {
  agree({
    "by its name": `print(delete parseInt); print(typeof parseInt); print(delete parseInt);`,
    "as a property": `delete globalThis.isNaN; print(typeof isNaN); print("isNaN" in globalThis);`,
    "a use throws": `delete parseInt; try { parseInt("1"); } catch (e) { print(e.name); } try { parseInt; } catch (e) { print(e.name); }`,
    "its value stays callable": `var k = parseInt; delete parseInt; print(k("12"));`,
    "the others stay": `delete parseInt; print(typeof parseFloat); print(parseFloat("1.5"));`,
    eval: `for (i = 0; i < 3; ++i) delete eval; print(typeof eval); try { eval("1"); } catch (e) { print(e.name); }`,
    "eval by another name": `var g = eval; delete eval; print(g("1+1"));`,
    "a parameter of the name": `function f(isNaN) { return isNaN(1); } delete globalThis.isNaN; print(f((x) => x));`,
    "in a function": `function f() { return typeof escape; } print(f()); delete escape; print(f());`,
  });
});

describe("#9812 a replaced global function", () => {
  agree({
    "by a property write": `globalThis.parseInt = function () { return 7; }; print(parseInt("3"));`,
    "by an assignment": `parseInt = function () { return 7; }; print(parseInt("3"));`,
    "and put back": `function f() { return isNaN(1); } var o = isNaN; globalThis.isNaN = () => 6; print(f()); isNaN = o; print(f());`,
    "by a write that may not run": `print(typeof parseInt); if (parseInt("3") > 5) parseInt = 4; print(parseInt("3")); print(parseInt("z"));`,
    "by a value that is no function": `isFinite = 3; print(isFinite); try { isFinite(1); } catch (e) { print(e.name); }`,
  });
});

describe("#9812 a Script's function with the name of a global one", () => {
  agree({
    "a call": `function parseInt() { return 5; } print(parseInt("3"));`,
    eval: `function eval() { return 5; } print(eval("3"));`,
    recursion: `function isNaN(n) { return n > 0 ? isNaN(n - 1) : 9; } print(isNaN(2));`,
    "its value": `function escape() { return 5; } var g = escape; print(g()); print(escape.name);`,
    "called before its place, then written": `function f() { return isNaN(2) + unescape.name; } function isNaN(a) { return a + 1; } function unescape() {} print(f()); isNaN = null; print(isNaN);`,
    "a function of a page": `function alert(a, b) { return a + b; } function close() { return typeof alert; } print(alert(1, "x")); print(close());`,
    "eval in texts of Function": `function eval(s) { return "mine"; } print(new Function("return (0,eval)('1+1')")()); print(new Function("var e = eval; return e('5')")());`,
    "eval, then replaced": `function eval(s) { return "mine"; } var f = new Function("return (0,eval)('1+1')"); print(f()); eval = () => "other"; print(f());`,
    "a local one leaves the global one": `function f() { function isNaN() { return 8; } return isNaN(); } print(f()); print(isNaN(NaN));`,
  });
});
