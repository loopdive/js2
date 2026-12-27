// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8968) Numbers that pass through small helper functions: a parameter that takes an element of a typed array, and the
 * keys that keep a program's `Math` calls direct. The analysis is asked first, then the program runs compiled and in the
 * JS engine.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { callsInSight } from "../src/ir/functions/calls-in-sight.js";
import { entryLexicals } from "../src/ir/functions/entry-lexicals.js";
import { rootFamiliesRead } from "../src/ir/objects/inherited-member-reads.js";
import { provenNumbers } from "../src/ir/functions/number-parameters.js";
import { foldsBuiltinMember } from "../src/ir/realm/builtin-global-binding.js";
import { ts } from "../src/ts-api.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const BACKENDS = ["wasmgc", "linear"] as const;
const DATA = "const X = new Int32Array(8); const Y = new Int32Array(8);\n";
const QUOT = "function quot(a, b) { return Math.trunc(a / b); }\n";

/** No key names a writer, so `Math` is the built-in. */
const DIRECT: Readonly<Record<string, NumberProgram>> = {
  "a key from Math": [DATA, "X[3] = 5; const mid = Math.trunc(7 / 2); return X[mid] + Math.trunc(2.5);"],
  "a key from a function": [DATA + QUOT, "X[3] = 5; const mid = quot(7, 2); return X[mid] + X[quot(9, 3)];"],
  "a key from an arrow function": [DATA, "const half = (n) => n >> 1; X[3] = 5; return X[half(6)] + Math.trunc(2.5);"],
  "a key from one of two functions of a name": [
    `${DATA}function at() { const pick = () => 2; return pick(); }`,
    "const pick = () => 3; X[3] = 5; X[2] = 7; return X[pick()] * 10 + X[at()] + Math.trunc(2.5);",
  ],
  "a key that is a parameter": [
    `${DATA}function sum(a, b) { return X[a] + X[b] * 2; }`,
    "X[3] = 5; X[4] = 6; return sum(3, 4) + sum(4, 9) + Math.trunc(2.5) || Math.trunc(9.5);",
  ],
  "a key that a conditional chooses": [
    DATA,
    "X[3] = 5; X[4] = 6; let s = 0; for (let i = 0; i < 4; i++) { const k = i > 1 ? 3 : 4; s += X[k] * Math.trunc(i + 1.5); } return s;",
  ],
  "a key that is an element": [
    DATA,
    "for (let i = 0; i < 8; i++) { X[i] = 7 - i; Y[i] = i * i; } let s = 0; for (let i = 0; i < 8; i++) { const k = X[i]; s = s * 3 + Y[k] + Math.trunc(i / 2); } return s;",
  ],
  "a variable named like a member that hands out values": [
    "const values = new Int32Array(8);",
    "values[3] = 5; return values[3] + values.length + Math.trunc(2.5);",
  ],
};

/** A parameter that tells no missing element from NaN takes the number. */
const ELEMENTS: Readonly<Record<string, NumberProgram>> = {
  "an element": [
    `${DATA}function mix(d, v) { return (d * 31 + v) % 7919; }`,
    "X[1] = 5; let d = 17; for (let i = 0; i < 8; i++) d = mix(d, X[i]); return d;",
  ],
  "a copy of an element in a variable": [
    DATA + QUOT,
    "X[2] = 6; let i = 2, p = 0, step = 1; i += 0; const o = X[i]; p = o; while (quot(p, step) % 2 === 0) step *= 2; return step;",
  ],
  "a parenthesized or a chosen element": [
    DATA + QUOT,
    "X[2] = 6; let i = 2; i += 0; return quot((X[i]), 2) * 10 + quot(i > 1 ? X[i] : 5, 1);",
  ],
  "no element": [DATA + QUOT, "let i = 9; i += 0; const q = quot(X[i], 2); return q !== q ? 1 : 2;"],
  "no element, for each use that converts": [
    `${DATA}function all(a, b) { let s = a ? 1 : 2; if (b < 1) s += 4; if (!(b >= 1)) s += 8; s += (a | 3) * 16; s += ~b * 1000; a++; return a < 0 ? 0 : s; }`,
    "let i = 9; i += 0; return all(X[i], X[i + 1]);",
  ],
  "a parameter that hands it to another": [
    `${DATA}${QUOT}function outer(v) { return quot(v, 1) + 1; }`,
    "X[2] = 6; let i = 2; i += 0; const r = outer(X[i + 7]); return r !== r ? outer(X[i]) : -1;",
  ],
  "a parameter it is assigned to": [
    `${DATA}function dec(v) { v = v - 1; return v * 2; }`,
    "X[2] = 6; let i = 2; i += 0; return dec(X[i]);",
  ],
};

