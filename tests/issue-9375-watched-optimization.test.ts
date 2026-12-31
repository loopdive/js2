// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandWrites, optimizationStore } from "../src/cli/command-store.js";
import { storeOptimization } from "../src/ir/prepared-program/optimization-store.js";
import { compileMulti } from "../src/index.js";
import { observingBound, observedBound } from "../src/ir/analysis/observed-bound.js";
import * as closures from "../src/ir/functions/source-closure-invocation.js";
import { AbortBodies } from "../src/ir/control-flow/abort-bodies.js";
import * as local from "../src/ir/prepared-program/local-bodies.js";
import * as middle from "../src/ir/prepared-program/program-middleend-ir.js";
import * as typed from "../src/ir/prepared-program/program-prepare-ir.js";
import { watchFunctions } from "../src/shared/contracts/watch-session.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  watchFunctions(false);
  setPreparedValidation(checking);
  vi.restoreAllMocks();
});

const example = (word: string, n = 1) => `function f(x){return x+${n}} f(7); console.log("${word}");`;

async function build(text: string, extra: Record<string, string> = {}) {
  const prepare = vi.spyOn(typed, "prepareTypedIrProgram").mockClear();
  const optimize = vi.spyOn(middle, "optimizePreparedIrProgramIr").mockClear();
  const result = await compileMulti({ ...extra, "./entry.js": text }, "./entry.js", {
    target: "linear",
    environment: "wasi",
    laneWidth: "open",
    optimize: false,
    performanceReport: false,
    runtimeEvalProvider: false,
  });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const issued: ReturnType<typeof typed.prepareTypedIrProgram> | undefined = prepare.mock.results.at(-1)?.value;
  if (issued?.kind !== "prepared") throw new Error("expected prepared program");
  const { ir, allocations, derivedUnits } = issued.program;
  return { runs: optimize.mock.calls.length, ir, allocations, derivedUnits, binary: Buffer.from(result.binary!) };
}

it("reuses the optimized program for output text and leaves the previous program unchanged", async () => {
  const versions = ["north", "south", "round"].map((word) => example(word));
  const fresh = [];
  for (const text of versions) fresh.push(await build(text));
  watchFunctions(true);
  const first = await build(versions[0]!);
  expect(first.runs).toBe(1);
  for (const i of [1, 2]) {
    const next = await build(versions[i]!);
    expect(next.runs).toBe(0);
    expect(next).toStrictEqual({ ...fresh[i], runs: 0 });
  }
  expect(first).toStrictEqual(fresh[0]);
});

it("recomputes when the body, dataflow, spelling class or allocation population changes", async () => {
  const versions = [
    example("tiny"),
    example("text", 2),
    example("a longer word", 2),
    example("Fünf", 2),
    example("okay", 2),
    'let text="okay"; console.log(text==="next" ? 1 : 0,text);',
    'let text="next"; console.log(text==="next" ? 1 : 0,text);',
    'console.log("once" + "more");',
    'console.log("then" + "more");',
    'console.log("same"); console.log("same");',
    'console.log("same"); console.log("twin");',
    'console.log("same"); console.log("same");',
  ];
  const fresh = [];
  for (const text of versions) fresh.push(await build(text));
  watchFunctions(true);
  for (const [i, text] of versions.entries()) {
    const current = await build(text);
    expect(current.runs, text).toBe(1);
    expect(current).toStrictEqual(fresh[i]);
  }
});

it("keeps the previous answer inside its watch session and respects intermediate validation", async () => {
  watchFunctions(true);
  await build(example("Monday"));
  watchFunctions(true);
  expect((await build(example("Friday"))).runs).toBe(1);
  expect((await build(example("Sunday"))).runs).toBe(0);
  setPreparedValidation(true);
  expect((await build(example("Monday"))).runs).toBe(1);
});

it("compares all code and allocation records when class code also changes", async () => {
  const version = (message: string, addition: number) => `
 class Counter{constructor(){this.value=0} add(n){this.value+=n}}
 const counter=new Counter();
 for (let i=0;i<5;i++)counter.add(i+${addition});
 console.log(counter.value);
 console.log("${message}");`;
  const v = [version("cold", 1), version("warm", 1), version("next", 2), version("last", 2)];
  const clean = [];
  for (const text of v) clean.push(await build(text));
  watchFunctions(true);
  for (const [i, text] of v.entries()) {
    const result = await build(text);
    expect(result.runs, String(i)).toBe(i % 2 === 0 ? 1 : 0);
    expect(result).toStrictEqual({ ...clean[i], runs: result.runs });
  }
});

