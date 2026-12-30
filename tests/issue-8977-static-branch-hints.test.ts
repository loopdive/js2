// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { O4_BR_ON_FLATTEN_OMISSION } from "../scripts/lib/npm-compat-perf.mjs";
import {
  compilePreparedBenchmark,
  type PreparedBenchmarkOptions,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";
import { emitBinary } from "../src/emit/binary.js";
import {
  applyStaticBranchHints,
  applyWasmBranchProfile,
  inspectWasmCode,
  type WasmBranchProfile,
  withoutBranchHints,
} from "../src/emit/branch-hints.js";
import type { Instr } from "../src/ir/types.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import {
  branchModule,
  call,
  empty,
  get,
  goOn,
  hintsOf,
  i32,
  literal,
  loop,
  trap,
  when,
  work,
} from "./helpers/branch-hint-modules.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";

const keep: Instr = { op: "local.tee", index: 0 };
const raise: Instr[] = [{ op: "throw", tagIdx: 0 }];
const callValue: Instr = { op: "call_ref", typeIdx: 0 };
const jump = (depth: number): Instr => ({ op: "br", depth });
const block = (body: Instr[]): Instr => ({ op: "block", blockType: empty, body });
const fixture = (body: Instr[], imported = false) => emitBinary(branchModule(body, imported));
const directions = (body: Instr[]) => hintsOf(applyStaticBranchHints(fixture(body)).binary);

