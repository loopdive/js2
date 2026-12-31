// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compileMulti } from "../src/index.js";
import * as checker from "../src/checker/index.js";
import * as erasure from "../src/ir-option/javascript-program.js";
import * as typed from "../src/ir/prepared-program/program-prepare-ir.js";
import { draftProgramAbi, prepareIrProgramAbiEntries } from "../src/ir/prepared-program/program-abi-contracts.js";
import { irVal } from "../src/ir/core/types.js";
import * as producer from "../src/ir/prepared-program/program-source.js";
import * as bodies from "../src/ir/prepared-program/numeric-bodies.js";
import { storeOptimization } from "../src/ir/prepared-program/optimization-store.js";
import { watchProgramGraph } from "../src/ir/prepared-program/watched-program.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  watchProgramGraph(undefined);
  setPreparedValidation(checking);
  vi.restoreAllMocks();
});

const entry = 'import {run} from "./uses.js";console.log(run(7));';
function project(values: number[], main = entry) {
  const [a, b, c, d, e] = values;
  return {
    "./base.js": `let a=${a}, b=${b}; export function base(x){return (x+a)*b + ${c};}`,
    "./uses.js": `import {base} from "./base.js";export function run(x){return base(x)*${d}+${e};};`,
    "./entry.js": main,
  };
}

async function compiled(files: ReturnType<typeof project>, key?: number) {
  watchProgramGraph(key === undefined ? undefined : Uint8Array.of(key));
  const issue = vi.spyOn(typed, "prepareTypedIrProgram").mockClear();
  const lower = vi.spyOn(bodies, "lowerNumericBody").mockClear();
  const prepare = vi.spyOn(producer, "prepareIrProgramSources").mockClear();
  const result = await compileMulti(files, "./entry.js", {
    target: "linear",
    environment: "wasi",
    laneWidth: "open",
    optimize: false,
    performanceReport: false,
    runtimeEvalProvider: false,
  });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const source = prepare.mock.results.at(-1)?.value;
  expect(source?.kind).toBe("prepared");
  const issued: ReturnType<typeof typed.prepareTypedIrProgram> | undefined = issue.mock.results.at(-1)?.value;
  if (issued?.kind !== "prepared") throw new Error("expected prepared program");
  return {
    entries: issued.program.abi.entries,
    lowered: lower.mock.calls.length,
    packet: producer.captureTypedIrProgramInput(source),
    binary: Buffer.from(result.binary!),
  };
}

it("enables downstream reuse only after the numeric producer accepts the edit", async () => {
  const files = project([1, 2, 3, 4, 5]);
  const edited = project([9, 2, 3, 4, 5]);
  const fresh = await compiled(edited);
  const onReuse = vi.fn();
  const build = async (input: typeof files) => {
    const finish = storeOptimization({ read: () => undefined, write: vi.fn() }, onReuse);
    try {
      return await compiled(input, 1);
    } finally {
      finish(false);
    }
  };
  await build(files);
  expect(onReuse).not.toHaveBeenCalled();
  const next = await build(edited);
  expect(next.lowered).toBe(0);
  expect(next.binary.equals(fresh.binary)).toBe(true);
  expect(onReuse).toHaveBeenCalledTimes(1);
  const changed = { ...edited, "./base.js": edited["./base.js"].replace("x+a", "x-a") };
  expect((await build(changed)).lowered).toBe(0);
  expect(onReuse).toHaveBeenCalledTimes(2);
  const unsupported = { ...changed, "./base.js": changed["./base.js"].replace("x-a", "x%a") };
  expect((await build(unsupported)).lowered).toBeGreaterThan(0);
  expect(onReuse).toHaveBeenCalledTimes(2);
});

it("binds by occurrence and refreshes the entire source inventory and startup ranges", async () => {
  const versions = [
    [1, 1, 1, 1, 1],
    [9, 321, 1, 42, 1],
    [121, 33, 1, 1, 12345],
    [1, 1, 13, 1, 1],
    [1, 1, 1, 1, 1],
  ];
  const fresh = [];
  for (const values of versions) fresh.push(await compiled(project(values)));
  for (const [i, values] of versions.entries()) {
    const current = await compiled(project(values), 1);
    expect(current.lowered).toBe(i === 0 ? fresh[0]!.lowered : 0);
    expect(current.binary.equals(fresh[i]!.binary)).toBe(true);
    expect(current.packet).toStrictEqual(fresh[i]!.packet);
  }
});

