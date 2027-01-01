// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10866) `object.key` tests for a proxy and for an ordinary object, and only then reads the fixed field. A wide record
// with a value in that field passes both tests, and the value answers the read whatever its prototypes are. So the field
// comes first, and the tests stay for the objects without it.
import { localGet as get, localTee as tee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  type CodeEntry,
  type Packed,
  type PackedCode,
  packFunction,
  withReplacedRows,
} from "../../../wasm/physical/packed-code.js";
import { rowsBetween } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { calleeIn } from "../../../wasm/physical/validate-module.js";
import { ordinaryTest, type ReceiverCalls, type ReceiverTest } from "./wide-record-receiver-tests.js";

/** What a reader of a fixed field can be replaced with. */
export interface FixedReader {
  /** The reader for any key and object. */
  readonly general: number;
  /** One that answers null where the field does. */
  readonly first: () => WasmFunction<NeutralInstr>;
}

/** The object, the key and its place. */
const OPERANDS = 3;

/** The read of a fixed field that begins with the tests at `row`. */
function testedRead(
  code: PackedCode,
  readers: ReadonlyMap<number, FixedReader>,
  tests: ReceiverCalls,
  calleeOf: (row: number) => number | undefined,
  row: number,
  end: number,
) {
  const test = ordinaryTest(code, tests, calleeOf, row, end);
  if (!test) return;
  const rows = code.rowsOf(test.arms[0]!);
  const call = rows[OPERANDS];
  if (call === undefined) return;
  const reader = readers.get(calleeOf(call) ?? -1);
  if (!reader || !code.sameLocal(rows[0]!, row)) return;
  const rest = rows.slice(OPERANDS + 1);
  return rest.every((one) => code.isLocalAccess(one))
    ? { test, reader, operands: rows.slice(0, OPERANDS), call, rest }
    : undefined;
}

type TestedRead = NonNullable<ReturnType<typeof testedRead>>;

/** The read with the field in front. `value` is a local for it. */
function fieldFirst(
  code: PackedCode,
  { test, reader, operands, call, rest }: TestedRead,
  first: number,
  value: number,
): readonly CodeEntry[] {
  const { around } = test;
  const general = code.add([...operands, { of: call, first: reader.general }, ...rest]);
  const ordinary = withArm(code, test, 0, general);
  const tested = around ? withArm(code, around, 1, code.add([...ordinary, ...around.rest])) : ordinary;
  const hit = code.add([get(value), ...rest, ...(around?.rest ?? [])]);
  return [
    ...operands,
    { of: call, first },
    tee(value),
    { op: "object.is_null" },
    { of: (around ?? test).branch, nested: [code.add(tested), hit] },
  ];
}

/** The rows of a test with another arm. */
const withArm = (
  code: PackedCode,
  { start, branch }: Pick<ReceiverTest, "start" | "branch">,
  arm: number,
  list: number,
): readonly CodeEntry[] => [
  ...rowsBetween(start, branch),
  { of: branch, nested: Array.from(code.nestedIn(branch), (nested, at) => (at === arm ? list : nested)) },
];

/** Every read of a fixed field behind tests of its object asks for the field first. */
export function readFixedFirst<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  readers: ReadonlyMap<number, FixedReader>,
  tests: ReceiverCalls,
): Packed<M> {
  const { code } = mod;
  const calleeOf = calleeIn(mod);
  const firsts = new Map<FixedReader, number>();
  const firstOf = (reader: FixedReader): number => {
    const made = firsts.get(reader) ?? mod.functions.length + firsts.size;
    firsts.set(reader, made);
    return made;
  };
  const isSought = code.holding((row) => readers.has(calleeOf(row) ?? -1));
  const types = indexPhysicalTypes(mod.types).entries;
  const functions = mod.functions.map((fn) => {
    const type = isSought(fn.list) ? types[fn.typeIdx]?.definition : undefined;
    if (type?.kind !== "func") return fn;
    const value = type.params.length + fn.locals.length;
    const list = withReplacedRows(code, fn.list, isSought, (row, out, start) => {
      // At its branch, the two rows of a test are the last ones in `out`.
      const first = row - 2;
      const read = first < start ? undefined : testedRead(code, readers, tests, calleeOf, first, row + 1);
      if (read) out.splice(-2, 2, ...fieldFirst(code, read, firstOf(read.reader), value));
      return read !== undefined;
    });
    if (list === fn.list) return fn;
    return { ...fn, list, locals: [...fn.locals, { name: "field", type: { kind: "anyref" as const } }] };
  });
  return { ...mod, functions: [...functions, ...[...firsts.keys()].map(({ first }) => packFunction(code, first()))] };
}
