// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10096) What the tests that are newer than js2's old copy of test262 found.
import { describe, expect, it } from "vitest";
import { agreesWithNode, nodeOut, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const HELPERS = `var out = "";
function thrown(f) { try { return String(f()); } catch (e) { return e.name; } }
`;
const agree = (rows: Record<string, string>) => {
  for (const [title, body] of Object.entries(rows))
    it(title, () => agreesWithNode(HELPERS + body, true, runnerOptions()), SLOW);
};
/** Rows whose answer node 25 does not give, as it follows an older text of the specification. */
const answers = (rows: Record<string, readonly [body: string, answer: string]>) => {
  for (const [title, [body, answer]] of Object.entries(rows))
    it(
      title,
      async () => {
        const program = `${HELPERS}${body}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
        expect(await runPrepared(program, runnerOptions())).toBe("returned");
      },
      SLOW,
    );
};

describe("#10096 a function in a block named `arguments`", () => {
  agree({
    "takes the place of the arguments once its block runs": `
      (function () { out += typeof arguments; { out += arguments(); function arguments() { return 7; } }
        out += typeof arguments + arguments(); })();
      (function (x) { out += arguments.length + arguments[0]; { function arguments() {} } out += typeof arguments + x; })(5);`,
    "leaves the arguments alone where its block does not run": `
      (function () { if (false) { function arguments() {} } out += typeof arguments + arguments.length; })(1, 2);`,
    "does not replace a parameter of that name": `
      (function (arguments) { { function arguments() {} } out += typeof arguments; })(1);`,
    "is not seen by the expressions of the parameters": `
      out += (function (a = 1, g = () => arguments[0]) { { function arguments() {} } return g(); })(42);
      out += (function (g = () => arguments) { { function arguments() {} } return typeof g(); })();`,
    "stands in a block of a `with`": `
      var o = { f: function () { return this === o; } };
      with (o) { function g() { return f(); } out += g(); }`,
    "is seen by an arrow function": `
      (function () { var g = () => arguments; { function arguments() { return 3; } } out += typeof g(); })();`,
  });
});

describe("#10096 built-in functions", () => {
  agree({
    "a list of one element is not written by sort": `
      var a = [1]; Object.freeze(a); out += thrown(() => a.sort().length);
      var b = Object.freeze([2, 1]); out += thrown(() => b.sort());
      out += [3, 1, 2].sort().join();`,
    "long texts of digits are names, not places, of a typed array where they are no canonical numbers": `
      var a = new Uint8Array(2);
      a["1000000000000000000000"] = 1; a["10000000000000000000000000"] = 2; a["1e+21"] = 3; a["-0"] = 4;
      out += Object.keys(a).join() + ("1000000000000000000000" in a) + ("1e+21" in a);`,
    "a method that js2 lacks is not taken for an absent property": `
      out += typeof Iterator.prototype.notThere + typeof Promise.notThere;`,
    "surrogate pairs of a pattern with the flag u": `
      out += "\\ud83d\\ude00x".replace(/(?:)/gu, "-") + "\\ud83d\\ude00".search(/\\udE00/u);
      var r = /\\udf06/u; out += r.exec("\\ud834\\udf06") + String(/^[^x]$/u.test("\\ud834\\udf06"));
      r = /./gu; r.lastIndex = 1; out += r.exec("\\ud834\\udf06x")[0].length;`,
  });
  answers({
    "a DataView of a buffer that became too small has no bytes": [
      `var b = new ArrayBuffer(8, { maxByteLength: 16 }); var v = new DataView(b, 4, 4); var w = new DataView(b, 6);
       out += v.byteLength + "," + v.byteOffset + "," + w.byteLength; b.resize(5);
       out += ";" + v.byteLength + "," + v.byteOffset + "," + w.byteLength + "," + w.byteOffset; b.resize(12);
       out += ";" + v.byteLength + "," + w.byteLength;`,
      "4,4,2;0,0,0,0;4,6",
    ],
    "Promise.try gives a promise of its constructor back": [
      `var p = Promise.resolve(1); out += (Promise.try(() => p) === p) + "," + (Promise.try(() => 1) === p);
       class P extends Promise {} out += "," + (P.try(() => p) instanceof P) + thrown(() => Promise.try.call(1));`,
      "true,false,trueTypeError",
    ],
  });
});

describe("#10096 syntax", () => {
  agree({
    "a continue to a label with several labels": `
      a: b: for (var i = 0; i < 3; i++) { for (;;) { if (i === 1) continue a; out += i; continue b; } }`,
    "class elements named by escaped keywords": `
      class C { static \\u0061ccessor = 1; g\\u0065t = 2; \\u0061sync() { return 3; } st\\u0061tic = 4; }
      out += [C.accessor, new C().get, new C().async(), new C().static].join() + Object.keys(new C()).join();`,
  });
});

describe("#10096 patterns", () => {
  agree({
    "sets of characters without regard to case": `
      for (var r of [/^[\\p{Lu}&&[a-z]]$/iv, /^[\\w--[a-c]]$/iv, /^[[a-z]--[Q]]$/iv, /^[^\\P{Ll}]$/iv])
        for (var c of ["a", "A", "b", "q", "Q", "k", "K", "\\u212a", "AB", "C", "1"]) out += r.test(c) ? 1 : 0;`,
  });

  answers({
    "a single character of `\\q{}` without regard to case, which node 25 misses": [
      `for (var c of ["k", "K", "\\u212a", "AB", "c", "C", "1"]) out += Number(/^[k\\q{ab|c}]$/iv.test(c));`,
      "1111110",
    ],
    "buffer boundaries, which node 25 refuses": [
      `for (var flags of ["u", "um", "v"]) {
         var start = new RegExp("\\\\Ab", flags), end = new RegExp("b\\\\z", flags);
         out += [start.test("b"), start.test("a\\nb"), end.test("ab"), end.test("b\\na")].map(Number).join("");
       }
       out += ";" + /\\Ab/m.test("Ab") + /\\Ab/um.test("a\\nb") + /b\\z/um.test("b\\na") + /a\\Z/u.test("a\\n");
       out += thrown(() => new RegExp("\\\\A+", "u"));`,
      "101010101010;truefalsefalsetrueSyntaxError",
    ],
  });
});

it("#10096 the rows for node are not all empty", () => {
  expect(nodeOut(`${HELPERS}out += thrown(() => { throw new TypeError(); });`)).toBe("TypeError");
});
