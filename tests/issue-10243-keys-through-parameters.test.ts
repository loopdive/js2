// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10243) A key that a variable or a parameter hands on is as good as one that is written where it is used.
import { afterEach, describe, expect, it } from "vitest";
import { build, run, type Target } from "./helpers/web-page.js";
import { heldMethods } from "./helpers/asked-keys.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

const compile = (source: string, target: Target = "standalone") =>
  build(source, target, { fileName: "main.js", emitWat: true });
const UNUSED = "String.prototype.padStart";

describe.each<Target>(["standalone", "linear"])("keys that every call spells (%s)", (target) => {
  it("bring in only the methods with these names", async () => {
    const result = await compile(
      `function get(object, key) { return object[key]; }
      function call(object, method) { return object[method](); }
      const wide = "toUpper" + "Case";
      export function name(text) {
        const person = { first: text, last: call(text, wide) };
        return get(person, "first") + get(person, "last") + call(text, "trim") + get(person, "toString").length;
      }`,
      target,
    );
    const methods = heldMethods(result.wat);
    expect(methods).not.toContain(UNUSED);
    expect(methods).toContain("String.prototype.toUpperCase");
    expect(run(result).api.name!(" a")).toBe(" a Aa0");
  });
});

it("a method is there where a parameter has a default", async () => {
  const { api } = run(
    await compile(
      `function call(object, method = "trimEnd") { let name = method; if (object.length > 5) name = "trimStart"; return object[name](); }
      export function ask(text) { return "<" + call(text) + call(text, "toLowerCase") + ">"; }`,
    ),
  );
  expect([api.ask!(" A "), api.ask!("  ABC  ")]).toEqual(["< A a >", "<ABC  ABC  >"]);
});

it("a method is there for a name that the program joins from texts", async () => {
  const { api } = run(
    await compile(`function kind(object, left, right) { return typeof object[left + right]; }
      export function ask() { return kind(Number, "is", "Integer") + kind([], "fl", "at") + kind([], "fl", "ut"); }`),
  );
  expect(api.ask!()).toBe("functionfunctionundefined");
});

// Built at run time: no text of the program names the method.
const BUILT = `["hasOwn", "Property"].join("")`;
const KIND = "function kind(object, key) { return typeof object[key]; }";
it.each([
  ["another call", `${KIND} export function ask() { return kind({}, "a") + kind({}, ${BUILT}); }`],
  ["an export's caller", `export ${KIND} export function ask() { return kind({}, "a") + kind({}, ${BUILT}); }`],
  [
    "a function value",
    `${KIND} const kinds = [kind]; export function ask() { return kind({}, "a") + kinds[0]({}, ${BUILT}); }`,
  ],
  ["a spread", `${KIND} export function ask() { return kind({}, "a") + kind(...[{}, ${BUILT}]); }`],
  [
    "an assignment",
    `function kind(object, key, other) { if (other) key = other; return typeof object[key]; }
    export function ask() { return kind({}, "a") + kind({}, "a", ${BUILT}); }`,
  ],
  [
    "a global whose name another function has",
    `${KIND} function local() { function String() { return "a"; } return String(); }
    export function ask() { return kind({}, local()) + kind({}, String(${BUILT})); }`,
  ],
  [
    "a loop",
    `${KIND} export function ask() { let all = kind({}, "a"); for (const key in { [${BUILT}]: 1 }) all += kind({}, key); return all; }`,
  ],
])("a key that %s builds finds every method", async (_, source) => {
  const { api } = run(await compile(source));
  expect(api.ask!()).toBe("undefinedfunction");
});