/** `undefined` and NaN differ to these, so the parameter keeps the value itself. */
const TELLS: Readonly<Record<string, string>> = {
  "=== undefined": "v === undefined ? 1 : 2",
  typeof: "typeof v === 'undefined' ? 1 : 2",
  "a text": "('' + v).length",
  "a copy": "(() => { const w = v; return w === undefined ? 1 : 2; })()",
  "an object": "[v][0] === undefined ? 1 : 2",
  "??": "(v ?? 7) * 1",
  "a parameter that tells": "tells(v)",
  "a shorthand property": "((o) => o.v === undefined ? 1 : 2)({ v })",
};

/** The same uses in another parameter's default. */
const TELLS_IN_DEFAULT = ["v", "typeof v", "() => v", "v === undefined ? 1 : 2"];

/** Some key names a writer the source does not spell, and mentions of `Math` that alone would leave it direct. */
const HIDDEN: Readonly<Record<string, NumberProgram>> = {
  "a function answers its name": ["function name() { return 'define' + 'Property'; }", "return use({}[name()]);"],
  "an arrow function answers its name": ["const name = () => 'define' + 'Property';", "return use({}[name()]);"],
  "a call passes its name": ["function get(o, k) { return o[k]; }", "return use(get({}, 'define' + 'Property'));"],
  "a conditional chooses its name": ["", "let i = 1; i += 0; return use({}[i > 0 ? 'define' + 'Property' : 'x']);"],
  "a var before its value stored its name": [
    DATA,
    "X[X[9]] = 'define' + 'Property'; const k = X[early]; var early = 1; return use({}[k]);",
  ],
  "a missing key finds it on a new prototype": [
    DATA,
    "let i = 9; i += 0; Object.setPrototypeOf(X, { undefined: 'define' + 'Property' }); const k = X[X[i]]; return use({}[k]);",
  ],
  "a missing key finds it on a new __proto__": [
    DATA,
    "let i = 9; i += 0; X['__pro' + 'to__'] = { undefined: 'define' + 'Property' }; const k = X[X[i]]; return use({}[k]);",
  ],
  "a missing key finds it on Object.prototype": [
    DATA,
    "let i = 9; i += 0; Object.prototype.undefined = 'define' + 'Property'; const k = X[X[i]]; return use({}[k]);",
  ],
};

/** Some key names a writer, which replaces a `Math` method. */
const REPLACED: Readonly<Record<string, NumberProgram>> = {
  "a function answers its name": [
    "function name() { return 'defineProperty'; }",
    "const o = Object; o[name()](Math, 'trunc', { value: () => 7 }); return Math.trunc(1.5);",
  ],
  "a call passes its name": [
    "function put(o, k, m) { o[k](Math, m, { value: () => 7 }); }",
    "put(Object, 'defineProperty', 'trunc'); return Math.trunc(1.5);",
  ],
  "a conditional chooses its name": [
    "",
    "const o = Object; let i = 1; i += 0; o[i > 0 ? 'defineProperty' : 'x'](Math, 'trunc', { value: () => 7 }); return Math.trunc(1.5);",
  ],
  "a pattern takes it into a variable": [
    "const { defineProperty: values } = Object;",
    "values(Math, 'trunc', { value: () => 7 }); return Math.trunc(1.5);",
  ],
  "a typed array holds its name": [
    DATA,
    "let i = 9; i += 0; X[X[i]] = 'defineProperty'; const k = X[X[i]]; const o = Object; o[k](Math, 'trunc', { value: () => 7 }); return Math.trunc(1.5);",
  ],
  "Math answers what the program put there": [
    "Math.max = () => 'defineProperty';",
    "const o = Object; o[Math.max(1, 2)](Math, 'trunc', { value: () => 7 }); return Math.trunc(1.5);",
  ],
};

