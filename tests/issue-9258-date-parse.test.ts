// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9258) A call of Date.parse on the Prepared path. */
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

it.each([
  ["a program that names nothing else of Date", `console.log(String(Date.parse("2020-01-01T00:00:00Z")));`],
  [
    "the formats, converted arguments and no argument",
    `const texts = ["2020-01-01", "2020-01-01T10:00:00+02:00", "Thu, 01 Jan 1970 00:00:01 GMT", "nonsense", undefined, null,
  "", { toString() { return "1970-01-02"; } }, new Date(1e12)];
console.log(texts.map((text) => String(Date.parse(text))).join() + String(Date.parse()));`,
  ],
  [
    "a second's fraction of any length",
    `const at = (fraction) => String(Date.parse("2020-01-01T00:00:00" + fraction));
console.log([".1Z", ".12Z", ".1239Z", ".123456789Z", ".123456+01:00", ".Z", ".12x"].map(at).join());`,
  ],
  [
    "a value, and a Symbol argument",
    `const parse = Date.parse;
let thrown;
try { parse(Symbol("s")); } catch (e) { thrown = e.name; }
console.log([["1970-01-01T00:00:00.007Z"].map(Date.parse).join(), String(parse.call(null, "1970-01-01")), thrown].join());`,
  ],
  [
    "JSON.parse and a parse of the program's own beside it",
    `const own = { parse: (text) => text + "!" };
console.log(String(JSON.parse("[7]")[0]) + own.parse("a") + String(Date.parse("1970-01-01")));`,
  ],
])("#9258 %s", (_label, entry) => modulesPrintAsNode({ "entry.mjs": entry }), 240_000);
