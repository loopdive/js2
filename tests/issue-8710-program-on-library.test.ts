// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8710) A library is compiled once, and programs start from its resources. Nothing here runs: that needs the linker,
// which joins both modules (#8635).

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as driver from "../src/compiler/ir-program-driver.js";
import { decodePreparedIrProgram, encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import type { PhysicalModulePrefix } from "../src/wasm/physical/module-prefix.js";

type DriverInput = Parameters<typeof driver.runIrProgramDriver>;

/** What the compiler hands to the driver for `source`. */
async function driverInput(source: string, fileName = "test.js"): Promise<DriverInput> {
  let captured: DriverInput | undefined;
  const real = driver.runIrProgramDriver;
  vi.spyOn(driver, "runIrProgramDriver").mockImplementationOnce((...args: DriverInput) => {
    captured = args;
    return real(...args);
  });
  const compiled = await compile(source, {
    fileName,
    allowJs: true,
    target: "standalone",
    scriptGoal: true,
    skipSemanticDiagnostics: true,
    sourceMap: false,
    emitWat: false,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  } as Test262CompileOptions);
  if (!captured) throw new Error(`${fileName} never reached the driver: ${compiled.errors[0]?.message}`);
  return captured;
}

async function libraryOf(source: string): Promise<PhysicalModulePrefix> {
  const [input, options] = await driverInput(source);
  const result = driver.compileIrLibrary(input, options);
  if (result.kind !== "library") throw new Error(result.failure.detail);
  return result.prefix;
}

// The self-checks make a program that holds the whole runtime five times slower, so only one case has them.
beforeAll(() => setPreparedValidation(false));
afterEach(async () => {
  vi.restoreAllMocks();
  setPreparedValidation(false);
  // A compile never yields, and vitest gives up on a worker it does not hear from.
  await new Promise((resolve) => setImmediate(resolve));
});

const withoutNames = (value: unknown) => JSON.stringify(value, (key, field) => (key === "name" ? undefined : field));

describe("a program on a compiled library", () => {
  let library: PhysicalModulePrefix;
  beforeAll(async () => {
    library = await libraryOf(
      "var seen = /a+/g.exec('caab'); function twice(value) { return value * 2 } var held = [twice, seen];",
    );
  }, 120_000);

  const on = async (source: string) => {
    const [input, options] = await driverInput(source);
    const result = driver.runIrProgramDriver(input, options, library);
    if (result.kind !== "emitted") throw new Error(result.failure.detail);
    return result.emission.module;
  };

  // The file name is the library's own in every case.
  it.each([
    ["uses nothing", "1;"],
    ["only declares", "var x = 1;"],
    ["has neither a RegExp literal nor a call", "var a = 1; var b = { a: a, c: 'text' }; b.a = a;"],
    [
      "has closures",
      "var sum = 0; [1, 2].forEach(function (x) { sum += x; }); (function (y) { return () => y; })(sum)();",
    ],
    [
      "has string and RegExp literals",
      "var r = /b(c)/i.exec('abc'); if (r[1] !== 'c') throw new TypeError('no match');",
    ],
    ["has global names that a for-in reads", "var x = 1; for (var k in this) k;"],
    ["has generators", "function* g() { yield 1; } for (var x of g()) x;"],
  ])(
    "compiles where it %s",
    async (_, source) => {
      const module = await on(source);
      const held = library.resources.filter(({ kind }) => kind === "function").length;
      expect(withoutNames(module.types.slice(0, library.types.length))).toBe(withoutNames(library.types));
      expect(module.functions.length).toBeGreaterThan(held);
      // Its own start stores what the library reads of the program, then runs the library's initialization.
      const start = module.functions.at(-1)!;
      expect(start.name).toBe("__module_init");
      const called = (start.body as { op: string; funcIdx: number }[]).slice(0, 2).map(({ op, funcIdx }) => {
        expect(op).toBe("call");
        return module.functions[module.funcOrdinalToPosition[funcIdx - STABLE_FUNC_BASE]!]!.name;
      });
      expect(called).toEqual(["__library_values", "__library_init"]);
    },
    120_000,
  );

  it("passes the self-checks", async () => {
    setPreparedValidation(true);
    await on("function add(a, b) { return a + b; } if (add(1, 2) !== 3) throw add;");
  }, 120_000);

  it("refuses a function whose parameters no dispatcher of the library passes", async () => {
    const parameters = Array.from({ length: 17 }, (_, index) => `p${index}`).join();
    await expect(on(`var held = [function (${parameters}) { return p16; }]; held[0](1);`)).rejects.toThrow(
      /image (lacks|holds another body of) native-source-closures:invocation/,
    );
  }, 120_000);

  it("leaves the start to the host where the program does", async () => {
    const [input, options] = await driverInput("var x = 1; x = {};");
    const result = driver.runIrProgramDriver({ ...input, deferTopLevelInit: true }, options, library);
    if (result.kind !== "emitted") throw new Error(result.failure.detail);
    const { exports, startFuncIdx } = result.emission.module;
    expect(exports.map(({ name }) => name)).toContain("__module_init");
    expect(startFuncIdx).toBeUndefined();
  }, 120_000);

  it("refuses the whole runtime for a program that is no library", async () => {
    const [input, options] = await driverInput("1;");
    expect(() => driver.runIrProgramDriver({ ...input, wholeRuntime: true }, options)).toThrow(
      "only a library and a program on one hold the whole runtime",
    );
  });

  it("keeps the whole runtime when the program is stored", async () => {
    const [input] = await driverInput("1;");
    const prepared = prepareWholeIrProgram({ ...input, wholeRuntime: true });
    if (prepared.kind !== "prepared") throw new Error(prepared.detail);
    expect(decodePreparedIrProgram(encodePreparedIrProgram(prepared.program)).wholeRuntime).toBe(true);
  });

  it("refuses a prefix that was not compiled as a library", async () => {
    const [input, options] = await driverInput("1;");
    const { resources, ...rest } = library;
    const without = { ...rest, resources: resources.filter(({ key }) => key !== "physical:library-startup") };
    expect(() => driver.runIrProgramDriver(input, options, without)).toThrow("image lacks physical:library-startup");
  }, 120_000);
});
