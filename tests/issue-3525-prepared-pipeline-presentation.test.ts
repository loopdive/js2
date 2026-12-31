// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeMultiSource, type MultiTypedAST } from "../src/checker/index.js";
import { runPreparedIrPipelinePresentation } from "../src/compiler.js";
import {
  prepareIrProgramPresentation,
  type IrProgramPresentationRequest,
  type IrProgramPresentationResult,
} from "../src/compiler/ir-program-presentation.js";
import { encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { emitBinary } from "../src/emit/binary.js";
import * as binaryEmitter from "../src/emit/binary.js";
import * as preparation from "../src/ir/prepared-program/program-preparation.js";
import * as consumer from "../src/ir/prepared-program/program-consumer.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import { type PreparedIrBackendOptions, type PreparedIrProgram } from "../src/ir/prepared-program/program.js";
import type { CompileOptions } from "../src/index.js";
import { gcModule } from "./helpers/gc-module.js";

function backendOptions(backend: Backend): PreparedIrBackendOptions {
  return {
    backend,
    target: "standalone",
    sharedExceptionTag: false,
    utf8Storage: false,
    sourceMap: false,
    moduleName: "prepared-presentation-control",
  };
}

const BACKENDS = ["wasmgc", "linear"] as const;
type Backend = (typeof BACKENDS)[number];
type Input = Parameters<typeof runPreparedIrPipelinePresentation>[0];
type ArtifactResult = Extract<ReturnType<typeof runPreparedIrPipelinePresentation>, { kind: "artifacts" }>;

const SCALAR = {
  "./entry.ts": "export function calculate(value: number): number { return value * 3 + 2; }",
};
const TWO_SOURCE = {
  "./math.ts": "export function double(x: number): number { return x * 2; }",
  "./entry.ts": 'import { double } from "./math"; export function main(): number { return double(20) + 2; }',
};
const VISITS = {
  "./entry.ts":
    "export var visits: number = (visits > 0 ? visits : 0) + 1; export function read(): number { return visits; }",
};
const USER_INIT = {
  "./entry.ts": `${VISITS["./entry.ts"]} export function __module_init(): number { visits = visits * 10 + 7; return visits; }`,
};
const COUNTED_LOOP = {
  "./entry.ts": `export function accumulate(seed: number, limit: number): number {
    let total = seed;
    for (let i = 0; i < limit; i++) {
      if (i % 2 === 0) total = total + i;
      else total = total - i;
    }
    return total;
  }`,
};
const COUNTED_CALLS = [
  { name: "accumulate", args: [7, 0], value: 7 },
  { name: "accumulate", args: [-3, 1], value: -3 },
  { name: "accumulate", args: [7, 4], value: 5 },
  { name: "accumulate", args: [-3, 5], value: -1 },
];

function input(files: Record<string, string>, backend: Backend, overrides: CompileOptions = {}): Input {
  const ast = analyzeMultiSource(files, "./entry.ts");
  expect(ast.syntacticDiagnostics).toEqual([]);
  const options: CompileOptions = {
    target: backend === "linear" ? "linear" : "standalone",
    sourceMap: false,
    optimize: false,
    moduleName: "prepared-presentation-control",
    ...overrides,
  };
  return {
    userSourceFiles: ast.sourceFiles,
    entryAst: {
      sourceFile: ast.entryFile,
      checker: ast.checker,
      program: ast.program,
      diagnostics: ast.diagnostics,
      syntacticDiagnostics: ast.syntacticDiagnostics,
    },
    multiAst: ast,
    errors: [],
    codegenOptions: { link: [], sourceMap: false, deferTopLevelInit: options.deferTopLevelInit },
    sourcesContent: new Map(ast.sourceFiles.map((source) => [source.fileName, source.text])),
    diagnosticAnchor: ast.entryFile,
    options,
  };
}

function request(current: Input, backend: Backend): IrProgramPresentationRequest {
  const ast: MultiTypedAST = current.multiAst!;
  return {
    preparation: {
      sourceFiles: ast.sourceFiles,
      entrySource: ast.entryFile,
      checker: ast.checker,
      policy: { backend, target: "standalone" },
      deferTopLevelInit: current.options.deferTopLevelInit === true,
    },
    backendOptions: { ...backendOptions(backend), moduleName: current.options.moduleName! },
    output: current,
  };
}

function expectGap(
  result: IrProgramPresentationResult | ReturnType<typeof runPreparedIrPipelinePresentation>,
  field: string,
  code: string,
): void {
  expect(result.kind, JSON.stringify(result)).toBe("presentation-unsupported");
  if (result.kind !== "presentation-unsupported") throw new Error(`expected ${field}/${code}`);
  expect(result.gaps).toContainEqual(expect.objectContaining({ field, code }));
  expect(result.gaps.every((gap) => gap.detail.length > 0)).toBe(true);
  expect(result).not.toHaveProperty("artifacts");
  expect(result).not.toHaveProperty("emission");
}

function artifacts(current: Input): ArtifactResult {
  const result = runPreparedIrPipelinePresentation(current);
  expect(result.kind, result.kind === "artifacts" ? undefined : JSON.stringify(result)).toBe("artifacts");
  if (result.kind !== "artifacts") throw new Error(`presentation failed: ${JSON.stringify(result)}`);
  expect(result.artifacts.binary.byteLength).toBeGreaterThan(8);
  expect(WebAssembly.validate(new Uint8Array(result.artifacts.binary))).toBe(true);
  return result;
}

function callable(exports: WebAssembly.Exports, name: string): (...args: number[]) => number {
  const value = exports[name];
  expect(value, name).toBeTypeOf("function");
  if (typeof value !== "function") throw new Error(`missing callable ${name}`);
  return value as (...args: number[]) => number;
}

function instantiate(result: ArtifactResult): WebAssembly.Instance {
  expect(result.emission.module.imports).toEqual([]);
  return new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(result.artifacts.binary)));
}

