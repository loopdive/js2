// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9263) A development build puts a program that prints objects on one compiled console library. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { format } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openCacheDirectory } from "../src/cli-cache-directory.js";
import { WHOLE_CONSOLE } from "../src/compiler/console-library.js";
import { compile } from "../src/index.js";
import { compiledLibrary, useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { storedLibrary } from "./helpers/stored-library.js";

const checksItself = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  useLibraryStore(undefined);
  setPreparedValidation(checksItself);
});

async function build(source: string) {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const result = await compile(source, { ir: true, fileName: "input.js", target: "standalone" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result;
}

function inNode(source: string): string {
  const lines: string[] = [];
  new Function("console", source)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
  return lines.join("");
}

/** The library alone is over 2 MB, and a program that carries only what it uses is far from that. */
const isOnLibrary = ({ binary }: { binary: Uint8Array }) => binary.length > 1_000_000;

let compiled: Uint8Array;
beforeAll(async () => {
  compiled = await storedLibrary(WHOLE_CONSOLE, "mjs");
}, 300_000);

describe("a program that prints objects", { timeout: 240_000 }, () => {
  beforeEach(() =>
    useLibraryStore({ read: () => compiled, write: () => expect.unreachable("a build of the library") }),
  );

  it.each([
    `class P { constructor() { this.x = 1; } } const c = { a: new P() }; c.c = c; console.log(c, [1, , -0], () => 1);`,
    `console.log("%s %d %i %f %j", { a: [1] }, "4.5", "42px", "1.5x", { b: 1 }, new Map([[1, new Set([2])]]), /a/g);`,
  ])("prints on the library what node prints", async (source) => {
    const result = await build(source);
    expect(isOnLibrary(result)).toBe(true);
    expect(printedBy(result.binary)).toBe(inNode(source));
  });

  it("is compiled as ever where it needs another runtime or library than the compiled one", async () => {
    const parameters = Array.from({ length: 17 }, (_, index) => `p${index}`).join();
    const wide = await build(`const held = [function (${parameters}) { return [p0] }]; console.log(held[0](1));`);
    expect(isOnLibrary(wide)).toBe(false);
    expect(printedBy(wide.binary)).toBe("[ 1 ]\n");
    const timed = await build(`setTimeout(() => console.log([2]), 1); console.log([1]);`);
    expect(isOnLibrary(timed)).toBe(false);
    expect(printedBy(timed.binary)).toBe("[ 1 ]\n[ 2 ]\n");
  });

  it("asks for no library where only primitive values are printed", async () => {
    useLibraryStore({ read: () => expect.unreachable("a question"), write: () => {} });
    expect(printedBy((await build(`console.log("n", 1);`)).binary)).toBe("n 1\n");
  });
});

describe("the store of compiled libraries", { timeout: 60_000 }, () => {
  const directory = mkdtempSync(join(tmpdir(), "js2-libraries-"));
  afterAll(() => rmSync(directory, { recursive: true }));

  it("compiles a library once, and again where its file is damaged", async () => {
    const texts: string[] = [];
    const compiling = async (text: string) => {
      texts.push(text);
      return compiled;
    };
    const types = async (text: string) => (await compiledLibrary(text, compiling))?.prefix.types.length;
    expect(await types("a")).toBeUndefined();
    const { read, write } = openCacheDirectory(directory, "libraries");
    useLibraryStore({ read, write });
    expect(await types("a")).toBeGreaterThan(0);
    expect(await types("a")).toBeGreaterThan(0);
    expect(texts).toEqual(["a"]);
    write("a", read("a")!.subarray(0, 1000));
    expect(await types("a")).toBeGreaterThan(0);
    expect(await types("b")).toBeGreaterThan(0);
    expect(texts).toEqual(["a", "a", "b"]);
  });

  it("goes on without a directory it can write", () => {
    const { read, write } = openCacheDirectory("/dev/null", "libraries");
    write("question", "answer");
    expect(read("question")).toBeUndefined();
  });
});