it("tracks the operand tree across simultaneous edits in several files and successive revisions", async () => {
  const versions = [
    ["(x+a)*b + 3", "base(x)*4+5"],
    ["(x-a)/b - 123", "base(x)-45+6"],
    ["(x*a)+b - 9", "base(x)/2*1234"],
    ["(x/a)-b + 35", "base(x)*4-17"],
  ] as const;
  const inputs = versions.map(([base, run], i) => {
    const files = project([i ? 123 : 1, 2, 3, 4, 5]);
    files["./base.js"] = files["./base.js"].replace("(x+a)*b + 3", base);
    files["./uses.js"] = files["./uses.js"].replace("base(x)*4+5", run);
    return files;
  });
  const expected = [];
  for (const files of inputs) expected.push(await compiled(files));
  expect((await compiled(inputs[0]!, 1)).lowered).toBeGreaterThan(0);
  for (const i of [1, 2, 3, 0]) {
    const built = await compiled(inputs[i]!, 1);
    expect(built.lowered).toBe(0);
    expect(built.packet).toStrictEqual(expected[i]!.packet);
    expect(built.binary.equals(expected[i]!.binary)).toBe(true);
  }
});

it("requires the same graph, command, entry and literal grammar", async () => {
  const files = project([1, 1, 1, 1, 1]);
  expect((await compiled(files, 1)).lowered).toBeGreaterThan(0);
  expect((await compiled(files, 2)).lowered).toBeGreaterThan(0);
  for (const replacement of ["0", "0x20", "1e2", "-4", "2147483648", "3 /*new*/", "3+5"]) {
    const edited = { ...files, "./base.js": files["./base.js"].replace("a=1", "a=" + replacement) };
    expect((await compiled(edited, 2)).lowered, replacement).toBeGreaterThan(0);
    await compiled(files, 2);
  }
  expect((await compiled({ ...files, "./entry.js": entry.replace("7", "12") }, 2)).lowered).toBeGreaterThan(0);
  await compiled(files, 2);
  setPreparedValidation(true);
  expect((await compiled(project([3, 5, 8, 7, 9]), 2)).lowered).toBeGreaterThan(0);
});

it("retains unchanged bodies across successive edits and discards a partial match", async () => {
  const versions = [
    [1, 1, 1, 1, 1],
    [9, 1, 1, 1, 1],
    [9, 1, 1, 9, 1],
    [9, 1, 1, 1, 1],
  ];
  const changed = project([123, 4, 5, 6, 7]);
  changed["./uses.js"] = changed["./uses.js"].replace("*6+", "-6*");
  const fresh = await compiled(changed);
  const runs: Awaited<ReturnType<typeof compiled>>[] = [];
  for (const values of versions) runs.push(await compiled(project(values), 1));
  const body = (n: number, name: string) => runs[n]!.packet.ir.functions.find((fn) => fn.name === name)!;
  expect(body(0, "run")).toBeDefined();
  expect(body(0, "run")).toBe(body(1, "run"));
  expect(body(0, "<module-init>")).toBeDefined();
  const initializer = runs[1]!.packet.ir.functions.find((fn) =>
    fn.blocks[0]!.instrs.some((op) => op.kind === "global.set"),
  );
  expect(initializer).toBeDefined();
  expect(runs[2]!.packet.ir.functions.includes(initializer!)).toBe(true);
  expect(body(1, "run")).not.toBe(body(2, "run"));
  expect(runs[1]!.packet).toStrictEqual(runs[3]!.packet);
  const rebuilt = await compiled(changed, 1);
  expect(rebuilt.lowered).toBeGreaterThan(0);
  expect(rebuilt.packet).toStrictEqual(fresh.packet);
  expect(rebuilt.binary.equals(fresh.binary)).toBe(true);
});

it("keeps dynamic entries and modules with side effects on the full producer", async () => {
  for (const sideEffect of [true, false]) {
    for (const value of [1, 32]) {
      const files = project([value, 1, 1, 1, 1], sideEffect ? entry : entry.replace("run(7)", "run(7) + 2"));
      if (sideEffect) files["./base.js"] += "a++;";
      expect((await compiled(files, 1)).lowered).toBeGreaterThan(0);
    }
  }
});

