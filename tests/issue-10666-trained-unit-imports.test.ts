// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { buildTrainedExecutable, nativeSources } from "../src/native/build-executable.js";
import { translateModule } from "../src/native/module-to-llvm.js";
import { programFiles } from "../src/native/program-units.js";
import { trainedImports } from "../src/native/trained-imports.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const edge = { caller: "fn_main.0", callee: "fn_read.0", weight: 150 };
const offer = "define available_externally hidden fastcc i32 @fn_read.0()";

// A large definition separates the helper and its two callers. The global and
// fallback must remain unique even when the branch is inlined across units.
async function fixture() {
  const reader = (name: string) => `(func $${name} (result i32)
      (if (result i32) (global.get $n)
        (then (i32.add (global.get $n) (i32.load8_u (i32.const 0))))
        (else (call $${name}_fallback))))`;
  const calls = "(drop (call $read)) (drop (call $peer))";
  const wasm = await assemble(`(module
    (memory 1)
    (global $n (mut i32) (i32.const 5))
    (func $read_fallback (result i32) i32.const 3)
    (func $peer_fallback (result i32) i32.const 4)
    ${reader("read")}
    ${reader("peer")}
    (func $huge ${calls.repeat(220)})
    (func $cold (result i32) ${calls.repeat(180)} (call $read))
    (func $main (export "_start")
      (if (i32.ne (call $read) (i32.const 5)) (then unreachable))
      (i32.store8 (i32.const 0) (i32.const 7))
      (global.set $n (i32.const 8))
      (if (i32.ne (call $read) (i32.const 15)) (then unreachable))
      (global.set $n (i32.const 0))
      (if (i32.ne (call $cold) (i32.const 3)) (then unreachable))))`);
  const module = translateModule(wasm, { names: ["_start"] });
  const limit = module.functions.find((f) => f.head.includes("@fn_cold."))!.body.length;
  return { wasm, module, limit };
}

it("trains and runs a split executable and preserves writes to globals and memory", async () => {
  const { wasm, limit } = await fixture();
  const options = {
    maxTrainingBodyBytes: limit,
    train(exe: string, folder: string) {
      const file = join(folder, "training.profraw");
      const source = readFileSync(join(folder, "program-2.ll"), "utf8");
      expect(source).toContain(offer);
      // The optimized profile can omit a peer that LLVM already inlined.
      expect(source).toContain("define available_externally hidden fastcc i32 @fn_peer.0()");
      expect(source).not.toContain("@fn_peer.0() noinline");
      expect(source).toContain("declare hidden fastcc i32 @fn_read_fallback.0");
      expect(source.match(/@fn_read\.0\(\) noinline/g)).toHaveLength(181);
      execFileSync(exe, [], {
        env: { ...process.env, LLVM_PROFILE_FILE: file },
      });
      return [file];
    },
  };
  const callWeights = [edge];
  const program = nativeProgram(wasm, { ...options, callWeights });
  onTestFinished(() => program.remove());
  expect(program.run()).toMatchObject({ status: 0 });
  await buildTrainedExecutable(wasm, program.file, {
    ...options,
    jobs: 2,
    callWeights,
  });
  expect(program.run()).toMatchObject({ status: 0 });
}, 60000);

it("does not change quick or data units, stale pairs, untrained builds or small modules", async () => {
  const { wasm, module, limit } = await fixture();
  const parts = (hints: (typeof edge)[], budget = limit) => programFiles(module, "whole", budget, hints).files;
  const base = programFiles(module, "whole", limit).files;
  const current = parts([edge]);
  // (#10713) A body this short is offered without weights too, at every site.
  expect(base["program-2.ll"]).toContain(offer);
  expect(base["program-2.ll"]).toContain("declare hidden fastcc i32 @fn_peer_fallback.0");
  expect(current["program-2.ll"]!.replaceAll("@fn_read.0() noinline", "@fn_read.0()")).toBe(base["program-2.ll"]);
  expect(base["program-2.ll"]).not.toContain(" noinline");
  expect(current["program-2.ll"]).toContain(offer);
  expect(Object.keys(base).filter((file) => current[file] !== base[file])).toEqual(["program-2.ll"]);
  expect(Object.keys(current)).toContain("quick-1.ll");
  expect(parts([], 100000)).toEqual(parts([edge], 100000));
  for (const hint of [
    { caller: "missing" },
    { callee: "missing" },
    { caller: "fn_cold.0" },
    { weight: 0 },
    { weight: -1 },
    { weight: Infinity },
    { weight: NaN },
  ])
    expect(parts([{ ...edge, ...hint }])).toEqual(base);
  const untrained = (callWeights?: (typeof edge)[]) =>
    nativeSources(wasm, "", undefined, {
      callWeights,
      maxTrainingBodyBytes: limit,
    });
  expect(untrained([edge])).toEqual(untrained());
});

