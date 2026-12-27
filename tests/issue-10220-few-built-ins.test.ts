// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10220) The compiler's own code for a page doesn't bring in the methods of all built-ins.
import { afterEach, describe, expect, it } from "vitest";
import { build, run, type Target } from "./helpers/web-page.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

const PAGE = `
export function main() {
  const element = document.createElement("div");
  element.textContent = "hi";
  document.body.appendChild(element);
}`;

const REPLACING = `
const seen = [], { defineProperty, hasOwn } = Object;
Object.defineProperty = (...args) => { seen.push("defineProperty"); return defineProperty(...args); };
Object.hasOwn = (...args) => { seen.push("hasOwn"); return hasOwn(...args); };
export function own() {
  const element = document.createElement("div");
  element.append = 5;
  const { value, writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(element, "append");
  element.title = { toString: () => "text" };
  return [value, writable, enumerable, configurable, element.title, seen.length, Object.hasOwn({ a: 1 }, "a"), seen].join();
}`;

/** Ways to ask for a member with a key that no text of the program holds. */
const ASKING: readonly (readonly [way: string, answer: string])[] = [
  ["a read", "typeof { a: 1 }[own]"],
  ["a read off a constructor", "typeof constructor[entries]"],
  ["a pattern", "(({ [own]: taken }) => typeof taken)({ a: 1 })"],
  ["a store", "(({ stored }) => ((stored[own] = 1), Object.keys(stored).join()))({ stored: {} })"],
  ["a list for JSON.stringify", 'JSON.stringify({ a: 1 }, ["a", own])'],
  ["Reflect.get with a list", "typeof Reflect.get(...[{ a: 1 }, own])"],
  ["Reflect.get as a value", "(({ get }) => typeof get({ a: 1 }, own))(globalThis.Reflect)"],
];
const asking = (answer: string): string => `
const built = (reversed) => reversed.split("").reverse().join("");
const own = built("ytreporPnwOsah"), entries = built("seirtne"), constructor = Object;
document.body.className = "page";
export function asked() { return ${answer}; }`;
const answerOf = (answer: string): unknown =>
  new Function("own", "entries", "constructor", `return ${answer};`)("hasOwnProperty", "entries", Object);

describe.each<Target>(["standalone", "linear"])("built-ins beside a page (%s)", (target) => {
  it("are only those that the program can reach", async () => {
    const { wat } = await build(PAGE, target, { fileName: "main.js", emitWat: true });
    const methods = new Set([...wat.matchAll(/builtins:%(\w+\.prototype\.\w+)%/g)].map(([, name]) => name));
    expect(methods.size).toBeGreaterThan(0);
    expect(methods.size).toBeLessThan(60);
    for (const name of ["String.prototype.padStart", "Array.prototype.copyWithin"]) expect(methods).not.toContain(name);
  });

  it("stay the compiler's own where the program replaces them", async () => {
    const result = await build(REPLACING, target, { fileName: "main.js" });
    expect(run(result).api.own!()).toBe("5,true,true,true,text,0,true,hasOwn");
  });
});

it.each(ASKING)("the methods of built-ins are all there for %s", async (_, answer) => {
  const { api } = run(await build(asking(answer), "standalone", { fileName: "main.js" }));
  expect(api.asked!()).toBe(answerOf(answer));
});