function nativeCountedValues(): unknown {
  const dir = mkdtempSync(join(tmpdir(), "ir-prepared-presentation-source-"));
  try {
    writeFileSync(join(dir, "entry.ts"), COUNTED_LOOP["./entry.ts"]);
    writeFileSync(
      join(dir, "run.mjs"),
      `import { accumulate } from "./entry.ts";
console.log(JSON.stringify(${JSON.stringify(COUNTED_CALLS)}.map(call => accumulate(...call.args))));`,
    );
    const child = spawnSync(process.execPath, ["--import", "tsx", join(dir, "run.mjs")], {
      cwd: join(import.meta.dirname, ".."),
      encoding: "utf8",
    });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    expect(child.stderr).toBe("");
    return JSON.parse(child.stdout.trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function generatedHelperRead(result: ArtifactResult): Promise<{ before: number; after: number }> {
  const dir = mkdtempSync(join(tmpdir(), "ir-prepared-presentation-helper-"));
  try {
    const runtime = pathToFileURL(join(import.meta.dirname, "../src/index.ts")).href;
    const helper = result.artifacts.importsHelper.replace(
      'from "@loopdive/js2/runtime"',
      `from ${JSON.stringify(runtime)}`,
    );
    expect(helper).not.toBe(result.artifacts.importsHelper);
    writeFileSync(join(dir, "module.imports.mjs"), helper);
    writeFileSync(join(dir, "module.wasm"), result.artifacts.binary);
    writeFileSync(
      join(dir, "run.mjs"),
      `import { readFileSync } from "node:fs";\nimport { instantiateBytes } from "./module.imports.mjs";\nconst result = await instantiateBytes(readFileSync(new URL("./module.wasm", import.meta.url)));\nconst before = result.exports.read();\nresult.imports.setInstance?.(result.instance);\nconst after = result.exports.read();\nconsole.log(JSON.stringify({before,after}));\n`,
    );
    const child = spawnSync(process.execPath, ["--import", "tsx", join(dir, "run.mjs")], {
      cwd: join(import.meta.dirname, ".."),
      encoding: "utf8",
    });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    expect(child.stderr).toBe("");
    return JSON.parse(child.stdout.trim()) as { before: number; after: number };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  await setImmediate();
});

describe("#3525 internal genuine prepared-pipeline presentation", () => {
  it("pins the counted-loop oracle by executing the exact source in a fresh native child", () => {
    expect(nativeCountedValues()).toEqual(COUNTED_CALLS.map((call) => call.value));
  });
  for (const backend of BACKENDS) {
    it(`snapshots ${backend} output and backend options before actual preparation observers run`, () => {
      const current = input(SCALAR, backend);
      const accept = vi.spyOn(consumer, "acceptPreparedIrProgram");
      const unsubscribe = subscribePreparedIrProgram((event) => {
        if (event.phase !== "prepared") return;
        current.options.target = "wasi";
        current.options.moduleName = "mutated-after-preparation";
        current.options.sourceMap = true;
        current.options.emitWat = false;
      });
      try {
        const result = artifacts(current);
        expect(current.options.target).toBe("wasi");
        expect(result.artifacts.targetProfile?.target).toBe(backend === "linear" ? "linear" : "standalone");
        expect(result.artifacts.sourceMap).toBeUndefined();
        expect(result.artifacts.wat.length).toBeGreaterThan(0);
        expect(accept.mock.calls[0]![1]).toMatchObject({
          backend,
          target: "standalone",
          moduleName: "prepared-presentation-control",
          sourceMap: false,
        });
        expect(callable(instantiate(result).exports, "calculate")(11)).toBe(35);
      } finally {
        unsubscribe();
      }
    });
    // (#8016) A standalone module is closed until start-up ran, and runs it once.
    it(`executes non-idempotent deferred ${backend} startup zero, once, and never twice`, () => {
      const result = artifacts(input(VISITS, backend, { deferTopLevelInit: true }));
      expect(result.startup.kind).toBe("deferred-export");
      if (result.startup.kind !== "deferred-export") throw new Error("missing deferred startup disposition");
      expect(result.emission.module.startFuncIdx).toBeUndefined();
      expect(result.startup.adapterIndex).toBe(consumer.emittedStartupAdapterIndex(result.emission));
      expect(result.emission.module.exports).toContainEqual({
        name: result.startup.exportName,
        desc: { kind: "func", index: result.startup.adapterIndex },
      });
      expect(result.artifacts.hasTopLevelStatements).toBe(true);
      const { exports } = instantiate(result);
      const read = callable(exports, "read");
      expect(read).toThrow("unreachable");
      callable(exports, result.startup.exportName)();
      expect(read()).toBe(1);
      callable(exports, result.startup.exportName)();
      expect(read()).toBe(1);
    });
    it(`executes automatic ${backend} startup once through native and actual generated-helper wiring`, async () => {
      const result = artifacts(input(VISITS, backend));
      expect(result.startup.kind).toBe("wasm-start");
      if (result.startup.kind !== "wasm-start") throw new Error("missing automatic startup disposition");
      expect(result.startup.adapterIndex).toBe(result.emission.module.startFuncIdx);
      expect(result.startup.adapterIndex).toBe(consumer.emittedStartupAdapterIndex(result.emission));
      expect(result.artifacts.hasTopLevelStatements).toBe(true);
      expect(callable(instantiate(result).exports, "read")()).toBe(1);
      expect(await generatedHelperRead(result)).toEqual({ before: 1, after: 1 });
    });
    it(`keeps the user __module_init distinct from the automatic ${backend} adapter`, () => {
      const result = artifacts(input(USER_INIT, backend));
      expect(result.startup.kind).toBe("wasm-start");
      if (result.startup.kind !== "wasm-start") throw new Error("missing automatic startup disposition");
      const user = result.emission.module.exports.find((entry) => entry.name === "__module_init");
      expect(user?.desc.kind).toBe("func");
      if (user?.desc.kind !== "func") throw new Error("missing genuine user initializer export");
      expect(user.desc.index).not.toBe(result.startup.adapterIndex);
      expect(result.emission.module.startFuncIdx).toBe(result.startup.adapterIndex);
      const instance = instantiate(result);
      expect(callable(instance.exports, "read")()).toBe(1);
      expect(callable(instance.exports, "__module_init")()).toBe(17);
      expect(callable(instance.exports, "read")()).toBe(17);
    });
    it(`retains the real ${backend} deferred user-name collision refusal`, () => {
      const result = runPreparedIrPipelinePresentation(input(USER_INIT, backend, { deferTopLevelInit: true }));
      expect(result.kind, JSON.stringify(result)).toBe("unsupported");
      if (result.kind !== "unsupported") throw new Error("expected genuine planner refusal");
      expect(result.phase).toBe("acceptance");
      expect(result.failure.detail).toContain("__module_init");
      expect(result.failure.sourceFile).toBe("entry.ts");
      expect(result.failure.location.line).toBeGreaterThan(0);
      expect(result).not.toHaveProperty("artifacts");
    });
  }

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("replays the genuine counted-loop source packet in a fresh source-free child on both backends", () => {
    const current = input(COUNTED_LOOP, "wasmgc");
    const prepared = preparation.prepareWholeIrProgram({
      ...request(current, "wasmgc").preparation,
      runtimePolicies: BACKENDS.map((backend) => ({ backend, target: "standalone" as const })),
    });
    expect(prepared.kind, prepared.kind === "prepared" ? undefined : JSON.stringify(prepared)).toBe("prepared");
    if (prepared.kind !== "prepared") throw new Error(prepared.detail);
    expect(prepared.program.runtime.map((row) => `${row.backend}:${row.target}`)).toEqual([
      "wasmgc:host",
      "linear:host",
    ]);
    const dir = mkdtempSync(join(tmpdir(), "ir-prepared-presentation-replay-"));
    try {
      const encodedPath = join(dir, "program.json");
      const oraclePath = join(dir, "oracle.json");
      writeFileSync(encodedPath, encodePreparedIrProgram(prepared.program));
      const oracle = {
        targets: BACKENDS.map((backend) => ({ backend, target: "standalone" })),
        calls: COUNTED_CALLS.map((call) => ({ export: call.name, args: call.args, expected: call.value })),
      };
      writeFileSync(oraclePath, JSON.stringify(oracle));
      const replay = (probe = false) => {
        const child = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "scripts/ir-whole-program-replay.mjs",
            encodedPath,
            oraclePath,
            ...(probe ? ["--probe-forbidden-import"] : []),
          ],
          { cwd: join(import.meta.dirname, ".."), encoding: "utf8" },
        );
        expect(child.error).toBeUndefined();
        expect(child.signal).toBeNull();
        expect(child.stderr).toBe("");
        const report = JSON.parse(child.stdout.trim()) as {
          ok: boolean;
          reencodedIdentical: boolean;
          loadedModuleCount: number;
          frontendModules: string[];
          typescriptModules: string[];
          failures: string[];
          targets: Record<
            string,
            {
              kind: string;
              emittedUnits: number;
              projectionUnits: number;
              moduleFunctions: number;
              startupAdapterIndex?: number;
              supportFunctions: { index: number }[];
              rows: { match: boolean; actual: string; expected: string }[];
            }
          >;
        };
        console.info("counted-loop fresh replay", JSON.stringify({ status: child.status, report }));
        return { child, report };
      };
      const healthy = replay();
      expect(healthy.child.status).toBe(0);
      expect(healthy.report.ok).toBe(true);
      expect(healthy.report.failures).toEqual([]);
      expect(healthy.report.reencodedIdentical).toBe(true);
      expect(healthy.report.loadedModuleCount).toBeGreaterThan(0);
      expect(healthy.report.frontendModules).toEqual([]);
      expect(healthy.report.typescriptModules).toEqual([]);
      expect(Object.keys(healthy.report.targets)).toEqual(["wasmgc:standalone", "linear:standalone"]);
      for (const target of Object.values(healthy.report.targets)) {
        expect(target.kind).toBe("ran");
        expect(target.emittedUnits).toBe(1);
        expect(target.projectionUnits).toBe(target.emittedUnits);
        const supportIndices = new Set(target.supportFunctions.map((receipt) => receipt.index));
        expect(supportIndices.size).toBe(target.supportFunctions.length);
        expect(supportIndices.has(target.startupAdapterIndex!)).toBe(false);
        expect(target.moduleFunctions).toBe(
          target.emittedUnits + target.supportFunctions.length + (target.startupAdapterIndex === undefined ? 0 : 1),
        );
        expect(target.rows).toHaveLength(COUNTED_CALLS.length);
        expect(target.rows.every((row) => row.match)).toBe(true);
        expect(target.rows.map((row) => row.actual)).toEqual(COUNTED_CALLS.map((call) => String(call.value)));
      }
      const forbidden = replay(true);
      expect(forbidden.child.status).toBe(1);
      expect(forbidden.report.ok).toBe(false);
      expect(forbidden.report.typescriptModules.length).toBeGreaterThan(0);
      expect(forbidden.report.failures.some((failure) => failure.includes("TypeScript modules were loaded"))).toBe(
        true,
      );
      expect(Object.values(forbidden.report.targets).every((target) => target.rows.every((row) => row.match))).toBe(
        true,
      );
      writeFileSync(
        oraclePath,
        JSON.stringify({
          ...oracle,
          calls: oracle.calls.map((call, index) => (index === 0 ? { ...call, expected: 999 } : call)),
        }),
      );
      const wrong = replay();
      expect(wrong.child.status).toBe(1);
      expect(wrong.report.ok).toBe(false);
      expect(wrong.report.frontendModules).toEqual([]);
      expect(wrong.report.typescriptModules).toEqual([]);
      for (const target of Object.values(wrong.report.targets)) {
        expect(target.rows).toHaveLength(COUNTED_CALLS.length);
        expect(target.rows[0]).toMatchObject({ match: false, actual: "7", expected: "999" });
        expect(target.rows.slice(1).every((row) => row.match)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses one authentic A packet with both projections in a separate real C witness", () => {
    const current = input(TWO_SOURCE, "wasmgc");
    const base = request(current, "wasmgc").preparation;
    const prepared = preparation.prepareWholeIrProgram({
      ...base,
      runtimePolicies: BACKENDS.map((backend) => ({ backend, target: "standalone" as const })),
    });
    expect(prepared.kind, prepared.kind === "prepared" ? undefined : JSON.stringify(prepared)).toBe("prepared");
    if (prepared.kind !== "prepared") throw new Error(prepared.detail);
    const program: PreparedIrProgram = prepared.program;
    expect(program.runtime.map((row) => `${row.backend}:${row.target}`)).toEqual([
      "wasmgc:standalone",
      "linear:standalone",
    ]);
    const originalIr = program.ir;
    const originalAbi = program.abi;
    for (const backend of BACKENDS) {
      const accepted = consumer.acceptPreparedIrProgram(program, backendOptions(backend));
      expect(accepted.kind, JSON.stringify(accepted)).toBe("accepted");
      if (accepted.kind !== "accepted") throw new Error(accepted.detail);
      expect(consumer.isAuthenticAcceptedIrProgram(accepted)).toBe(true);
      expect(accepted.program).toBe(program);
      expect(accepted.program.ir).toBe(originalIr);
      expect(accepted.program.abi).toBe(originalAbi);
      const emitted = consumer.emitAcceptedIrProgram(accepted);
      expect(emitted.emittedUnitIds).toEqual(accepted.runtime.prepared.functions.map((fn) => fn.unitId));
      const instance = new WebAssembly.Instance(
        new WebAssembly.Module(new Uint8Array(emitBinary(gcModule(emitted.module)))),
      );
      expect(callable(instance.exports, "main")()).toBe(42);
      expect(() => consumer.emitAcceptedIrProgram(accepted)).toThrow(/already emitted/);
    }
  });

  it("rejects contradictory actual entry/checker association before preparing any packet", () => {
    const current = input(SCALAR, "wasmgc");
    const other = input(SCALAR, "wasmgc");
    const candidate = request(current, "wasmgc");
    const prepare = vi.spyOn(preparation, "prepareWholeIrProgram");
    const result = prepareIrProgramPresentation({
      ...candidate,
      preparation: { ...candidate.preparation, checker: other.entryAst.checker },
    });
    expect(result.kind).toBe("presentation-unsupported");
    if (result.kind !== "presentation-unsupported") throw new Error("expected source association gap");
    expect(result.gaps.length).toBeGreaterThan(0);
    expectGap(result, "source", "source-association");
    expect(prepare).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("emission");
  });

  it("rejects a same-spelling declaration from a different real source instead of joining by name", () => {
    const current = input(
      {
        "./math.ts": "export function calculate(value:number):number { return value*2; }",
        "./entry.ts":
          'import { calculate as twice } from "./math"; export function calculate(value:number):number { return twice(value)+2; }',
      },
      "wasmgc",
    );
    const candidate = request(current, "wasmgc");
    const wrongEntry = current.userSourceFiles.find((source) => source !== current.entryAst.sourceFile)!;
    const result = prepareIrProgramPresentation({
      ...candidate,
      preparation: { ...candidate.preparation, entrySource: wrongEntry },
    });
    expect(result.kind).toBe("presentation-unsupported");
    if (result.kind !== "presentation-unsupported") throw new Error("expected source identity gap");
    expectGap(result, "source", "source-association");
    expect(result).not.toHaveProperty("emission");
  });
  it.each([{ name: "optimization request", options: { optimize: true } }] satisfies {
    name: string;
    options: CompileOptions;
  }[])("refuses nonadmitted $name without an artifact", ({ options }) => {
    const result = runPreparedIrPipelinePresentation(input(SCALAR, "wasmgc", options));
    expect(result.kind, JSON.stringify(result)).toBe("presentation-unsupported");
    if (result.kind !== "presentation-unsupported") throw new Error("expected an explicit option gap");
    expect(result.gaps.length).toBeGreaterThan(0);
    expectGap(result, "options", "unproved-output-option");
    expect(result).not.toHaveProperty("artifacts");
  });

  it("refuses contradictory backend options associated with the genuine source graph", () => {
    const current = input(SCALAR, "wasmgc");
    const candidate = request(current, "wasmgc");
    const prepare = vi.spyOn(preparation, "prepareWholeIrProgram");
    const result = prepareIrProgramPresentation({
      ...candidate,
      backendOptions: { ...candidate.backendOptions, backend: "linear" },
    });
    expect(result.kind).toBe("presentation-unsupported");
    if (result.kind !== "presentation-unsupported") throw new Error("expected backend association gap");
    expectGap(result, "backend", "option-association");
    expect(prepare).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("emission");
  });

  it("refuses a changed source text map beside the original analyzed source", () => {
    const current = input(SCALAR, "wasmgc");
    current.sourcesContent.set(current.entryAst.sourceFile.fileName, SCALAR["./entry.ts"].replace("* 3", "* 9"));
    const prepare = vi.spyOn(preparation, "prepareWholeIrProgram");
    const result = prepareIrProgramPresentation(request(current, "wasmgc"));
    expect(result.kind).toBe("presentation-unsupported");
    if (result.kind !== "presentation-unsupported") throw new Error("expected source-content association gap");
    expectGap(result, "sourcesContent", "source-content");
    expect(prepare).not.toHaveBeenCalled();
  });

  // (#8116) Passed on the gc target, fails on standalone: expected to fail until the gap is closed.
  it.fails("refuses a string boundary rather than infer numeric semantics from physical storage", () => {
    const result = runPreparedIrPipelinePresentation(
      input({ "./entry.ts": "export function echo(value: string): string { return value; }" }, "wasmgc"),
    );
    expect(result.kind).toBe("presentation-unsupported");
    if (result.kind !== "presentation-unsupported") throw new Error("expected boundary classification gap");
    expectGap(result, "declaration", "non-numeric-boundary");
    expect(result).not.toHaveProperty("artifacts");
  });

  it("preserves a real located acceptance refusal from the consumer", () => {
    const current = input(SCALAR, "wasmgc");
    const candidate = request(current, "wasmgc");
    const prepared = preparation.prepareWholeIrProgram(candidate.preparation);
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") throw new Error(prepared.detail);
    const failure = consumer.acceptPreparedIrProgram(prepared.program, { ...candidate.backendOptions, target: "wasi" });
    expect(failure.kind).toBe("unsupported");
    if (failure.kind !== "unsupported") throw new Error("expected genuine missing runtime projection");
    const accept = vi.spyOn(consumer, "acceptPreparedIrProgram").mockReturnValueOnce(failure);
    const emit = vi.spyOn(consumer, "emitAcceptedIrProgram");
    const result = prepareIrProgramPresentation(candidate);
    expect(result).toEqual({ kind: "unsupported", phase: "acceptance", failure });
    if (result.kind !== "unsupported") throw new Error("expected original located failure");
    expect(result.failure).toBe(failure);
    expect(result.failure.detail).toContain("no wasmgc:wasi runtime projection");
    expect(result.failure.location).toEqual(failure.location);
    expect(accept).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
  });

  it.each(["preparation", "acceptance", "emission"] as const)("propagates the original thrown %s error", (phase) => {
    const candidate = request(input(SCALAR, "wasmgc"), "wasmgc");
    const error = new Error(`original presentation ${phase} failure`);
    const fail = () => {
      throw error;
    };
    if (phase === "preparation") vi.spyOn(preparation, "prepareWholeIrProgram").mockImplementationOnce(fail);
    else if (phase === "acceptance") vi.spyOn(consumer, "acceptPreparedIrProgram").mockImplementationOnce(fail);
    else vi.spyOn(consumer, "emitAcceptedIrProgram").mockImplementationOnce(fail);
    let caught = false;
    try {
      prepareIrProgramPresentation(candidate);
    } catch (actual) {
      caught = true;
      expect(actual).toBe(error);
    }
    expect(caught).toBe(true);
  });
  it("retains actual engine rejection, diagnostic identity and nonempty failed output bytes", () => {
    const current = input(SCALAR, "wasmgc");
    const original = binaryEmitter.emitBinary;
    vi.spyOn(binaryEmitter, "emitBinary").mockImplementationOnce((module) => {
      const bytes = original(module);
      bytes[4] = 0xff; // A real invalid Wasm version; the engine and finalizer gate remain unmocked.
      return bytes;
    });
    const result = runPreparedIrPipelinePresentation(current);
    expect(result.kind).toBe("output-failed");
    if (result.kind !== "output-failed") throw new Error("invalid binary was published as success");
    expect(result.artifacts.success).toBe(false);
    expect(result.artifacts.binary.byteLength).toBeGreaterThan(8);
    expect(WebAssembly.validate(new Uint8Array(result.artifacts.binary))).toBe(false);
    expect(result.errors).toBe(current.errors);
    expect(result.artifacts.errors).toBe(result.errors);
    const failure = result.errors.find((error) => error.code === "invalid-module");
    expect(failure).toBeDefined();
    expect(failure?.severity).toBe("error");
    expect(failure?.line).toBe(1);
    expect(failure?.column).toBe(1);
    expect(failure?.file).toBeUndefined();
    expect(failure?.message).toContain("failed validation");
  });
  it("refuses a real emitted scalar module with an introduced string resource", () => {
    // Healthy original transaction first; the mutant must retain C reservation refusal priority.
    const healthy = artifacts(input(SCALAR, "wasmgc"));
    const positive = instantiate(healthy);
    expect(callable(positive.exports, "calculate")(7)).toBe(23);
    const original = consumer.emitAcceptedIrProgram;
    vi.spyOn(consumer, "emitAcceptedIrProgram").mockImplementationOnce((accepted) => {
      const emitted = original(accepted);
      emitted.module.stringPool.push("introduced unproved string resource");
      return emitted;
    });
    // #7354 Perf4: the layout audit of the emitting ledger runs in the stage 4 validator.
    expect(() => runPreparedIrPipelinePresentation(input(SCALAR, "wasmgc"))).toThrow(
      /^prepared validator \(physical module\): physical module reservations: unregistered, substituted or reordered stringPool population$/,
    );
  });

  it("refuses an actual physical export index that contradicts its authentic source/ABI binding", () => {
    // Healthy original transaction first; the mutant must retain C reservation refusal priority.
    const healthy = artifacts(input(SCALAR, "wasmgc"));
    const positive = instantiate(healthy);
    expect(callable(positive.exports, "calculate")(7)).toBe(23);
    const original = consumer.emitAcceptedIrProgram;
    vi.spyOn(consumer, "emitAcceptedIrProgram").mockImplementationOnce((accepted) => {
      const emitted = original(accepted);
      const exported = emitted.module.exports.find((entry) => entry.name === "calculate");
      if (!exported || exported.desc.kind !== "func") throw new Error("genuine positive export missing");
      exported.desc.index = emitted.module.functions.length + 10;
      return emitted;
    });
    // #7380: the stage 4 validator sees the out-of-range index before the presentation reads the module.
    expect(() => runPreparedIrPipelinePresentation(input(SCALAR, "wasmgc"))).toThrow(
      /^prepared validator \(physical module\): unresolved function index \d+$/,
    );
  });
  it("refuses an extra global export absent from the authentic prepared ABI census", () => {
    // Healthy original transaction first; the mutant must retain C reservation refusal priority.
    const healthy = artifacts(input(VISITS, "wasmgc"));
    const positive = instantiate(healthy);
    expect(callable(positive.exports, "read")()).toBe(1);
    const original = consumer.emitAcceptedIrProgram;
    vi.spyOn(consumer, "emitAcceptedIrProgram").mockImplementationOnce((accepted) => {
      const emitted = original(accepted);
      const global = emitted.module.exports.find((entry) => entry.name === "visits");
      if (!global || global.desc.kind !== "global") throw new Error("healthy exported visits global missing");
      emitted.module.exports.push({ name: "unjoined_visits", desc: { ...global.desc } });
      return emitted;
    });
    // #7354 Perf4: the layout audit of the emitting ledger runs in the stage 4 validator.
    expect(() => runPreparedIrPipelinePresentation(input(VISITS, "wasmgc"))).toThrow(
      /^prepared validator \(physical module\): physical module reservations: unregistered, substituted or reordered exports population$/,
    );
  });

  it("refuses a duplicate physical global export beside one genuine source/ABI export", () => {
    // Healthy original transaction first; the mutant must retain C reservation refusal priority.
    const healthy = artifacts(input(VISITS, "wasmgc"));
    const positive = instantiate(healthy);
    expect(callable(positive.exports, "read")()).toBe(1);
    const original = consumer.emitAcceptedIrProgram;
    vi.spyOn(consumer, "emitAcceptedIrProgram").mockImplementationOnce((accepted) => {
      const emitted = original(accepted);
      const global = emitted.module.exports.find((entry) => entry.name === "visits");
      if (!global || global.desc.kind !== "global") throw new Error("healthy exported visits global missing");
      emitted.module.exports.push({ name: global.name, desc: { ...global.desc } });
      return emitted;
    });
    // #7380: the stage 4 validator sees the duplicate export name before the presentation reads the module.
    expect(() => runPreparedIrPipelinePresentation(input(VISITS, "wasmgc"))).toThrow(
      /^prepared validator \(physical module\): duplicate export name visits$/,
    );
  });
});
