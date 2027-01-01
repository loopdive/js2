// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { deserialize, serialize } from "node:v8";
import { afterEach, beforeEach, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { watchFunctions } from "../src/ir/function-objects/previous-functions.js";
import { CommandWrites, linearCodeStore } from "../src/cli/command-store.js";
import { codeForImage, storeLinearCode } from "../src/backend/linear/previous-code.js";
import { emitBinary } from "../src/emit/binary.js";
import { unpacked } from "../src/emit/finished-module.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { createEmptyModule } from "../src/ir/types.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { I32, constant, instantiate, nullable, reserveBodies, reserveRecord } from "./helpers/neutral-programs.js";

const checking = preparedValidationEnabled();
beforeEach(() => {
  setPreparedValidation(false);
  watchFunctions(true);
});
afterEach(() => {
  watchFunctions(false);
  setPreparedValidation(checking);
});

function record(payload: number, add = 0) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  const type = reserveRecord(tx, "record", [I32]);
  const global = tx.reserveGlobal("data", "data", nullable(type), false);
  const fill = reserveBodies(tx, {
    read: [{ op: "global.get", index: 0 }, { op: "record.get", type, field: 0 }, constant(add), { op: "i32.add" }],
  });
  tx.freezeReservations();
  tx.fillGlobal(global, [constant(payload), { op: "record.new", type }]);
  fill();
  tx.seal();
  return neutralProgram(module);
}

it("rebuilds the image and keeps earlier binaries intact, even if an import rewrites previous code", () => {
  const lower = (payload: number, add: number, reserved: number) =>
    unpacked(lowerToLinearMemory(record(payload, add), { reserved }));
  const cases = [
    [2, 0, 4096],
    [3, 0, 4096],
    [0, 0, 4096],
    [-1, 0, 4096],
    [4, 7, 4096],
    [5, 7, 8192],
    [6, 7, 8192],
  ] as const;
  const binaries = cases.map(([payload, add, address]) => {
    const module = lower(payload, add, address);
    const binary = emitBinary(module);
    expect(instantiate(binary).read!(0)).toBe(payload + add);
    module.functions[0]!.body.length = 0;
    module.globals.length = 0;
    return binary;
  });
  watchFunctions(false);
  cases.forEach(([v, add, address], i) => expect(emitBinary(lower(v, add, address))).toStrictEqual(binaries[i]));
});

it("reuses only the code for matching instructions, evaluated globals, and image bounds", () => {
  let runs = 0;
  const build = (n: number, add = 0, start = 100, end = 200, address = 100) => {
    const program = record(n, add);
    return codeForImage(
      program,
      [{ type: program.globals[0]!.type, value: address, sourceType: program.globals[0]!.type }],
      start,
      end,
      () => {
        runs++;
        return { funcOrdinalToPosition: [runs] };
      },
    );
  };
  build(-1);
  build(0);
  const first = build(1);
  first.funcOrdinalToPosition![0] = 99;
  const next = build(2);
  expect(next.funcOrdinalToPosition).toEqual([3]);
  next.funcOrdinalToPosition!.pop();
  expect(build(3).funcOrdinalToPosition).toEqual([3]);
  build(4, 1);
  build(5, 1, 104);
  build(6, 1, 104, 240);
  build(7, 1, 104, 240, 136);
  expect(runs).toBe(7);
  setPreparedValidation(true);
  build(7, 1, 104, 240, 136);
  expect(runs).toBe(8);
});

it("distinguishes scalar initializers and does not retain oversized modules", () => {
  let runs = 0;
  const lower = () => {
    runs++;
    return {};
  };
  const program = record(1);
  program.globals.push({
    name: "number",
    type: { kind: "f64" },
    mutable: false,
    init: [{ op: "f64.const", value: 0 }],
  });
  let n = 0;
  function next() {
    program.globals[0]!.init[0] = constant(++n);
    codeForImage(program, [], 0, 1, lower);
  }
  next();
  next();
  next();
  next();
  program.globals[1]!.init = [{ op: "f64.const", value: -0 }];
  next();
  program.functions[0]!.name = "x".repeat(1_000_001);
  next();
  next();
  expect(runs).toBe(6);
});

it("rejects changes to types, exports, function numbers and variable-length sequences", () => {
  let runs = 0;
  let n = 0;
  const build = (program: ReturnType<typeof record>) => {
    program.globals[0]!.init[0] = constant(++n);
    return codeForImage(program, [], 0, 128, () => {
      runs++;
      return {};
    });
  };
  build(record(0));
  build(record(0));
  const mod = record(1);
  build(mod);
  build(record(2));
  expect(runs).toBe(3);
  mod.functions[0]!.locals.push({ name: "local", type: I32 });
  build(mod);
  mod.exports[0]!.name = "other";
  build(mod);
  mod.funcOrdinalToPosition.push(1);
  build(mod);
  mod.types.push({ kind: "func", params: [], results: [] });
  build(mod);
  const { init } = mod.globals[0]!;
  init.splice(1, 0, { op: "sequence.new_default", type: 0 });
  build(mod);
  build(mod);
  expect(runs).toBe(9);
});

