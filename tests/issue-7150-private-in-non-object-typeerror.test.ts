// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7150 — §13.10.1 `#x in v` step 1: a TypeError when `v` is not an Object.
// Every program prints what it prints in Node.
import { expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

const CORPUS = `class Box {
  #v;
  constructor(v) {
    this.#v = v;
  }
  static isBox(obj) {
    return #v in obj;
  }
}
const b = new Box(1);
console.log(Box.isBox(b));
console.log(Box.isBox({}));
try {
  Box.isBox(null);
} catch (e) {
  console.log(e instanceof TypeError);
}`;

const HARNESS = `class C { #v; static has(o) { return #v in o; } }
class D { #v; }
function t(label, o) {
  try {
    console.log(label + " " + String(C.has(o)));
  } catch (e) {
    console.log(label + " threw " + String(e instanceof TypeError));
  }
}
`;

const OPERANDS = [
  "null",
  "undefined",
  "1",
  '"s"',
  '""',
  "true",
  "NaN",
  "10n",
  'Symbol("x")',
  "{}",
  "new C()",
  "new D()",
  "[1, 2]",
  "function () {}",
  "() => 1",
  "Object.create(null)",
];

const MESSAGE_PROGRAM = `class C { #v; static has(o) { return #v in o; } }
try { C.has(1); } catch (e) { console.log(e.message); }`;

const PROGRAMS: Record<string, string> = {
  ...Object.fromEntries(OPERANDS.map((op) => [`#v in ${op}`, `${HARNESS}t(${JSON.stringify(op)}, ${op});`])),
  "the brand is checked before the throw": `${HARNESS}const c = new C();\nt("c", c);\nt("null", null);\nt("c again", c);`,
  "corpus private-fields/05-brand-checks": CORPUS,
};

function runV8(src: string): string[] {
  const out: string[] = [];
  new Function("console", src)({ log: (...a: unknown[]) => out.push(a.map(String).join(" ")) });
  return out;
}

it.each(Object.entries(PROGRAMS))("#7150 %s", async (_, source) => {
  expect(await printedLines(source)).toEqual(runV8(source));
});

// Node ends the text with the value: "… in 1".
it("#7150 the message names the private name", async () => {
  expect(await printedLines(MESSAGE_PROGRAM)).toEqual(["Cannot use 'in' operator to search for '#v' in a non-object"]);
});
