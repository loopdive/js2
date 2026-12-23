// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8710) A library is compiled once, and programs start from its resources. Nothing here runs: the bodies of the
// library's functions are in the library's module, and joining both is the linker's part (#8635).

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as driver from "../src/compiler/ir-program-driver.js";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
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
    ["has neither a RegExp literal nor a call", "var a = 1; var b = { a: a, c: 'text' }; b.a = a;"],
    [
      "has closures",
      "var sum = 0; [1, 2].forEach(function (x) { sum += x; }); (function (y) { return () => y; })(sum)();",
    ],
    [
      "has string and RegExp literals",
      "var r = /b(c)/i.exec('abc'); if (r[1] !== 'c') throw new TypeError('no match');",
    ],
    ["has generators", "function* g() { yield 1; } for (var x of g()) x;"],
  ])(
    "compiles where it %s",
    async (_, source) => {
      const module = await on(source);
      const held = library.resources.filter(({ kind }) => kind === "function").length;
      expect(module.types.slice(0, library.types.length).map(({ kind }) => kind)).toEqual(
        library.types.map(({ kind }) => kind),
      );
      expect(module.functions.length).toBeGreaterThan(held);
      // Its own start calls the library's initialization first.
      const start = module.functions.at(-1)!;
      expect(start.name).toBe("__module_init");
      expect(start.body[0]).toMatchObject({ op: "call" });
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

  it("refuses a script whose global names the library's kernel would have to know", async () => {
    await expect(on("var x = 1; for (var k in this) k;")).rejects.toThrow(/image .* native-realm:builtins/);
  }, 120_000);

  it("refuses a prefix that was not compiled as a library", async () => {
    const [input, options] = await driverInput("1;");
    const { resources, ...rest } = library;
    const without = { ...rest, resources: resources.filter(({ key }) => key !== "physical:library-startup") };
    expect(() => driver.runIrProgramDriver(input, options, without)).toThrow();
  }, 120_000);
});