it("rebinds multiple sites and retains the string encoding class", async () => {
  const v = [
    'console.log("Blau"); console.log("Grün");',
    'console.log("Gelb"); console.log("Öfen");',
    'console.log("Gold"); console.log("Wein");',
  ];
  const clean = [];
  for (const text of v) clean.push(await build(text));
  watchFunctions(true);
  for (const [i, text] of v.entries()) {
    const result = await build(text);
    expect(result.runs, String(i)).toBe(i === 1 ? 0 : 1);
    expect(result).toStrictEqual({ ...clean[i], runs: result.runs });
  }
});

it("tracks a text change in a dependency and rejects a simultaneous change in its importer", async () => {
  const source = (text: string, n: number) =>
    build(`import {print} from "./module.js"; print(${n});`, {
      "./module.js": `export function print(n){console.log(n);console.log("${text}");}`,
    });
  const clean = await source("after", 7);
  const changed = await source("later", 9);
  watchFunctions(true);
  await source("first", 7);
  const after = await source("after", 7);
  expect(after).toStrictEqual({ ...clean, runs: 0 });
  expect(await source("later", 9)).toStrictEqual(changed);
});

it("does not publish a partial update when a later literal would collide", async () => {
  const program = (a: string, b: string) => `console.log("${a}");console.log("${b}");console.log("fixed");`;
  const versions = [
    program("basic", "right"),
    program("other", "fixed"),
    program("basic", "right"),
    program("other", "words"),
  ];
  const fresh = [];
  for (const text of versions) fresh.push(await build(text));
  watchFunctions(true);
  const results = [];
  for (const text of versions) results.push(await build(text));
  expect(results.map((r) => r.runs)).toEqual([1, 1, 1, 0]);
  for (const [i, result] of results.entries()) expect(result).toStrictEqual({ ...fresh[i], runs: result.runs });
});

function coldBuilds() {
  let bytes: Buffer | undefined;
  const files = {
    read: vi.fn(() => bytes),
    write: vi.fn((_: string | Uint8Array, row: string | Uint8Array) => {
      bytes = Buffer.from(row as Uint8Array);
    }),
  };
  return {
    files,
    async run(text: string, key = 1, success = true) {
      const finish = storeOptimization(optimizationStore(files, Uint8Array.of(key)));
      try {
        const result = await build(text);
        finish(success);
        return result;
      } finally {
        finish(false);
      }
    },
    damage() {
      if (!bytes) throw new Error("expected saved revision");
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    },
  };
}

it("restores class shapes, allocation identities and the new text across command invocations", async () => {
  const source = (word: string, n = 1) =>
    `class C {constructor(){this.n=0} add(x){this.n+=x}} const c=new C();for(let i=0;i<5;i++)c.add(i+${n}); console.log(c.n); console.log("${word}");`;
  const { files, run } = coldBuilds();
  const cases: [string, number][] = [
    [source("Monday"), 1],
    [source("Friday"), 0],
    [source("Sunday"), 0],
    [source("Sunday", 2), 1],
    [source("Monday", 2), 0],
    [source("June", 2), 1],
  ];
  for (const [text, runs] of cases) {
    const fresh = await build(text);
    expect(fresh.runs).toBe(1);
    expect(await run(text)).toStrictEqual({ ...fresh, runs });
  }
  expect(files.write).toHaveBeenCalledTimes(3);
});

it("drops a corrupt or differently keyed entry, bypasses the cache during validation and never commits a failed build", async () => {
  const { files, run, damage } = coldBuilds();
  await run(example("here"), 1, false);
  expect(files.write).not.toHaveBeenCalled();
  await run(example("here"));
  expect((await run(example("away"))).runs).toBe(0);
  expect((await run(example("here"), 2)).runs).toBe(1);
  damage();
  const text = example("next");
  expect(await run(text, 2)).toStrictEqual(await build(text));
  files.read.mockClear();
  files.write.mockClear();
  setPreparedValidation(true);
  expect((await run(example("last"), 2)).runs).toBe(1);
  expect(files.read).not.toHaveBeenCalled();
  expect(files.write).not.toHaveBeenCalled();
});

