// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9324) `guardKeys` takes a method name that every call of a function spells for one that the source spells. */
import { describe, expect, it } from "vitest";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";
import { compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

/** Modules whose `run` calls a method by a name that a parameter holds, with the answer of each. */
const SPELLED: Record<string, readonly [module: string, answer: string]> = {
  "one name": [
    'function by(m) { return (s) => s[m](); } const t = by("trim"); export const run = () => t(" a ");',
    "a",
  ],
  "several names": [
    `function first(m) { return (s) => s.charAt(0)[m]() + s.slice(1); }
     const upper = first("toUpperCase"), lower = first("toLowerCase");
     export const run = () => upper("ab") + lower("CD");`,
    "AbcD",
  ],
  "receivers of several types": [
    `function call(o, m, x) { return o[m](x); }
     export const run = () => [call("a,b", "split", ",").length, call([3, 4], "indexOf", 4), call(255, "toString", 16)].join();`,
    "2,1,ff",
  ],
  "an optional chain": [
    `function call(o, m) { return o?.[m](); }
     export const run = () => [call(" a", "trim"), call("B", "toLowerCase"), call(undefined, "trim")].join();`,
    "a,b,",
  ],
  "methods of the program": [
    `function call(o, m) { return o[m](); }
     export const run = () => String(call({ a() { return 1; } }, "a") + call({ b() { return this.x; }, x: 5 }, "b"));`,
    "6",
  ],
  "a method through super": [
    `function over(B, m) { return class extends B { run() { return super[m](); } }; }
     const Joins = over(Array, "join"), Pops = over(Array, "pop");
     export const run = () => { const a = new Joins(), b = new Pops(); a.push(1, 2); b.push(3, 4); return a.run() + b.run(); };`,
    "1,24",
  ],
  "a function in a function": [
    'export const run = () => { return call(" a", "trim"); function call(o, m) { return o[m](); } };',
    "a",
  ],
};

const NAMES = Array.from({ length: 9 }, (_, index) => `call({ m${index}() {} }, "m${index}");`).join(" ");
const KEY = 'const key = ["tr", "im"].join("");';
const CALL = 'call(" a", "trim")';
/** Modules that bring in another key: the guard stays, and the call finds no method. */
const GUARDED: Record<string, readonly [code: string, call?: string]> = {
  "a computed name in one call": ["function call(o, m) { return o[m](); }", 'call(" a", key)'],
  "a call without the name": ["function call(o, m) { return o[m](); }", 'key === "" ? call({}) : call(" a", "trim")'],
  "a function used as a value": ["function call(o, m) { return o[m](); } const g = call;"],
  "an export": ["export function call(o, m) { return o[m](); }"],
  "an export by a list": ["function call(o, m) { return o[m](); } export { call as c };"],
  "a function that is replaced": ['function call(o, m) { return o[m](); } if (key === "") call = null;'],
  "a function called through a method": ["function call(o, m) { return o[m](); }", 'call.call(null, " a", "trim")'],
  "a spread": ["function call(o, m) { return o[m](); }", 'call(...[" a", key], "trim")'],
  "a write": ["function call(o, m) { m = key; return o[m](); }"],
  "a pattern": ["function call(o, m) { [m] = [key]; return o[m](); }"],
  "a function of the parameter's name": ["function call(o, m) { function m() {} return o[m](); }"],
  "the arguments object": ["function call(o, m) { arguments[1] = key; return o[m](); }"],
  "a parameter that hides it": ["function call(o, m) { return ((m) => o[m]())(key); }"],
  "a default": ["function call(o, m = key) { return o[m](); }"],
  "nine names": [`function call(o, m) { return o[m](); } ${NAMES}`],
  "a read that is no call": ["function call(o, m) { const f = o[m]; return f.call(o); }"],
};

async function answers(modules: Record<string, string>, target: "standalone" | "linear"): Promise<unknown> {
  const texts = Object.values(modules);
  const files = Object.fromEntries(texts.map((text, index) => [`m${index}.js`, text]));
  const imports = texts.map((_, index) => `import { run as run${index} } from "./m${index}.js";`).join("\n");
  // (#9577) An export that nothing imports is left out, and then calls nothing.
  const exported = texts.flatMap((text, index) =>
    / as c }/.test(text) ? [`export { c } from "./m${index}.js";`] : [],
  );
  const main = `${imports} ${exported.join(" ")} export const all = () => [${texts.map((_, index) => `run${index}()`).join()}].join("|");`;
  const result = await compileMulti({ ...files, "main.js": main }, "main.js", {
    allowJs: true,
    target,
    guardKeys: true,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  const text = String((wrapCompiledExports(result, instance) as { all: () => unknown }).all()).split("|");
  return Object.fromEntries(Object.keys(modules).map((name, index) => [name, text[index]]));
}

describe.each(["standalone", "linear"] as const)("#9324 method names that calls spell, on %s", (target) => {
  it("finds the built-in method", async () => {
    const modules = Object.entries(SPELLED).map(([name, [module]]) => [name, module]);
    const expected = Object.entries(SPELLED).map(([name, [, answer]]) => [name, answer]);
    expect(await answers(Object.fromEntries(modules), target)).toEqual(Object.fromEntries(expected));
  }, 120_000);

  it("guards the key where anything else may name it", async () => {
    const attempt = (call: string) => `try { ${call}; } catch (e) { return e.name; } return "found";`;
    const modules = Object.entries(GUARDED).map(([name, [code, call = CALL]]) => [
      name,
      `${KEY} ${code} export const run = () => { ${attempt(call)} };`,
    ]);
    const expected = Object.keys(GUARDED).map((name) => [name, "TypeError"]);
    expect(await answers(Object.fromEntries(modules), target)).toEqual(Object.fromEntries(expected));
  }, 120_000);
});

it("#9324 the checker of shared objects counts on the same rule", () => {
  const changes = (program: string) =>
    auditSource(`function call(o, m, x) { return o[m](x); } ${program} export {};`, true).filter(
      ({ kind }) => kind === "change",
    ).length;
  expect(changes('call(Array.prototype, "push", 1);')).toBeGreaterThan(0);
  expect(changes('call([], "push", 1);')).toBe(0);
  expect(changes('const g = call; g(Array.prototype, "push", 1);')).toBe(0);
});
