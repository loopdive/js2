// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `Number.isNaN`, `isFinite`, `isInteger`, `isSafeInteger`, `Object.is` and `Array.isArray` answer as in
// Node for every kind of operand and in every place that takes the answer.

import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";
import { scriptLines } from "./helpers/script-lines.js";

// The module `var` an operand may read.
const PRELUDE = "var n = 2;";

const OPERANDS = [
  ...["1", "1.5", "-0", "9007199254740992", "1e300", "NaN", "-Infinity", "Infinity", "n", "n + 0.5", "-(3)"],
  ...["0 / 0", "1 << 31", "n >>> 0", "Number.MAX_SAFE_INTEGER", "Math.pow(2, 53)", "Math.round(-0.4)"],
  ...['"1"', '"x"', "typeof 1", "String(1)", "true", "1 < 2", "Number.isNaN(1)", "undefined", "void 0", "null"],
];

const CALLS: Record<string, readonly string[]> = {
  ...Object.fromEntries(
    ["isSafeInteger", "isInteger", "isFinite", "isNaN"].map((method) => [
      `Number.${method}`,
      [...OPERANDS.map((operand) => `Number.${method}(${operand})`), `Number.${method}()`],
    ]),
  ),
  "Object.is": [
    ...OPERANDS.map((operand) => `Object.is(${operand}, ${operand})`),
    ...["NaN, 0 / 0", "0, -0", "1, true", '"", false', "undefined, null", "null, void 0", '"a" + "b", "ab"'],
    ...["Object.is(1, 1), true", "", "undefined", "1"],
  ].map((operands) => (operands.startsWith("Object.is(") ? operands : `Object.is(${operands})`)),
  "Array.isArray": ["", ...OPERANDS].map((operand) => `Array.isArray(${operand})`),
};

// Scripts that read or write the answer at the top level.
const TOP_LEVEL: Record<string, string> = {};
// Every consumer of the boolean answer that lowers it.
TOP_LEVEL.consumers = `var b = true; var c = false;
if (!Number.isNaN(NaN)) { throw "#if"; }
while (Number.isNaN(1)) { throw "#while"; }
if (typeof Array.isArray(1) !== "boolean") { throw "#typeof"; }
Number.isFinite(1);
if ((Number.isInteger(1.5), 7) !== 7) { throw "#comma"; }
if (b !== Number.isNaN(NaN) || Object.is(1, 2) === b) { throw "#module-boolean"; }
if (Number.isNaN(1) == null) { throw "#null"; }
if (c ? Number.isNaN(1) : !Number.isFinite(NaN)) {} else { throw "#branch"; }
if (Number.isNaN(NaN) && !Array.isArray(1)) {} else { throw "#and"; }
if (\`\${Number.isNaN(1)}\` !== "false") { throw "#template"; }`;
TOP_LEVEL.valueSinks = `function h(v) { return v === false; }
function g() { return Object.is(-0, -0); }
function k() { const r = Number.isSafeInteger(9007199254740992); return r === false; }
if (!h(Number.isNaN(1)) || !g() || !k()) { throw "#sink"; }`;

TOP_LEVEL.moduleBooleanOperand = `var t = true; if (Object.is(t, true) !== true || Number.isNaN(t)) { throw "#19"; }`;
TOP_LEVEL.moduleBooleanArray = `var t = true; if (Array.isArray(t) !== false) { throw "#21"; }`;
TOP_LEVEL.branchModuleBooleanTemplate = `var t = true; var c = true; if (\`\${c ? Number.isNaN(NaN) : t}\` !== "true") { throw "#31"; }`;

TOP_LEVEL.orModuleBooleanTemplate = `var t = true; if (\`\${Number.isNaN(1) || t}\` !== "true") { throw "#30"; }`;
TOP_LEVEL.orModuleBooleanString = `var t = true; if (String(Number.isNaN(1) || t) !== "true") { throw "#32"; }`;

TOP_LEVEL.concatOperand = `if (Object.is("a" + 1, "a1") !== true) { throw "#10"; }`;