describe("#8977, #9402, #9460 static branch hints", () => {
  it.each([
    ["the then arm traps", [get, when(trap, work)], 0],
    ["the else arm traps", [get, when(work, trap)], 1],
    ["a then arm without an else throws", [get, when(raise)], 0],
    ["the else arm throws", [get, when(work, raise)], 1],
    ["only the then arm calls", [get, when(call, work)], 0],
    ["only the else arm calls", [get, when(work, call)], 1],
    ["only the then arm calls a function value", [get, when([{ op: "ref.null", typeIdx: 0 }, callValue], work)], 0],
    ["the arm with the call leaves a block that is no loop", [block([get, when([...call, goOn])])], 0],
    ["a then arm without an else calls in a nested block", [get, when([block(call)])], 0],
    ["one arm traps after a call, the other calls", [get, when([...call, ...trap], call)], 0],
    ["the arm with the call is the one that goes on", [get, when(call, trap)], 1],
    ["the arm with the call goes on in the loop", [loop([block([get, when([...call, goOn])]), ...work])], 0],
    [
      "the arm with the call returns out of a loop",
      [loop([get, when([...call, literal(7), { op: "return" }]), jump(0)])],
      0,
    ],
    [
      "the arm with the call returns and the other goes round",
      [loop([get, when([...call, literal(7), { op: "return" }], [goOn])])],
      0,
    ],
    [
      "the arm with the call jumps out of the function",
      [loop([get, when([...call, literal(7), jump(2)]), jump(0)])],
      0,
    ],
    [
      "the arm with the call goes round a loop inside",
      [loop([...work, loop([...work, get, when([...call, goOn]), ...work])])],
      0,
    ],
  ] satisfies [string, Instr[], number][])("guesses the other arm when %s", (_, body, direction) => {
    expect(directions(body)).toEqual([[1, direction]]);
  });

  it.each([
    ["the then arm goes round and the loop ends behind the if", [loop([get, when([...call, goOn])])]],
    ["the else arm goes round", [loop([get, when(work, [...call, goOn])])]],
    ["an arm goes round behind the test for a missing value", [loop([get, { op: "i32.eqz" }, when([goOn], call)])]],
    ["an arm jumps out", [block([loop([get, when([...call, jump(2)]), jump(0)])])]],
    ["an arm jumps to the end of the loop", [loop([block([get, when([...call, jump(1)]), jump(1)])])]],
    ["a br_if jumps out", [block([loop([get, { op: "br_if", depth: 1 }, jump(0)])])]],
    ["a br_if jumps to the end of the loop", [loop([block([get, { op: "br_if", depth: 0 }, jump(1)])])]],
    [
      "an arm jumps to the end of the loop out of two blocks",
      [loop([block([block([get, when([...call, jump(1)]), jump(2)])])])],
    ],
    [
      "an arm goes round in both of its own arms",
      [loop([get, when([...call, get, when([...work, jump(2)], [jump(2)]), ...trap])])],
    ],
    ["an arm goes round where it does not trap", [loop([get, when([...call, block([...work, jump(2)]), ...trap])])]],
    ["an arm goes round out of a then arm", [loop([get, when([get, when([...call, jump(2)])], call)])]],
    [
      "an arm goes on to a jump out",
      [block([loop([block([get, { op: "br_if", depth: 0 }, ...work, jump(1)]), jump(1)])])],
    ],
    ["a br_if goes round in front of a jump out", [block([loop([...work, get, { op: "br_if", depth: 0 }, jump(1)])])]],
    ["a br_if goes round", [loop([...work, get, { op: "br_if", depth: 0 }])]],
  ] satisfies [string, Instr[]][])("makes no guess whether a loop goes on where %s", (_, body) => {
    expect(directions(body)).toEqual([]);
  });

  const word: Instr[] = [get, { op: "i64.extend_i32_u" }, { op: "i64.const", value: 3n }];
  it.each([
    ["a value is of a kind", [get, literal(3), { op: "i32.eq" }], 1],
    ["a value is not of a kind", [get, literal(3), { op: "i32.ne" }], 0],
    ["a kind is in a range", [get, literal(3), { op: "i32.le_u" }], 1],
    ["a kind is behind a range", [get, literal(3), { op: "i32.gt_u" }], 0],
    ["a flag is set", [get, literal(4), { op: "i32.and" }], 0],
    ["a whole value is null", [...word, { op: "i64.eq" }], 0],
    ["a number is small", [...word, { op: "i64.lt_u" }], 1],
    ["nothing is there", [get, { op: "i32.eqz" }], 0],
    ["a whole value is zero", [get, { op: "i64.extend_i32_u" }, { op: "i64.eqz" }], 0],
    ["two facts are true", [get, get, { op: "i32.and" }], 1],
    ["a value is of a kind, and keeps the answer", [get, literal(3), { op: "i32.eq" }, keep], 1],
    ["an object is loaded and kept", [get, { op: "i32.load", align: 2, offset: 0 }, keep], 1],
  ] satisfies [string, Instr[], number][])("knows the usual answer of the test whether %s", (_, test, direction) => {
    expect(directions([...test, when(work, work)])).toEqual([[1, direction]]);
    // It outranks a call in one arm, not a trap or the end of a loop.
    expect(directions([...test, when(call, work)])).toEqual([[1, direction]]);
    expect(directions([...test, when(work, call)])).toEqual([[1, direction]]);
    expect(directions([...test, when(trap, work)])).toEqual([[1, 0]]);
    expect(directions([...test, when(work, trap)])).toEqual([[1, 1]]);
    expect(directions([loop([...test, when([...call, goOn])])])).toEqual([]);
  });

  const nops = (count: number): Instr[] => Array.from({ length: count }, () => ({ op: "nop" }));
  const missing: Instr[] = [get, { op: "i32.eqz" }];
  it.each([
    ["a usual answer", [...missing, when(nops(40))], [...missing, when(nops(41))], 0],
    ["the only call", [get, when(work, [...nops(39), ...call])], [get, when(work, [...nops(40), ...call])], 1],
    ["a nested if", [...missing, when([get, when(nops(38))])], [...missing, when([get, when(nops(39))])], 0],
  ] satisfies [string, Instr[], Instr[], number][])("makes no large arm rare for %s", (_, small, large, direction) => {
    expect(directions(small)).toEqual([[1, direction]]);
    expect(directions(large)).toEqual([]);
  });

  it("makes a large arm rare that traps, and a large one likely", () => {
    expect(directions([get, when([...nops(41), ...trap])])).toEqual([[1, 0]]);
    expect(directions([...missing, when(work, nops(41))])).toEqual([[1, 0]]);
  });

  const answer = { kind: "val", type: { kind: "i64" } } as const;
  const none: Instr = { op: "i64.const", value: 9n };
  /** Leaves with `taken` where `test` holds, and calls for another answer where it does not. */
  const early = (taken: Instr[], test: Instr[]): Instr[] => [
    {
      op: "block",
      blockType: answer,
      body: [...taken, ...test, { op: "br_if", depth: 0 }, { op: "drop" }, ...call, none],
    },
    { op: "drop" },
  ];
  const result: Instr = { op: "i64.load", align: 3, offset: 0 };

  it("expects a br_if to leave with the result of a quick test", () => {
    expect(directions(early([get, result, get, result], [none, { op: "i64.ne" }]))).toEqual([[1, 1]]);
  });

  it("expects a br_if that takes a constant along to stay, for its check rarely fails (#10126)", () => {
    expect(directions(early([none], [get, result, { op: "i64.eqz" }]))).toEqual([[1, 0]]);
    expect(directions(early([none], [get, literal(3), { op: "i32.ne" }]))).toEqual([[1, 0]]);
  });

  it("expects any other br_if to stay", () => {
    const left = block([get, { op: "br_if", depth: 0 }, ...call]);
    expect(directions([left])).toEqual([[1, 0]]);
    expect(directions([loop([left, jump(0)])])).toEqual([[1, 0]]);
  });

  it("sees that an arm goes round where it does not trap", () => {
    for (const inner of [when(trap, [jump(2)]), when([jump(2)], trap)])
      expect(directions([loop([get, when([...call, get, inner, ...trap])])])).toHaveLength(1);
  });

  it("does not take an arm for the body of a loop that goes on behind it", () => {
    expect(directions([loop([get, when([...call, goOn]), ...work])])).toEqual([[1, 0]]);
  });

  it.each([
    ["neither arm stops or calls", [get, when(work, work)]],
    ["it compares two values", [get, get, { op: "i32.eq" }, when(work, work)]],
    ["it tests a loaded value that nobody keeps", [get, { op: "i32.load", align: 2, offset: 0 }, when(work, work)]],
    ["the comparison answers either way", [get, literal(3), { op: "i32.lt_s" }, when(work, work)]],
    ["both arms call", [get, when(call, call)]],
    ["both arms stop", [get, when(trap, raise)]],
    // `unreachable` behind the end of a block that never goes on is no trap.
    [
      "an arm goes round a loop until it returns",
      [get, when([loop([get, when([literal(7), { op: "return" }]), jump(0)]), ...trap], work)],
    ],
  ] satisfies [string, Instr[]][])("makes no guess when %s", (_, body) => {
    const binary = fixture(body);
    expect(applyStaticBranchHints(binary).binary).toBe(binary);
  });

  it("sees a trap in an inner arm as no end of the outer one, and its call as a call of the outer one", () => {
    expect(directions([get, when([get, when(trap)], work)])).toEqual([[1, 0]]);
    expect(directions([get, when([get, when(call)], work)])).toEqual([[1, 0, 0]]);
  });

  it.each([
    ["an if whose arms both stop", when(trap, raise)],
    ["a block that stops", block(trap)],
  ] satisfies [string, Instr][])("sees the end of the function in %s with nothing behind it", (_, inner) => {
    const flag = inner.op === "if" ? [get] : [];
    expect(directions([get, when([...flag, inner, ...trap], work)])).toEqual([[1, 0]]);
  });

  it("counts imported functions in the numbering of the section", () => {
    const { binary } = applyStaticBranchHints(fixture([get, when(call)], true));
    expect(hintsOf(binary)).toEqual([[1, 0]]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {
      host: { flag: 1, leaf() {} },
    });
    expect([0, 1].map(exports.run as (flag: number) => number)).toEqual([7, 7]);
  });
});

