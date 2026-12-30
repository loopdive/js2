// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileSharedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import {
  nativeOnlyTargets,
  dynamicTargets,
  measureSharedTargets,
  resolveStandalonePerfLanes,
} from "../scripts/lib/npm-compat-perf.mjs";

describe("npm dynamic measurements", () => {
  it("lowers a typed driver into two runnable modules from one preparation", async () => {
    const program = typedEntryProgram("export function run(n) { return n * 2 + 1; }", [{ name: "run", arity: 1 }]);
    const group = await compileSharedBenchmark(program);
    for (const result of [group.standalone, group.linear]) {
      if (!result.ok) throw new Error(result.error);
      const instance = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
      const api = instance.exports as { run(n: number): number; __module_init?(): void };
      api.__module_init?.();
      expect([api.run(0), api.run(20)]).toEqual([1, 41]);
    }
    expect(group.standalone.target).toBe("standalone");
    expect(group.linear.target).toBe("linear");
  }, 60000);
  it("forwards the same optimized module to native even if its Node host fails", async () => {
    const binaries: Uint8Array[] = [];
    const builds: string[] = [];
    const group = await measureSharedTargets(
      { standalone: "gc", linear: "linear", sharedCompileMs: 42, omittedSteps: [] },
      {
        optimize: (target: string) => {
          builds.push(target);
          return { binary: new Uint8Array([builds.length]) };
        },
        measure: (placement: string, built: { binary: Uint8Array }) => {
          binaries.push(built.binary);
          if (placement === "linear") throw new Error("host failed");
          return { status: "measured", compileDurationMs: 1, preparedCompileDurationMs: 2 };
        },
        fail: (status: string, diagnostic: string) => ({ status, diagnostic }),
      },
    );
    expect(builds).toEqual(["gc", "linear"]);
    expect(binaries[1]).toBe(binaries[2]);
    expect(binaries[0]).not.toBe(binaries[1]);
    expect(group.linearDynamic.status).toBe("runtime-error");
    expect(group.nativeDynamic).toEqual({
      status: "measured",
      placement: "native",
      sharedCompileMs: 42,
      omittedLinearSteps: [],
    });
    const result = await resolveStandalonePerfLanes({
      bounded: true,
      selected: { "standalone-dynamic": true },
      inChild: () => dynamicTargets(group),
      inProcess: () => {
        throw Error("unexpected");
      },
    });
    expect(result).toMatchObject(group);
  });
  it("does not copy another target's timing into an absent lane", () => {
    const rows = dynamicTargets({ standaloneDynamic: { status: "measured", ratio: 2 } });
    for (const row of [rows.linearDynamic, rows.nativeDynamic]) {
      expect(row.status).toBe("compile-error");
      expect(row).not.toHaveProperty("ratio");
    }
  });
});

it.each(["compile-error", "runtime-error", "measured"])(
  "keeps a native-only %s away from both unselected Wasm targets",
  (status) => {
    const probe = {
      status,
      inputMode: "runtime-dynamic",
      placement: "standalone",
      ...(status === "measured" ? { ratio: 1.2 } : { diagnostic: "driver refused" }),
    };
    const standalone = { status: "skipped" };
    const result = nativeOnlyTargets({ standalone, standaloneDynamic: probe });
    expect(result.standalone).toBe(standalone);
    expect(result.nativeDynamic).toEqual({ ...probe, placement: "native" });
    for (const row of [result.standaloneDynamic, result.linearDynamic]) {
      expect(row.status).toBe("skipped");
      expect(row).not.toHaveProperty("ratio");
      expect(row).not.toHaveProperty("diagnostic");
    }
  },
);
