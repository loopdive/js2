// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9294) A development build puts a program that imports a module of Node on one compiled library with all of them. */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openCacheDirectory } from "../src/cli-cache-directory.js";
import { NODE_IMAGE, NODE_LIBRARY } from "../src/compiler/node-image.js";
import { nodeImageText } from "../src/compiler/node-image-text.js";
import { compile, compileMulti } from "../src/index.js";
import { useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { RANDOM_CALL } from "../src/shared/contracts/host-random.js";
import { RESUME } from "../src/shared/contracts/value-bridge-abi.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { storedLibrary } from "./helpers/stored-library.js";

const directory = mkdtempSync(join(tmpdir(), "js2-node-library-"));
const checksItself = preparedValidationEnabled();
/** Of one module only, because all of them compile for many minutes, and the call by which `crypto` draws its numbers. */
const LIBRARY = `${nodeImageText(["path"])}globalThis.randomBits = () => ${RANDOM_CALL}();\n`;
let compiled: Uint8Array;
beforeAll(async () => {
  compiled = await storedLibrary(LIBRARY, "mjs", { asksHost: true, holds: NODE_IMAGE.holds });
}, 600_000);
afterAll(() => rmSync(directory, { recursive: true }));

describe("a program that imports a module of Node", { timeout: 240_000 }, () => {
  beforeEach(() => {
    setPreparedValidation(false);
    useLibraryStore({ read: () => compiled, write: () => expect.unreachable("a build of the library") });
  });
  afterEach(() => {
    useLibraryStore(undefined);
    setPreparedValidation(checksItself);
  });

  const printed = async (source: string) => {
    await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
    const result = await compile(source, { ir: true, fileName: "input.ts", target: "standalone" });
    expect(result.errors).toEqual([]); // A program that does not fit on the library is compiled with a warning.
    return printedBy(result.binary);
  };

  it("runs on the library, beside objects it prints and global functions it calls", async () => {
    const source = `import path, { win32, type ParsedPath } from "node:path";
      import { join } from "path";
      const parsed: ParsedPath = path.parse("/home/u/a.tar.gz");
      console.log(parsed.ext, [join("a", "../b")], win32.join("a", "b"), parseInt("12px"), isNaN(NaN));
      try { path.join(1 as any); } catch (e) { console.log(String(e).slice(0, 9)); }`;
    expect(await printed(source)).toBe(".gz [ 'b' ] a\\b 12 true\nTypeError\n");
  });

  it("can use the whole module as an object", async () => {
    const source = `import * as path from "node:path";
      console.log(Object.keys(path).includes("join"), Object.getOwnPropertyDescriptor(path, "sep"));`;
    expect(await printed(source)).toBe("true { value: '/', writable: true, enumerable: true, configurable: false }\n");
  });

  it("has js2's own globals and the web's beside Node's modules", async () => {
    const source = `import { sep } from "node:path"; console.log([sep, new TextEncoder().encode("é").length], new URL("http://a/b").pathname);`;
    expect(await printed(source)).toBe("[ '/', 2 ] /b\n");
  });

  it("reads the time of its host in every form, and finds no global of the library", async () => {
    const source = `import { sep } from "node:path";
      const names = Object.getOwnPropertyNames(globalThis).filter((name) => name.startsWith("__"));
      const years = [new Date(...([] as [])), new globalThis["Date"](), new (new Date(0).constructor as DateConstructor)()];
      console.log([sep, performance.now() >= 0, names], years.map((date) => date.getFullYear() > 2025));`;
    expect(await printed(source)).toBe("[ '/', true, [] ] [ true, true, true ]\n");
  });

  it("draws random numbers of its host", async () => {
    const source = `import { sep } from "node:path"; console.log([sep, (globalThis as any).randomBits()]);`;
    expect(await printed(source)).toBe("[ '/', 4 ]\n");
  });

  it("lets its host wake what a module leaves for later, and calls with 16 arguments", async () => {
    const source = `import { sep } from "node:path";
      console.log(sep, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16).length);`;
    const { binary } = await compile(source, { ir: true, fileName: "input.js", target: "standalone" });
    const exports = WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource));
    expect(exports.map(({ name }) => name)).toContain(RESUME);
    expect(printedBy(binary)).toBe("/ 16\n");
  });

  it("is compiled as ever where the store has no such library", async () => {
    useLibraryStore({ read: () => undefined, write: () => expect.unreachable("a build of the library") });
    expect(await printed(`import { sep } from "node:path"; console.log(sep);`)).toBe("/\n");
  });

  it("is compiled as ever where the library lacks what it needs, and says so", async () => {
    const source = `import { sep } from "node:path"; console.log(sep, [...Iterator.zip([[1], [2]])].length);
      export function twice(text) { return text + text; }`;
    const result = await compile(source, { ir: true, fileName: "input.js", target: "standalone" });
    const message = expect.stringContaining("so this build takes longer") as string;
    expect(result.errors).toEqual([expect.objectContaining({ message, file: "input.js" })]);
    expect(printedBy(result.binary)).toBe("/ 1\n");
  });

  describe("asks for no library where", () => {
    const target = "standalone";
    beforeEach(() => useLibraryStore({ read: () => expect.unreachable("a question"), write: () => {} }));

    it("only a type is imported", async () => {
      const source = `import type { ParsedPath } from "path"; const p: ParsedPath | null = null; console.log(typeof p);`;
      expect(await printed(source)).toBe("object\n");
    });

    it("its first file is a script, which the exports for its host would make a module", async () => {
      const files = {
        "main.js": `var kind = (function () { return typeof this; })(); console.log(kind, globalThis.kind); import("./b.js");`,
        "b.js": `import { sep } from "node:path"; export { sep };`,
      };
      const { binary } = await compileMulti(files, "main.js", { ir: true, target });
      expect(printedBy(binary)).toBe("object object\n");
    });

    it.each([{ jsStringBuiltins: true }, { sourceMap: true }])("the library cannot do what %o asks", async (option) => {
      const { success } = await compile(`console.log([1]);`, { ir: true, fileName: "input.js", target, ...option });
      expect(success).toBe(true);
    });
  });

  it("is built so by the command line", async () => {
    const [input, cache] = [join(directory, "program.js"), join(directory, "cache")];
    writeFileSync(input, `import { basename } from "node:path"; console.log(basename("a/b.txt", ".txt"));`);
    openCacheDirectory(cache, "libraries").write(NODE_LIBRARY, compiled);
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const flags = ["--ir", "-O0", "--cache-dir", cache, "-o", directory];
    await promisify(execFile)(process.execPath, ["--import", "tsx", cli, input, ...flags]);
    const binary = readFileSync(join(directory, "program.wasm"));
    expect(binary.length).toBeGreaterThan(1_000_000);
    expect(printedBy(binary)).toBe("b\n");
  });
});