it("starts each session empty, waits for repeated edits and skips pre-encoded functions", () => {
  let runs = 0;
  const build = (value: number, encoded = false) => {
    const program = record(value);
    if (encoded) program.functions[0]!.code = new Uint8Array([0, 11]);
    codeForImage(program, [], 0, 128, () => {
      runs++;
      return {};
    });
  };
  build(1);
  build(2);
  build(2);
  build(3);
  build(4);
  build(5);
  expect(runs).toBe(5);
  build(6, true);
  watchFunctions(false);
  build(7);
  watchFunctions(true);
  build(8);
  expect(runs).toBe(8);
});

function stores(value: number, flag: number, at: number) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  reserveRecord(tx, "requiresLinear", [I32]);
  const number = { kind: "f64" } as const;
  const globals = [tx.reserveGlobal("x", "x", number, true), tx.reserveGlobal("y", "y", number, true)];
  const ready = tx.reserveGlobal("ready", "ready", I32, true);
  const write = tx.reserveFunction("write", "write", { params: [], results: [] });
  const read = tx.reserveFunction("read", "read", { params: [], results: [number] });
  const flagValue = tx.reserveFunction("flag", "flag", { params: [], results: [I32] });
  tx.freezeReservations();
  for (const global of globals) tx.fillGlobal(global, [{ op: "f64.const", value: 0 }]);
  tx.fillGlobal(ready, [constant(0)]);
  tx.defineExport("export.write", "write", write);
  tx.defineExport("export.read", "read", read);
  tx.defineExport("export.flag", "flag", flagValue);
  tx.fillFunction(write, {
    locals: [],
    body: [
      { op: "f64.const", value },
      { op: "global.set", index: at },
      constant(flag),
      { op: "global.set", index: 2 },
      { op: "return" },
    ],
  });
  tx.fillFunction(read, { locals: [], body: [{ op: "global.get", index: 0 }] });
  tx.fillFunction(flagValue, { locals: [], body: [{ op: "global.get", index: 2 }] });
  tx.seal();
  return neutralProgram(module);
}

it("rebinds each exact scalar store and invalidates the plan when its target changes", () => {
  const lower = (value: number, i: number) =>
    emitBinary(unpacked(lowerToLinearMemory(stores(value, i, i === 7 ? 1 : 0), { reserved: 4096 })));
  const values = [1, 2, 3, -0, NaN, Infinity, -2, 7, 9];
  const results = values.map((value, i) => {
    const bytes = lower(value, i);
    const exports = instantiate(bytes);
    exports.write!();
    expect(exports.read!()).toBe(i === 7 ? 0 : value);
    expect(exports.flag!()).toBe(i);
    return bytes;
  });
  watchFunctions(false);
  values.forEach((v, i) => expect(lower(v, i)).toStrictEqual(results[i]));
});

function disk() {
  let bytes: Buffer | undefined;
  let writes = 0;
  let hits = 0;
  let codeWrites = 0;
  const files = {
    read: () => bytes,
    write: (_: string | Uint8Array, data: string | Uint8Array) => {
      bytes = Buffer.from(data as Uint8Array);
      writes++;
    },
  };
  return {
    files,
    writes: () => writes,
    reuse: () => ({ hits, codeWrites }),
    corrupt() {
      bytes![0] = bytes![0]! ^ 1;
    },
    build<T>(run: () => T, id = 1, success = true) {
      watchFunctions(false);
      const batch = new CommandWrites();
      const store = linearCodeStore(batch.stage(files), Uint8Array.of(id));
      // A hit can update the header if the same input was serialized differently.
      batch.register(
        storeLinearCode((input) => {
          const entry = store(input);
          if (!entry) return;
          return {
            read() {
              const saved = entry.read();
              if (saved) hits++;
              return saved;
            },
            write(code) {
              codeWrites++;
              entry.write(code);
            },
          };
        }),
      );
      try {
        const result = run();
        batch.close(success);
        return result;
      } finally {
        batch.close(false);
      }
    },
  };
}

it("reopens code in a new command while rebuilding the entire image and keeping the old output private", () => {
  const cache = disk();
  const build = (payload: number, add = 0, reserved = 4096) =>
    unpacked(lowerToLinearMemory(record(payload, add), { reserved }));
  const first = cache.build(() => build(10));
  expect(cache.writes()).toBe(1);
  first.functions[0]!.body.length = 0;
  const second = cache.build(() => build(11));
  expect(cache.reuse()).toEqual({ hits: 1, codeWrites: 1 });
  const bytes = emitBinary(second);
  expect(instantiate(bytes).read!(0)).toBe(11);
  expect(emitBinary(build(11))).toStrictEqual(bytes);
  cache.build(() => build(12, 1));
  cache.build(() => build(13, 1, 8192));
  expect(cache.reuse()).toEqual({ hits: 1, codeWrites: 3 });
});

