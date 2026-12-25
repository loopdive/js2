// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9263) A development build puts a program that prints objects on one compiled console library. */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { format, promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openCacheDirectory } from "../src/cli-cache-directory.js";
import { HOST_IMAGE } from "../src/compiler/library-image.js";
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
  compiled = await storedLibrary(HOST_IMAGE.text, "mjs");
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

  // (#9366) The second program of each pair picks the same built-ins by names its text does not spell.
  it.each([
    [
      `const { abs } = Math; console.log([abs(-2), "ab".toUpperCase(), [3, 1].sort()], new Map([[1, 2]]));`,
      `for (const [o, k, v] of [[Math, "abs", -2], ["ab", "toUpper" + "Case"], [[3, 1], "sort"]]) console.log([o[k](v)]);`,
    ],
    [
      `console.log({ ...Math }, Object.values(Math), [Math.sqrt(9)]);`,
      `console.log([Reflect.ownKeys(Math).length > 30, Reflect.get(Math, ["s", "qrt"].join(""))(9)]);`,
    ],
    [
      `class List extends Array { sum() { return this.reduce((a, b) => a + b, 0); } } console.log([List.from([1, 2]).sum()]);`,
      `for (const { value } of Object.values(Object.getOwnPropertyDescriptors(Math))) if (value.name === "cbrt") console.log([value(27)]);`,
    ],
  ])("holds only the functions it can reach, or all where it picks one by a value", async (spelled, picked) => {
    const [small, whole] = [await build(spelled), await build(picked)];
    expect(small.binary.length).toBeLessThan(0.85 * whole.binary.length);
    expect(printedBy(small.binary)).toBe(inNode(spelled));
    expect(printedBy(whole.binary)).toBe(inNode(picked));
  });

  // (#9482) The image holds what else every host has, and each is there for a program that names it.
  it.each([
    [`console.log([new TextEncoder().encode("é").length]);`, "[ 2 ]\n"],
    [`const f = new Function("return typeof TextEncoder"); console.log({ a: 1 }, f());`, "{ a: 1 } function\n"],
    [`setTimeout((...a) => console.log(a), 2, 1); setTimeout(() => console.log("first"), 1);`, "first\n[ 1 ]\n"],
  ])("takes the globals of every host from the same library: %s", async (source, printed) => {
    const result = await build(source);
    expect(isOnLibrary(result)).toBe(true);
    expect(printedBy(result.binary)).toBe(printed);
  });

  it("goes on no library where the image lacks one it needs", async () => {
    const result = await build(`console.log([new URL("http://a/b?c").search]);`);
    expect(isOnLibrary(result)).toBe(false);
    expect(printedBy(result.binary)).toBe("[ '?c' ]\n");
  });

  it.each([
    [
      `const held = [function (${"abcdefghijklmnopq".split("").join()}) { return [a] }]; console.log(held[0](1));`,
      "[ 1 ]\n",
    ],
  ])("is compiled as ever, with a warning, where it does not fit on the library: %s", async (source, printed) => {
    const result = await build(source);
    expect(isOnLibrary(result)).toBe(false);
    expect(printedBy(result.binary)).toBe(printed);
    expect(result.errors.filter(({ message }) => message.includes("compiled libraries"))).toHaveLength(1);
  });

  it("asks for no library where only primitive values are printed", async () => {
    useLibraryStore({ read: () => expect.unreachable("a question"), write: () => {} });
    expect(printedBy((await build(`console.log("n", 1);`)).binary)).toBe("n 1\n");
  });
});

describe("the store of compiled libraries", { timeout: 120_000 }, () => {
  const directory = mkdtempSync(join(tmpdir(), "js2-libraries-"));
  afterAll(() => rmSync(directory, { recursive: true }));

  it("serves the command line's development builds, which leave no text form", async () => {
    const [input, cache] = [join(directory, "program.js"), join(directory, "cache")];
    writeFileSync(input, `console.log({ a: [1] });`);
    writeFileSync(join(directory, "program.wat"), "of an earlier build");
    openCacheDirectory(cache, "libraries").write(HOST_IMAGE.text, compiled);
    const flags = ["--ir", "-O0", "--cache-dir", cache, "-o", directory];
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", cli, input, ...flags]);
    expect(stdout).toContain("no text form");
    expect(existsSync(join(directory, "program.wat"))).toBe(false);
    const binary = readFileSync(join(directory, "program.wasm"));
    expect(isOnLibrary({ binary })).toBe(true);
    expect(printedBy(binary)).toBe("{ a: [ 1 ] }\n");
  });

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
