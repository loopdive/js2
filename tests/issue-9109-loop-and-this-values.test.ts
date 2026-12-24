// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9109) A local that starts as a number may later take what a for-of loop or a member of `this` answers. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const BOX = "class Box { constructor() { this.low = 1; this.items = [4, 9]; } ";
const inMethod = (body: string): string =>
  `${BOX} go() { ${body} } }\nexport function run() { return new Box().go(); }`;
const inFunction = (body: string): string => `export function run() { ${body} }`;

const PROGRAMS: Record<string, string> = {
  "the sum of a list": inFunction("let s = 1; for (const v of [1, 2]) s = s + v; return s;"),
  "a compound sum of a list": inFunction("let s = 1; for (const v of [1, 2]) s += v; return s;"),
  "a sum that turns into a string": inFunction("let s = 1; for (const v of [1, 'a']) s += v; return s.length;"),
  "the last of a list": inFunction("let s = 1; for (const v of [1, 'abc']) s = v; return s.length;"),
  "a loop variable that is stored": inFunction("let s = 1; for (let v of [1, 2]) { v = v + 1; s = v; } return s;"),
  "a list a function makes":
    "function make() { const z = 3; return [z]; } export function run() { let s = 1; for (const v of make()) s += v; return s; }",
  "a key": inFunction("let s = 1; for (const k in { ab: 1 }) s = k; return s.length;"),
  "the largest item of an object": inMethod(
    "let m = this.low; for (let i = 0; i < 2; i++) if (this.items[i] > m) m = this.items[i]; return m;",
  ),
  "a field": inMethod("let m = 5; m = this.low; return m;"),
  "a field that is missing": inMethod("let m = 5; m = this.none; return m === undefined ? 1 : 2;"),
  "a sum with a field": inMethod("let m = 5; m += this.low; return m;"),
  "a field behind a variable": inMethod("const a = this.items; let m = 5; m = a[1]; return m;"),
  "a choice with a field": inMethod("let m = 5; m = this.low > 0 ? this.items[0] : 2; return m;"),
  "the object itself": inMethod("let m = 5; m = this; return m.low;"),
  "a private field":
    "class P { #n = 3; go() { let m = 1; m = this.#n; return m; } } export function run() { return new P().go(); }",
  "a static field":
    "class P { static n = 3; static go() { let m = 1; m = this.n; return m; } } export function run() { return P.go(); }",
  "a method of an object literal":
    "const o = { n: 3, go() { let m = 1; m = this.n; return m; } }; export function run() { return o.go(); }",
};

async function inNode(source: string): Promise<unknown> {
  return (await import(`data:text/javascript,${encodeURIComponent(source)}`)).run();
}

describe.each(["standalone", "linear"] as const)("#9109 a number, then a dynamic value (%s)", (target) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, source) => {
    const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), { target });
    if (!built.ok) throw new Error(built.error);
    const { instance } = await WebAssembly.instantiate(built.binary as BufferSource, {});
    expect((instance.exports.run as () => unknown)()).toBe(await inNode(source));
  });
});
