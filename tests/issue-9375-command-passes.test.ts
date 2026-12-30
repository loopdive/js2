// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { deserialize, serialize } from "node:v8";
import { registerNumberSlots } from "../src/backend/wasmgc/program/number-projection.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { commandPassStore, CommandWrites } from "../src/cli-command-store.js";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary } from "../src/emit/binary.js";
import { unpacked } from "../src/emit/finished-module.js";
import { commandPasses, lowerCommand } from "../src/compiler/command-passes.js";
import { storeCommandPasses } from "../src/compiler/command-pass-store.js";
import { createEmptyModule } from "../src/ir/types.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { comparisonInputs } from "../src/wasm/physical/literal-inputs.js";
import { PackedCode } from "../src/wasm/physical/packed-code.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { contains, mayContain, seek } from "../src/wasm/physical/code-columns.js";
import { I32, instantiate, constant, nullable, reserveBodies, reserveRecord } from "./helpers/neutral-programs.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => setPreparedValidation(checking));

function record(first: number, second: number, offset = 0) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  const type = reserveRecord(tx, "record", [I32, I32]);
  const global = tx.reserveGlobal("data", "data", nullable(type), false);
  const fill = reserveBodies(tx, { read: [constant(offset)] });
  tx.freezeReservations();
  tx.fillGlobal(global, [constant(first), constant(second), { op: "record.new", type }]);
  fill();
  tx.seal();
  return neutralProgram(module);
}

function fixture() {
  let bytes: Buffer | undefined;
  const files = {
    read: () => bytes,
    write: (_: string | Uint8Array, data: string | Uint8Array) => {
      bytes = Buffer.from(data as Uint8Array);
    },
  };
  let calls = 0;
  function build(first: number, second: number, { offset = 0, compact = true, success = true, id = 1 } = {}) {
    const batch = new CommandWrites();
    batch.register(storeCommandPasses(commandPassStore(batch.stage(files), Uint8Array.of(id))));
    try {
      const original = record(first, second, offset);
      const result = commandPasses(original, compact, (input) => {
        calls++;
        const init = input.globals[0]!.init;
        const search = seek(["call"]);
        expect(mayContain(init, search)).toBe(false);
        expect(contains(init, search)).toBe(false);
        const [a, b] = init;
        if (a?.op !== "i32.const" || b?.op !== "i32.const") throw new Error("record");
        // Fold the first word. Carry the second to two new locations without reading it.
        const body = [constant(a.value + 1), b, b];
        return { ...input, functions: [{ ...input.functions[0]!, body }] };
      });
      batch.close(success);
      expect(original.globals[0]!.init[1]).toEqual(constant(second));
      return result.functions[0]!.body;
    } finally {
      batch.close(false);
    }
  }
  return {
    build,
    calls: () => calls,
    corrupt() {
      bytes![0] = bytes![0]! ^ 1;
    },
  };
}

it("accepts equivalent binary array encodings and rejects a different pass input", () => {
  let bytes: Buffer | undefined;
  const store = commandPassStore(
    {
      read: () => bytes,
      write: (_, data) => {
        bytes = Buffer.from(data as Uint8Array);
      },
    },
    Uint8Array.of(9),
  );
  const input = [1, 2];
  const saved = { words: [], required: [], changes: {} };
  store(input)!.write(saved);
  expect(store(input)!.read()).toEqual(saved);
  expect(store(deserialize(serialize(input)))!.read()).toEqual(saved);
  expect(store([1, 3])!.read()).toBeUndefined();
  bytes![bytes!.length - 1] = bytes!.at(-1)! ^ 1;
  expect(store(input)!.read()).toBeUndefined();
});

it("distinguishes hidden map entries, references, set order and collection kinds", () => {
  let row: Buffer | undefined;
  const store = commandPassStore(
    {
      read: () => row,
      write: (_, data) => {
        row = Buffer.from(data as Uint8Array);
      },
    },
    Uint8Array.of(4),
  );
  const member = { id: 8 };
  const slots = new Map([[member, 1]]);
  const flags = new Set([1, 2]);
  const input = { member, slots, flags, list: [1] };
  const answer = { words: [], required: [], changes: {} };
  store(input)!.write(answer);
  expect(store(deserialize(serialize(input)))!.read()).toEqual(answer);
  for (const edited of [
    { ...input, slots: new Map([[member, 2]]) },
    { ...input, slots: new Map([[{ ...member }, 1]]) },
    { ...input, flags: new Set([2, 1]) },
    { ...input, flags: new Map([[1, 2]]) },
    { ...input, flags: new Set([1, 3]) },
  ])
    expect(store(edited)!.read()).toBeUndefined();
});