it("rebinds integer and floating stores without sharing values across commands", () => {
  const cache = disk();
  const build = (value: number, i: number, at: number) =>
    emitBinary(unpacked(lowerToLinearMemory(stores(value, i, at), { reserved: 4096 })));
  for (const [i, value] of [1, -0, 0, -Infinity, NaN, 9].entries()) {
    const at = i === 5 ? 1 : 0;
    const bytes = cache.build(() => build(value, i, at));
    expect(bytes).toStrictEqual(build(value, i, at));
    const exports = instantiate(bytes);
    exports.write!();
    expect(exports.read!()).toBe(at ? 0 : value);
    expect(exports.flag!()).toBe(i);
    expect(cache.writes()).toBe(at ? 2 : 1);
  }
});

it("discards failed writes and misses on corruption, a different command, or validation", () => {
  const cache = disk();
  let calls = 0;
  const build = () => codeForImage(record(1), [], 1, 10, () => ({ funcOrdinalToPosition: [++calls] }));
  cache.build(build, 1, false);
  expect(cache.writes()).toBe(0);
  cache.build(build);
  cache.build(build);
  expect(calls).toBe(2);
  cache.corrupt();
  cache.build(build);
  cache.build(build, 2);
  expect(calls).toBe(4);
  setPreparedValidation(true);
  cache.build(build, 2);
  expect(calls).toBe(5);
  expect(cache.writes()).toBe(3);
});

it("recognizes restored lists without sharing mutable code or publishing a failed build", () => {
  const cache = disk();
  const key = Uint8Array.of(7);
  const input = { types: [{ params: [1, 2], results: [] }], initial: [-0, 4n] };
  const restored = deserialize(serialize(input)) as typeof input;
  const store = linearCodeStore(cache.files, key);
  store(input)!.write({ funcOrdinalToPosition: [2] });
  const first = cache.files.read()!;
  const batch = new CommandWrites();
  const saved = linearCodeStore(batch.stage(cache.files), key)(restored)!.read()!;
  saved.funcOrdinalToPosition![0] = 9;
  batch.close(false);
  expect(cache.files.read()).toBe(first);
  expect(store(restored)!.read()!.funcOrdinalToPosition).toEqual([2]);
  const writes = cache.writes();
  for (const graph of [input, restored]) expect(store(graph)!.read()!.funcOrdinalToPosition).toEqual([2]);
  expect(cache.writes()).toBe(writes);
  expect(store({ ...restored, initial: [0, 4n] })!.read()).toBeUndefined();
  expect(linearCodeStore(cache.files, Uint8Array.of(8))(input)!.read()).toBeUndefined();
  expect(cache.writes()).toBe(writes);
});

it("retains fields, sharing, array holes and scalar kinds in a structural code key", () => {
  const cache = disk();
  const store = linearCodeStore(cache.files, Uint8Array.of(8));
  const shared = { kind: "i32" };
  const initial = new Array<unknown>(2);
  initial[0] = undefined;
  initial.push(null, false, "4", 4, 4n);
  const longer = initial.slice();
  longer.length++;
  const input = { a: shared, b: shared, initial };
  store(input)!.write({});
  expect(store(deserialize(serialize(input)))!.read()).toEqual({});
  for (const changed of [
    { ...input, b: { ...shared } },
    { ...input, c: undefined },
    { ...input, initial: Array.from(initial) },
    { ...input, initial: longer },
    { ...input, initial: { ...initial } },
    { ...input, initial: initial.slice(0, 5).concat([4n, 4]) },
    { ...input, initial: initial.slice(0, 3).concat([true, "4", 4, 4n]) },
  ])
    expect(store(changed)!.read()).toBeUndefined();
  expect(store({ unsupported: new Date() })).toBeUndefined();
  expect(store({ text: "x".repeat(8 * 1024 * 1024) })).toBeUndefined();
});

