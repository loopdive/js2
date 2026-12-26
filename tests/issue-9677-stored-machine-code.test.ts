// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9677) `js2 --cache`: the next run of a program starts with the machine code of the first. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { openProgramCache } from "../src/run/program-cache.js";
import { withStoredMachineCode } from "../src/run/stored-machine-code.js";

const directory = mkdtempSync(join(tmpdir(), "js2-machine-code-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
afterEach(() => vi.unstubAllGlobals());

const EMPTY = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
/** The same module with a custom section named "a". */
const OTHER = Uint8Array.of(...EMPTY, 0, 2, 1, 97);

describe("#9677 stored machine code", () => {
  it("stores it after the first run of a module and offers it to V8 before the next", async () => {
    const offered: [Uint8Array, string][] = [];
    const serialize = vi.fn(() => Buffer.from("code"));
    const offer = (binary: Uint8Array, code: Uint8Array) => void offered.push([binary, Buffer.from(code).toString()]);
    const load = withStoredMachineCode({ serialize, offer }, openProgramCache(join(directory, "cache")));
    const streamed = new WebAssembly.Module(EMPTY);
    vi.stubGlobal("WebAssembly", { Module: WebAssembly.Module, compileStreaming: async () => streamed });

    const first = await load(EMPTY);
    expect(serialize).not.toHaveBeenCalled();
    first.finished!();
    expect(serialize).toHaveBeenCalledWith(first.module);
    expect(offered).toEqual([]);

    const second = await load(EMPTY);
    expect(second).toEqual({ module: streamed });
    expect(offered).toEqual([[EMPTY, "code"]]);

    expect((await load(OTHER)).finished).toBeDefined();
    expect(offered).toHaveLength(1);
  });

  it("offers no damaged code, in which V8 would crash, and stores none where V8 optimized nothing", async () => {
    const folder = join(directory, "damaged");
    const offer = vi.fn();
    const store = async (code: string) => {
      const load = withStoredMachineCode({ serialize: () => Buffer.from(code), offer }, openProgramCache(folder));
      (await load(EMPTY)).finished!();
    };
    await store("");
    expect(readdirSync(folder)).toEqual([]);

    await store("code");
    const [file] = readdirSync(folder).map((name) => join(folder, name));
    const bytes = readFileSync(file!);
    bytes[bytes.length - 1]! ^= 1;
    for (const damaged of [bytes, bytes.subarray(0, 40), Buffer.alloc(0)]) {
      writeFileSync(file!, damaged);
      await store("code");
    }
    expect(offer).not.toHaveBeenCalled();
  });
});