it("rebinds references everywhere, preserving prior results and recomputing folded constants", () => {
  const f = fixture();
  const a = f.build(2, 7);
  const b = f.build(2, 8);
  expect(b).toEqual([constant(3), constant(8), constant(8)]);
  expect(b[1]).toBe(b[2]);
  expect(a[1]).toEqual(constant(7));
  expect(f.calls()).toBe(1);
  expect(f.build(4, 8)).toEqual([constant(5), constant(8), constant(8)]);
  expect(f.calls()).toBe(2);
});

it("checks bodies, settings and the project, and drops corrupt or failed writes", () => {
  const f = fixture();
  f.build(1, 2);
  f.build(1, 3, { offset: 1, success: false });
  f.build(1, 4);
  expect(f.calls()).toBe(2);
  f.build(1, 4, { compact: false });
  f.build(1, 4, { compact: false, id: 2 });
  f.corrupt();
  f.build(1, 4, { compact: false, id: 2 });
  expect(f.calls()).toBe(5);
  setPreparedValidation(true);
  f.build(1, 4, { compact: false, id: 2 });
  expect(f.calls()).toBe(6);
});

it("distinguishes hidden slot assignments, signed zero and NaN payloads", () => {
  let calls = 0;
  let bytes: Buffer | undefined;
  const files = {
    read: () => bytes,
    write: (_: string | Uint8Array, data: string | Uint8Array) => {
      bytes = Buffer.from(data as Uint8Array);
    },
  };
  const bits = new DataView(new ArrayBuffer(8));
  const build = (value: bigint, slot = 1) => {
    const stop = storeCommandPasses(commandPassStore(files, Uint8Array.of(7)));
    try {
      const input = record(1, 2);
      registerNumberSlots(input.types, { isNumber: slot, boxedNumber: 0, unboxNumber: 1, primitiveTests: [] });
      bits.setBigUint64(0, value);
      const fn = input.functions[0]!;
      input.functions = [{ ...fn, body: [{ op: "f64.const", value: bits.getFloat64(0) }, { op: "drop" }, ...fn.body] }];
      const result = commandPasses(input, true, (p) => {
        calls++;
        return p;
      });
      const op = result.functions[0]!.body[0]!;
      if (op.op !== "f64.const") throw new Error("float");
      bits.setFloat64(0, op.value);
      expect(bits.getBigUint64(0)).toBe(value);
    } finally {
      stop();
    }
  };
  build(0n);
  build(0n);
  build(0n, 2);
  build(0x8000000000000000n, 2);
  build(0x7ff8000000000001n);
  build(0x7ff8000000000001n);
  build(0x7ff8000000000002n);
  expect(calls).toBe(5);
});

function comparisons(inspect?: (code: PackedCode, row: number) => void) {
  let bytes: Buffer | undefined;
  let calls = 0;
  const store = commandPassStore(
    {
      read: () => bytes,
      write: (_, data) => {
        bytes = Buffer.from(data as Uint8Array);
      },
    },
    Uint8Array.of(3),
  );
  function build(a: number, b: number) {
    const stop = storeCommandPasses(store);
    try {
      const input = record(1, 2);
      const test = (value: number): NeutralInstr[] => [
        { op: "f64.const", value: 3 },
        Object.freeze({ op: "f64.const", value } as const),
        { op: "f64.gt" },
        { op: "drop" },
      ];
      const shared = [...test(a), ...test(b)];
      const block = { op: "block", blockType: { kind: "empty" }, body: shared } as const;
      input.functions = [{ ...input.functions[0]!, body: [block, block, constant(0)] }];
      const out = commandPasses(input, true, (p) => {
        calls++;
        const fn = p.functions[0]!;
        const packed = new PackedCode(false, "neutral", 1);
        const root = packed.pack(fn.body);
        const code = packed.copy();
        const copy = code.copyOf(root);
        const child = code.nestedIn(code.start(copy))[0]!;
        const row = code.start(child) + 1;
        inspect?.(code, row);
        code.rewrite(child, [row + 4, row, row]);
        const body = code.unpack(child, new Map()) as NeutralInstr[];
        return { ...p, functions: [{ ...fn, body }] };
      });
      expect(shared[1]).toEqual({ op: "f64.const", value: a });
      return out.functions[0]!.body;
    } finally {
      stop();
    }
  }
  return { build, calls: () => calls };
}

