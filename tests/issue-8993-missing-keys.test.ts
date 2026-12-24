// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) Typed arrays indexed by a number out of another array, which may be missing. `X[undefined]` is a property that
 * a store creates and a read finds; `X[NaN]` is nothing. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { reachingWrites } from "../src/ir/analysis/reaching-writes.js";
import { forEachChild, ts } from "../src/ts-api.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const DATA = "const X = new Int32Array(8); const Y = new Int32Array(8); const F = new Float64Array(8);\n";
const FILL = "for (let i = 0; i < 8; i++) { X[i] = i * 3; Y[i] = 7 - i; F[i] = i / 2; } let s = 0;\n";
const KEY = "function at(k) { return +Y[k]; }\n";

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "a key in a local": [
    DATA,
    `${FILL} for (let i = 0; i < 9; i++) { const k = Y[i]; X[k] = X[k] * 2 + i; } return X[7];`,
  ],
  "a store and a read of the property": [DATA, `${FILL} const k = Y[8]; X[k] = 2.5; return X[k] * 10 + X[Y[9]];`],
  "a read of the property nobody stored": [
    DATA,
    `${FILL} const k = Y[8]; if (s > 0) X[k] = 1; return X[k] > 0 ? 1 : 3;`,
  ],
  "an update of the property": [DATA, `${FILL} const k = Y[8]; X[k] = 5; X[k] += 2; X[k]++; return +X[k];`],
  "an update of a property there is not": [DATA, `${FILL} const k = Y[8]; X[k]++; return X[k] > 0 ? 1 : 4;`],
  "a property of each array": [
    DATA,
    `${FILL} const k = Y[8]; X[k] = 1; Y[k] = 2; F[k] = 3; return X[k] + Y[k] * 10 + F[k] * 100;`,
  ],
  "a value the property does not convert": [DATA, `${FILL} const k = Y[8]; X[k] = 2 ** 33 + 0.5; return +X[k];`],
  "ToInt32 of the property": [
    DATA,
    `${FILL} const k = Y[8]; X[k] = 2 ** 32 + 6.5; return (X[k] | 0) * 10 + (X[Y[2]] | 0);`,
  ],
  "a key that a conditional chooses": [DATA, `${FILL} let i = 8; i += 0; X[i > 3 ? Y[i] : 2] = 9; return +X[Y[i]];`],
  "a key out of an array indexed by such a key": [
    DATA,
    `${FILL} for (let i = 0; i < 9; i++) X[Y[X[i]]] = i; return X[0] + X[1] * 10 + X[Y[Y[9]]] * 100;`,
  ],
  "a local that takes several elements": [
    DATA,
    `${FILL} let k = 0; for (let i = 0; i < 9; i++) { s = s * 3 + (X[k] | 0); X[k] = i; k = Y[i]; } return s;`,
  ],
  "a computed value after the last use as a key": [
    DATA,
    `${FILL} let k = Y[8]; X[k] = 5; s = X[k]; k = s / 0 - s / 0; return k === k ? 1 : +s;`,
  ],
  "a missing element in a comparison": [
    DATA,
    `${FILL} const k = Y[8]; X[k] = 1; return (k < 3 ? 1 : 2) + (k === 3 ? 10 : 20) + (k !== 3 ? 100 : 200);`,
  ],
};

/** Two missing elements are equal. */
const EQUAL: Readonly<Record<string, string>> = {
  "two missing": "a === b",
  "two missing, negated": "a !== b",
  "two missing, loosely": "a == b",
  "a missing and a present one": "a === c",
  "a missing and a present one, negated": "c != a",
  "a missing one and itself": "a === a",
  "a missing one and a read": "a === Y[9]",
  "present ones": "c === Y[2]",
};