const copy = 'fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);';
/** A profile that says the opposite of the static rules for the only branch of `binary`. */
function trained(binary: Uint8Array): WasmBranchProfile {
  const functions = inspectWasmCode(withoutBranchHints(binary)).functions.map(({ name, opcodes, offsets }) => ({
    name,
    opcodes,
    directions: offsets.map(() => 1 as const),
  }));
  return { schema: "wasmgc-branch-hints-v1", functions };
}

describe("#9752 WasmGC reference checks", () => {
  const ref: Instr = { op: "ref.null.eq" };
  const test: Instr = { op: "ref.test", typeIdx: -20 }; // i31
  const isNull: Instr = { op: "ref.is_null" };
  const eqz: Instr = { op: "i32.eqz" };
  const leave: Instr = { op: "br_if", depth: 0 };

  it("keeps both outcomes, ignores unrelated integer tests and uses physical function indices", () => {
    const binary = fixture(
      [
        ref,
        test,
        when(work),
        get,
        when(call),
        ref,
        test,
        eqz,
        when(work),
        ref,
        isNull,
        when(work),
        block([ref, ref, { op: "ref.eq" }, eqz, leave]),
        block([ref, isNull, leave]),
        block([ref, { op: "ref.test_null.eq" }, eqz, leave]),
      ],
      true,
    );
    const hinted = applyStaticBranchHints(binary, "wasmgc");
    expect(hintsOf(hinted.binary)).toEqual([[1, 1, 0, 0, 0, 0, 0]]);
    expect(withoutBranchHints(hinted.binary)).toEqual(binary);
  });

  it("keeps a field flag observable with either outcome of br_if", () => {
    const mod = branchModule([
      block([
        get,
        { op: "struct.new", typeIdx: 2 },
        { op: "struct.get", typeIdx: 2, fieldIdx: 0 },
        leave,
        literal(9),
        { op: "return" },
      ]),
    ]);
    mod.types.push({ kind: "struct", fields: [{ type: i32, mutable: false }] });
    const { binary } = applyStaticBranchHints(emitBinary(mod), "wasmgc");
    expect(hintsOf(binary)).toEqual([[1, 0]]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    expect([0, 1].map(exports.run as (flag: number) => number)).toEqual([9, 7]);
  });

  it("uses a matching profile instead and respects compact builds", async () => {
    const input = fixture([ref, isNull, when(work)]);
    const options = { staticBranchHints: "wasmgc" } as const;
    await withFakeWasmOpt(copy, async () => {
      const trainedResult = await optimizeBinaryAsync(input, { ...options, wasmBranchProfile: trained(input) });
      expect(hintsOf(trainedResult.binary)).toEqual([[1, 1]]);
      const compact = await optimizeBinaryAsync(input, { ...options, prefer: "compact" });
      expect(hintsOf(compact.binary)).toEqual([]);
    });
  });

  it("prefers an explicit rare arm and leaves a second application byte-identical", () => {
    const binary = fixture([ref, test, { ...when(work, work), rare: "then" } as Instr, ref, test, when(work)]);
    const hinted = applyStaticBranchHints(binary, "wasmgc");
    expect(hintsOf(hinted.binary)).toEqual([[1, 0, 1]]);
    expect(applyStaticBranchHints(hinted.binary, "wasmgc").binary).toEqual(hinted.binary);
  });
});

describe("#8977 optimizeBinaryAsync", () => {
  const input = fixture([get, when(call)]);
  const staticBranchHints = true;

  it("retains the trained direction when Binaryen repeats the same BrOn failure", async () => {
    const line = "Fatal: Unsupported instruction for Flatten: BrOn";
    const run = (message: string, level: 3 | 4 = 4) =>
      withFakeWasmOpt(
        `if (!args.includes("--skip-pass=flatten")) {
  process.stderr.write(${JSON.stringify(message)});
  process.exit(1);
}
${copy}`,
        () => optimizeBinaryAsync(input, { level, wasmBranchProfile: trained(input) }),
      );
    const repeated = [line, line, ""].join("\r\n");
    for (const diagnostic of [repeated, line + line, line + line + "\n\n"]) {
      const result = await run(diagnostic);
      expect(result.optimized).toBe(true);
      expect(result.warning).toBe(O4_BR_ON_FLATTEN_OMISSION);
      expect(hintsOf(result.binary)).toEqual([[1, 1]]);
    }
    expect((await run(line + line + "Cast")).optimized).toBe(false);
    expect((await run(repeated, 3)).optimized).toBe(false);
    expect((await run(" " + repeated)).optimized).toBe(false);
    expect((await run(line + "\n" + "x".repeat(241))).optimized).toBe(false);
  });

  it("adds static hints, and a trained profile replaces them", async () => {
    await withFakeWasmOpt(copy, async () => {
      const plain = await optimizeBinaryAsync(input, { staticBranchHints });
      expect(plain).toMatchObject({ optimized: true, branchHints: 1 });
      expect(plain.warning).toBeUndefined();
      expect(hintsOf(plain.binary)).toEqual([[1, 0]]);
      for (const binary of [input, plain.binary]) {
        const result = await optimizeBinaryAsync(binary, { staticBranchHints, wasmBranchProfile: trained(input) });
        expect(hintsOf(result.binary)).toEqual([[1, 1]]);
      }
    });
  });

  it.each([
    ["nobody asks for them", {}],
    ["the build is a compact one", { staticBranchHints, prefer: "compact" }],
  ] as const)("adds none where %s, not even for a profile that does not fit", async (_, options) => {
    const stale = trained(fixture([get, when(work, call)]));
    for (const profile of [{}, { wasmBranchProfile: stale }]) {
      const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(input, { ...options, ...profile }));
      expect(result).toMatchObject({ optimized: true, binary: input });
      expect(result.branchHints).toBeUndefined();
    }
  });

  it("leaves hints alone that an earlier run left in the module", async () => {
    const { binary } = applyWasmBranchProfile(input, trained(input));
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(binary, { staticBranchHints }));
    expect(result.binary).toEqual(binary);
    expect(() => applyWasmBranchProfile(binary, trained(input))).toThrow(/already present/);
  });

  it("uses the static hints where a trained profile does not fit, and says so", async () => {
    const stale = trained(fixture([get, when(work, call)]));
    const options = { staticBranchHints, wasmBranchProfile: stale };
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(input, options));
    expect(hintsOf(result.binary)).toEqual([[1, 0]]);
    expect(result.warning).toMatch(/^Wasm branch profile/);
  });

  it.each([
    // wasm-opt makes them of a copy or a fill of 16 bytes: i32.const 0, v128.const 0, v128.store.
    ["behind vector operations", [0x41, 0, 0xfd, 0x0c, ...Array<number>(16).fill(0), 0xfd, 0x0b, 4, 0], [0x00]],
    ["behind a splat and a test of its lanes", [0x20, 0, 0xfd, 0x11, 0xfd, 0xa3, 1, 0x1a], [0x00]],
    ["whose arm throws a caught value again", [], [0xd0, 0x69, 0x0a]],
  ])("hints a branch %s", (_, before, arm) => {
    const body = [0, ...before, 0x20, 0, 0x04, 0x40, ...arm, 0x0b, 0x0b];
    expect(hintsOf(applyStaticBranchHints(handwritten(body)).binary)).toEqual([[0, 0]]);
  });

  it("ships a module that the decoder cannot read as it is, without a warning", async () => {
    const binary = input.subarray(0, 8); // no code section
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(binary, { staticBranchHints }));
    expect(result).toEqual({ binary: Uint8Array.from(binary), optimized: true });
  });

  it("keeps the module and says nothing when no optimizer round succeeds", async () => {
    const result = await withFakeWasmOpt("process.exit(1);", () => optimizeBinaryAsync(input, { staticBranchHints }));
    expect(result).toMatchObject({ optimized: false, binary: input });
    expect(result.branchHints).toBeUndefined();
  });

  it("selects hints for each optimized target and keeps its results", async () => {
    const program = typedEntryProgram(
      `export function run(n) {
        const seen = [];
        for (let i = 0; i < n; i++) if (i % 3) seen.push("item " + i);
        return seen.join().length;
      }`,
      [{ name: "run", arity: 1 }],
    );
    const build = async (options: PreparedBenchmarkOptions) => {
      const result = await compilePreparedBenchmark(program, options);
      if (!result.ok) throw new Error(result.error);
      return result;
    };
    const plain = await build({ target: "linear" });
    const hinted = await build({ target: "linear", optimizeLevel: 1 });
    expect(hinted.branchHints).toBeGreaterThan(0);
    const standalone = await build({ target: "standalone", optimizeLevel: 1 });
    expect(standalone.branchHints).toBeGreaterThan(0);
    const [a, b, c] = [plain, hinted, standalone].map(({ binary }) => {
      const { run, __module_init } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource))
        .exports as Record<string, (n?: number) => number>;
      __module_init?.();
      return [0, 1, 2, 50].map((n) => run!(n));
    });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });
});

/** A module with a memory and one function of `body`, which takes an i32. */
function handwritten(body: number[]) {
  const section = (id: number, payload: number[]) => [id, payload.length, ...payload];
  return Uint8Array.from([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, [1, 0x60, 1, 0x7f, 0]),
    ...section(3, [1, 0]),
    ...section(5, [1, 0, 1]),
    ...section(10, [1, body.length, ...body]),
  ]);
}
