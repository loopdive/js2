// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7166 — `sort` / `reverse` / `fill` / `copyWithin` return their receiver, so
// the result is the same array: `a.sort() === a`, and a push through the
// result is seen through `a`. A module-level evolving `const keys = []` holds
// the dynamic (externref-element) vec while the checker typed `const r =
// keys.sort()` (and plain `const r = keys`) from the evolved `string[]`, so
// `r` got a typed vec slot and the store COPIED: `r === keys` was false and
// `r.push(x)` never reached `keys`. Each row is diffed against native JS on the
// standalone and wasi lanes.
import { describe } from "vitest";
import { programsAgreeWithNode, type Row } from "../helpers/rows-in-one-module.js";

// Receivers: [name, declaration, value to push / fill with, file extension].
const RECEIVERS: [string, string, string, "js" | "ts"][] = [
  ["evolving for…in []", `const a = [];\nfor (const k in { b: 1, a: 2 }) a.push(k);\n`, `"c"`, "js"],
  ["evolving push []", `const a = [];\na.push("b"); a.push("a");\n`, `"c"`, "js"],
  ["evolving mixed []", `const a = [];\na.push("b"); a.push(1);\n`, `2`, "js"],
  ["any[] literal", `const a: any[] = ["b", "a"];\n`, `"c"`, "ts"],
  ["any[] empty", `const a: any[] = [];\na.push("b"); a.push("a");\n`, `"c"`, "ts"],
  ["number[]", `const a: number[] = [2, 1];\n`, `3`, "ts"],
  ["string[]", `const a: string[] = ["b", "a"];\n`, `"c"`, "ts"],
];

const CALLS = (v: string): [string, string][] => [
  ["sort", `a.sort()`],
  ["sort(cmp)", `a.sort((x, y) => (String(x) < String(y) ? 1 : -1))`],
  ["reverse", `a.reverse()`],
  ["fill", `a.fill(${v})`],
  ["copyWithin", `a.copyWithin(0, 1)`],
  ["plain alias", `a`],
  ["chain sort().reverse()", `a.sort().reverse()`],
];

// Identity, then aliasing through the returned reference, then a read back.
const body = (call: string, v: string): string =>
  `const r = ${call};\nconst same = r === a ? 1 : 0;\nr.push(${v});\nconst out = same * 100 + a.length * 10 + (a[a.length - 1] === ${v} ? 1 : 0);\n`;

describe("#7166 receiver-returning array methods keep the receiver's identity", () => {
  for (const [rname, decl, v, extension] of RECEIVERS) {
    describe(rname, () => {
      programsAgreeWithNode(
        [
          ...CALLS(v).flatMap(([cname, call]): Row[] => [
            [`module-level: ${cname}`, `${decl}${body(call, v)}export function test() { return out; }`],
            [`function-local: ${cname}`, `export function test() {\n${decl}${body(call, v)}return out;\n}`],
          ]),
          [
            "module-level: identity inside a function",
            `${decl}export function test() { return (a.sort() === a ? 1 : 0) + (a.reverse() === a ? 2 : 0) + (a.fill(${v}) === a ? 4 : 0) + (a.copyWithin(0, 1) === a ? 8 : 0) + (a.sort().reverse() === a ? 16 : 0); }`,
          ],
        ],
        { extension },
      );
    });
  }
});

// Review repros (PR #6947 round 2): an alias that escapes into a typed place,
// a closure write to a local `let` alias, a destructuring `var` redeclaration.
// The alias rule must decline for all of them and keep main's behaviour.
const ENC = `function enc(s) { let h = s.length; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000003; return h; }\n`;
const withEnc = (rows: readonly Row[]): Row[] => rows.map(([name, src]) => [name, `${ENC}${src}`]);
const REPROS: [string, string][] = [
  [
    "module alias escapes (const t, [r], return)",
    `const keys = []; keys.push("a");\nconst r = keys.sort();\nfunction g() { return r; }\nexport function test() { const t = r; const box = [r]; return enc(String(t === r) + (box[0] === r) + (g() === r)); }`,
  ],
  [
    "module alias escapes (?:, { v }, f(r))",
    `const keys = []; keys.push("a");\nconst r = keys.sort();\nconst flag = keys.length > 0;\nfunction f(x) { return x; }\nexport function test() { const t = flag ? r : []; const o = { v: r }; return enc(String(t === r) + (o.v === r) + (f(r) === r)); }`,
  ],
  [
    "module alias copied then pushed",
    `const keys = []; keys.push("a"); keys.push("b");\nconst r = keys;\nexport function test() { const t = r; t.push("z"); return r.length; }`,
  ],
  [
    "local let alias written in a closure",
    `export function test() {\n  const a = []; a.push("b"); a.push(1);\n  let r = a.sort();\n  const f = () => { r = ["q"]; };\n  f();\n  return enc(r.join());\n}`,
  ],
  [
    "module var redeclared by an array pattern",
    `const keys = []; keys.push("a");\nconst other = ["m"];\nvar r = keys;\nvar [r] = [other];\nexport function test() { r.push("o"); return enc(other.join() + (r === other)); }`,
  ],
  [
    "module var redeclared by an object pattern",
    `const keys = []; keys.push("a");\nconst other = ["m"];\nvar r = keys;\nvar { r } = { r: other };\nexport function test() { r.push("o"); return enc(other.join() + (r === other)); }`,
  ],
  [
    "module var redeclared by a pattern in a block",
    `const keys = []; keys.push("a");\nconst other = ["m"];\nvar r = keys;\n{ var [r] = [other]; }\nexport function test() { r.push("o"); return enc(other.join() + (r === other)); }`,
  ],
  [
    "local let alias written in a closure from an evolving array",
    `export function test() {\n  const a = []; a.push("b"); a.push(1);\n  const b = []; b.push("q");\n  let r = a;\n  const f = () => { r = b; };\n  f();\n  r.push("z");\n  return enc(b.join() + (r === b));\n}`,
  ],
];