it("rebinds each copied comparison independently, including equal bounds and genuine zeroes", () => {
  const f = comparisons();
  const old = f.build(8, 8);
  const next = f.build(7, 9);
  expect(next).toEqual([9, 7, 7].map((value) => ({ op: "f64.const", value })));
  expect(old[1]).toEqual({ op: "f64.const", value: 8 });
  expect(f.calls()).toBe(1);
  f.build(0, 7);
  expect(f.build(9, 0)).toEqual([0, 9, 9].map((value) => ({ op: "f64.const", value })));
  expect(f.calls()).toBe(3);
});

it.each([
  [
    "object",
    (c, row) => {
      const op = c.instruction(row);
      if (op.op === "f64.const") expect(op.value).toBeGreaterThan(0);
    },
  ],
  ["operand", (c, row) => c.operand(row, 0)],
  ["high bits", (c, row) => c.word(row, 0)],
  ["low bits", (c, row) => c.columnWord(row, 1)],
  ["partial rewrite", (c, row) => c.setWord(row, 1, 0)],
] as [string, (c: PackedCode, row: number) => void][])("invalidates only the comparison used via %s", (_, inspect) => {
  const f = comparisons(inspect);
  f.build(8, 8);
  expect(f.build(8, 9)[0]).toEqual({ op: "f64.const", value: 9 });
  expect(f.calls()).toBe(1);
  expect(f.build(7, 9)[1]).toEqual({ op: "f64.const", value: 7 });
  expect(f.calls()).toBe(2);
});

it("rebinds a comparison and image fields together but rebuilds on an observed operand", () => {
  let bytes: Buffer | undefined;
  const store = commandPassStore(
    {
      read: () => bytes,
      write: (_, data) => {
        bytes = Buffer.from(data as Uint8Array);
      },
    },
    Uint8Array.of(4),
  );
  let passes = 0,
    lowers = 0;
  function build(limit: number, observed = 7, payload = 2) {
    const input = record(payload, 5);
    input.functions[0]!.body = [
      { op: "f64.const", value: 5 },
      { op: "f64.const", value: observed },
      { op: "f64.lt" },
      { op: "drop" },
      { op: "f64.const", value: 5 },
      { op: "f64.const", value: limit },
      { op: "f64.gt" },
    ];
    const stop = storeCommandPasses(store, true);
    try {
      const result = lowerCommand(
        input,
        true,
        (p) => {
          passes++;
          return p;
        },
        (p) => {
          lowers++;
          const op = p.functions[0]!.body[1]!;
          if (op.op !== "f64.const") throw new Error("comparison");
          expect(op.value).toBe(observed);
          return unpacked(lowerToLinearMemory(p, { reserved: 4096 }));
        },
      );
      const binary = emitBinary(result);
      expect(instantiate(binary).read!(0)).toBe(Number(5 > limit));
      expect(binary).toStrictEqual(emitBinary(unpacked(lowerToLinearMemory(input, { reserved: 4096 }))));
      expect(result.dataSegments.length).toBeGreaterThan(0);
      result.dataSegments[0]!.bytes.fill(0);
      result.functions[0]!.body.length = 0;
    } finally {
      stop();
    }
  }
  build(7);
  build(4);
  build(6);
  expect([passes, lowers]).toEqual([1, 1]);
  build(4, 8);
  expect([passes, lowers]).toEqual([2, 2]);
  build(4, 8, 9);
  build(6, 8, -1);
  build(4, 8, 0);
  expect([passes, lowers]).toEqual([2, 2]);
  bytes![bytes!.length - 1] ^= 1;
  build(6, 8, 9);
  expect([passes, lowers]).toEqual([3, 3]);
});

