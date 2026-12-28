// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9348) `Function` texts of strict code, and evals by another name in a text, on the Prepared entry against Node.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 120_000);
};

describe("#9348 a Function text of strict code", () => {
  agree({
    "writes its arguments binding": `"use strict"; var f = Function("arguments = 42; return arguments"); var out = "" + f(1);`,
    "has an arguments object that maps its parameters": `"use strict";
      var f = Function("a", "arguments[0] = 5; return a + arguments.length"); var out = "" + f(1, 2) + f.call(null, 2);`,
    "is the callee of its arguments object, each time it is made": `"use strict";
      function make() { return Function("return arguments"); }
      var a = make(), b = make(); var out = "" + (a().callee === a) + (b(1).callee === b) + b(1, 2).length + (a === b);`,
    "holds an eval, and answers the text it had": `"use strict";
      var f = new Function("a", "return eval('this') === a"); var out = "" + f(this) + f(1) + f + f.length;`,
    "holds an eval beside one whose text is not known, until the program replaces the function": `"use strict";
var o = { run: function (text) { return eval(text); } }; var f = Function("return eval('this')"), out = String(f() === this);
globalThis["ev" + "al"] = function (text) { return "own " + text; }; out += f();`,
    "(#10238) binds a variable of the name eval": `"use strict"; var out = String(Function("var eval;"));
      out += Function("eval = 1; var eval; return eval")() + typeof eval;
      out += Function("{ let eval = 1; } return eval('this') === this")();`,
    "is no program with an unfinished declaration": `"use strict"; var out = "";
      for (var make of [() => Function("arguments = 1; var"), () => Function("return arguments; var a,;")])
        try { make(); out += "made"; } catch (e) { out += e.name; }`,
  });
});

describe("#9348 an eval by a name that a text gives it", () => {
  const program = `var x = "global";
    function f(e) { var x = "local"; return eval("var g = eval; var x = 'text'; g(\\"x\\") + (" + "typeof e)"); }`;
  agree({
    "runs in the global scope": `${program} var out = f(1);`,
    "runs there for strict code": `"use strict"; ${program} var out = f(1);`,
    "calls what the name holds": `
      function f() { return eval("var g = eval; g = function (t) { return 'mine' + t; }; g('1')"); } var out = f();`,
    "throws where the text is no program": `function f(t) { return eval("var g = eval; g('var')"); }
      var out = ""; try { f(); } catch (e) { out += e.name; }`,
    // (#10218) QuickJS runs the text, which no script of the program can hold.
    "stores into a name of the global scope that the outer text binds": `"use strict";
      function f() { return eval("var y = 1; var g = eval; g('y = 5'); y"); } var out = f() + String(globalThis.y);`,
    "runs a text in a text": `var x = 1; function f() { var x = 2; return eval("eval('x') + eval('eval(\\"x\\") * 10')"); } var out = "" + f();`,
  });
});