it("round-trips the exceptional fields of a saved question without losing references or reading accessors", async () => {
  const { files, run } = coldBuilds();
  await run(example("text"));
  const store = optimizationStore(files, Uint8Array.of(1));
  const brand = Symbol("shape");
  const cached = store.read(brand)!;
  if (!cached.input) throw new Error("expected saved optimization");
  const bits = new DataView(new ArrayBuffer(8));
  const payload = 0xfff800000000003an;
  bits.setBigUint64(0, payload);
  const shared = Object.freeze({ [brand]: true, value: bits.getFloat64(0) });
  const question = Object.freeze(Object.assign(Object.create(null), { one: shared, two: shared }));
  const put = (question: unknown) => store.write(brand, { ...cached, input: { ...cached.input, question } });
  put(question);
  expect(files.write).toHaveBeenCalledTimes(2);
  const replay = store.read(brand)!.input!.question as { one: typeof shared; two: typeof shared };
  expect(Object.getPrototypeOf(replay)).toBeNull();
  expect(Object.isFrozen(replay) && Object.isFrozen(replay.one)).toBe(true);
  expect(replay.one).toBe(replay.two);
  expect(replay.one[brand]).toBe(true);
  bits.setFloat64(0, replay.one.value);
  expect(bits.getBigUint64(0)).toBe(payload);
  const get = vi.fn();
  files.write.mockClear();
  put({ [Symbol("other")]: true });
  put(Object.defineProperty({}, "hidden", { enumerable: true, get }));
  put(new Map());
  expect(get).not.toHaveBeenCalled();
  expect(files.write).not.toHaveBeenCalled();
});

it("does not read or write a whole program just for the newline added to numeric output", async () => {
  const { files, run } = coldBuilds();
  const code = (n: number) => `function f(x){return x+${n}} console.log(f(7));`;
  for (const n of [1, 2]) expect(await run(code(n))).toStrictEqual(await build(code(n)));
  expect(files.read).not.toHaveBeenCalled();
  expect(files.write).not.toHaveBeenCalled();
});

it("prepares snapshots beside native jobs and publishes once only on successful completion", async () => {
  const { files } = coldBuilds();
  const commands = (key: number) => {
    const batch = new CommandWrites();
    const staged = batch.stage(files);
    const store = optimizationStore(staged, Uint8Array.of(key));
    batch.register(storeOptimization(store));
    return batch;
  };
  const aborted = commands(7);
  await build(example("abort"));
  aborted.close(false);
  expect(files.write).not.toHaveBeenCalled();
  const failed = commands(8);
  await build(example("failed"));
  failed.prepare(true);
  failed.close(false);
  expect(files.write).not.toHaveBeenCalled();
  const linked = commands(9);
  await build(example("linked"));
  linked.prepare(true);
  expect(files.write).not.toHaveBeenCalled();
  linked.close(true);
  linked.close(true);
  expect(files.write).toHaveBeenCalledOnce();
});

it(
  "reuses only the lowering of a proven final output and preserves the numbered diagnostics",
  { timeout: 60000 },
  async () => {
    const { run } = coldBuilds();
    const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
    const sites = vi.spyOn(AbortBodies.prototype, "sites");
    const program = (word: string, n = 1) =>
      `var f = function(v){return new RegExp(v + "{10001}")}; f("a"); console.log(${n}); console.log("${word}");`;
    const cases: [string, boolean][] = [
      [program("Monday"), false],
      [program("Friday"), true],
      [program("Sunday"), true],
      [program("Monday", 2), false],
      [program("June", 2), false],
      [program("July", 2), true],
      [program("Ju\\x6cy", 2), false],
      [program("Joël", 2), false],
    ];
    for (const [source, reused] of cases) {
      sites.mockClear();
      const fresh = await build(source);
      const rows = sites.mock.results.at(-1)?.value;
      expect(rows?.length).toBeGreaterThan(0);
      prepare.mockClear();
      sites.mockClear();
      const current = await run(source);
      expect(prepare.mock.calls.length === 0, source).toBe(reused);
      expect(sites.mock.results.at(-1)?.value).toStrictEqual(rows);
      expect(current).toStrictEqual({ ...fresh, runs: current.runs });
    }
  },
);

