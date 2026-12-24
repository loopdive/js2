// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9142) `ir: true` honours each compile option or refuses it by name. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectPropertyReadProfile, compile, type CompileOptions, type CompileResult } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: any[]) => any>;

const SOURCE = "export function f(a: number): number { return a + 1; }";
const TARGETS = ["standalone", "linear"] as const;

/** Values that ask for something the IR path lacks. The cast lets in the ones that the types already forbid. */
const REFUSED = {
  abi: "c",
  hostBridge: "always",
  wit: true,
  link: ["node:fs"],
  exceptionKindExport: true,
  testRuntime: true,
  allocator: "arena-reset",
  linearHeapAllocator: "malloc-v1",
  linearExternImports: [{ module: "c", name: "g", params: [], result: null }],
  linearImportMemory: { module: "c", name: "memory" },
  linearLinkedHeap: { mallocImport: "malloc" },
  standaloneGlobalThisImport: { module: "realm", name: "global" },
  standaloneScriptVarBindings: true,
  standaloneAllocationOwnerExport: "owns",
  standaloneMicrotaskNotifyImport: { module: "realm", name: "notify" },
  packageLinking: "separate",
  strictJsSyntax: true,
  safe: true,
  hardened: true,
  tsconfig: "tsconfig.json",
  scriptGoal: true,
  entryScriptGoal: true,
  inferModuleStrictArguments: false,
  utf8Storage: true,
  sourceMap: true,
  experimentalIR: false,
  directEval: "reified-host",
  allowFs: true,
  standalone: true,
  wasi: true,
  externNativeTypes: true,
  externImportModule: "c",
  importMemory: { module: "c" },
  linkedPackageBindings: new Map(),
  runtimeProvider: true,
  canonicalRuntimeTypes: true,
  sharedExceptionTag: true,
  exportsConsumedByWasm: true,
};

const DEFAULTS: CompileOptions = {
  abi: "default",
  allocator: "bump",
  linearHeapAllocator: "bump",
  linearExternImports: [],
  linearImportMemory: undefined,
  link: [],
  hostBridge: "auto",
  packageLinking: true,
  wit: false,
  sourceMap: false,
  utf8Storage: false,
  safe: false,
  hardened: false,
  tsconfig: false,
  scriptGoal: false,
  inferModuleStrictArguments: true,
  experimentalIR: true,
  directEval: "legacy",
  semanticProviders: "native-first",
  nativeStrings: true,
  deferTopLevelInit: false,
  omitFunctionSource: false,
  emitWat: true,
  validate: true,
};

function start(result: CompileResult): { api: Api; instance: WebAssembly.Instance } {
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
  return { api: wrapCompiledExports(result, instance) as Api, instance };
}

function cli(...flags: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "js2-9142-"));
  const input = join(directory, "add.ts");
  writeFileSync(input, SOURCE);
  const args = ["--import", "tsx", resolve("src/cli.ts"), input, "--ir", "-o", directory, ...flags];
  const { status, stderr } = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { status, stderr, written: readdirSync(directory) };
}

describe("#9142 compile options on the IR path", () => {
  it.each(Object.entries(REFUSED))("refuses %s", async (name, value) => {
    for (const target of TARGETS) {
      const result = await compile(SOURCE, { target, ir: true, [name]: value } as CompileOptions);
      expect(result.success).toBe(false);
      expect(result.binary.length).toBe(0);
      expect(result.errors.map(({ message }) => message)).toEqual([
        expect.stringMatching(new RegExp(`^The IR path does not support the option '${name}'.* yet\\. (Leave|Use) `)),
      ]);
    }
  });

  it("names every refused option, with its value", async () => {
    const { errors } = await compile(SOURCE, { ir: true, target: "linear", abi: "c", allocator: "arena-reset" });
    expect(errors.map(({ message }) => message)).toEqual([
      expect.stringContaining("'abi' with the value \"c\""),
      expect.stringContaining("'allocator' with the value \"arena-reset\""),
    ]);
  });

  it.each(TARGETS)("takes the defaults given explicitly: %s", async (target) => {
    const plain = await compile(SOURCE, { ir: true, target });
    const explicit = await compile(SOURCE, { ...DEFAULTS, ir: true, target });
    expect(explicit.errors).toEqual([]);
    expect(Buffer.from(explicit.binary).equals(Buffer.from(plain.binary))).toBe(true);
    expect(start(explicit).api.f!(2)).toBe(3);
  });

  it.each(TARGETS)(
    "honours deferTopLevelInit, omitFunctionSource and the WAT options: %s",
    async (target) => {
      const source = 'let n = "a"; n += "b"; export function f(s: string): string { return s + n + f; }';
      const result = await compile(source, {
        ir: true,
        target,
        deferTopLevelInit: true,
        omitFunctionSource: true,
        emitWat: false,
      });
      expect(result.wat).toBe("");
      const { api, instance } = start(result);
      (instance.exports as Api).__module_init!();
      expect(api.f!("x")).toBe("xabfunction () { [native code] }");
    },
    60_000,
  );

  it.each(TARGETS)(
    "honours propertyReadProfiling: %s",
    async (target) => {
      const source =
        "export function f(n: number): number { const o = { v: 1 }; let s = 0; for (let i = 0; i < n; i++) s += o.v; return s; }";
      const training = start(
        await compile(source, { ir: true, target, propertyReadProfiling: { mode: "instrument" } }),
      );
      expect(training.api.f!(5)).toBe(5);
      const profile = collectPropertyReadProfile(training.instance);
      const { api } = start(
        await compile(source, { ir: true, target, propertyReadProfiling: { mode: "use", profile } }),
      );
      expect(api.f!(5)).toBe(5);
    },
    60_000,
  );

  it.each(["export function f(a) { return 1 +; }", "export function f(a) { let b; let b; }"])(
    "honours enforceJsEarlyErrors: %s",
    async (source) => {
      const result = await compile(source, { ir: true, fileName: "a.js", enforceJsEarlyErrors: true });
      expect(result.success).toBe(false);
      expect(result.errors).toContainEqual(expect.objectContaining({ severity: "error", line: 1 }));
    },
  );

  it.each(["nativeStrings", "semanticProviders"])("leaves %s to the check of the ordinary path", async (name) => {
    const options = { [name]: name === "nativeStrings" ? false : "host-assisted" } as CompileOptions;
    const message = await compile(SOURCE, options).then(undefined, (error: Error) => error.message);
    expect(message).toEqual(expect.any(String));
    await expect(compile(SOURCE, { ...options, ir: true })).rejects.toThrow(message as string);
  });

  it.each([
    ["allocator", ["--target", "linear", "--allocator", "arena-reset"]],
    ["packageLinking", ["--package-linking", "separate"]],
  ])(
    "refuses %s on the command line",
    (name, flags) => {
      const { status, stderr, written } = cli(...flags);
      expect(status).toBe(1);
      expect(stderr).toContain(`does not support the option '${name}'`);
      expect(written).toEqual(["add.ts"]);
    },
    60_000,
  );

  it("takes a default flag on the command line", () => {
    const { status, stderr, written } = cli("--target", "linear", "--allocator", "bump", "--no-optimize");
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(written).toContain("add.wasm");
  }, 60_000);
});
