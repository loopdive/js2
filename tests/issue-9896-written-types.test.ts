// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9896) What an annotation says a value is, read without inferring a type. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { writtenTypes } from "../src/checker/written-types.js";
import { ts } from "../src/ts-api.js";

const DECLARED = `
  import { type Other, Color as Paint } from "./other.ts";
  type N = number; type Id<T> = T; type Maybe<T = string> = T | null; type Pair<A, B> = A | Id<B>;
  type Loop = Loop | number; type Named = string & { readonly brand: 1 };
  enum Size { small, large = 4 } enum Word { yes = "y", no = "n" } enum Mixed { a, b = "b" }
  interface Point { x: number } interface Callback { (x: number): void } class Shape { side = 1; }
`;
const OTHER = `export type Other = boolean; export enum Color { red }`;

/** An annotation, and what it says; "?" where it leaves that open. */
const ANNOTATIONS: Readonly<Record<string, string>> = {
  number: "number",
  "string | undefined": "string undefined",
  "0 | -1": "number",
  "'a' | true | 1n | null": "bigint boolean null string",
  "`a${string}`": "string",
  void: "void",
  never: "",
  any: "?",
  unknown: "?",
  "number | any": "?",
  symbol: "symbol",
  object: "function object",
  "{}": "?",
  "{ a: 1 }": "object",
  "{ (): void }": "function",
  "number[]": "object",
  "readonly [number, string]": "object",
  "() => number": "function",
  "new () => Shape": "function",
  "(number)": "number",
  N: "number",
  "Id<N>": "number",
  Maybe: "null string",
  "Maybe<Id<bigint>>": "bigint null",
  "Pair<1, 'a'>": "number string",
  Loop: "?",
  Named: "string",
  "NonNullable<Maybe>": "string",
  Size: "number",
  "Size.large": "number",
  Word: "string",
  "Word.no": "string",
  Mixed: "number string",
  Point: "object",
  Callback: "function",
  Shape: "object",
  Function: "function",
  "Map<string, number>": "object",
  "Promise<void>": "object",
  Other: "boolean",
  Paint: "number",
  Missing: "?",
  "keyof Point": "?",
  "Point['x']": "?",
  "typeof OF": "?",
};

describe("#9896 written types", () => {
  it("say what a value may be", () => {
    const names = Object.keys(ANNOTATIONS);
    const main = `${DECLARED} ${names.map((type, index) => `let v${index}: ${type};`).join("\n")}`;
    const { entryFile, checker } = analyzeMultiSource({ "main.ts": main, "other.ts": OTHER }, "main.ts");
    const read = writtenTypes(checker);
    const said = entryFile.statements
      .filter(ts.isVariableStatement)
      .map(({ declarationList }) => read(declarationList.declarations[0]!.type!));
    expect(names.map((name, index) => [name, said[index] ? [...said[index]].sort().join(" ") : "?"])).toEqual(
      Object.entries(ANNOTATIONS),
    );
  });

  it("read type parameters and what a function promises about its arguments", () => {
    const source = `function a<T>(x: T): x is T { return true; } function b(x: unknown): asserts x {}`;
    const { entryFile, checker } = analyzeMultiSource({ "main.ts": source }, "main.ts");
    const read = writtenTypes(checker);
    const [a, b] = entryFile.statements.filter(ts.isFunctionDeclaration);
    expect(read(a!.parameters[0]!.type!)).toBeUndefined();
    expect([read(a!.type!), read(b!.type!)]).toEqual([new Set(["boolean"]), new Set(["void"])]);
  });

  it.each(["standalone", "linear"] as const)("let a host pass a literal type as its number: %s", async (target) => {
    const source = `type Bit = 0 | 1; export function bit(x: Bit): Bit { return x; }
      export function negated(x: true | false): boolean { return !x; }`;
    const result = await compilePreparedBenchmark({ files: { "entry.ts": source }, entry: "entry.ts" }, { target });
    if (!result.ok) throw new Error(result.error);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const { bit, negated } = instance.exports as Record<string, (x: unknown) => unknown>;
    expect([bit!(1), negated!(false)]).toEqual([1, 1]);
  });
});