it("keeps NaN payloads, signed zero, null prototypes and sharing in the saved graph", () => {
  const cache = disk();
  const bits = new DataView(new ArrayBuffer(8));
  const payload = 0xfff8000000000034n;
  bits.setBigUint64(0, payload);
  const nan = bits.getFloat64(0);
  const make = (value: number) => linearCodeStore(cache.files, Uint8Array.of(1))({ value })!;
  const record = Object.assign(Object.create(null), { op: "f64.const", value: nan });
  make(nan).write({ functions: [{ name: "test", typeIdx: 0, locals: [], body: [record, record], exported: false }] });
  expect(make(NaN).read()).toBeUndefined();
  const body = make(nan).read()!.functions![0]!.body;
  expect(Object.getPrototypeOf(body[0])).toBeNull();
  expect(body[0]).toBe(body[1]);
  if (body[0]?.op !== "f64.const") throw new Error("expected a constant");
  bits.setFloat64(0, body[0].value);
  expect(bits.getBigUint64(0)).toBe(payload);
  make(-0).write({});
  expect(make(0).read()).toBeUndefined();
});

it("distinguishes stored NaN payloads in the resident compiler", () => {
  const bits = new DataView(new ArrayBuffer(8));
  let calls = 0;
  function build(n: number, payload: bigint) {
    bits.setBigUint64(0, payload);
    const program = record(n);
    program.globals.push({
      name: "value",
      type: { kind: "f64" },
      mutable: false,
      init: [{ op: "f64.const", value: bits.getFloat64(0) }],
    });
    codeForImage(program, [], 0, 1, () => ({ funcOrdinalToPosition: [++calls] }));
  }
  for (let n = 0; n < 4; n++) build(n, 0x7ff8000000000034n);
  expect(calls).toBe(3);
  build(4, 0xfff8000000000034n);
  expect(calls).toBe(4);
});

it("reuses a linear comparison while changing both its bound and the static image", () => {
  const cache = disk();
  const build = (payload: number, limit: number, op: "f64.lt" | "f64.gt" = "f64.gt") => {
    const program = record(payload);
    const fn = program.functions[0]!;
    const literal = Object.freeze({ op: "f64.const", value: limit } as const);
    fn.body.splice(2, 1, { op: "f64.const", value: 10 }, literal, { op });
    const module = unpacked(lowerToLinearMemory(program, { reserved: 4096 }));
    expect(literal.value).toBe(limit);
    expect(module).not.toHaveProperty("comparisons");
    return emitBinary(module);
  };
  const old = cache.build(() => build(20, 7));
  const next = cache.build(() => build(30, 12));
  expect(instantiate(next).read!(0)).toBe(30);
  expect(instantiate(old).read!(0)).toBe(21);
  expect(next).toStrictEqual(build(30, 12));
  expect(cache.writes()).toBe(1);
  const changed = cache.build(() => build(30, 12, "f64.lt"));
  expect(instantiate(changed).read!(0)).toBe(31);
  expect(changed).toStrictEqual(build(30, 12, "f64.lt"));
  expect(cache.writes()).toBe(2);
});

it("checks values used in lowering but rebinds duplicated untouched references in nested code", () => {
  const cache = disk();
  let calls = 0;
  function build(a: number, b: number) {
    const program = record(1);
    const fn = program.functions[0]!;
    const comparison = (value: number) => [
      { op: "f64.const" as const, value: 10 },
      { op: "f64.const" as const, value },
      { op: "f64.lt" as const },
    ];
    fn.body.splice(0, fn.body.length, {
      op: "block",
      blockType: { kind: "empty" },
      body: [...comparison(a), ...comparison(b)],
    });
    return cache.build(() =>
      codeForImage(program, [], 0, 128, (input) => {
        calls++;
        const block = input.functions[0]!.body[0]!;
        if (block.op !== "block") throw new Error("expected block");
        const x = block.body[1]!,
          y = block.body[4]!;
        if (x.op !== "f64.const" || y.op !== "f64.const") throw new Error("expected literals");
        return { functions: [{ ...fn, body: [{ op: "i32.const", value: x.value + 1 }, y, y] }] };
      }),
    ).functions![0]!.body;
  }
  const old = build(2, 2);
  const hit = build(2, 5);
  expect(hit[1]).toBe(hit[2]);
  expect(hit[2]).toEqual({ op: "f64.const", value: 5 });
  expect(old[1]).toEqual({ op: "f64.const", value: 2 });
  expect(calls).toBe(1);
  expect(build(3, 5)[0]).toEqual(constant(4));
  expect(calls).toBe(2);
  build(3, 0);
  build(0, 3);
  expect(calls).toBe(4);
});

it("distinguishes method slot plans for otherwise identical images", () => {
  let runs = 0;
  function build(n: number, arity: number) {
    const program = record(n);
    program.invocationContext = {
      globals: [1, 2, 3],
      constructRecord: [],
      adapters: [0],
      sourceMethods: { undefinedGlobal: 0, dispatchers: [{ handle: 0, arity }], targets: [] },
    };
    codeForImage(program, [], 0, 128, () => ({ funcOrdinalToPosition: [++runs] }));
  }
  for (const n of [1, 2, 3, 4]) build(n, 1);
  expect(runs).toBe(3);
  build(5, 2);
  expect(runs).toBe(4);
});
