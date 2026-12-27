// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";

async function build(source: string, target: "standalone" | "wasi") {
  const result = await compile(source, {
    target,
    fileName: "native-in.ts",
    skipSemanticDiagnostics: true,
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  const { instance } =
    target === "wasi"
      ? await instantiateOnWasi(result.binary as BufferSource)
      : await WebAssembly.instantiate(result.binary);
  return instance.exports.run as () => number;
}

describe("#7135 native dynamic in", () => {
  for (const target of ["standalone", "wasi"] as const) {
    for (const [name, receiver, key, expected] of [
      ["own property", "{ name: 3 }", '"name"', 1],
      ["present undefined", "{ name: undefined }", '"name"', 1],
      ["absent property", "{ other: 3 }", '"name"', 0],
      ["inherited property", "makeInherited()", '"name"', 1],
      ["numeric key", "{ 2: 3 }", "2", 1],
      ["Proxy has trap", "new Proxy({}, { has() { return true; } })", '"name"', 1],
      ["callable receiver", "(function () {})", '"absent"', 0],
    ] as const) {
      it(`${name} (${target})`, async () => {
        const source = `
        function makeInherited(): any { const proto: any = Object.create(null); proto.name = 3; return Object.create(proto); }
        export function has(o: any): boolean { return ${key} in o; }
        export function run(): number { return (has(${receiver}) ? 1 : 0) + 0; }
      `;
        const run = await build(source, target);
        expect(run()).toBe(expected);
      });
    }

    for (const [type, key, argument, property] of [
      ["boolean", "k", "true", "true"],
      ["number", "k | 0", "2", "2"],
      ["number", "k >>> 0", "-1", "4294967295"],
    ] as const) {
      it(`boxes a concrete ${type} key ${key} (${target})`, async () => {
        const source = `
          export function has(o: any, k: ${type}): boolean { return (${key}) in o; }
          export function run(): number { return has({ "${property}": 3 }, ${argument}) ? 1 : 0; }
        `;
        const run = await build(source, target);
        expect(run()).toBe(1);
      });
    }

    it(`preserves the dynamic key carrier (${target})`, async () => {
      const source = `
      export function has(o: any, key: any): boolean { return key in o; }
      export function run(): number { return (has({ name: 3 }, "name") ? 1 : 0) + 0; }
    `;
      const run = await build(source, target);
      expect(run()).toBe(1);
    });

    it(`preserves a dynamic symbol key (${target})`, async () => {
      const source = `
        export function has(o: any, k: any): boolean { return k in o; }
        export function run(): number {
          var k = Symbol.for("name");
          return (has({ [k]: 3 }, k) ? 1 : 0) + 0;
        }
      `;
      const run = await build(source, target);
      expect(run()).toBe(1);
    });

    for (const primitive of ["null", "undefined", "1", "true", '"abc"'] as const) {
      it(`${primitive} on the RHS throws TypeError before property search (${target})`, async () => {
        const source = `
        export function has(o: any): boolean { return "name" in o; }
        export function run(): number {
          try { has(${primitive}); return 0; }
          catch (e) { return e instanceof TypeError ? 1 : 2; }
        }
      `;
        const run = await build(source, target);
        expect(run()).toBe(1);
      });
    }

    it(`evaluates the key before the receiver exactly once (${target})`, async () => {
      const source = `
      var order = 0;
      function key(): any { order = order * 10 + 1; return "name"; }
      function receiver(o: any): any { order = order * 10 + 2; return o; }
      export function has(o: any): boolean { return key() in receiver(o); }
      export function run(): number { return has({ name: 3 }) ? order : -1; }
    `;
      const run = await build(source, target);
      expect(run()).toBe(12);
    });
    for (const valid of [true, false]) {
      it(`coerces an object key once, after validating the receiver (${target}, valid=${valid})`, async () => {
        const source = `
        var order = 0;
        function key(k: any): any { order = order * 10 + 1; return k; }
        function receiver(o: any): any { order = order * 10 + 2; return o; }
        export function has(o: any, k: any): boolean { return key(k) in receiver(o); }
        export function run(): number {
          const proto: any = Object.create(null); proto.name = 3;
          var o = ${valid ? "Object.create(proto)" : "null"};
          var k = { toString() { order = order * 10 + 3; return "name"; } };
          try { return has(o, k) ? order : -1; }
          catch (e) { return e instanceof TypeError ? order : -2; }
        }
      `;
        const run = await build(source, target);
        expect(run()).toBe(valid ? 123 : 12);
      });
    }
  }
});

// The program names none of these members elsewhere, so the realm leaves them out.
itAnswersAsNode([
  [
    "built-in members under computed keys, beside a bound function and an error",
    `const bound: any = ((x: number) => x).bind(null);
     const keys = "flat,nope,length,call,toFixed,__proto__,captureStackTrace".split(",");
     const present = (o: any) => keys.map((key) => Number(key in o)).join("");
     export const ofArray = () => present([]);
     export const ofObject = () => present({ nope: bound(1) });
     export const ofError = () => present(new RangeError("x"));`,
    { ofArray: [], ofObject: [], ofError: [] },
  ],
]);