const analyzed = (program: NumberProgram) =>
  analyzeMultiSource({ "./entry.ts": numberProgramSource(program) }, "./entry.ts");

function mathIsDirect(program: NumberProgram): boolean {
  const { checker, sourceFiles } = analyzed(program);
  const isBuiltin = foldsBuiltinMember(checker, sourceFiles);
  const every = (node: ts.Node): boolean =>
    (!(ts.isIdentifier(node) && node.text === "Math" && ts.isPropertyAccessExpression(node.parent)) ||
      isBuiltin(node)) &&
    ts.forEachChild(node, (child) => !every(child) || undefined) === undefined;
  return sourceFiles.every(every);
}

const provenParameters = (program: NumberProgram): string[] => {
  const { checker, sourceFiles } = analyzed(program);
  const proven = provenNumbers(checker, sourceFiles, callsInSight(checker, sourceFiles));
  return proven.filter(ts.isParameter).map(({ name }) => name.getText());
};

const asking = (answer: string): NumberProgram => [
  `${DATA}function tells(v) { return v === undefined ? 1 : 2; }\nfunction ask(v) { return ${answer}; }`,
  "X[2] = 6; let i = 9; i += 0; return ask(X[i]) * 10 + ask(X[2]) + tells(X[1]);",
];

describe("#9751 property names beside a direct function", () => {
  const local = "function length(x: number) { return x; }";

  it("does not ask for the types of unrelated property receivers or destructuring keys", () => {
    const { checker, sourceFiles, entryFile } = analyzeMultiSource(
      {
        "./entry.ts": `${local}
        export function run(input: {length: number}) {
          const {length: size} = input;
          return length(size + input.length);
        }`,
      },
      "./entry.ts",
    );
    const keys: string[] = [];
    const tracked = Object.create(checker) as ts.TypeChecker;
    tracked.getSymbolAtLocation = (node) => {
      if (
        ts.isIdentifier(node) &&
        node.text === "length" &&
        (ts.isPropertyAccessExpression(node.parent) || ts.isBindingElement(node.parent))
      )
        keys.push(node.parent.getText());
      return checker.getSymbolAtLocation(node);
    };
    const calls = callsInSight(tracked, sourceFiles, entryFile);
    expect(keys).toEqual([]);
    expect(calls.get(entryFile.statements[0] as ts.FunctionDeclaration)?.map((call) => call.getText())).toEqual([
      "length(size + input.length)",
    ]);
  });

  it("does not mistake a property for an early call of a hoisted closure", () => {
    const { checker, entryFile } = analyzeMultiSource(
      {
        "./entry.ts": `export function run(input: {length: number}) {
          input.length;
          function length() { return x; }
          let x = 1;
          return length();
        }`,
      },
      "./entry.ts",
    );
    const tracked = Object.create(checker) as ts.TypeChecker;
    tracked.getSymbolAtLocation = (node) => {
      if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
        throw new Error(node.parent.getText());
      return checker.getSymbolAtLocation(node);
    };
    const body = (entryFile.statements[0] as ts.FunctionDeclaration).body!;
    expect([...entryLexicals(body, tracked).values()]).toEqual([{ checked: false }]);
  });

  it("only asks about receiver types for names the root prototype can supply", () => {
    const source = ts.createSourceFile(
      "a.js",
      "obj.flags; obj.toString; obj.constructor;",
      ts.ScriptTarget.Latest,
      true,
    );
    const queries: string[] = [];
    const families = source.statements.map((statement) => {
      const access = (statement as ts.ExpressionStatement).expression as ts.PropertyAccessExpression;
      return rootFamiliesRead(access, access.name, (key) => {
        queries.push(key.text);
        return key.text === "constructor";
      });
    });
    expect(queries).toEqual(["toString", "constructor"]);
    expect(families).toEqual([[], [], ["object", "function"]]);
  });

  it.each(["{length}", "{key: length}", "{[length]: 1}", "length.name"])("keeps the escape in %s", (value) => {
    const { checker, sourceFiles, entryFile } = analyzeMultiSource(
      {
        "./entry.ts": `${local} export const value = ${value};`,
      },
      "./entry.ts",
    );
    expect(callsInSight(checker, sourceFiles, entryFile).size).toBe(0);
  });

  it("keeps namespace and script properties open", () => {
    const entry = "./entry.ts";
    for (const files of [
      { [entry]: 'import * as ns from "./lib"; ns.length(2);', "./lib.ts": "export " + local },
      { [entry]: "function helper() {} globalThis.helper();" },
    ] as Record<string, string>[]) {
      const { checker, sourceFiles, entryFile } = analyzeMultiSource(files, entry);
      expect(callsInSight(checker, sourceFiles, entryFile).size).toBe(0);
    }
  });
});

