// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10012) A development build puts a WASI command that needs Node's own library on a compiled one, too. */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NODE_COMMAND_LIBRARY, NODE_IMAGE } from "../src/node/node-image.js";
import { nodeCommandImageText } from "../src/node/node-image-text.js";
import { type CompiledLibrary, decodeLibrary, encodeLibrary } from "../src/compiler/program-library.js";
import { type CompileOptions, compile, compileMulti } from "../src/index.js";
import { useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { joinNodeModules } from "../src/node/library/module-files.js";
import { wholeModules } from "../src/node/library/library-text.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compileOnLibrary } from "./helpers/program-on-library.js";
import { storedLibrary } from "./helpers/stored-library.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const checksItself = preparedValidationEnabled();
/** Without the streams of `process`, behind which is `fs`: all of that compiles for many minutes. */
const LIBRARY = nodeCommandImageText(new Map([...wholeModules(["path"]), ["process", new Set<string>()]]));
let compiled: Uint8Array;
beforeAll(async () => {
  compiled = await storedLibrary(LIBRARY, "mjs", { isForCommands: true, holds: NODE_IMAGE.holds });
}, 600_000);

describe("a WASI command that needs Node's own library", { timeout: 240_000 }, () => {
  let questions: string[];
  beforeEach(async () => {
    await yieldToRpc();
    questions = [];
    setPreparedValidation(false);
    const read = (question: string) => {
      questions.push(question);
      return compiled;
    };
    useLibraryStore({ read, write: () => expect.unreachable("a build of the library") });
  });
  afterEach(() => {
    useLibraryStore(undefined);
    setPreparedValidation(checksItself);
  });

  const build = async (source: string, options?: CompileOptions) => {
    const result = await compile(source, { ir: true, fileName: "input.js", target: "wasi", ...options });
    expect(result.errors).toEqual([]); // A program that does not fit on the library is compiled with a warning.
    return result.binary;
  };

  it("runs on the library, which reads the arguments and the environment for it", async () => {
    const binary = await build(`import { basename } from "node:path"; import process from "node:process";
      console.log(basename(process.argv[2], ".txt"), process.env.NAME, [process.argv.length]);`);
    expect(questions).toEqual([NODE_COMMAND_LIBRARY]);
    expect(binary.length).toBeGreaterThan(1_000_000);
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource));
    expect(new Set(imports.map(({ module }) => module))).toEqual(new Set(["wasi_snapshot_preview1"]));
    const run = { args: ["program", "/a/b.txt", "c"], env: { NAME: "ä" } };
    expect(await runWasiModule(binary, run)).toEqual({ out: "b ä [ 4 ]\n", err: "", status: 0 });
  });

  it("asks its own and the library's host functions for the time, random numbers and a wait", async () => {
    const binary = await build(`import { sep } from "node:path"; import process from "node:process";
      const begin = performance.now();
      console.log(sep, new Date().getFullYear() > 2025, Math.random() !== Math.random(), process.hrtime.bigint() > 0n);
      setTimeout(() => console.log("later", performance.now() - begin >= 19), 20);
      process.nextTick(() => console.log("tick"));
      Promise.resolve().then(() => console.log("job"));`);
    expect(await runWasiModule(binary)).toEqual({
      out: "/ true true true\njob\ntick\nlater true\n",
      err: "",
      status: 0,
    });
  });

  it("starts `Math.random` anew in each run, on the library and off it", async () => {
    const onLibrary = await build(`import { sep } from "node:path"; console.log(sep, Math.random());`);
    const plain = await build(`console.log(Math.random());`);
    expect(questions).toEqual([NODE_COMMAND_LIBRARY]);
    for (const binary of [onLibrary, plain])
      expect((await runWasiModule(binary)).out).not.toBe((await runWasiModule(binary)).out);
  });

  it("holds several files, one before the library, and functions with names of the library's own", async () => {
    const files = {
      "first.js": `globalThis.first = "first"; export const __stdout_flush = () => "flushed";`,
      "own.js": `import { join } from "node:path"; export const own = (name) => join("own", name);`,
      "main.js": `import { __stdout_flush } from "./first.js"; import { basename } from "node:path"; import { own } from "./own.js";
        function __write_bytes(text) { return text + "!"; }
        /** @param {number} a @param {number} b @returns {number} */ export function add(a, b) { return a + b; }
        console.log(first, __stdout_flush(), __write_bytes(own(basename("/a/b"))), add(1, 2));`,
    };
    const result = await compileMulti(files, "main.js", { ir: true, target: "wasi" });
    expect(result.errors).toEqual([]);
    expect(questions).toEqual([NODE_COMMAND_LIBRARY]);
    expect(WebAssembly.Module.exports(new WebAssembly.Module(result.binary as BufferSource))).toContainEqual({
      name: "add",
      kind: "function",
    });
    expect(await runWasiModule(result.binary)).toMatchObject({ out: "first flushed own/b! 3\n", status: 0 });
  });

  it("is compiled with the modules of a command without a library where it does not fit", async () => {
    const source = `import { join } from "node:path"; console.log(join("a", "b"));`;
    const options: CompileOptions = { ir: true, fileName: "input.js", target: "wasi" };
    const ofAnotherHost = encodeLibrary({ ...decodeLibrary(compiled), host: "embedder" });
    useLibraryStore({ read: () => ofAnotherHost, write: () => expect.unreachable("a build of the library") });
    const result = await compile(source, options);
    const message = expect.stringContaining("asks the system, and the compiled library its embedder") as string;
    expect(result.errors).toEqual([expect.objectContaining({ severity: "warning", file: "input.js", message })]);
    useLibraryStore(undefined);
    await yieldToRpc();
    expect(result.binary).toEqual((await compile(source, options)).binary);
    expect((await runWasiModule(result.binary)).out).toBe("a/b\n");
  });

  it("ends as Node's `process` says, with what it has printed", async () => {
    const binary = await build(`import process from "node:process";
      process.on("exit", (code) => console.log("exit", code));
      process.exitCode = 3; console.log("printed");`);
    expect(await runWasiModule(binary)).toEqual({ out: "printed\nexit 3\n", err: "", status: 3 });
  });

  it("ends with an error that nobody catches, with and without Node's `process`", async () => {
    const plain = await build(`import { sep } from "node:path"; console.log(sep); throw new TypeError("boom");`);
    expect(await runWasiModule(plain)).toMatchObject({
      out: "/\n",
      err: expect.stringMatching(/TypeError: boom/),
      status: 1,
    });
    const own =
      await build(`import process from "node:process"; process.on("exit", (code) => console.log("exit", code));
      setTimeout(() => { throw new TypeError("boom"); });`);
    expect(await runWasiModule(own)).toMatchObject({
      out: "exit 1\n",
      err: expect.stringMatching(/TypeError: boom/),
      status: 1,
    });
  });

  it("is not on it where a test may put a clock in place of `Date`, or a script of `node:vm` has its own realm", () => {
    const onLibrary = (text: string) =>
      joinNodeModules(
        { files: { "a.js": text } },
        { provided: () => undefined, compiledLibrary: () => ({}) as CompiledLibrary },
      ).onCompiledLibrary;
    expect(onLibrary(`import { mock } from "node:test"; mock.timers.enable();`)).toBeUndefined();
    expect(onLibrary(`import { test } from "node:test"; test("a", () => {});`)).toMatchObject({ setsUpProcess: true });
    expect(onLibrary(`import { sep } from "node:path"; const timers = 1;`)).toMatchObject({ setsUpProcess: false });
    const vm = `import { sep } from "node:path"; import vm from "node:vm";`;
    expect(onLibrary(`${vm} vm.runInNewContext("[1]");`)).toBeUndefined();
  });

  it.each<CompileOptions>([{ hideTime: true }, { libraryLink: "whole-program" }])(
    "asks for no library with %o",
    async (options) => {
      const binary = await build(`import { sep } from "node:path"; console.log(sep);`, options);
      expect(questions).toEqual([]);
      expect(await runWasiModule(binary)).toEqual({ out: "/\n", err: "", status: 0 });
    },
  );

  it("asks for none where js2's own `process` and `fs` are enough", async () => {
    const binary = await build(`import { writeSync } from "node:fs"; writeSync(1, "own\\n");`);
    expect(questions).toEqual([]);
    expect((await runWasiModule(binary)).out).toBe("own\n");
  });

  it("does not go on a library that asks another host", async () => {
    const { errors } = await compileOnLibrary("1;", decodeLibrary(compiled));
    const message = expect.stringContaining("asks no host, and the compiled library the system") as string;
    expect(errors).toEqual([expect.objectContaining({ message })]);
  });
});