const STATEMENTS: Record<string, string> = {
  fromCodePoint: `if (String.fromCodePoint(65) !== "A") { throw "#1"; }`,
  isExtensible: `if (Object.isExtensible(null) !== false) { throw "#2"; }`,
  hasOwn: `if (Object.hasOwn({ a: 1 }, "a") !== true) { throw "#3"; }`,
  arrayOf: `if (Array.of(1, 2).length !== 2) { throw "#4"; }`,
  arrayFrom: `if (Array.from("ab").length !== 2) { throw "#5"; }`,
  jsonParse: `if (JSON.parse("1") !== 1) { throw "#6"; }`,
  arrayOperand: `if (Array.isArray([1]) !== true) { throw "#7"; }`,
  objectOperand: `var o = { a: 1 }; if (Number.isNaN(o) !== false) { throw "#8"; }`,
  hoistedOperand: `if (Number.isFinite(x) !== false) { throw "#9"; } var x = 1;`,
  fourArguments: `if (Number.isSafeInteger(1, 2, 3, 4) !== true) { throw "#11"; }`,
  spread: `var a = [NaN]; if (Number.isNaN(...a) !== true) { throw "#12"; }`,
  nullishLeft: `if (Number.isNaN(1) ?? true) { throw "#13"; }`,
  plusOperand: `if (Number.isNaN(1) + 1 !== 1) { throw "#14"; }`,
  numberRelational: `if (Number.isNaN(1) < 1) {} else { throw "#15"; }`,
  stringEquality: `if ("false" == Number.isNaN(1)) { throw "#16"; }`,
  stringMethodArgument: `if ("abc".indexOf(Number.isNaN(1)) !== -1) { throw "#17"; }`,
  throwOperand: `var c = false; if (c) { throw Number.isNaN(1); }`,
  moduleBooleanFromPredicate: `var t = Number.isNaN(NaN); if (Object.is(t, true) !== true) { throw "#20"; }`,
  logicalLocal: `{ let x = undefined || 1; if (Object.is(x, 1) !== true) { throw "#22"; } }`,
  rewrittenLocal: `{ let x = 1; x = undefined; if (Object.is(x, undefined) !== true) { throw "#23"; } }`,
  outOfBoundsUndefined: `{ let a = [1, 2]; if (Object.is(a[5], undefined) !== true) { throw "#24"; } }`,
  outOfBoundsAbsent: `{ let a = [1, 2]; if (Object.is(a[5]) !== true) { throw "#25"; } }`,
  outOfBoundsLocal: `{ let a = [1, 2]; let v = a[5]; if (Number.isFinite(v) !== false) { throw "#25a"; } }`,
  holeRead: `{ let a = [1, , 2]; if (Object.is(a[1], undefined) !== true) { throw "#25b"; } }`,
  numberSlotWrite: `{ let r = 0; r = Number.isNaN(NaN); if (r !== true) { throw "#26"; } }`,
  voidOperand: `if (void Number.isNaN(NaN) !== undefined) { throw "#27"; }`,
  elementRead: `if (Number.isNaN(1)[0] !== undefined) { throw "#28"; }`,
  memberRead: `if (Number.isNaN(NaN).toString() !== "true") { throw "#29"; }`,
  destructuringDeclaration: `function f() { const { toString } = Object.is(1, 1); return typeof toString; }
if (f() !== "function") { throw "#33"; }`,
  moduleBooleanDeclaration: `var t = Number.isNaN(NaN); if (String(t) !== "true") { throw "#40"; }`,
  rewrittenNumber: `function f() { let r = Number.isNaN(NaN); r = 5; return r; } if (f() !== 5) { throw "#34"; }`,
  rewrittenString: `function f() { let r = Number.isNaN(NaN); r = "s"; return r; } if (f() !== "s") { throw "#35"; }`,
  rewrittenUndefined: `function f() { let r = Number.isNaN(NaN); r = undefined; return r; } if (f() !== undefined) { throw "#36"; }`,
  jsDocNumberResult: `/** @returns {number} */ function f() { return Number.isNaN(1); } if (f() !== false) { throw "#37"; }`,
  jsDocNumberParameter: `/** @param {number} v */ function g(v) { return v; } if (g(Number.isNaN(1)) !== false) { throw "#38"; }`,
  jsDocStringParameter: `/** @param {string} v */ function g(v) { return v; } if (g(Number.isNaN(1)) !== false) { throw "#39"; }`,
  destructuredParameter: `function g({ a }) { return a; } if (g(Number.isNaN(1)) !== undefined) { throw "#41"; }`,
};