it("reuses the command checks only for the same unaltered JavaScript interface", async () => {
  const checked = vi.spyOn(erasure, "javaScriptProgram");
  const files = project([1, 2, 3, 4, 5]);
  const edited = project([21, 22, 32, 99, 123]);
  const fresh = await compiled(edited);
  await compiled(files, 1);
  checked.mockClear();
  const analyze = vi.spyOn(checker, "analyzeMultiSource");
  const next = await compiled(edited, 1);
  expect(analyze).toHaveBeenCalledOnce();
  expect(checked).not.toHaveBeenCalled();
  expect(next.binary.equals(fresh.binary)).toBe(true);
  expect(next.packet).toStrictEqual(fresh.packet);
  await compiled(files, 1);
  expect(checked).not.toHaveBeenCalled();
  await compiled(edited, 2);
  expect(checked).toHaveBeenCalledOnce();
  checked.mockClear();
  await compiled({ ...files, "./entry.js": entry.replace("7", "8") }, 2);
  expect(checked).toHaveBeenCalledOnce();
});

it("checks syntax errors after numeric edits and recovers on the next save", async () => {
  const files = project([1, 2, 3, 4, 5]);
  const invalid = { ...files, "./base.js": files["./base.js"].replace("a=1", "a=;") };
  const options = { target: "linear", environment: "wasi", laneWidth: "open", optimize: false } as const;
  const fresh = await compileMulti(invalid, "./entry.js", options);
  expect(fresh.success).toBe(false);
  watchProgramGraph(Uint8Array.of(1));
  const baseline = await compileMulti(files, "./entry.js", options);
  expect(baseline.success).toBe(true);
  const failed = await compileMulti(invalid, "./entry.js", options);
  expect(failed.success).toBe(false);
  expect(failed.errors).toStrictEqual(fresh.errors);
  const checked = vi.spyOn(erasure, "javaScriptProgram");
  const restored = await compileMulti(files, "./entry.js", options);
  expect(checked).toHaveBeenCalledOnce();
  expect(restored.binary).toEqual(baseline.binary);
});

it("keeps checking transformed inputs even if their emitted JavaScript has numeric bodies", async () => {
  const checked = vi.spyOn(erasure, "javaScriptProgram");
  watchProgramGraph(Uint8Array.of(1));
  for (const n of [1, 2]) {
    const files = project([n, 2, 3, 4, 5]);
    files["./base.js"] = files["./base.js"].replace("b=2", "b=ENV");
    const result = await compileMulti(files, "./entry.js", {
      target: "linear",
      environment: "wasi",
      laneWidth: "open",
      optimize: false,
      define: { ENV: "1" },
    });
    expect(result.success).toBe(true);
  }
  expect(checked).toHaveBeenCalledTimes(2);
});

it("shares only frozen declarations from the same graph with checks off", async () => {
  const edited = project([9, 2, 3, 4, 5]);
  const fresh = await compiled(edited);
  const first = await compiled(project([1, 2, 3, 4, 5]), 1);
  const next = await compiled(edited, 1);
  expect(next.entries).toStrictEqual(fresh.entries);
  expect(next.binary.equals(fresh.binary)).toBe(true);
  const shared = next.entries.filter((entry, i) => entry === first.entries[i]);
  expect(shared.every(Object.isFrozen)).toBe(true);
  expect(shared.some(({ plan }) => plan.intent.kind === "callable" && plan.intent.origin === "source")).toBe(true);
  expect(shared.some(({ plan }) => plan.intent.kind === "callable" && plan.intent.origin === "module-alias")).toBe(
    true,
  );
  expect(shared.some(({ contract }) => contract.kind === "global")).toBe(true);
  const other = await compiled(edited, 2);
  expect(other.entries.some((entry, i) => entry === next.entries[i])).toBe(false);
  setPreparedValidation(true);
  const checked = await compiled(edited, 2);
  expect(checked.entries.some((entry, i) => entry === other.entries[i])).toBe(false);
});