/** Harmless without the one thing the name says, which must keep the array an object. */
const FOUND = "return X[k] > 0 ? 1 : 2;";
const NOT_A_NUMBER = "k = F[0] / F[0];";
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "a key through a helper": [DATA + KEY, `${FILL} const k = Y[2]; X[k] = 6; return at(k) + at(X[1]) * 10;`],
  "a key that may be NaN as well": [DATA, `${FILL} let k = Y[8]; X[k] = 5; if (X[1] > 2) ${NOT_A_NUMBER} ${FOUND}`],
  "a stored NaN as a key": [DATA, `${FILL} F[1] = F[0] / F[0]; X[Y[8]] = 5; const k = F[1]; ${FOUND}`],
  "a NaN stored into an array with contents as a key": [
    `${DATA}const G = new Float64Array([0, 1]);`,
    `${FILL} G[1] = G[0] / G[0]; X[Y[8]] = 5; const k = G[1]; ${FOUND}`,
  ],
  "an equality of NaN in an array with contents": [
    `${DATA}const G = new Float64Array([0, 1, 2]);`,
    `${FILL} G[1] = G[0] / G[0]; G[2] = Y[9]; let i = 1; i += 0; return (G[i] === G[i + 1] ? 1 : 2) + (G[i + 1] === G[i + 4] ? 10 : 20);`,
  ],
  "an inherited property": [
    `${DATA}Object.prototype.undefined = 4;`,
    `${FILL} const k = Y[8]; if (s > 0) X[k] = 1; ${FOUND}`,
  ],
  "an inherited property and no store": [`${DATA}Object.prototype.undefined = 4;`, `${FILL} const k = Y[8]; ${FOUND}`],
  "a property the array is given": [DATA, `${FILL} X.undefined = 4; const k = Y[8]; ${FOUND}`],
  "a read that shows the property is missing": [
    DATA,
    `${FILL} const k = Y[8]; if (s > 0) X[k] = 1; return X[k] === undefined ? 1 : 2;`,
  ],
  "a case that is jumped to": [
    DATA,
    `${FILL} let k = Y[8]; X[k] = 5; ${NOT_A_NUMBER} switch (X[1]) { case 1: k = 2; case 3: ${FOUND} } return s;`,
  ],
  "a try that is left early": [
    DATA,
    `${FILL} let k = Y[8]; X[k] = 5; ${NOT_A_NUMBER} try { if (X[1] > 2) throw 1; k = 2; } catch { ${FOUND} } return s;`,
  ],
  "a block that is left early": [
    DATA,
    `${FILL} let k = Y[8]; X[k] = 5; ${NOT_A_NUMBER} out: { if (X[1] > 2) break out; k = 2; } ${FOUND}`,
  ],
  "a closure that writes the key": [
    DATA,
    `${FILL} let k = Y[8]; X[k] = 5; const f = () => { ${NOT_A_NUMBER} }; f(); ${FOUND}`,
  ],
  "a `var` in a static block": [
    `${DATA}let found = 0; class C { static { var k = Y[8]; X[k] = 3; k = 2; found = X[k] + 1; } }`,
    `${FILL} return found;`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("keys that may be missing on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };

  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EQUAL))("the equality of %s", async (_name, equality) => {
    const body = `${FILL} const a = Y[8], b = Y[9], c = Y[2]; X[a] = 1; X[b] += 2; X[c] = 3; return ${equality} ? 1 : 2;`;
    expect((await compare([DATA, body])).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, program) => void (await compare(program)));
});

/** The initializers and right sides that the read in `use(v)` may see, as text. */
function seenBy(body: string): string[] {
  const file = ts.createSourceFile("main.ts", `function f() { ${body} }`, ts.ScriptTarget.Latest, true);
  const names: ts.Identifier[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "v") names.push(node);
    forEachChild(node, collect);
  };
  collect(file);
  const [own, ...others] = names;
  const read = others.find(({ parent }) => ts.isCallExpression(parent))!;
  const targets = others.filter(
    ({ parent }) => ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken,
  );
  const declaration = own!.parent as ts.VariableDeclaration & { readonly name: ts.Identifier };
  const textOf = ({ parent }: ts.Identifier) =>
    (ts.isBinaryExpression(parent) ? parent.right : (parent as ts.VariableDeclaration).initializer!).getText();
  return [...reachingWrites(declaration, targets, ({ text }) => text === "v")(read)].map(textOf).sort();
}

it("the property keeps a value that is no number", async () => {
  const body = `${FILL} o.a = "5"; const k = Y[8]; X[k] = o.a; return X[k] + 1;`;
  const source = numberProgramSource([`${DATA}const o = { a: 1 };`, body]);
  expect((await buildNumberProgram(source, "wasmgc")).value).toBe(expectedNumber(source));
});

describe("the writes a read may see", () => {
  it.each([
    ["let v = 1; v = 2; use(v); v = 3;", ["2"]],
    ["let v = 1; if (c) v = 2; use(v);", ["1", "2"]],
    ["let v = 1; if (c) v = 2; else v = 3; use(v);", ["2", "3"]],
    ["let v = 1; c && (v = 2); use(v);", ["1", "2"]],
    ["let v = 1; for (;;) { use(v); v = 2; }", ["1", "2"]],
    ["let v = 1; for (;;) { v = 2; use(v); v = 3; }", ["2"]],
    ["let v = 1; while (c) { if (d) break; v = 2; } use(v);", ["1", "2"]],
    ["let v = 1; switch (c) { case 1: v = 2; case 2: use(v); }", ["1", "2"]],
    ["let v = 1; try { v = 2; v = 3; } catch { use(v); }", ["1", "2", "3"]],
    ["let v = 1; out: { if (c) break out; v = 2; } use(v);", ["1", "2"]],
    ["let v = 1; const g = () => { v = 2; }; v = 3; use(v);", ["1", "2", "3"]],
    ["let v = 1; v = 2; const g = () => use(v);", ["1", "2"]],
    ["for (;;) { let v = 1; use(v); v = 2; }", ["1"]],
    ["for (;;) { var v = 1; use(v); v = 2; }", ["1"]],
    ["for (;;) { if (c) { var v = 1; } use(v); v = 2; }", ["1", "2"]],
    ["for (let v = 1; ; v = 2) use(v);", ["1", "2"]],
    ["let v = 1; if (v > 0) use(v);", []],
    ["let v = 1; if (v > 0) { v = 2; use(v); }", ["2"]],
    ["let v = 1; if (v > 0) c(); use(v);", ["1"]],
    ["let v = 1; if (v > 0) c(); else use(v);", ["1"]],
    ["let v = 1; if (v < (v = 2, 5)) use(v);", ["1", "2"]],
    ["let v = 1; while (c && v) { use(v); v = 2; }", []],
    ["let v = 1; while (c || v) { use(v); v = 2; }", ["1", "2"]],
    ["let v = 1; c = v < 3 ? 0 : use(v);", ["1"]],
  ])("%s", (body, expected) => {
    expect(seenBy(body)).toEqual(expected);
  });
});
