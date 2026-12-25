// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9230) GeneratorFunction, AsyncFunction, AsyncGeneratorFunction and a Function held in a variable, called with known
// texts, against Node.
import { describe, expect, it } from "vitest";
import { functionSourceText } from "../src/shared/contracts/function-source-text.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const CONSTRUCTORS = `
  var GF = Object.getPrototypeOf(function* () {}).constructor;
  var AF = (async function () {}).constructor;
  function* declared() {}
  var Generator = Object.getPrototypeOf(declared), GF2 = Generator.constructor;
  var AGF = Object.getPrototypeOf(async function* () {}).constructor;
  var F = (() => 1).constructor;`;

/** Each program in sloppy and in strict code. */
const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    for (const directive of ["", '"use strict";\n'])
      it(`${title}${directive && ", in strict code"}`, () =>
        printsAsNode(`${directive}${CONSTRUCTORS}\n${source}\nprint("end");`));
};

describe("#9230 a function constructor reached through a prototype", () => {
  agree({
    "makes a function of its kind": `
      var g = GF("a", "b = 2", "yield a + b; return this === globalThis;"), h = new GF2("yield 1;");
      var i = g(1), first = i.next(), last = i.next();
      print([first.value, first.done, last.value, last.done, h().next().value, GF()().next().done].join());
      print([g.name, g.length, g instanceof GF, h instanceof GF, g === GF("a", "b = 2", "yield a + b;")].join());
      print([Object.getPrototypeOf(g.prototype) === Generator.prototype, F("a", "return a * 2")(4)].join());
      print(JSON.stringify([g, new AF("a", "return await a"), AGF("yield 1")].map(String)));
      try { new g(); } catch (e) { print(e.name); }
      new AF("a", "return 1 + await a")(2).then((v) => print("async " + v));
      AGF("yield 5")().next().then(({ value }) => print("async generator " + value));`,
    "throws a SyntaxError where the site runs": `
      print("start");
      for (const make of [() => GF("x = yield", ""), () => new AF("x = await 1", ""), () => GF("yield 1; ("), () => AGF("(")])
        try { make(); print("made"); } catch (e) { print(e instanceof SyntaxError); }`,
    "gives the function the global scope": `
      (function () { var hidden = 1; print(GF("yield typeof hidden")().next().value); })();
      var i = GF("made = yield typeof made;")(); print(i.next().value); i.next(7); print(made);`,
    "runs the texts that name a binding nothing else reads": `
      var onlyRead = 5; let lexical = [1];
      print([GF("yield typeof onlyRead + lexical.length")().next().value, typeof anonymous].join());
      print(F("return typeof anonymous")()); print(GF("yield eval('1 + 1')")().next().value);`,
    "keeps the text as it was given": `
      print(JSON.stringify([GF("a", "<!-- x\\nyield 1"), GF("yield 'eval'"), F("a", "/* a */", " return a //")].map(String)));`,
    "leaves the other texts of the program alone where it has an invalid one": `
      function never() { return [GF("const x;"), GF("a", "let a;"), GF("var yield;")]; }
      print((function () { return eval("1 + 6"); })()); print((0, eval)("made = 5"));`,
    "calls what the variable holds by then": `
      var none = (function* () {}).constructor; none = undefined; print(none?.("yield 1"));
      var N = (function () {}).constructor;
      N = function (text) { return [text, new.target !== undefined, arguments.length].join(); };
      print(N("return 1")); print(new N("return 1") instanceof N);`,
  });
});

it("#9230 the assembled text starts with the keyword of its kind", () => {
  expect(functionSourceText("anonymous", "a", "yield a", "function*")).toBe("function* anonymous(a\n) {\nyield a\n}");
});
