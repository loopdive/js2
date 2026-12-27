// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9862) A program can carry js2's compiled libraries, import them from a file of their own, or be compiled whole. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyOptimize } from "../src/compiler.js";
import { WEB_IMAGE } from "../src/compiler/library-image.js";
import { compile, type CompileOptions, type CompileResult } from "../src/index.js";
import { optimizedLibrary, useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { buildCompiledImports, instantiateBesideLibrary, wrapCompiledExports } from "../src/runtime.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { instantiateProject } from "./helpers/instantiate-project.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";
import { storedLibrary } from "./helpers/stored-library.js";

const checksItself = preparedValidationEnabled();
const directory = mkdtempSync(join(tmpdir(), "js2-library-link-"));
const asked: string[] = [];
beforeAll(async () => {
  setPreparedValidation(false);
  const compiled = await storedLibrary(WEB_IMAGE.text, "mjs", { asksHost: true });
  const read = (text: string) => {
    asked.push(text);
    return compiled;
  };
  useLibraryStore({ read, write: () => expect.unreachable("a build of the library") });
}, 400_000);
beforeEach(() => {
  asked.length = 0;
});
afterAll(() => {
  useLibraryStore(undefined);
  setPreparedValidation(checksItself);
  rmSync(directory, { recursive: true });
});

async function build(source: string, options: CompileOptions): Promise<CompileResult> {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const result = await compile(source, { ir: true, fileName: "input.js", target: "standalone", ...options });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result;
}

const importsOf = (result: CompileResult) =>
  buildCompiledImports(result, { dateNow: Date.now }) as unknown as WebAssembly.Imports;

const PROGRAM = `const url = new URL("../b?q=1#h", "https://x.example/a/c");
const seen = new Map([[url.href, [1, 2]]]);
console.log(seen, url.searchParams.get("q"));
console.log(crypto.randomUUID().length, crypto.randomUUID() !== crypto.randomUUID());
try { null.x; } catch (error) { console.log(error instanceof TypeError); }
setTimeout(() => console.log("late", performance.now() > 0, Date.now() > 1e12), 5);
export function greet(name) { return { text: "hello " + name, at: [url.host] }; }`;
const PRINTED = `Map(1) { 'https://x.example/b?q=1#h' => [ 1, 2 ] } 1\n36 true\ntrue\nlate true true\n`;

describe("libraryLink", { timeout: 240_000 }, () => {
  it.each(["static", "dynamic"] as const)("gives the same program: %s", async (libraryLink) => {
    const result = await build(PROGRAM, { libraryLink });
    expect(asked).toEqual([WEB_IMAGE.text]);
    expect(result.libraryModule !== undefined).toBe(libraryLink === "dynamic");
    const { instance } = await instantiateProject(result, importsOf(result));
    await vi.waitFor(() => expect(stdoutOf(instance.exports)).toBe(PRINTED), 5_000);
    const { greet } = wrapCompiledExports(result, instance) as { greet(name: string): unknown };
    expect(greet("you")).toEqual({ text: "hello you", at: ["x.example"] });
  });

  // (#10178) The optimizer changes no type that the two modules share. Optimizing the library too takes two minutes.
  it("links an optimized program", async () => {
    const options = { libraryLink: "dynamic", target: "standalone", optimize: 3 } as const;
    const result = await applyOptimize(await build(PROGRAM, { ...options, optimize: false }), options);
    expect(result.errors).toEqual([]);
    const { instance } = await instantiateProject(result, importsOf(result));
    await vi.waitFor(() => expect(stdoutOf(instance.exports)).toBe(PRINTED), 5_000);
  });

  it("shares one library between programs, and none of its state", async () => {
    const first = await build(
      `Array.prototype.last = () => "changed"; new Headers(); console.log([].last(), Date.now() > 1);`,
      { libraryLink: "dynamic" },
    );
    const second = await build(`new Headers(); console.log(typeof [].last);`, { libraryLink: "dynamic" });
    expect(second.libraryModule!.name).toBe(first.libraryModule!.name);
    expect(Buffer.compare(second.libraryModule!.binary, first.libraryModule!.binary)).toBe(0);
    // A program names only what it uses, and holds only its own code.
    expect(second.binary.length).toBeLessThan(first.libraryModule!.binary.length / 15);
    const imports = importsOf(first);
    expect(stdoutOf((await instantiateProject(first, imports)).instance.exports)).toBe("changed true\n");
    expect(stdoutOf((await instantiateProject(second, imports)).instance.exports)).toBe("undefined\n");
    // A program that is started again starts with new built-ins too, and one that asks for the time gets it or no start.
    for (let run = 0; run < 2; run++) {
      const { instance } = await WebAssembly.instantiate(second.binary as BufferSource, second.importObject);
      expect(stdoutOf(instance.exports)).toBe("undefined\n");
    }
    await expect(instantiateProject(first, { env: {} })).rejects.toThrow("__date_now");
  });

  it("compiles whole where asked to, and says so where dynamic is not possible", async () => {
    const whole = await build(`console.log({ a: 1 });`, { libraryLink: "whole-program" });
    expect(whole.libraryModule).toBeUndefined();
    const none = await build(`export const add = (a, b) => a + b;`, { libraryLink: "dynamic" });
    expect(none.libraryModule).toBeUndefined();
    expect(none.errors.map(({ message }) => message)).toEqual([expect.stringContaining("This program is one file")]);
    expect(asked).toEqual([]);
  });

  it("starts through the generated helper, which needs both files", async () => {
    const { binary, libraryModule, importsHelper } = await build(`new Headers(); console.log("on", [1]);`, {
      libraryLink: "dynamic",
    });
    const file = join(directory, "program.imports.mjs");
    const runtime = join(import.meta.dirname, "../src/runtime.ts");
    writeFileSync(file, importsHelper.replaceAll('"@loopdive/js2/runtime"', JSON.stringify(runtime)));
    const { instantiateBytes, instantiateFromResponse, instantiateFromUrl } = await import(/* @vite-ignore */ file);
    const { instance } = await instantiateBytes(binary, {}, { libraryModule: libraryModule!.binary });
    expect(stdoutOf(instance.exports)).toBe("on [ 1 ]\n");
    await expect(instantiateBytes(binary)).rejects.toThrow(`${libraryModule!.name}.wasm as options.libraryModule`);
    await expect(instantiateFromResponse(new Response(binary as BodyInit))).rejects.toThrow("options.libraryModule");

    const served = new Map([
      ["https://x.example/app/program.wasm", binary],
      [`https://x.example/app/${libraryModule!.name}.wasm`, libraryModule!.binary],
    ]);
    vi.stubGlobal("fetch", async (url: string | URL) => {
      const bytes = served.get(String(url));
      const response = new Response(bytes as BodyInit, { status: bytes ? 200 : 404 });
      return Object.defineProperty(response, "url", { value: String(url) });
    });
    try {
      const fromUrl = await instantiateFromUrl("https://x.example/app/program.wasm");
      expect(stdoutOf(fromUrl.instance.exports)).toBe("on [ 1 ]\n");
      served.delete(`https://x.example/app/${libraryModule!.name}.wasm`);
      await expect(instantiateFromUrl("https://x.example/app/program.wasm")).rejects.toThrow("status 404");
    } finally {
      vi.unstubAllGlobals();
    }
    await expect(
      instantiateBesideLibrary(
        binary as BufferSource,
        libraryModule!.binary as BufferSource,
        "js2-library-other",
        {},
        [],
      ),
    ).rejects.toThrow();
  });
});

it("optimizes a library once", async () => {
  const kept = new Map<string, Uint8Array>();
  useLibraryStore({ read: (text) => kept.get(text), write: (text, compiled) => void kept.set(text, compiled) });
  const { binary } = await compile(`export function twice(x: number): number { return x + x; }`, { ir: true });
  const library = { name: "js2-library-test", binary };
  const first = await optimizedLibrary(library, { level: 1 });
  expect(kept.size).toBe(1);
  kept.set([...kept.keys()][0]!, Uint8Array.of(1));
  expect((await optimizedLibrary(library, { level: 1 })).library).toEqual({ ...library, binary: Uint8Array.of(1) });
  expect((await optimizedLibrary(library, { level: 2 })).library.binary.length).toBe(first.library.binary.length);
});
