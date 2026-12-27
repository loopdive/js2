// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9915) One call of `compile` gives a WASI command for WasmGC, for linear memory and for a native program. Each has
// to be what a compile of its own gives, also where linear memory takes steps that WasmGC has no use for.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";

const PROGRAMS = {
  "text and objects": `
    const words = new Map([["a", 1], ["b", 2]]);
    console.log([...words.keys()].join().toUpperCase() + String(words.get("b")));`,
  "a loop that linear memory calculates in wide vectors": `
    function main() {
      const n = 2000, a = new Float64Array(n), b = new Float64Array(n), c = new Float64Array(n);
      for (let i = 0; i < n; i++) { a[i] = i; b[i] = i * 2; }
      for (let r = 0; r < 100; r++) for (let i = 0; i < n; i++) c[i] = a[i] * 2 + b[i];
      return c[5];
    }
    console.log(String(main()));`,
  "an object that lives only within a call": `
    class Pair { constructor(a, b) { this.a = a; this.b = b; } sum() { return this.a + this.b; } }
    function add(a, b) { return new Pair(a, b).sum(); }
    let total = 0; for (let i = 0; i < 100; i++) total = add(total, i);
    console.log(total);`,
};

const OPTIONS: CompileOptions = { ir: true, emitWat: false, skipSemanticDiagnostics: true, fileName: "program.js" };
const bytes = async (source: string, options: CompileOptions) => {
  const result = await compile(source, { ...OPTIONS, ...options });
  expect(result.errors).toEqual([]);
  return Buffer.from(result.binary);
};

describe("#9915 besideNative", { timeout: 240_000 }, () => {
  it.each(Object.entries(PROGRAMS))("gives what three compiles give: %s", async (_name, source) => {
    const all = await compile(source, { ...OPTIONS, target: "wasi", besideLinear: true, besideNative: true });
    expect([...all.errors, ...all.linear!.errors, ...all.native!.errors]).toEqual([]);
    const linear = { target: "linear", environment: "wasi" } as const;
    expect(Buffer.from(all.binary).equals(await bytes(source, { target: "wasi" }))).toBe(true);
    expect(Buffer.from(all.linear!.binary).equals(await bytes(source, linear))).toBe(true);
    expect(Buffer.from(all.native!.binary).equals(await bytes(source, { ...linear, laneWidth: "open" }))).toBe(true);
    // Only 128-bit vectors make the program for linear memory another one than that of a native program.
    expect(Buffer.from(all.linear!.binary).equals(all.native!.binary)).toBe(!source.includes("Float64Array"));
  });

  it("finds the searches that linear memory makes faster, also in a compact build", async () => {
    const source = `
      const data = new Int32Array(100);
      function fill(usual) { for (let i = 0; i < 100; i++) data[i] = i % 9 === 0 ? i : usual; }
      function find(from, to, value) {
        let i = from | 0; const n = to | 0; const key = value | 0;
        while (i < n && data[i] < key) i++;
        return i;
      }
      export function run() { fill(5); return find(data[1], data[2] * 12, data[4]) + find(0, 130, 50); }`;
    const options = { hostBridge: "off", prefer: "compact", optimize: false } as const;
    const all = await compile(source, { ...OPTIONS, ...options, besideLinear: true });
    const own = await bytes(source, { ...options, target: "linear" });
    expect(Buffer.from(all.linear!.binary).equals(own)).toBe(true);
  });

  it("refuses strings of the engine, which linear memory cannot hold", async () => {
    const result = await compile("1;", { ...OPTIONS, target: "wasi", besideNative: true, jsStringBuiltins: true });
    expect(result.errors.map(({ message }) => message).join()).toContain("'jsStringBuiltins' with linear memory");
  });

  it("refuses another target than wasi, and the direct path", async () => {
    const standalone = await compile("1;", { ir: true, besideNative: true });
    expect(standalone.errors.map(({ message }) => message).join()).toContain("'besideNative' with target");
    await expect(compile("1;", { ir: false, besideNative: true })).rejects.toThrow("needs the IR path");
  });
});

describe("#9915 --beside-native", { timeout: 240_000 }, () => {
  const run = (file: string, args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = execFile(file, args, (_error, stdout, stderr) => done({ status: child.exitCode, stdout, stderr }));
    });
  /** Runs the command line on a small program, and then the program of its name. */
  async function build(...options: string[]) {
    const folder = mkdtempSync(join(tmpdir(), "beside-native-"));
    try {
      writeFileSync(join(folder, "app.js"), "console.log('a'.toUpperCase());\n");
      const command = [
        "--import",
        "tsx",
        resolve("src/cli.ts"),
        join(folder, "app.js"),
        "--ir",
        "-o",
        folder,
        ...options,
      ];
      const { status, stderr } = await run(process.execPath, command);
      const { stdout } = await run(join(folder, "app"), []);
      return { status, stderr, stdout };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  const WASI = ["--target", "wasi", "--beside-native"];

  it.runIf(process.platform === "linux" && process.arch === "x64")(
    "builds a program for the named processor",
    async () => {
      const { status, stdout, stderr } = await build(...WASI, "--native-cpu", "x86-64");
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: "A\n", stderr: "" });
    },
  );

  it.each([
    ["requires --target wasi", ["--beside-native"]],
    ["cannot be combined with --native-webgpu", [...WASI, "--native-webgpu=folder"]],
    ["cannot be combined with --wat", [...WASI, "--wat"]],
  ])("says that it %s", async (reason, options) => {
    const { status, stderr } = await build(...options);
    expect(status).toBe(1);
    expect(stderr).toContain(`--beside-native ${reason}`);
  });
});
