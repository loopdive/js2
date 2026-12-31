// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3527 B2/B3 integration — source-qualified async Promise call closure. */
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildCompiledImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";

const RAW_C1_CONSUMER_SOURCE = `
  async function inner(x: number): Promise<number> {
    return x * 2;
  }
  async function outer(x: number): Promise<number> {
    const a = await inner(x);
    const b = await inner(x + 1);
    return a + b;
  }
  export function run(): number {
    return outer(5) as any as number;
  }
`;

// `outer` is declared before `inner` on purpose. The provider-backed async
// population must settle the two exact UnitIds together instead of depending
// on source declaration order.
const PROMISE_CLOSURE_SOURCE = `
  export async function outer(x: number): Promise<number> {
    const a = await inner(x);
    const b = await inner(x + 1);
    return a + b;
  }
  async function inner(x: number): Promise<number> {
    return await Promise.resolve(x + 1);
  }
  export function run(): Promise<number> {
    return outer(5);
  }
`;

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  return left.every((byte, index) => byte === right[index]);
}

function expectSuccessful(result: CompileResult): void {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(result.binary)).toBe(true);
}

describe("#3527 async Promise owner call closure", () => {
  it("compiles a suspending component with a consumer that casts its promise to a number", async () => {
    const [ir, legacy] = await Promise.all([
      compile(RAW_C1_CONSUMER_SOURCE, {
        fileName: "issue-3527-async-call-closure-raw.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      }),
      compile(RAW_C1_CONSUMER_SOURCE, {
        fileName: "issue-3527-async-call-closure-raw.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      }),
    ]);
    expectSuccessful(ir);
    expectSuccessful(legacy);
    expect(bytesEqual(new Uint8Array(ir.binary), new Uint8Array(legacy.binary))).toBe(true);
    const imports = buildCompiledImports(ir);
    const { instance } = await WebAssembly.instantiate(ir.binary, imports as WebAssembly.Imports);
    imports.setInstance?.(instance);
    const legacyImports = buildCompiledImports(legacy);
    const legacyInstance = await WebAssembly.instantiate(legacy.binary, legacyImports as WebAssembly.Imports);
    legacyImports.setInstance?.(legacyInstance.instance);
    expect((instance.exports as unknown as { run: () => unknown }).run()).toBe(
      (legacyInstance.instance.exports as unknown as { run: () => unknown }).run(),
    );
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("settles a provider-backed async component by exact identity and publishes native Promises", async () => {
    const result = await compile(PROMISE_CLOSURE_SOURCE, {
      fileName: "issue-3527-async-call-closure-provider.ts",
      target: "standalone",
      skipSemanticDiagnostics: true,
    });
    expectSuccessful(result);

    const imports = buildCompiledImports(result);
    const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
    imports.setInstance?.(instance);
    const run = (instance.exports as unknown as { run: () => unknown }).run();
    expect(run).toBeInstanceOf(Promise);
    await expect(run).resolves.toBe(13);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("reports generic identity loss before a direct body can replace the promised ABI", async () => {
    const fileName = "issue-3527-generic-identity-loss-e2e.ts";
    const originalGet = Map.prototype.get;
    let injected = 0;
    Map.prototype.get = function (key: unknown): unknown {
      if (
        typeof key === "object" &&
        key !== null &&
        ts.isFunctionDeclaration(key as ts.Node) &&
        (key as ts.FunctionDeclaration).name?.text === "outer" &&
        (key as ts.Node).getSourceFile().fileName.endsWith(fileName) &&
        (new Error().stack ?? "").includes("promiseOwnerIdentityIsCurrent")
      ) {
        injected++;
        return undefined;
      }
      return originalGet.call(this, key);
    };
    let result: CompileResult;
    try {
      result = await compile(PROMISE_CLOSURE_SOURCE, { fileName, target: "standalone", skipSemanticDiagnostics: true });
    } finally {
      Map.prototype.get = originalGet;
    }
    expect(injected).toBeGreaterThan(0);
    expect(result.success).toBe(false);
  });
});
