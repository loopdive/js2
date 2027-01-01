// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`), 120_000);
};

/** The shape of test262's `sm/non262-strict-shell.js`, which a strict program runs as a further text. */
const HELPERS = `((text) => (0, eval)(text))(${JSON.stringify(`
  globalThis.returns = function returns(value) {
    return function (code) { try { return eval(code) === value; } catch (error) { return false; } };
  };
  globalThis.raises = function raises(kind) {
    return function (code) { try { eval(code); return false; } catch (error) { return error instanceof kind; } };
  };
  globalThis.both = function both(code, sloppy, strict) { return strict("'use strict'; " + code) && sloppy(code); };
`)});`;

describe("#10898 a function that Function makes of a text, in a strict program", () => {
  agree({
    "stores into a variable": `"use strict"; var r = 1; new Function("r += 1")(); print(r);`,
    "is made where a getter asks for it": `"use strict";
      { var r = 1; let C = class { get m() { return new Function("r += 1"); } }; new C().m(); }
      print(r);`,
    "keeps its text and its length": `"use strict"; var r = 1;
      const f = new Function("a", "b", "r = a + b; return r");
      print(f.length + JSON.stringify(String(f)) + f(1, 2) + r);`,
    "has parameters of that name": `"use strict"; var r = 1, s = 1; new Function("r", "r = 5; s = r")(2); print(r + s);`,
    "holds a function that stores": `"use strict"; var r;
      new Function("function ff() { r = '' + ff.caller; } function f () { ff (); } f ();")(); print(r);`,
    "has no statement to read a caller in": `"use strict";
      try { new Function("a = (zz = arguments.callee.caller)", "")(); print("none"); } catch (e) { print(e.name); }`,
  });
});

/** One program for all rows: the engine takes half a minute to compile. */
const SCRIPT_VARIABLES = `"use strict"; ${HELPERS}
  var plain = { a: 1 }, frozen = Object.freeze({ a: 1 }), count = 1;
  let late = 5;
  const fixed = 6;
  function fn() { return function (a, b, c) {}; }
  const text = (code) => String(Date.now()).slice(0, 0) + code;
  const answer = (run) => { try { return String(run()); } catch (error) { return "throws " + error.name; } };
  print(both("var f = fn(); f.length = 1; f.length", returns(3), raises(TypeError)));
  print(returns(1)("frozen.a = 2; frozen.a"));
  print(raises(TypeError)("'use strict'; frozen.a = 2"));
  print(returns(2)("plain.a = 2; plain.a") + String(plain.a));
  print(answer(() => (0, eval)(text("count += 1; late = count; late + fixed"))) + count + late);
  print(answer(() => (0, eval)(text("fixed = 1"))) + fixed);
  print(answer(() => (0, eval)(text("typeof unset + typeof fn + typeof late"))));
  print(answer(() => (0, eval)(text("later"))));
  let later = 1;
  print(answer(() => new Function(text("return late + later"))()));
  print(answer(() => (0, eval)(text("var made = 7; made + fixed"))) + globalThis.made);
  print(answer(() => (0, eval)(text("var count = 9; count"))) + count);
  var value = 1, place = 10;
  print(answer(() => (0, eval)(text("value = 2; place += 1; value + place"))) + value + place);
  print(((value, place) => { eval(text("value = 2; place += 1")); return value + place; })(5, 6));
  print(answer(() => (0, eval)(text("var late = 9"))) + late);
  print(answer(() => (0, eval)(text("function fixed() {}"))) + fixed);`;

/** A sloppy script, where a block's function is a global too. */
const SLOPPY_SCRIPT = `
  const text = (code) => String(Date.now()).slice(0, 0) + code;
  { function inBlock() { return 3; } }
  class Counter { static count = 2; }
  var count = 1;
  print((0, eval)(text("inBlock() + Counter.count")));
  (0, eval)(text("Counter = 1"));
  print(Counter);
  print((0, eval)(text("var count = 2; count")) + count);
  print((0, eval)(text("count = 3; count")) + count);
  (0, eval)(text("Object.defineProperty(globalThis, 'count', { writable: false })"));
  count = 4;
  print(count);
  print((0, eval)(text("this === globalThis")));`;

describe("#10898 a text that only run time knows sees the globals", () => {
  it("of a strict script", () => printsAsNode(SCRIPT_VARIABLES), 200_000);
  // A context of `node:vm` has globals that forget their attributes.
  it("of a sloppy script", () => prints(SLOPPY_SCRIPT, ["5", "1", "4", "6", "3", "true"]), 200_000);
});
