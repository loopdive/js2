// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The only thing isolated modules share: a list of numbers in a memory of its own.
 *
 * `begin` empties the list, `put` appends, `take` reads the next one. A caller lists its arguments and calls; the callee
 * takes them and lists its result. So nobody can take more than what was listed since the last `begin`.
 */

import { emitBinary } from "../emit/binary.js";
import { createEmptyModule, type Instr, type ValType } from "../ir/types.js";

const WRITTEN = 0;
const READ = 1;
const PAGE = 65536;

const f64: ValType = { kind: "f64" };
const i32: ValType = { kind: "i32" };
const i32Const = (value: number): Instr => ({ op: "i32.const", value });
const count = (index: number): Instr => ({ op: "global.get", index });
/** Address of the number that the counter in the global `index` stands at. */
const address = (index: number): Instr[] => [count(index), i32Const(8), { op: "i32.mul" }];
const setCount = (index: number, value: Instr[]): Instr[] => [...value, { op: "global.set", index }];
const advance = (index: number): Instr[] => setCount(index, [count(index), i32Const(1), { op: "i32.add" }]);
const when = (condition: Instr[], then: Instr[]): Instr[] => [
  ...condition,
  { op: "if", blockType: { kind: "empty" }, then },
];

export const CHANNEL_FUNCTIONS = {
  begin: {
    params: [],
    results: [],
    body: [...setCount(WRITTEN, [i32Const(0)]), ...setCount(READ, [i32Const(0)])],
  },
  put: {
    params: [f64],
    results: [],
    body: [
      ...when(
        [...address(WRITTEN), { op: "memory.size" }, i32Const(PAGE), { op: "i32.mul" }, { op: "i32.ge_u" }],
        when([i32Const(1), { op: "memory.grow" }, i32Const(0), { op: "i32.lt_s" }], [{ op: "unreachable" }]),
      ),
      ...address(WRITTEN),
      { op: "local.get", index: 0 },
      { op: "f64.store", align: 3, offset: 0 },
      ...advance(WRITTEN),
    ],
  },
  take: {
    params: [],
    results: [f64],
    body: [
      ...when([count(READ), count(WRITTEN), { op: "i32.ge_u" }], [{ op: "unreachable" }]),
      ...address(READ),
      { op: "f64.load", align: 3, offset: 0 },
      ...advance(READ),
    ],
  },
} satisfies Record<string, { params: ValType[]; results: ValType[]; body: Instr[] }>;

export function channelModule(): Uint8Array {
  const module = createEmptyModule();
  // One page less than the address space, so that the address of the next number cannot wrap around.
  module.memories = [{ min: 1, max: PAGE - 1 }];
  for (const name of ["written", "read"]) {
    module.globals.push({ name, type: i32, mutable: true, init: [i32Const(0)] });
  }
  Object.entries(CHANNEL_FUNCTIONS).forEach(([name, { params, results, body }], index) => {
    module.types.push({ kind: "func", name, params, results });
    module.functions.push({ name, typeIdx: index, locals: [], body, exported: true });
    module.exports.push({ name, desc: { kind: "func", index } });
  });
  return emitBinary(module);
}
