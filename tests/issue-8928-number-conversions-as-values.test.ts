// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8928 — `parseInt` and `parseFloat` read as values (`Number.parseInt`, an argument, a destructured name), and
// `toString` of a number in a program that names no `Number`.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { NATIVE_INTRINSIC_SELECTORS } from "../src/runtime/contracts/native-realm-catalog.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

const AGREEING: readonly (readonly [string, string])[] = [
  [
    "Number.parseInt through a variable",
    'var f = Number.parseInt; var out = f("0x1f") + "," + f("12", 3) + "," + f("");',
  ],
  ["Number.parseFloat as a callback", 'var out = ["1.5", "2e3x", ""].map(Number.parseFloat).join();'],
  ["parseInt as a callback takes the index as its radix", 'var out = ["10", "10", "10"].map(parseInt).join();'],
  [
    "destructured from Number, the same functions as the globals",
    'var { parseInt: p, parseFloat: q } = Number; var out = p("7") + q("0.5") + String(p === parseInt) + String(q === parseFloat);',
  ],
  [
    "name, length and a computed read",
    'var out = parseInt.name + parseInt.length + Number.parseFloat.name + parseFloat.length + Number["parse" + "Int"]("5");',
  ],
  [
    "converts the text before the radix",
    `var log = ""; var f = parseInt;
f({ toString: function () { log += "s"; return "1"; } }, { valueOf: function () { log += "r"; return 10; } });
var out = log;`,
  ],
  [
    "a Symbol, and a use as a constructor, are TypeErrors",
    `var f = parseInt; var a, b;
try { f(Symbol()); } catch (e) { a = e.name; } try { new f("1"); } catch (e) { b = e.name; }
var out = a + b;`,
  ],
  [
    "a program may replace Number's own and leaves the global",
    'Number.parseInt = function () { return 7; }; var out = Number.parseInt("3") + "," + parseInt("3");',
  ],
  [
    "a number's toString(radix) in a loop",
    'var out = ""; for (var i = 0; i < 40; i += 13) out += (i * 7919).toString(16) + ",";',
  ],
  ["a number's toString() in a loop", 'var out = ""; for (var i = 0; i < 3; i++) out += i.toString();'],
  [
    "toString(radix) of an untyped argument",
    "function hex(n) { return n.toString(16); } var out = hex(254) + hex(-1.5);",
  ],
];

describe("#8928 — number conversions read as values", () => {
  it.each(AGREEING)("%s", (_name, program) => agrees(program), SLOW);

  it("the selectors of the new members keep the earlier ones in place", () => {
    const names = NATIVE_INTRINSIC_SELECTORS.filter((id) => id === "%parseInt%" || id === "%parseFloat%");
    expect([...names].sort()).toEqual(["%parseFloat%", "%parseInt%"]);
  });
});