const FUNCTIONS: Record<string, [string, readonly (readonly number[])[]]> = {
  isNaN: [`export function f(x: number): number { return Number.isNaN(x) ? 1 : 0; }`, [[NaN], [1], [-0]]],
  isFinite: [`export function f(x: number): number { return Number.isFinite(x) ? 1 : 0; }`, [[Infinity], [3]]],
  isSafeInteger: [
    `export function f(x: number): number { return Number.isSafeInteger(x) ? 1 : 0; }`,
    [[2 ** 53], [2 ** 53 - 1], [-0], [1.5]],
  ],
  objectIsConstants: [
    `export function f(a: number): number {
  return (Object.is(a, NaN) ? 1 : 0) + (Object.is(a, -0) ? 2 : 0) + (Object.is(0, a) ? 4 : 0) + (Object.is(a * 2, undefined) ? 8 : 0);
}`,
    [[NaN], [-0], [0], [1]],
  ],
  objectIs: [
    `export function f(a: number, b: number): number { return Object.is(a, b) ? 1 : 0; }`,
    [
      [0, -0],
      [NaN, NaN],
      [1, 1],
      [-0, -0],
    ],
  ],
  isArray: [`export function f(x: number): number { return Array.isArray(x) ? 1 : 0; }`, [[1]]],
  localDeclaration: [
    `export function f(x: number): number { const nan = Number.isNaN(x); return nan ? 1 : 0; }`,
    [[NaN], [1]],
  ],
  booleanLocal: [
    `export function f(x: number): number { let b: boolean = Number.isNaN(x); return b ? 1 : 0; }`,
    [[NaN], [1]],
  ],
  booleanLocalWrite: [
    `export function f(x: number): number { let b: boolean = false; b = Number.isFinite(x); return b ? 1 : 0; }`,
    [[NaN], [1]],
  ],
  hotLoop: [
    `export function f(n: number): number { let s = 0; for (let i = 0; i < n; i++) { if (Number.isInteger(i / 2)) s++; } return s; }`,
    [[10], [1001]],
  ],
  moduleBoolean: [
    `const flag: boolean = true; export function f(x: number): number { return Object.is(flag, true) ? x : -x; }`,
    [[1]],
  ],
};

describe("#7106 the boolean statics", () => {
  it("answer as in Node for every operand", async () => {
    const checks = Object.values(CALLS)
      .flat()
      .map((call) => `LOG(${JSON.stringify(call)} + " " + (${call}));`);
    const lines = await scriptLines([PRELUDE, ...checks].join("\n"));
    expect(lines).toContain("Number.isNaN(NaN) true");
    expect(lines).toContain("Object.is(0, -0) false");
  });

  it.each(Object.entries(TOP_LEVEL))("%s: the top level of a script takes the answer", async (_name, source) => {
    expect(await scriptLines(`${source}\nLOG("ok");`)).toEqual(["ok"]);
  });

  it("answer as in Node in every place that takes the answer", async () => {
    const names = Object.keys(STATEMENTS);
    const source = names
      .map((name) => `(function () { ${STATEMENTS[name]}\n})();\nLOG(${JSON.stringify(name)});`)
      .join("\n");
    expect(await scriptLines(source)).toEqual(names);
  });

  it("a failing check throws", async () => {
    expect(await scriptLines(`if (Number.isNaN(NaN) !== false) { throw "#neg"; }`)).toEqual(["THREW"]);
  });

  it("typed functions answer as in Node", async () => {
    const source = Object.entries(FUNCTIONS)
      .map(([name, [text]]) => text.replace("function f(", `function ${name}(`))
      .join("\n");
    const [js2, node] = [await js2Exports(source), nodeExports(source)];
    for (const [name, [, inputs]] of Object.entries(FUNCTIONS)) {
      for (const input of inputs) expect(js2[name]!(...input), `${name}(${input})`).toBe(node[name]!(...input));
    }
  });

  it("a function that returns undefined where it says number", async () => {
    const operands = [
      ...["g()", "+g()", "Math.abs(g())", "Number(g())", "Math.min(g(), Infinity)", "h()", "c > 0 ? +g() : 1"],
      ...["(0, +g())", "-g()", "g() % 2"],
    ];
    const source = `function g(): number { return undefined as any; }
function h(): number { return +g(); }
export function two(c: number): string { return [${operands.map((operand) => `Object.is(${operand}, undefined)`)}].join(); }
export function one(): string { return [Object.is(g()), Object.is(-0)].join(); }`;
    const [js2, node] = [await js2Exports(source), nodeExports(source)];
    expect(js2.two!(1)).toBe(node.two!(1));
    expect(js2.one!()).toBe(node.one!());
  });
});
