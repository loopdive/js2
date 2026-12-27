// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) The parts of a linked module that need no compiled library to test.

import { describe, expect, it } from "vitest";
import { appendModule } from "../src/emit/append-module.js";
import { readCustomSections, readSections, readU32, withCustomSection } from "../src/emit/wasm-sections.js";
import { bytesDigest, fnv1a64 } from "../src/shared/contracts/text-digest.js";

const HEADER = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
const module = (...sections: number[][]) => new Uint8Array([...HEADER, ...sections.flat()]);
/** One type `() -> ()`, one function of it that calls the function `callee`. */
const types = [1, 4, 1, 0x60, 0, 0];
const functions = [3, 2, 1, 0];
const code = (callee: number) => [10, 6, 1, 4, 0, 0x10, callee, 0x0b];

describe("the sections of a module", () => {
  it("joins what both modules have, and keeps what one has", () => {
    const joined = appendModule(
      module(types, functions, code(0)),
      module(functions, [7, 5, 1, 1, 0x66, 0, 1], code(0)),
    );
    expect(new WebAssembly.Module(joined as BufferSource)).toBeDefined();
    expect([...joined]).toEqual([
      ...HEADER,
      ...types,
      ...[3, 3, 2, 0, 0],
      ...[7, 5, 1, 1, 0x66, 0, 1],
      ...[10, 11, 2, 4, 0, 0x10, 0, 0x0b, 4, 0, 0x10, 0, 0x0b],
    ]);
  });

  it("leaves out the bodies of the functions that are not kept, and moves no index (#9366)", () => {
    const library = module(types, [3, 3, 2, 0, 0], [10, 11, 2, 4, 0, 0x10, 0, 0x0b, 4, 0, 0x10, 1, 0x0b]);
    const joined = appendModule(library, module(functions, code(1)), { kept: new Set([1]), imported: 0 });
    expect(new WebAssembly.Module(joined as BufferSource)).toBeDefined();
    expect([...joined.subarray(-15)]).toEqual([3, 3, 0, 0, 0x0b, 4, 0, 0x10, 1, 0x0b, 4, 0, 0x10, 1, 0x0b]);
  });

  it("puts the program's import in the place of the library's first function (#9595)", () => {
    const imported = [2, 7, 1, 1, 0x65, 1, 0x66, 0, 0];
    const joined = appendModule(
      module(types, [3, 3, 2, 0, 0], [10, 9, 2, 2, 0, 0x0b, 4, 0, 0x10, 0, 0x0b]),
      module(imported, functions, code(1)),
      { imported: 1 },
    );
    expect(new WebAssembly.Module(joined as BufferSource)).toBeDefined();
    expect([...joined]).toEqual([
      ...HEADER,
      ...types,
      ...imported,
      ...[3, 3, 2, 0, 0],
      ...[10, 11, 2, 4, 0, 0x10, 0, 0x0b, 4, 0, 0x10, 1, 0x0b],
    ]);
  });

  it("refuses a library with a section that does not join", () => {
    expect(() => appendModule(module([8, 1, 0]), module())).toThrow("a section 8");
  });

  it("finds a custom section again", () => {
    const stored = withCustomSection(module(types), "a name", new Uint8Array([1, 2, 3]));
    expect(readCustomSections(stored, "it")).toEqual([
      { name: "a name", start: module(types).length, payload: new Uint8Array([1, 2, 3]) },
    ]);
  });

  it("refuses a file that is cut off or no module, each by name", () => {
    expect(() => readSections(module([1]), "it")).toThrow("malformed Wasm section length");
    expect(() => readSections(module([1, 0x80]), "it")).toThrow("malformed Wasm section length");
    expect(() => readSections(module([1, 9, 0]), "it")).toThrow("malformed Wasm section length");
    expect(() => readCustomSections(module([0, 1, 5]), "it")).toThrow("malformed Wasm custom section name");
    expect(() => readSections(new Uint8Array(3), "it")).toThrow("it is not a Wasm binary");
    expect(() => readSections(module().with(4, 2), "it")).toThrow("it has an unsupported Wasm version");
    expect(() => readU32(new Uint8Array([255, 255, 255, 255, 0x7f]), 0, "it")).toThrow("overflows u32");
    expect(readU32(new Uint8Array([0, 0xe5, 0x8e, 0x26]), 1, "it")).toEqual({ value: 624485, next: 4 });
  });

  it("digests as FNV-1a with 64 bits", () => {
    const reference = (codes: number[]) =>
      codes
        .reduce((hash, code) => BigInt.asUintN(64, (hash ^ BigInt(code)) * 0x100000001b3n), 0xcbf29ce484222325n)
        .toString(16)
        .padStart(16, "0");
    const codes = Array.from({ length: 500 }, (_, index) => (index * 40503) & 0xffff);
    expect(fnv1a64(String.fromCharCode(...codes))).toBe(reference(codes));
    expect(bytesDigest(Uint8Array.from(codes))).toBe(reference(codes.map((code) => code & 0xff)));
  });
});
