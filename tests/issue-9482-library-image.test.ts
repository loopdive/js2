// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9482) Quick builds put a program on libraries that are compiled once; what they print is in issue-9263-*. */
import { describe, expect, it } from "vitest";
import { HOST_IMAGE, type LibraryImage } from "../src/compiler/library-image.js";
import { compileProgram } from "../src/run/run-program.js";
import type { BuildPreference } from "../src/shared/contracts/build-preference.js";
import { printedText } from "../src/shared/contracts/native-output.js";
import { copied } from "../src/wasm/model/instruction-builders.js";
import { dataDigest, dataText } from "../src/wasm/physical/data-snapshot.js";

describe("a build of a program that prints objects", { timeout: 120_000 }, () => {
  async function build(text: string, prefer?: BuildPreference) {
    let questions = 0;
    const load: LibraryImage["load"] = () => {
      questions++;
      throw new Error("no image");
    };
    const files = { entry: "a.js", linked: { "a.js": text }, importable: {}, linksModules: false };
    const images = [{ source: HOST_IMAGE, load }];
    const result = await compileProgram(files, { module: false, libraries: [], images, prefer });
    expect(result.success).toBe(true);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as () => void)();
    return { questions, printed: printedText(exports), messages: result.errors.map(({ message }) => message) };
  }

  it("goes on without an image that cannot be loaded, and says so", async () => {
    const { questions, printed, messages } = await build("console.log({ a: 1 });", "quick-build");
    expect(questions).toBe(1);
    expect(printed).toBe("{ a: 1 }\n");
    expect(messages.join()).toContain("(no image)");
  });

  it("asks for the image in a quick build only, and only where the program needs it", async () => {
    expect(await build("console.log({ a: 1 });")).toEqual({ questions: 0, printed: "{ a: 1 }\n", messages: [] });
    expect(await build("console.log(1);", "quick-build")).toEqual({ questions: 0, printed: "1\n", messages: [] });
  });
});

describe("the digest of physical data", () => {
  const nan = (low: number): number => {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setUint32(0, 0x7ff80000);
    bits.setUint32(4, low);
    return bits.getFloat64(0);
  };
  const VALUES: readonly unknown[] = [
    ...[null, undefined, true, false, "", "null", 0, -0, 1, -1, 1n, "1", nan(0), nan(1), Infinity, -Infinity],
    ...[[], {}, [[]], [{}], [undefined], new Array(1), new Uint8Array(1), [0], { 0: 0 }],
    ...[{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1 }, { a: 1, b: undefined }, { a: { b: 1 } }, { a: {}, b: 1 }],
    ...[["ab", "c"], ["a", "bc"], [1, -1], [-1, 1], [-1, -1], [1, 1], [[1], 2], [1, [2]], [[1, 2]]],
  ];

  it("tells apart what the text form tells apart", () => {
    const texts = new Set(VALUES.map((value) => dataText(value)));
    expect(texts.size).toBe(VALUES.length);
    expect(new Set(VALUES.map(dataDigest)).size).toBe(VALUES.length);
  });

  it("is the same for a copy, and refuses what has no text form", () => {
    for (const [index, copy] of copied(VALUES).entries()) expect(dataDigest(copy)).toBe(dataDigest(VALUES[index]));
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(() => dataDigest(cycle)).toThrow("cyclic physical descriptor");
    expect(() => dataDigest([() => 1])).toThrow("unsupported physical descriptor value");
  });
});