it("requires a unique final output and compares both sides of the token", async () => {
  const { run } = coldBuilds();
  const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
  const program = (text: string, suffix = "") => `console.log("fixed"); console.log("${text}");${suffix}`;
  for (const source of [program("basic"), program("fixed"), program("other"), program("words", "//changed")]) {
    const fresh = await build(source);
    prepare.mockClear();
    const current = await run(source);
    expect(prepare).toHaveBeenCalled();
    expect(current).toStrictEqual({ ...fresh, runs: current.runs });
  }
});

it("rejects observed or populated diagnostic stores and preserves shared ids", () => {
  const observed = new AbortBodies(() => true);
  expect(observed.snapshotSites()).toBeUndefined();
  const source = new AbortBodies();
  const fn = { name: "test" } as Parameters<AbortBodies["site"]>[0];
  source.site(fn, "local");
  source.site(fn, "shared", true);
  const saved = source.snapshotSites()!;
  expect(observed.restoreSites(saved)).toBe(false);
  const target = new AbortBodies();
  expect(target.restoreSites(saved)).toBe(true);
  expect(target.restoreSites(saved)).toBe(false);
  expect(target.site(fn, "shared", true)).toBe(1);
  expect(target.site(fn, "local")).toBe(2);
  expect(target.sites().slice(0, 2)).toStrictEqual(source.sites());
});

it("reuses just source lowering for nested numeric tests and runs the value-sensitive optimizer", async () => {
  const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
  const { run, files } = coldBuilds();
  const program = (bound: string, operator = ">=", start = 15) =>
    `let x=${start};for(let i=0;i<2;i++){if(x ${operator} ${bound})x=2;x++}console.log(x)`;
  const cases: [string, boolean][] = [
    [program("15"), false],
    [program("17"), true],
    [program("11"), true],
    [program("19", ">=", 16), false],
    [program("13", ">=", 16), true],
    [program("13", "<=", 16), true],
    [program("18", "<=", 16), true],
    [program("123", "<=", 16), false],
    [program("1e2", "<=", 16), false],
  ];
  for (const [text, hit] of cases) {
    const fresh = await build(text);
    prepare.mockClear();
    const current = await run(text);
    expect(prepare.mock.calls.length === 0, text).toBe(hit);
    expect(current.runs).toBe(1);
    expect(current).toStrictEqual(fresh);
  }
  expect(files.write).toHaveBeenCalledTimes(3);
});

it("rebinds several directions and bounds in a nested buffer but checks every gap", async () => {
  const { run } = coldBuilds();
  const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
  const source = (first: string, second: string) =>
    `let x=15;for(let i=0;i<2;i++){if(x${first})x=2;if(x${second})x=8;x++}console.log(x)`;
  for (const [first, second, reused] of [
    [">/*a*/12", ">12", false],
    ["</*a*/12", ">12", true],
    ["</*a*/12", "<17", true],
    [">/*a*/19", "<17", true],
    ["</*b*/19", "<17", false],
    ["</*b*/17", ">17", true],
    ["</*b*/17", "==7", false],
  ] as const) {
    const text = source(first, second);
    const fresh = await build(text);
    prepare.mockClear();
    const current = await run(text);
    expect(prepare.mock.calls.length === 0, text).toBe(reused);
    expect(current).toStrictEqual(fresh);
  }
});

it("requires the same token positions when adding or dropping an equals sign", async () => {
  const { run } = coldBuilds();
  const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
  for (const [expr, reused] of [
    ["> 15", false],
    [">=15", false],
    ["<=15", true],
    ["< 15", false],
    ["> 14", true],
  ] as const) {
    const text = `let x=15;if(x${expr})x=2;console.log(x)`;
    const fresh = await build(text);
    prepare.mockClear();
    const current = await run(text);
    expect(prepare.mock.calls.length === 0, text).toBe(reused);
    expect(current).toStrictEqual(fresh);
  }
});