it("rebuilds changed declarations and all aliases of changed targets", async () => {
  const { packet } = await compiled(project([1, 2, 3, 4, 5]), 1);
  const prior = prepareIrProgramAbiEntries(packet);
  const draft = draftProgramAbi(packet, []);
  const changed = irVal({ kind: "i64" });
  const vary = (input: typeof packet) => {
    const entries = prepareIrProgramAbiEntries(input, [], prior);
    expect(entries).toStrictEqual(prepareIrProgramAbiEntries(input));
    expect(entries).not.toStrictEqual(prior);
    expect(draft.finish(input, [])).toStrictEqual(entries);
  };
  for (const key of ["params", "results", "name"]) {
    const functions = packet.ir.functions.map((fn) => {
      if (fn.name !== "base") return fn;
      if (key === "name") return { ...fn, name: "renamed" };
      if (key === "results") return { ...fn, resultTypes: [changed] };
      return { ...fn, params: fn.params.map((param) => ({ ...param, type: changed })) };
    });
    vary({ ...packet, ir: { ...packet.ir, functions } });
  }
  vary({ ...packet, globals: packet.globals.map((g) => ({ ...g, binding: { ...g.binding, type: changed } })) });
  vary({
    ...packet,
    callables: packet.callables.map((alias) => (alias.kind === "source" ? alias : { ...alias, localName: "other" })),
  });
  vary({
    ...packet,
    inventory: { ...packet.inventory, sources: packet.inventory.sources.map((s) => ({ ...s, order: s.order + 1 })) },
  });
});

it("keeps declarations when only bodies change and computes exports and orders anew", async () => {
  const { packet } = await compiled(project([1, 2, 3, 4, 5]), 1);
  const { draft, finish } = draftProgramAbi(packet, []);
  const functions = packet.ir.functions.map((fn) => ({ ...fn, blocks: fn.blocks.slice() }));
  const input = { ...packet, ir: { ...packet.ir, functions } };
  const again = finish(input, []);
  expect(again).not.toBe(draft);
  expect(again).toStrictEqual(prepareIrProgramAbiEntries(input));
  expect(again.slice(0, functions.length).every((entry, i) => entry === draft[i])).toBe(true);
  expect(again.some((entry, i) => entry.contract.kind === "global" && entry === draft[i])).toBe(true);
  expect(again.some((entry, i) => entry.plan.aliasOf && entry === draft[i])).toBe(true);
  const reversed = { ...input, ir: { ...input.ir, functions: functions.slice().reverse() } };
  expect(finish(reversed, [])).toStrictEqual(prepareIrProgramAbiEntries(reversed));
  expect(finish(input, [])).toStrictEqual(again);
});

it("keeps startup only when every numeric token keeps its own width", async () => {
  const versions = [
    [1, 22, 3, 44, 5],
    [2, 33, 4, 55, 6],
    [66, 7, 8, 55, 6],
    [77, 8, 9, 66, 7],
  ];
  const clean = [];
  for (const values of versions) clean.push(await compiled(project(values)));
  const watched = [];
  for (const [i, values] of versions.entries()) {
    const current = await compiled(project(values), 1);
    expect(current.packet).toStrictEqual(clean[i]!.packet);
    expect(current.binary.equals(clean[i]!.binary)).toBe(true);
    watched.push(current.packet);
  }
  expect(watched[1]!.inventory).not.toBe(watched[0]!.inventory);
  expect(watched[1]!.startup).toBe(watched[0]!.startup);
  // One declaration grows and another shrinks. The containing file has unchanged size.
  expect(watched[2]!.startup).not.toBe(watched[1]!.startup);
  expect(watched[3]!.startup).toBe(watched[2]!.startup);
});

it("binds plain printed strings independently of numbers in a different module", async () => {
  const versions = [
    [1, "early", "north"],
    [1, "later", "south"],
    [18, "other", "coast"],
    [19, "coast", "coast"],
  ] as const;
  const files = versions.map(([n, x, y]) =>
    project([n, 2, 3, 4, 5], entry + 'console.log("' + x + '");console.log("' + y + '");'),
  );
  const clean = [];
  for (const file of files) clean.push(await compiled(file));
  for (const [i, file] of files.entries()) {
    const built = await compiled(file, 1);
    if (i === 1 || i === 2) expect(built.lowered).toBe(0);
    expect(built.binary.equals(clean[i]!.binary)).toBe(true);
    expect(built.packet).toStrictEqual(clean[i]!.packet);
  }
});

it("requires the same literal boundaries, direct output use and a simple spelling", async () => {
  const tagged = (source: string) => project([1, 2, 3, 4, 5], entry + "console.log(" + source + ");");
  const first = tagged('"word"');
  for (const replacement of ['"longer"', '"über"', '"x\\ny"', "'word'", '"a"+"b"', "run(3)"]) {
    const file = tagged(replacement);
    const clean = await compiled(file);
    await compiled(first, 1);
    const built = await compiled(file, 1);
    expect(built.lowered, replacement).toBeGreaterThan(0);
    expect(built.binary.equals(clean.binary)).toBe(true);
    expect(built.packet).toStrictEqual(clean.packet);
  }
});
