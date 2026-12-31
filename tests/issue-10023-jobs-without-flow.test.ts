// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { compile } from "../src/index.js";
import { foundTypes } from "../src/ir/functions/found-types.js";
import { createEmptyModule } from "../src/ir/types.js";
import { onHostSlots, TIME_SLOTS } from "../src/runtime/platform/embedder/host-services.js";
import { RESUME, RUN_JOBS } from "../src/shared/contracts/value-bridge-abi.js";
import { ts } from "../src/ts-api.js";

it("keeps only results proven from an ordinary declaration when flow is unavailable", () => {
  const name = "/test.js";
  const { entryFile, checker } = analyzeMultiSource(
    {
      [name]: `
      function empty() {}
      function bare() { if (Math.random()) return; function nested() { return 1; } nested(); }
      function construct() { if (new.target) this.x = 1; }
      function arrow() { const target = () => new.target; target(); }
      function args() { void arguments; }
      function value() { if (Math.random()) return 1; }
      function promise() { return Promise.resolve(); }
      async function task() {}
      function* iterator() {}
      async function* both() {}
    `,
    },
    name,
    undefined,
    { allowJs: true, skipSemanticDiagnostics: true },
  );
  const fallback = foundTypes(undefined, checker);
  const declarations = entryFile.statements.filter(ts.isFunctionDeclaration);
  const answers = declarations.map((fn) => [fn.name?.text, fallback.ofResult(fn)] as const);
  expect(answers.filter(([, type]) => type !== undefined)).toEqual([
    ["empty", "undefined"],
    ["bare", "undefined"],
  ]);
});

it("rejects a job export in the wrong index space even when its index fits", () => {
  const module = createEmptyModule();
  module.exports.push({ name: RUN_JOBS, desc: { kind: "global", index: 0 } });
  expect(() => onHostSlots(module, TIME_SLOTS)).toThrow(/run_jobs.*function/);
});

// A broad union at many call sites reaches the work limit of object flow. The captured
// bindings put a mistakenly exported global beyond the last function, as in TypeScript 5.9.3.
it("starts and resumes timers even after object flow reaches its limit", async () => {
  const names = Array.from({ length: 150 }, (_, i) => "x" + i.toString(36)).join(",");
  const source = `let ${names};
    const f = [() => {}, () => {}, ${"{},".repeat(632)}][Date.now() & 1];
    ${"f();".repeat(1050)}
    setTimeout(() => { throw [${names}]; }, 1);`;
  const result = await compile(source, {
    fileName: "entry.js",
    target: "standalone",
    ir: true,
    allowJs: true,
    skipSemanticDiagnostics: true,
    hostBridge: "off",
    emitWat: false,
    performanceReport: false,
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  const module = new WebAssembly.Module(result.binary);
  const kinds = new Map(WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]));
  expect(kinds.get(RUN_JOBS)).toBe("function");
  expect(kinds.get(RESUME)).toBe("function");
  let now = 0;
  let wake = -1;
  const env = { __monotonic_now: () => now, __wake_after: (ms: number) => void (wake = ms), __date_now: () => 0 };
  const instance = new WebAssembly.Instance(module, { env });
  expect(wake).toBe(1);
  now = wake;
  expect(instance.exports[RESUME] as () => void).toThrow(WebAssembly.Exception);
}, 60_000);
