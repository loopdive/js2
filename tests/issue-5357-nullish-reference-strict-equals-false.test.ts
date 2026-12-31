// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5357 — `x === false` where `x` holds null, undefined, a number or text: `===` does not convert.
// The programs are untyped JavaScript in two files, so nothing is known about the operands.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

/** Values whose static type cannot decide `Type()`: nullish unions and `any`. */
const VALUES_MODULE = `
export function pick(flag) {
  return flag ? null : "x";
}
export function nothing() {}
export function anyOne(flag) {
  return flag ? 1 : "s";
}
export function anyBool(flag) {
  return flag ? true : "s";
}
export function anyStr(flag) {
  return flag ? "0" : 1;
}
export function anyNum(flag) {
  return flag ? 2 : "s";
}
export function anyObj(flag) {
  return flag ? { v: 0 } : "s";
}
/** prettier's traverseDoc gate: the callback arrives as an untyped parameter. */
export function guarded(onEnter) {
  if (onEnter?.(1) === false) return "stopped";
  return "visited";
}
export function paramEq(v) {
  return v === false;
}
`;

const IMPORT_LINE = `import { pick, nothing, anyOne, anyBool, anyStr, anyNum, anyObj, guarded, paramEq } from "./values.js";`;

/**
 * Every probe returns 1/0. `expected` is Node's answer.
 */
const ROWS: readonly { name: string; body: string; expected: number }[] = [
  // ── the collapse: a Boolean scalar against a reference ──
  { name: "nullConstIsNotFalse", body: "const n = null; return n === false ? 1 : 0;", expected: 0 },
  { name: "nullishUnionCallIsNotFalse", body: "return pick(true) === false ? 1 : 0;", expected: 0 },
  { name: "nullishUnionCallIsNotEqualFalse", body: "return pick(true) !== false ? 1 : 0;", expected: 1 },
  { name: "referenceHoldingOneIsNotTrue", body: "return anyOne(true) === true ? 1 : 0;", expected: 0 },
  {
    name: "traverseVisitsWhenCallbackReturnsNothing",
    body: 'return guarded(() => {}) === "visited" ? 1 : 0;',
    expected: 1,
  },
  {
    name: "traverseStopsWhenCallbackReturnsFalse",
    body: 'return guarded(() => false) === "stopped" ? 1 : 0;',
    expected: 1,
  },
  // ── `const u = undefined` is an i32 slot holding 0 (separate defect, folded by #4208's module) ──
  {
    name: "undefinedConstIsNotFalse",
    body: "const u = undefined; return u === false ? 1 : 0;",
    expected: 0,
  },
  { name: "undefinedConstIsNotZero", body: "const u = undefined; return u === 0 ? 1 : 0;", expected: 0 },
  {
    name: "undefinedConstLooseFalse",
    body: "const u = undefined; return u == false ? 1 : 0;",
    expected: 0,
  },
  // ── loose equality: a nullish reference equals only nullish ──
  { name: "nullConstLooseFalse", body: "const n = null; return n == false ? 1 : 0;", expected: 0 },
  { name: "nullConstLooseZero", body: "const n = null; return n == 0 ? 1 : 0;", expected: 0 },
  // ── keeps: rows that were already right and must stay right ──
  { name: "keepsParameterIsNotFalse", body: "return paramEq(undefined) ? 1 : 0;", expected: 0 },
  {
    name: "keepsReassignedLetIsNotFalse",
    body: 'let v = "s"; v = null; return v === false ? 1 : 0;',
    expected: 0,
  },
  { name: "keepsVoidCallIsNotFalse", body: "return nothing() === false ? 1 : 0;", expected: 0 },
  {
    name: "keepsReferenceHoldingTrueIsTrue",
    body: "return anyBool(true) === true ? 1 : 0;",
    expected: 1,
  },
  {
    name: "keepsReferenceHoldingTrueIsNotFalse",
    body: "return anyBool(true) === false ? 1 : 0;",
    expected: 0,
  },
  { name: "keepsReferenceHoldingTwoIsTwo", body: "return anyNum(true) === 2 ? 1 : 0;", expected: 1 },
  { name: "keepsOneIsNotTrue", body: "return 1 === true ? 1 : 0;", expected: 0 },
  { name: "keepsZeroLooseFalse", body: "const z = 0; return z == false ? 1 : 0;", expected: 1 },
  { name: "keepsStringZeroLooseFalse", body: "return anyStr(true) == false ? 1 : 0;", expected: 1 },
  { name: "keepsObjectLooseZero", body: "return anyObj(true) == 0 ? 1 : 0;", expected: 0 },
  // ── anti-vacuity control ──
  { name: "control", body: "return 3 + 4;", expected: 7 },
];

