// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7338 — property descriptors that are no object, or whose `get` or `set` is no function, throw a TypeError before
// anything is defined; `undefined` counts as an absent half.
import { expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

type Verdict = "ok" | "threw" | "trap";

async function build(source: string): Promise<CompileResult> {
  const result = await compile(source, {
    fileName: "issue-7338-s4a.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    target: "standalone",
  } as Parameters<typeof compile>[1]);
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

async function run(result: CompileResult): Promise<Verdict> {
  try {
    const { instance } = await WebAssembly.instantiate(result.binary);
    (instance.exports.__module_init as () => void)();
    return "ok";
  } catch (error) {
    return error instanceof WebAssembly.RuntimeError ? "trap" : "threw";
  }
}

function node(source: string): Verdict {
  try {
    new Function(source)();
    return "ok";
  } catch {
    return "threw";
  }
}

/** `r` is `'TE'` when `body` throws a TypeError. */
const typeError = (body: string) =>
  `var r; try { ${body}; r = 'no'; } catch (e) { r = e instanceof TypeError ? 'TE' : 'other'; } if (r !== 'TE') { throw 'x'; }`;

const DESCRIPTORS: Record<string, string> = {
  "a boolean descriptor": typeError("Object.defineProperty({}, 'p', true)"),
  "a null descriptor": typeError("Object.defineProperty({}, 'p', null)"),
  "an undefined descriptor, nothing defined": `var obj = {}; ${typeError("Object.defineProperty(obj, 'p', undefined)")} if (Object.getOwnPropertyDescriptor(obj, 'p') !== undefined) { throw 'y'; }`,
  "a string descriptor": typeError("Object.defineProperty({}, 'p', 'abc')"),
  "a null map": typeError("Object.defineProperties({}, null)"),
  "a number map defines nothing": "var obj = {}; if (Object.defineProperties(obj, -12) !== obj) { throw 'x'; }",
  "a primitive entry throws before any define": `var obj = {}; ${typeError("Object.defineProperties(obj, { a: { value: 1 }, p: undefined })")} if (Object.getOwnPropertyDescriptor(obj, 'a') !== undefined) { throw 'y'; }`,
  "a null entry of create": typeError("Object.create({}, { p: null })"),
  "a null map of create": typeError("Object.create({}, null)"),
  "an undefined map of create is no map":
    "var o = Object.create({}, undefined); if (typeof o !== 'object') { throw 'x'; }",
  "an undefined setter":
    "var obj = {}; Object.defineProperty(obj, 'p', { set: undefined }); var d = Object.getOwnPropertyDescriptor(obj, 'p'); if (d.set !== undefined || d.hasOwnProperty('writable')) { throw 'x'; }",
  "a number getter": typeError("Object.defineProperty({}, 'p', { get: 12 })"),
  "a null getter": typeError("Object.defineProperty({}, 'p', { get: null })"),
  "a string setter": typeError("Object.defineProperty({}, 'p', { set: 'abc' })"),
  "a getter beside a value": typeError("Object.defineProperty({}, 'p', { get: undefined, value: 1 })"),
  "an undefined setter in a create map":
    "var o = Object.create({}, { p: { set: undefined } }); var d = Object.getOwnPropertyDescriptor(o, 'p'); if (d.set !== undefined || d.hasOwnProperty('value')) { throw 'x'; }",
  "a later get: 1 descriptor throws before any define": `var obj = {}; ${typeError("Object.defineProperties(obj, { a: { value: 1 }, b: { get: 1 } })")} if (obj.hasOwnProperty('a')) { throw 'y'; }`,
  "a later set: null descriptor throws before any define": `var obj = {}; ${typeError("Object.defineProperties(obj, { a: { value: 1 }, b: { set: null } })")} if (obj.hasOwnProperty('a')) { throw 'y'; }`,
  "a later set: 'f' descriptor throws before any define": `var obj = {}; ${typeError("Object.defineProperties(obj, { a: { value: 1 }, b: { set: 'f' } })")} if (obj.hasOwnProperty('a')) { throw 'y'; }`,
  "a later get: undefined beside value descriptor throws before any define": `var obj = {}; ${typeError("Object.defineProperties(obj, { a: { value: 1 }, b: { get: undefined, value: 2 } })")} if (obj.hasOwnProperty('a')) { throw 'y'; }`,
  "a later writable beside set: undefined descriptor throws before any define": `var obj = {}; ${typeError("Object.defineProperties(obj, { a: { value: 1 }, b: { writable: true, set: undefined } })")} if (obj.hasOwnProperty('a')) { throw 'y'; }`,
  "a throwing descriptor of create defines nothing": typeError("Object.create({}, { a: { value: 1 }, b: { set: 0 } })"),
  "an accessor redefining a non-configurable data property": `var obj = {}; Object.defineProperty(obj, 'p', { value: 1 }); ${typeError("Object.defineProperty(obj, 'p', { get: undefined })")}`,
};

/** Every value is evaluated, in source order, before the TypeError, and nothing is defined. */
const ORDERED: Record<string, string> = {
  "every value of a map with a later throwing descriptor": `var obj = {}; var n = 0; ${typeError("Object.defineProperties(obj, { a: { value: ++n }, b: { get: 1 }, c: { value: n += 10 } })")} if (n !== 11 || obj.hasOwnProperty('a') || obj.hasOwnProperty('c')) { throw 'y'; }`,
};

const OTHERS: Record<string, string> = {
  "a function getter":
    "var obj = {}; Object.defineProperty(obj, 'p', { get: function () { return 1; } }); if (obj.p !== 1) { throw 'x'; }",
  "a getter named by a binding":
    "function g() { return 1; } var obj = {}; Object.defineProperty(obj, 'p', { get: g }); if (obj.p !== 1) { throw 'x'; }",
  "a struct-typed descriptor":
    "function t() { var d = { value: 3 }; var o = Object.defineProperty({}, 'p', d); return o.p; } if (t() !== 3) { throw 'x'; }",
  "a primitive descriptor behind a computed key": `var k = 'p'; ${typeError("Object.defineProperty({}, k, true)")}`,
  "a throwing accessor half behind a computed key": `var k = 'p'; ${typeError("Object.defineProperty({}, k, { get: 1 })")}`,
  // A string map has index keys, whose descriptors are its characters.
  "a string map": typeError("Object.defineProperties({}, 'ab')"),
};

it.each(Object.entries({ ...DESCRIPTORS, ...ORDERED, ...OTHERS }))("%s", async (_, source) => {
  expect(node(source)).toBe("ok");
  expect(await run(await build(source))).toBe("ok");
});
