// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9734) Texts that reach `eval` and the constructors of functions through a value, or in the code of another text,
// on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9734 eval as a value", () => {
  agree({
    "a member, whose texts run in the global scope": `
      var x = "global"; var object = { run: eval };
      function f() { var x = "local"; return [object.run("x"), object.run("var made = x + '!'; made"), typeof made].join(); }
      print(f()); print(made); print(object.run(7));`,
    "call, apply and bind": `
      var x = 1; var bound = eval.bind(null, "x + 1");
      function f() { var x = 10; return [eval.call(null, "x"), eval.apply(null, ["x + 2"]), bound(), bound("ignored")].join(); }
      print(f());`,
    "a callback of a built-in": `
      print(["1 + 1", "'a' + 'b'"].map(eval).join());
      print(Reflect.apply(eval, null, ["3 * 3"]));`,
    "a text that is a SyntaxError": `
      var object = { run: eval };
      ["1 +", "var let_ = 1; let let_ = 2;", "5"].forEach(function (text) {
        try { print(object.run(text)); } catch (e) { print(e.name); }
      });`,
    "a sloppy text in a strict program": `"use strict";
      var x = 1; var object = { run: eval };
      print(object.run("x = 5; (function () { return typeof this; })()")); print(x);`,
    "stores of a function that a text makes": `"use strict";
      var x = 1; var object = { run: eval };
      var set = object.run("(function (value) { x = value; return x; })");
      print(set(4)); print(x); print(set.toString());`,
    "a text in a variable that another text writes": `
      (function () { let t = "1"; eval("t = '2'"); print(eval(t)); })();`,
    "an invalid text names the list it is in": `
      var texts = ["var {'', a} = 1;", "var a", "var {'bad'};"], a = texts;
      a.forEach(function (text) { try { print(eval(text)); } catch (e) { print(e.name); } });`,
    "a direct eval in a text": `"use strict";
      var count = 0; eval("while (count < 3) eval('count++')"); print(count);`,
    "a text whose value only a later call uses": `
      var object = { run: eval }; object.run("if (1) 2"); print(object.run("if (1) 2"));
      var given; Function("text", "given = object.run(text)")("{7}"); print(given);
      function twice(text) { [text].map(eval); return [text].map(eval)[0]; } print(twice("{8}"));`,
    "a with around the program's own eval": `
      function f(eval) { with ({ b: 1 }) { try { return eval("b"); } catch (e) { return "caught " + e.name; } } }
      print(f(function (text) { return text + "!"; }));`,
    "a text in a with, whose object sees no name that js2 made": `
      var log = [], x = "global"; var proxy = new Proxy({}, { has(target, key) { log.push(key); return false; } });
      with (proxy) { print(eval("1 + 1")); } print(log.join());`,
    "calls of the program's own eval in one another": `
      function f(eval) { return eval(eval(3)); } print(f(a => a + 1));
      function g(eval) { return eval(eval("a"), eval("b")); } print(g((...all) => all.join() + "."));
      function h(eval) { return eval(function () { var F = Function; return new F("a", "b", "return a + b")(1, 2); }); }
      print(h(made => made()));
      function k(eval) { return eval(class extends Function {}).name; } print(k(made => made).length);`,
    "a parameter eval": `
      function f(eval) { return eval("1 + 1"); }
      print(f(String)); print(f(function (text) { return "own " + text; }));`,
  });
});

describe("#9734 constructors of functions as values", () => {
  agree({
    "Function in an object": `
      var makers = { plain: Function };
      print(makers.plain("a", "b", "return a + b")(1, 2)); print(makers.plain("return 7").toString().split("\\n").join("|"));
      try { makers.plain("return +"); } catch (e) { print(e.name); }`,
    "constructors in the text of a function": `
      var GeneratorFunction = (function* () {}).constructor;
      function run(text) { return Function(text)(); }
      print(run("return [...GeneratorFunction('yield 1; yield 2')()].join()"));
      try { run("GeneratorFunction('yield', 'return yield')"); } catch (e) { print(e.name); }`,
    "a pattern that stores into eval, in a strict program": `"use strict";
      Function("var b; [(eval), b] = [1, 2]")(); print(eval);
      Function("var b; ({ b: eval = 5 } = {})")(); print(eval);`,
    "await as a name": `
      var AsyncFunction = (async function () {}).constructor;
      function make(constructor, text) { try { return typeof constructor(text); } catch (e) { return e.name; } }
      print(make(Function, "(...await) => {}")); print(make(AsyncFunction, "(...await) => {}"));`,
  });
});

it("ends the program at a text that no run of the source shows", async () => {
  const source = `var object = { run: eval }; var text = String(new Date(0).getTime()) + " + 1"; print("start"); print(object.run(text));`;
  await expect(preparedLines(source)).rejects.toThrow("unreachable");
});
