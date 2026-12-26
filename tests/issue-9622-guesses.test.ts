// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What the compiler can ask of a value whose type nothing proves.
import type ts from "typescript";
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { ValueGuesses } from "../src/ir/analysis/value-uses/value-guesses.js";
import { createModuleExports } from "../src/ir/modules/module-export-resolution.js";
import { checkTypes } from "../src/type-check/check-types.js";
import { ts as api } from "../src/ts-api.js";

function guesses(text: string) {
  const { sourceFile, checker } = analyzeSource(text, "input.js", { allowJs: true });
  const all = new ValueGuesses({
    known: knownTypes(sourceFile, checker),
    exports: createModuleExports(checker, [sourceFile]),
    checker,
  });
  const find = (name: string): ts.FunctionDeclaration =>
    sourceFile.statements.filter(api.isFunctionDeclaration).find((fn) => fn.name?.text === name)!;
  return {
    parameters: (name: string) => all.ofParameters(find(name)),
    result: (name: string) => all.of(find(name)),
  };
}

const typeOf = (text: string, name: string, kind = "parameter"): string => {
  const { places } = checkTypes({ files: { "./a.mjs": text }, entry: "./a.mjs", resolutions: {} })!.get("./a.mjs")!;
  return places.find((place) => place.kind === kind && place.name === name)!.type;
};

describe("#9622 guesses for the compiler", () => {
  it("goes by what the body does with a parameter", () => {
    const { parameters } = guesses(`
      export function area(shape, scale) { return shape.width * shape.height * scale; }
      export function sum(list) { let all = 0; for (let i = 0; i < list.length; i++) all += list[i] * 2; return all; }
      export function run(use, text) { use(text.charCodeAt(0)); }`);
    expect(parameters("area")).toEqual([
      [{ kind: "object", origin: "use", fields: ["width", "height"] }],
      [{ kind: "number", origin: "use" }],
    ]);
    expect(parameters("sum")).toEqual([[{ kind: "array", origin: "use", holdsNumbers: true }]]);
    expect(parameters("run")).toEqual([[{ kind: "function", origin: "use" }], [{ kind: "string", origin: "use" }]]);
  });

  it("says where a call inside passes such a value", () => {
    const { parameters } = guesses(`
      export function twice(n) { return n * 2; }
      export const four = twice(2);`);
    expect(parameters("twice")).toEqual([[{ kind: "number", origin: "callers" }]]);
  });

  it("tells typed arrays from lists by the calls inside, through functions and variables", () => {
    const { parameters } = guesses(`
      export function fill(out, by) { for (let i = 0; i < out.length; i++) out[i] = out[i] * by; }
      function pass(out) { fill(out.subarray(1), 2); }
      const table = new Uint16Array(8);
      pass(table);
      export function bytes(data) { return data[0] | (data[1] << 8); }`);
    expect(parameters("fill")[0]).toEqual([{ kind: "Uint16Array", origin: "callers" }]);
    expect(parameters("bytes")).toEqual([[{ kind: "Uint8Array", origin: "use" }]]);
  });

  it("gives nothing where the type is known or nothing tells of it", () => {
    const { parameters } = guesses(`
      function known(n) { return n + 1; }
      export const two = known(1);
      export function unused(x) {}`);
    expect(parameters("known")).toEqual([undefined]);
    expect(parameters("unused")).toEqual([undefined]);
  });

  it("guesses results by what the callers do with them", () => {
    const { result } = guesses(`
      export function read(from) { return from.value; }
      export function next(from) { return read(from) * 2; }`);
    expect(result("read")).toEqual([{ kind: "number", origin: "use" }]);
  });
});

describe("#9622 typed arrays in the editor", () => {
  it("shows them for parameters from outside", () => {
    expect(typeOf("export function low(b) { return b[0] | (b[1] << 8); }", "b")).toBe("Uint8Array");
    expect(typeOf("export function head(d) { return d.subarray(0, 2); }", "d")).toBe("Uint8Array");
    expect(typeOf("export function is(x) { if (x instanceof Float64Array) return x[0]; }", "x")).toBe("Float64Array");
  });

  it("follows those that the file makes", () => {
    const text = "function put(out, v) { out[0] = v; } export function make(v) { put(new Uint32Array(4), v); }";
    expect(typeOf(text, "out")).toBe("Uint32Array");
  });

  it("leaves a class of the file alone that has the name of one", () => {
    const text =
      "class Uint8Array { size = 1; } function get(a) { return a.size; } export const n = get(new Uint8Array());";
    expect(typeOf(text, "n", "variable")).toBe("number");
  });
});
