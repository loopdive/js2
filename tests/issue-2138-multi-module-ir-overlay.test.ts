// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#2138) A program of several modules answers as one.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileFiles, compileMulti, compileProject, type CompileResult } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

const MULTI_FILES = {
  "./dep.ts": `
    export function depPure(x: number): number {
      return x * 3;
    }
  `,
  "./entry.ts": `
    import { depPure as renamedPure } from "./dep";

    let initialized: number = 40;

    function initHelper(x: number): number {
      return x + 2;
    }

    initialized = initHelper(initialized);

    export function entryPure(x: number): number {
      return x + 4;
    }

    export function callRenamed(x: number): number {
      return renamedPure(x);
    }

    export function readInit(): number {
      return initialized;
    }
  `,
} as const;

function expectSuccess(result: CompileResult, label: string): void {
  expect(
    result.success,
    `${label} failed:\n${result.errors.map((error) => `${error.severity}: ${error.message}`).join("\n")}`,
  ).toBe(true);
}

async function instantiate(result: CompileResult): Promise<Record<string, (...args: number[]) => number>> {
  const instance = await instantiateWithRuntime(result);
  return instance.exports as unknown as Record<string, (...args: number[]) => number>;
}

describe("#2138 M0 — multi-module top-level IR overlay", () => {
  it("pure functions, imported calls and module init", async () => {
    const ir = await compileMulti(MULTI_FILES, "./entry.ts", {});
    expectSuccess(ir, "IR multi compile");

    const irExports = await instantiate(ir);
    const observed = (exports: typeof irExports) => [
      exports.entryPure!(5),
      exports.callRenamed!(5),
      exports.readInit!(),
    ];
    expect(observed(irExports)).toEqual([9, 15, 42]);
  });

  it("functions of the same name in two files", async () => {
    const files = {
      "./dep.ts": `
        export function shared(x: number): number { return x + 1; }
        export function depCaller(x: number): number { return shared(x); }
        export function depLeaf(x: number): number { return x * 2; }
      `,
      "./entry.ts": `
        import { depCaller } from "./dep";
        function shared(x: number): number { return x + 10; }
        export function entryCaller(x: number): number { return shared(x); }
        export function entryLeaf(x: number): number { return x - 1; }
        export function runDep(x: number): number { return depCaller(x); }
      `,
    };
    const ir = await compileMulti(files, "./entry.ts", {});
    expectSuccess(ir, "collision IR compile");

    const irExports = await instantiate(ir);
    expect([irExports.entryCaller!(7), irExports.entryLeaf!(7), irExports.runDep!(7)]).toEqual([17, 6, 8]);
  });

  it("imported functions on standalone", async () => {
    const result = await compileMulti(MULTI_FILES, "./entry.ts", { target: "standalone" });
    expectSuccess(result, "standalone multi compile");

    const exports = await instantiate(result);
    expect([exports.entryPure!(5), exports.callRenamed!(5), exports.readInit!()]).toEqual([9, 15, 42]);
  });

  // #8896 gap: a function value passed to a function of a global script is refused
  it.fails("closes checker-resolved global-script caller ABI edges without import syntax", async () => {
    const files = {
      "./globals.ts": `
        function apply(fn: (x: number) => number, x: number): number {
          return fn(x);
        }

        function identity(fn: (x: number) => number): (x: number) => number {
          return fn;
        }

        function triple(x: number): number {
          return x * 3;
        }

        function dependencyLeaf(x: number): number {
          return x + 10;
        }
      `,
      "./entry.ts": `
        function increment(x: number): number {
          return x + 1;
        }

        export function callApply(x: number): number {
          return apply(increment, x);
        }

        export function callIdentity(x: number): number {
          const fn = identity(increment);
          return fn(x);
        }

        export function callTriple(x: number): number {
          return triple(x);
        }

        export function entryLeaf(x: number): number {
          return x - 1;
        }
      `,
    };

    for (const [label, options] of [
      ["host", {}],
      ["standalone", { target: "standalone" as const }],
    ] as const) {
      const ir = await compileMulti(files, "./entry.ts", { ...options });
      expectSuccess(ir, `${label} global-script IR compile`);

      const irExports = await instantiate(ir);
      expect([irExports.callApply!(5), irExports.callIdentity!(5), irExports.callTriple!(5)]).toEqual([6, 6, 15]);
    }
  });

  it("an imported class", async () => {
    const files = {
      "./dep.ts": `
        export class Box {
          value: number;

          constructor(value: number) {
            this.value = value;
          }

          get(): number {
            return this.value;
          }
        }

        export function classUser(x: number): number {
          return new Box(x).get();
        }
      `,
      "./entry.ts": `
        import { classUser } from "./dep";

        export function runClass(x: number): number {
          return classUser(x);
        }
      `,
    };
    const ir = await compileMulti(files, "./entry.ts", {});
    expectSuccess(ir, "class boundary IR compile");

    const irExports = await instantiate(ir);
    expect(irExports.runClass!(8)).toBe(8);
  });

  it("reaches the same bounded overlay through compileFiles and compileProject", async () => {
    const dir = mkdtempSync(join(tmpdir(), "js2wasm-2138-m0-"));
    const depPath = join(dir, "dep.ts");
    const entryPath = join(dir, "entry.ts");
    writeFileSync(depPath, MULTI_FILES["./dep.ts"]);
    writeFileSync(entryPath, MULTI_FILES["./entry.ts"]);
    try {
      for (const [label, compileDisk] of [
        ["compileFiles", compileFiles],
        ["compileProject", compileProject],
      ] as const) {
        const result = await compileDisk(entryPath, {});
        expectSuccess(result, label);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