describe("#7166 an alias that escapes or is rewritten", () => {
  programsAgreeWithNode(withEnc(REPROS), { extension: "js" });
});

// Uses of an alias beyond calls on it.
const USES: [string, string][] = [
  [
    "module spread into a rest parameter",
    `const keys = []; keys.push("a"); keys.push(1); keys.push("b");\nconst r = keys.sort();\nexport function test() { function f(...xs) { xs.push("z"); return xs.length; } return enc(String(f(...r)) + r.length + keys.length); }`,
  ],
  [
    "local spread into a rest parameter",
    `export function test() { const a = []; a.push("b"); a.push("a"); const r = a; function f(...xs) { xs.push("z"); return xs.length; } return enc(String(f(...r)) + a.length); }`,
  ],
  [
    "module map identity on a mixed alias",
    `const keys = []; keys.push("b"); keys.push(1);\nconst r = keys;\nexport function test() { return enc(r.map((x) => x).join()); }`,
  ],
  [
    "module map identity on a sorted mixed alias",
    `const keys = []; keys.push("b"); keys.push(1);\nconst r = keys.sort();\nexport function test() { const m = r.map((x) => x); return enc(String(m[0]) + String(m[1]) + m.length); }`,
  ],
  [
    "module comparator sort on a mixed alias",
    `const keys = []; keys.push("a"); keys.push(1); keys.push("b");\nconst r = keys.sort();\nexport function test() { r.sort((p, q) => (String(p) < String(q) ? -1 : 1)); return enc(keys.join()); }`,
  ],
  [
    "destructuring swap of alias elements",
    `const keys = []; keys.push("a"); keys.push(1); keys.push("b");\nconst r = keys.sort();\nexport function test() { [r[0], r[2]] = [r[2], r[0]]; return enc(keys.join()); }`,
  ],
  [
    "numeric comparator sort on a mixed alias",
    `const keys = []; keys.push(3); keys.push(1); keys.push("2");\nconst r = keys;\nexport function test() { r.sort((p, q) => Number(p) - Number(q)); return enc(keys.join()); }`,
  ],
  [
    "TDZ read of a sorted local alias",
    `export function test() { const a = []; a.push("a"); a.push(1); a.push("b"); let t; try { t = r.length; } catch (e) { t = "tdz"; } const r = a.sort(); return enc(String(t) + r.length); }`,
  ],
  [
    "TDZ read of a local alias",
    `export function test() { const a = []; a.push("a"); a.push(1); a.push("b"); let t; try { t = r.length; } catch (e) { t = "tdz"; } const r = a; return enc(String(t) + r.length); }`,
  ],
  [
    "closure declared before a local alias",
    `export function test() { const a = []; a.push("a"); a.push(1); a.push("b"); const f = () => r.length; const r = a.sort(); return enc(String(f())); }`,
  ],
];
describe("#7166 uses of an alias", () => {
  programsAgreeWithNode(withEnc(USES), { extension: "js" });
});

// Ways to write the length through an alias.
const LENGTH_WRITES: [string, string][] = [
  ["compound subtraction", "r.length -= 1;"],
  ["compound addition and multiplication", "r.length += 1; r.length *= 1;"],
  ["compound shift", "r.length >>= 1;"],
  ["logical stores", "r.length ||= 5; r.length ??= 5;"],
  ["assignment result", "const n = (r.length = 1);"],
  ["array pattern", "[r.length] = [1];"],
  ["object pattern", "({ x: r.length } = { x: 1 });"],
  ["for-of target", "for (r.length of [1]) {}"],
  ["receiver-returning chain", "r.sort().length -= 1;"],
];

/** The statements and the answer after them, with the array at the top level and in a function. */
const atBothPlaces = (name: string, statements: string, result: string): Row[] => {
  const declarations = 'const a = []; a.push("b"); a.push(1); const r = a;';
  return [
    [`module ${name}`, `${declarations} export function test() { ${statements} return ${result}; }`],
    [`local ${name}`, `export function test() { ${declarations} ${statements} return ${result}; }`],
  ];
};

describe("#7166 length writes through an alias", () => {
  programsAgreeWithNode(
    [
      ...LENGTH_WRITES.flatMap(([name, statements]) => atBothPlaces(name, statements, "a.length * 10 + r.length")),
      ...atBothPlaces("arithmetic length read", "const n = r.length + 1;", "(r === a ? 100 : 0) + n"),
      ...atBothPlaces("equality length read", "const n = r.length === 2 ? 1 : 0;", "(r === a ? 100 : 0) + n"),
      ...atBothPlaces("relational length read", "const n = r.length < 3 ? 1 : 0;", "(r === a ? 100 : 0) + n"),
      ...atBothPlaces("plain store", "r.length = 1;", "(r === a ? 100 : 0) + a.length"),
      ...atBothPlaces("chained plain store", "r.reverse().length = 1;", "(r === a ? 100 : 0) + a.length"),
    ],
    { extension: "js" },
  );
});