const PROBES = ROWS.map((row) => `export function ${row.name}() { ${row.body} }`).join("\n");
const NAMES = ROWS.map((row) => row.name);

/**
 * axios's `utils.freezeMethods`, run at module init: `reduceDescriptors` keeps
 * every descriptor whose reducer result is `!== false`. On the parent the
 * reducer's `undefined` collapsed to `0 !== 0`, so every descriptor was dropped
 * and `Object.defineProperties(utils, {})` was a silent no-op. With a correct
 * `!==` the descriptors are applied — and the runtime's #2837 branch (a host
 * descriptor object carrying wasm-closure setters) called the raw
 * `Object.defineProperty` on the compiled `utils` object: "WebAssembly objects
 * are opaque", 12 of axios's 34 unit files dead at module init (200/231 →
 * 73/231). That branch now leaves a WasmGC target to the sidecar path.
 * Parent: module init throws in that branch — the collapse reads this
 * reducer's explicit `undefined` as `NaN !== 0` and keeps the `isFunction`
 * descriptor (axios's bare `return;` is a `ref.null`, `0 !== 0`, dropped) —
 * so both probes fail; codegen fix alone: the same throw; both: 1 / 1.
 */
const FREEZE_MODULE = `
const utils = {
  isFunction(v) {
    return typeof v === "function";
  },
};
function reducer(name) {
  if (name === "arguments" || name === "caller") return false;
  if (name === "marker") return { value: 7, writable: false, enumerable: false, configurable: true };
  return undefined;
}
function reduceDescriptors(obj, names) {
  const reduced = {};
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    let ret;
    if ((ret = reducer(name)) !== false) {
      reduced[name] = ret || {
        set: () => {
          throw new Error("Can not rewrite read-only method '" + name + "'");
        },
        enumerable: false,
        configurable: true,
      };
    }
  }
  Object.defineProperties(obj, reduced);
}
reduceDescriptors(utils, ["arguments", "isFunction", "marker"]);
export function frozenMarkerIsApplied() {
  return utils.marker === 7 ? 1 : 0;
}
export function callFrozenMethod() {
  return utils.isFunction(reducer) ? 1 : 0;
}
`;
const FREEZE_NAMES = ["frozenMarkerIsApplied", "callFrozenMethod"] as const;

function entryFor(module: string, names: readonly string[]): string {
  const wrappers = names.map((name) => `export function via_${name}(): number { return ${name}(); }`);
  return `import { ${[...names].sort().join(", ")} } from "./${module}";\n${wrappers.join("\n")}\n`;
}

const projects = new Map<string, Promise<WebAssembly.Exports>>();
function project(
  key: string,
  files: Readonly<Record<string, string>>,
  entryModule: string,
  names: readonly string[],
): Promise<WebAssembly.Exports> {
  let cached = projects.get(key);
  if (cached !== undefined) return cached;
  cached = (async () => {
    const root = mkdtempSync(join(tmpdir(), `js2-5357-${key}-`));
    roots.push(root);
    mkdirSync(root, { recursive: true });
    for (const [name, source] of Object.entries(files)) writeFileSync(join(root, name), source);
    writeFileSync(join(root, "entry.ts"), entryFor(entryModule, names));
    const result = await compileProject(join(root, "entry.ts"), {
      allowJs: true,
      skipSemanticDiagnostics: true,
    });
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    return instance.exports;
  })();
  projects.set(key, cached);
  return cached;
}

const MATRIX_PROJECT = { "values.js": VALUES_MODULE, "main.js": `${IMPORT_LINE}\n${PROBES}\n` };
const matrixLane = () => project("matrix", MATRIX_PROJECT, "main.js", NAMES);
const freezeLane = () => project("freeze", { "freeze.js": FREEZE_MODULE }, "freeze.js", FREEZE_NAMES);

describe("#5357 a Boolean scalar against a reference is compared by ===, not ToNumber", () => {
  for (const row of ROWS) {
    it(`${row.name} → ${row.expected}`, async () => {
      const exports = await matrixLane();
      expect((exports[`via_${row.name}`] as () => number)()).toBe(row.expected);
    });
  }
});

describe("#5357 descriptors a correct `!== false` keeps are applied to a compiled object (axios freezeMethods)", () => {
  it("frozenMarkerIsApplied → 1", async () => {
    const exports = await freezeLane();
    expect((exports.via_frozenMarkerIsApplied as () => number)()).toBe(1);
  });

  it("a method replaced by an accessor without a getter can no longer be called", async () => {
    const exports = await freezeLane();
    expect(exports.via_callFrozenMethod as () => number).toThrow();
  });
});