describe("what the analysis answers", () => {
  it.each(Object.entries(DIRECT))("Math is the built-in beside %s", (_name, program) => {
    expect(mathIsDirect(program)).toBe(true);
  });
  it.each(Object.entries(HIDDEN))("Math may be replaced where %s, unspelled", (_name, [module, body]) => {
    // `typeof Math` names the object without a member: (#9631) no store reaches a Math that only has its methods called.
    const use = "\nfunction use(v) { return v && typeof Math ? Math.trunc(1.5) : Math.trunc(2.5); }";
    expect(mathIsDirect([module + use, body])).toBe(false);
    const harmless = [module + use, body].map((text) => text.replaceAll("'define'", "'x'")) as [string, string];
    expect(mathIsDirect(harmless)).toBe(!/__pro|proto/i.test(body));
  });
  it.each(Object.entries(ELEMENTS))("a parameter is a number that takes %s", (_name, program) => {
    expect(provenParameters(program)).toEqual(expect.arrayContaining([expect.stringMatching(/^[av]$/)]));
  });
  it.each(Object.entries(TELLS))("a parameter keeps the value for %s", (_name, answer) => {
    expect(provenParameters(asking(answer))).toEqual([]);
  });
});

describe.each(BACKENDS)("numbers through helpers on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
  };

  it.each(Object.entries({ ...DIRECT, ...ELEMENTS, ...REPLACED }))("%s", (_name, program) => compare(program));
  it.each(TELLS_IN_DEFAULT)("`undefined` for the default %s", async (value) => {
    const answer = "(typeof w === 'function' ? w() : w) === undefined || w === 1 || w === 'undefined' ? 1 : 2";
    const module = `${DATA}function ask(v, w = ${value}) { return ${answer}; }`;
    await compare([module, "X[2] = 6; let i = 9; i += 0; return ask(X[i]) * 10 + ask(X[2]);"]);
  });
  it.each([
    [
      "a switch that breaks out of a clause",
      "function pick(k) { switch (k) { case 0: return Math.trunc(2.5); default: if (k > 5) break; return Math.trunc(k / 2); } }\nfunction show(v) { return v === undefined ? 1 : 2; }",
      "return show(pick(9)) * 10 + show(pick(3));",
    ],
    [
      "an array spread behind a number",
      "function sum(a, b) { return a + b; }",
      "const rest = [2]; return sum(Math.trunc(5.5), ...rest);",
    ],
    [
      "an array spread behind an element",
      `${DATA}function f(v, w) { return v * 2; }`,
      "X[2] = 6; const rest = [2]; return f(X[2], ...rest);",
    ],
  ])("%s", (_name, module, body) => compare([module, body]));
  it.each(["function f(p) { p.undefined = 1; return p.undefined; }", "function f(p) { return delete p.undefined; }"])(
    "a property called undefined: %s",
    (module) => compare([module, "return f({ undefined: 3 });"]),
  );
  it.each(Object.entries(TELLS))("`undefined` for %s", (_name, answer) => compare(asking(answer)));
});