it("normalizes scalar sharing for the cached passes without losing local or block brands", () => {
  let bytes: Buffer | undefined;
  const store = commandPassStore(
    {
      read: () => bytes,
      write: (_, data) => {
        bytes = Buffer.from(data as Uint8Array);
      },
    },
    Uint8Array.of(9),
  );
  const scalar = { kind: "i32", boolean: true } as const;
  const plain = { kind: "i32" } as const;
  const key = (local: typeof plain, result: typeof plain) => {
    const body: NeutralInstr[] = [{ op: "block", blockType: { kind: "val", type: result }, body: [] }];
    const functions = comparisonInputs([{ locals: [{ name: "flag", type: local }], body }], [], [], true);
    expect(functions[0]!.locals[0]!.type).not.toBe(local);
    expect(functions[0]!.body).toStrictEqual(body);
    return store([scalar, functions])!;
  };
  const saved = { changes: {}, words: [], required: [] };
  key(scalar, scalar).write(saved);
  expect(key({ ...scalar }, { ...scalar }).read()).toEqual(saved);
  expect(key(plain, scalar).read()).toBeUndefined();
  expect(key(scalar, plain).read()).toBeUndefined();
});

function sequenceImage(width: "i8" | "i16", value: number, length: number, hash: number) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  const array = tx.reserveType("array", {
    kind: "array",
    name: "data",
    element: { kind: width },
    mutable: true,
  }).typeIndex;
  const type = reserveRecord(tx, "outer", [nullable(array), I32]);
  const global = tx.reserveGlobal("data", "data", nullable(type), false);
  const fill = reserveBodies(tx, {
    read: [
      { op: "global.get", index: 0 },
      { op: "record.get", type, field: 0 },
      constant(0),
      { op: "sequence.get_unsigned", type: array },
    ],
    hash: [
      { op: "global.get", index: 0 },
      { op: "record.get", type, field: 1 },
    ],
  });
  tx.freezeReservations();
  tx.fillGlobal(global, [
    constant(value),
    constant(length),
    { op: "sequence.new", type: array },
    constant(hash),
    { op: "record.new", type },
  ]);
  fill();
  tx.seal();
  return neutralProgram(module);
}

function imageBuilds() {
  let bytes: Buffer | undefined;
  const store = commandPassStore(
    {
      read: () => bytes,
      write: (_, data) => {
        bytes = Buffer.from(data as Uint8Array);
      },
    },
    Uint8Array.of(12),
  );
  let passes = 0;
  const lower = (program: ReturnType<typeof record>) => unpacked(lowerToLinearMemory(program, { reserved: 4096 }));
  return {
    calls: () => passes,
    run(
      program: ReturnType<typeof record>,
      options: { observe?: boolean; discard?: boolean; interrupt?: boolean } = {},
    ) {
      const stop = storeCommandPasses(store, true);
      try {
        const result = lowerCommand(
          program,
          true,
          (input) => {
            passes++;
            const op = input.globals[0]!.init[0]!;
            if (options.observe && op.op === "i32.const") expect(Number.isInteger(op.value)).toBe(true);
            return input;
          },
          (input) => {
            const lowered = lower(input);
            if (options.interrupt) throw new Error("interrupted");
            return options.discard ? { ...lowered, dataSegments: lowered.dataSegments.slice() } : lowered;
          },
        );
        expect(result.dataSegments).toStrictEqual(lower(program).dataSegments);
        const binary = emitBinary(result);
        expect(binary).toStrictEqual(emitBinary(lower(program)));
        return instantiate(binary);
      } finally {
        stop();
      }
    },
  };
}

it.each(["i8", "i16"] as const)("replays every %s store and re-splits zero runs, but rechecks lengths", (width) => {
  const builds = imageBuilds();
  for (const [value, hash] of [
    [0, 0],
    [65535, -1],
    [256, 0],
    [0, 42],
    [123, 0],
  ] as const) {
    const output = builds.run(sequenceImage(width, value, 91, hash));
    expect(output.read!(0)).toBe(value & (width === "i8" ? 255 : 65535));
    expect(output.hash!(0)).toBe(hash);
    expect(builds.calls()).toBe(1);
  }
  builds.run(sequenceImage(width, 42, 90, 0));
  expect(builds.calls()).toBe(2);
});

it("requires a value also inspected by a pass and declines a replaced segment list", () => {
  const builds = imageBuilds();
  builds.run(record(3, 4), { observe: true });
  builds.run(record(3, 5), { observe: true });
  expect(builds.calls()).toBe(1);
  builds.run(record(6, 5), { observe: true, discard: true });
  builds.run(record(6, 5), { observe: true });
  expect(builds.calls()).toBe(3);
});

it("clears the image observer when lowering throws", () => {
  const builds = imageBuilds();
  expect(() => builds.run(record(3, 4), { interrupt: true })).toThrow("interrupted");
  builds.run(record(4, 5));
  builds.run(record(0, 0));
  expect(builds.calls()).toBe(2);
});