it("keeps comparison edits separate from output-only edits and rejects combinations", async () => {
  const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
  const { run } = coldBuilds();
  const program = (n: number, s: string) => `let x=15;if(x < ${n})x=2;else x=20;console.log(x);console.log("${s}");`;
  const cases: [string, boolean, number][] = [
    [program(15, "left"), false, 1],
    [program(17, "left"), true, 1],
    [program(17, "next"), true, 0],
    [program(19, "both"), false, 1],
  ];
  for (const [text, hit, runs] of cases) {
    const fresh = await build(text);
    prepare.mockClear();
    const current = await run(text);
    expect(prepare.mock.calls.length === 0, text).toBe(hit);
    expect(current).toStrictEqual({ ...fresh, runs });
  }
});

it("never reuses a hidden comparison when a function's source can be read", async () => {
  const prepare = vi.spyOn(closures, "prepareSourceClosureInvocations");
  const { run } = coldBuilds();
  for (const n of [12, 16]) {
    const text = `function C(){this.x=15}C.prototype.f=function(){if(this.x > ${n})this.x=2;};let c=new C;c.f();console.log(c.x);console.log(String(c.f));console.log("done")`;
    const fresh = await build(text);
    prepare.mockClear();
    expect(await run(text)).toStrictEqual(fresh);
    expect(prepare).toHaveBeenCalled();
  }
});

it("keeps local passes on unchanged functions while rerunning the whole-program optimizer", async () => {
  const text = (limit: number) => `
    function add(x){return x + 3}
    function twice(x){return x*2}
    let x=15;for(let i=0;i<2;i++){if(x >= ${limit})x=2;x++}console.log(twice(add(x)));
  `;
  const { run } = coldBuilds();
  const fresh = await build(text(18));
  const original = local.localBodies;
  const counts: number[][] = [];
  vi.spyOn(local, "localBodies").mockImplementation((functions, variant, state, step, source, prior) => {
    let visits = 0;
    const result = original(
      functions,
      variant,
      state,
      (fn) => {
        visits++;
        return step(fn);
      },
      source,
      prior,
    );
    counts.push([functions.length, visits]);
    return result;
  });
  const first = await run(text(12));
  expect(first.binary).not.toEqual(fresh.binary);
  expect(await run(text(18))).toStrictEqual(fresh);
  expect(counts).toHaveLength(2);
  const total = counts[0]![0]!;
  expect(total).toBeGreaterThan(1);
  expect(counts).toEqual([
    [total, total],
    [total, 1],
  ]);
});

it("reuses only a carried bound and stops when the value coincides with another constant", async () => {
  const { run, files } = coldBuilds();
  const program = (n: number) => `let x=+Date.now();if(x>${n})x=4933;console.log(x);console.log("done")`;
  const cases = [4930, 4931, 4932, 4933, 4934].map(program);
  const built = [];
  for (const text of cases) built.push(await run(text));
  expect(built.map((r) => r.runs)).toEqual([1, 0, 0, 1, 1]);
  expect(files.write).toHaveBeenCalledTimes(3);
  for (const [i, text] of cases.entries())
    expect(built[i]).toStrictEqual({ ...(await build(text)), runs: built[i]!.runs });
});

it("recomputes when range analysis needs the bound to decide which branch remains", async () => {
  const { run } = coldBuilds();
  for (const n of [42, 44, 43, 41]) {
    const text = `let x=42; if(x < ${n}) x=2;else x=20;console.log(x);console.log("flag");`;
    const current = await run(text);
    expect(current.runs).toBe(1);
    expect(current).toStrictEqual(await build(text));
  }
});

it("reuses a numeric command without requiring a second text literal", async () => {
  const { run } = coldBuilds();
  const program = (n: number) => `let x=+Date.now();if(x>${n})x=2;console.log(x)`;
  await run(program(5710));
  const saved = await run(program(5711));
  const hit = await run(program(5712));
  expect(saved).toStrictEqual({ ...(await build(program(5711))), runs: 0 });
  expect(hit).toStrictEqual({ ...(await build(program(5712))), runs: 0 });
});

it("restores the original constant after an interrupted observation", () => {
  const literal = { kind: "f64" as const, value: 41 };
  const descriptor = Object.getOwnPropertyDescriptor(literal, "value");
  expect(() =>
    observingBound(literal, () => {
      expect(observedBound?.range.max).toBe(41);
      expect(observedBound?.required).toBe(true);
      throw new Error("cancelled");
    }),
  ).toThrow("cancelled");
  expect(Object.getOwnPropertyDescriptor(literal, "value")).toEqual(descriptor);
  expect(observedBound).toBeUndefined();
});