it("recovers every original definition on optional frame overflow only", async () => {
  const { module, limit } = await fixture();
  let attempts = 0;
  const build = (message: string) =>
    programFiles(
      {
        ...module,
        frame(lines) {
          // (#10713) The offer alone is in the ordinary unit too. Only the weighted one marks sites.
          if (lines.some((line) => line.startsWith(offer)) && lines.some((line) => line.includes(" noinline"))) {
            attempts++;
            throw new RangeError(message);
          }
          return module.frame(lines);
        },
      },
      "whole",
      limit,
      [edge],
    );
  expect(build("Invalid string length")).toEqual(programFiles(module, "whole", limit));
  expect(attempts).toBe(1);
  expect(() => build("bad operand")).toThrow("bad operand");
});

it("ranks current direct edges and limits both new copies and their input text", () => {
  const targets = ["a", "b", "c", "d", "e", "f"];
  const small = new Map(
    targets.map((target) => ["@" + target, { head: "fastcc i32 @" + target + "()", body: "  ret i32 0" }]),
  );
  const base = new Map([...small].map(([key, f]) => [key, "declare hidden " + f.head]));
  const own = new Set(["@main", "@other", "@outer"]);
  const weights = targets.map((callee, i) => ({
    caller: "main",
    callee,
    weight: i + 1,
  }));
  weights.push({ caller: "outer", callee: "a", weight: 100 });
  const apply = trainedImports(weights, small, new Map());
  const call = (name: string) => "  call fastcc i32 @" + name + "()\n";
  const direct = (wrapper: string, single = false) => {
    const uses = new Map(targets.map((t) => ["@" + t, single ? 1 : 2]));
    return apply(base, own, uses, [targets.map(call).join(""), single ? "" : targets.map(call).join(""), wrapper])!;
  };
  const names = (parts: string[]) =>
    parts.filter((text) => text.startsWith("define")).map((s) => s.match(/@(\w+)\(/)![1]);
  expect(names(direct(call("main")))).toEqual(["a", "d", "e", "f"]);
  expect(names(direct("  call fastcc i32 %dynamic()\n"))).toEqual(["c", "d", "e", "f"]);
  // Even below 100 sites only the hot caller can inline newly available code.
  expect(
    direct(call("main"))
      .join("\n")
      .match(/ noinline/g),
  ).toHaveLength(4);
  expect(direct(call("other")).at(-2)).toContain("@f() noinline");
  expect(direct(call("other"), true).join("\n")).not.toContain(" noinline");

  for (const other of [call("a").repeat(60000), "  call fastcc i32 @a() noinline\n"])
    expect(apply(base, own, new Map([["@a", other.split("\n").length]]), [call("a"), other, ""])).toBeUndefined();
});

it("keeps a group indivisible if it would exceed the copy budget", () => {
  const helper = {
    head: "fastcc i32 @f()",
    body: " ".repeat(1100) + "ret i32 3",
  };
  const apply = trainedImports([{ caller: "main", callee: "f", weight: 1 }], new Map([["@f", helper]]), new Map());
  const call = "  call fastcc i32 @f()\n";
  // A local definition is absent from both sets of external imports.
  expect(apply(new Map(), new Set(["@main", "@f"]), new Map([["@f", 1]]), [call, helper.body])).toBeUndefined();
  const input = new Map([["@f", "declare hidden " + helper.head]]);
  const from = (hot: number) =>
    apply(input, new Set(["@main", "@cold"]), new Map([["@f", 40000]]), [call.repeat(hot), call.repeat(40000 - hot)]);
  expect(from(2000)).toBeUndefined();
  expect(from(1000)?.[0]).toContain("available_externally");
});
