// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9378) `eval` and `Function` with texts that reach them through parameters, lists, loops and templates, and with
// texts that are no program, on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import {
  parseEvalSource,
  sloppyScriptCertainlyParses,
  sloppyScriptCertainlyThrows,
} from "../src/frontend/eval/script.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9378 texts that reach eval through the program", () => {
  agree({
    "a parameter, and a text that is a SyntaxError": `
      function check(t) { try { return eval(t); } catch (e) { return e.name; } }
      print([check("1+1"), check("var q = 5; q * 2"), check("1 +"), check("'use strict'; " + "010"), check(5)].join());`,
    "functions that functions made": `
      function lenient(code, a, b) { return b("'use strict'; " + code) + "/" + a(code); }
      function returns(v) { return function (code) { try { return eval(code) === v; } catch (e) { return "threw"; } }; }
      function raises(E) { return function (code) { try { eval(code); return false; } catch (e) { return e instanceof E; } }; }
      print(lenient("010", returns(8), raises(SyntaxError)));
      print(lenient("var a = 1; a + 1", returns(2), returns(2)));`,
    "lists, callbacks and counts": `
      function check(t) { try { return eval(t); } catch (e) { return e.name; } }
      for (const t of ["3", "4 + 1", ")"]) print(String(check(t)));
      ["x.y", "7"].forEach(function (t) { print(String(check(t))); });
      for (var i = 0; i < 3; i++) print(String(eval("0" + i)));`,
    "a text that no call shows": `
      function check(t) { return eval(t); }
      var seen = [check("1"), check("2")]; print(seen.join());
      try { check({ toString: function () { return "1"; } }); print("an object is its own result"); } catch (e) { print(e.name); }`,
    "octal literals of sloppy code": String.raw`
      function check(t) { return eval(t); }
      print([check("010 + 1"), check("09"), check("'\\101'"), check("'\\165se strict'; 010"), check("var a = 5\n010"), check("010.toFixed(1)"), check("(function () { return 1; })()")].join());`,
  });
});

describe("#9378 texts that reach Function through the program", () => {
  agree({
    "valid and invalid bodies": `
      function parses(c) { try { Function(c); return true; } catch (e) { return false; } }
      ["return 1", "return (", "a b", "delete x ** 2", "/(/", "let a; let a", "arguments = 1", "'use strict'; 010", "var",
        "({ async a: 0 })", "[a + b] = []", "({ m() })"].forEach(function (t) { print([t, parses(t)].join()); });`,
    "one function that stands at the script's start next to others": `
      var made = 0;
      function make(c) { return Function(c); }
      make("made = 1")(); print([made].join()); make("made = 2; let own = 3;")(); print([made].join());`,
    "a function the program has no place for": `
      function make(a, b) { return Function(a, b); }
      var f = make("a, b = 1", "return eval(a) + b"); print([f.length, f.name, String(f).split("\\n").join("/")].join());`,
  });
});

describe("#9378 the proofs about a Script", () => {
  const throws = (text: string) => sloppyScriptCertainlyThrows(parseEvalSource(text, false, false).sourceFile);
  const parses = (text: string) => sloppyScriptCertainlyParses(parseEvalSource(text, false, false).sourceFile);

  it("reject what is no Script", () => {
    for (const text of ["1 +", "'use strict'; 010", "function f() { 'use strict'; 010 }", "let a; let a", "const"])
      expect([text, throws(text), parses(text)]).toEqual([text, true, false]);
  });

  it("accept what sloppy code has", () => {
    for (const text of [
      "010",
      "'\\01'",
      "with (a) b",
      "var let; yield = 1",
      "[a = 1] = []",
      "({ async() {}, async: 1 })",
    ])
      expect([text, throws(text), parses(text)]).toEqual([text, false, true]);
  });

  it("leave open what TypeScript reads as another program", () => {
    for (const text of ["await (1)", "async < 1", "a <!-- b", "for (let in {});", "\\u0061 = 1"])
      expect([text, throws(text), parses(text)]).toEqual([text, false, false]);
  });
});
