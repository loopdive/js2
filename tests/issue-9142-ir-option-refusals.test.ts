// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9142) `ir: true` honours each compile option or refuses it by name. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectPropertyReadProfile, compile, type CompileOptions, type CompileResult } from "../src/index.js";
import { OPTION_RULES } from "../src/ir-option/options.js";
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
  environment: "wasi",
  exceptionKindExport: true,
  hostServices: true,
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
  trackIrOutcomes: true,
  externNativeTypes: true,
  externImportModule: "c",
  importMemory: { module: "c" },
  linkedPackageBindings: new Map(),
  runtimeProvider: true,
  canonicalRuntimeTypes: true,
  sharedExceptionTag: true,
  exportsConsumedByWasm: true,
};

/** A value other than the default for every option that the table says has no effect. */
const NO_EFFECT: CompileOptions = {
  strictNoHostImports: true,
  runtimeEvalProvider: false,
  packageCacheDir: "cache",
  allowedGlobals: ["document"],
  allowedExternMembers: { Element: ["textContent"] },
  entryDeclarations: "export function f(a: number): number;",
  sourceMapUrl: "a.map",
  moduleName: "other.ts",
  disableIrFirst: true,
  fast: true,
  simd: true,
  honestAnyBoxing: true,
  unionAnyRep: false,
  useUsageInfer: false,
  oracleBackend: "inhouse",
  tag5ValueEqClassifier: false,
  fastStrictEq: false,
  undefinedSingleton: false,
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
  trackIrOutcomes: false,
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

  it("has a sample of every refused option and of every one without effect", () => {
    const names = (kind: (rule: unknown) => boolean) =>
      Object.entries(OPTION_RULES).flatMap(([name, rule]) => (kind(rule) ? [name] : []));
    expect(Object.keys(REFUSED).sort()).toEqual(names((rule) => typeof rule === "object").sort());
    expect(Object.keys(NO_EFFECT).sort()).toEqual(names((rule) => rule === "no effect").sort());
  });

  describe("options without effect, on the ordinary path too", () => {
    // A warning, an error that does not stop the compile, a use of Node's globals and top-level code.
    const source = `const env = process.env.X; let seen: string[] = [];
export function f(a: number): number { seen.push("a"); return a + seen.length + nope(); }
export function g(o: any, s: string): string { return s + o.x + (o === s); }
function nope(): number { switch (1 as 1 | 2) { case 3: return 1; } return 0; }`;
    /** What a caller sees of a compile, but for the bytes and their WAT. */
    const seen = async (options: CompileOptions) => {
      const result = await compile(source, options);
      expect(result.success).toBe(true);
      const module = new WebAssembly.Module(result.binary as BufferSource);
      return {
        fields: Object.keys(result).filter((key) => key !== "importObject" && result[key as keyof CompileResult]),
        messages: result.errors.map(({ file: _, ...rest }) => rest),
        files: [...new Set(result.errors.map(({ file }) => file))],
        exports: WebAssembly.Module.exports(module),
        imports: WebAssembly.Module.imports(module),
        dts: result.dts,
      };
    };

    it.each(Object.entries(NO_EFFECT))(
      "%s",
      async (name, value) => {
        const plain = await seen({});
        expect(plain.messages.length).toBeGreaterThan(1);
        // The two known differences: the file's name in messages, and the list of what `disableIrFirst` turns off.
        const known: Record<string, object> = {
          moduleName: { files: [value] },
          disableIrFirst: { fields: plain.fields.filter((field) => field !== "irFirstSkipped") },
        };
        expect(await seen({ [name]: value })).toEqual({ ...plain, ...known[name] });
      },
      30_000,
    );

    it("gives the same module with all of them on the IR path", async () => {
      const plain = await compile(source, { ir: true });
      const all = await compile(source, { ...NO_EFFECT, ir: true });
      expect(all.errors).toEqual(plain.errors);
      expect(Object.keys(all)).toEqual(Object.keys(plain));
      expect(Buffer.from(all.binary).equals(Buffer.from(plain.binary))).toBe(true);
    }, 60_000);
  });

  it("honours emulateNode: the types of Node's globals", async () => {
    const source = "const n: number = process.env.X; export function f() { return n; }";
    for (const ir of [false, true]) {
      expect((await compile(source, { ir })).success).toBe(true);
      const { success, errors } = await compile(source, { ir, emulateNode: true });
      expect(success).toBe(false);
      expect(errors).toMatchObject([{ code: 2322, severity: "error" }]);
    }
  }, 60_000);

  it.each<[string, unknown]>([
    ["nativeStrings", false],
    ["semanticProviders", "host-assisted"],
    ["hostAccelerators", ["string"]],
    ["directEval", "reified-host"],
    ["allowFs", true],
    ["standalone", true],
    ["wasi", true],
  ])("rejects the removed value of %s as the ordinary path does", async (name, value) => {
    const options = { [name]: value } as CompileOptions;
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
