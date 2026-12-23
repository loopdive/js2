// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import type {
  PhysicalModuleReservations,
  TagImportReservation,
  TagReservation,
} from "../../../wasm/physical/module-reservations.js";
import { buildStdoutCharDefinition } from "../../../runtime/wasmgc/values/stdout-bodies.js";
import { kernelGetInto } from "../../../runtime/wasmgc/values/kernel-get-body.js";
import {
  nativeBuiltinFunctionOperands,
  type NativeBuiltinFunctionReservations,
} from "../resources/native-builtin-functions.js";
import { nativeStringLiteralInstrs } from "../resources/native-string-literals.js";
import type { NativeRealmReservations, EmittedNativeRealmSlots } from "./native-realm.js";

const KIND = "__exn_render_kind";
const CHAR = "__exn_render_char";
const TAG = "__exn_tag";
const missing: Instr[] = [{ op: "i32.const", value: -1 }, { op: "return" }];
const payload: Instr[] = [{ op: "local.get", index: 0 }, { op: "any.convert_extern" }];

/** Read the two slots used by readThrownValue. Only objects can report a kind.
 * A thrown function must never identify itself as an instance by its own name.
 * Let failed lookups propagate so the host discards both slots on a throwing getter. */
function kindBody(
  tx: PhysicalModuleReservations,
  realm: NativeRealmReservations,
  kernel: NativeBuiltinFunctionReservations,
  flatGlobalIdx: number,
): Instr[] {
  const { strings, number } = realm.strings;
  const { nativeStrTypeIdx, anyStrTypeIdx } = strings.layout;
  const { objectTypeIdx } = nativeBuiltinFunctionOperands(tx, kernel);
  const read = (key: string): Instr[] =>
    kernelGetInto(
      kernel.functions.get.handle,
      [
        { op: "local.get", index: 0 },
        ...nativeStringLiteralInstrs(tx, strings, key),
        { op: "extern.convert_any" },
        { op: "local.get", index: 0 },
      ],
      0,
    );
  return [
    ...payload,
    { op: "ref.test", typeIdx: objectTypeIdx },
    ...payload,
    { op: "ref.test", typeIdx: realm.substrate.errors.type.typeIndex },
    { op: "i32.or" },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [...missing] },
    { op: "local.get", index: 1 },
    { op: "if", blockType: { kind: "empty" }, then: read("constructor") },
    ...read("name"),
    ...payload,
    { op: "ref.test", typeIdx: anyStrTypeIdx },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [...missing] },
    ...payload,
    { op: "ref.cast", typeIdx: anyStrTypeIdx },
    { op: "call", funcIdx: number!.flatten.flatten.handle },
    { op: "global.set", index: flatGlobalIdx },
    { op: "global.get", index: flatGlobalIdx },
    { op: "struct.get", typeIdx: nativeStrTypeIdx, fieldIdx: 0 },
  ];
}

/** Share the realm's lookup and flattening resources, but never its stdout buffer. */
export function reserveExceptionReader(
  tx: PhysicalModuleReservations,
  realm: NativeRealmReservations | undefined,
  kernel: NativeBuiltinFunctionReservations | undefined,
  enabled?: boolean,
) {
  if (!enabled || !realm || !kernel) return;
  const { strings, number } = realm.strings;
  if (!number || !["constructor", "name"].every((text) => strings.literals.some((l) => l.text === text))) return;
  const { nativeStrTypeIdx: flatTypeIdx, nativeStrDataTypeIdx: dataTypeIdx } = strings.layout;
  const buf = tx.reserveGlobal("inspection:flat", "__exception_name", { kind: "ref_null", typeIdx: flatTypeIdx }, true);
  const kind = tx.reserveFunction("inspection:kind", KIND, {
    params: [{ kind: "externref" }, { kind: "i32" }],
    results: [{ kind: "i32" }],
  });
  const chr = tx.reserveFunction("inspection:char", CHAR, { params: [{ kind: "i32" }], results: [{ kind: "i32" }] });
  const functions = [kind, chr];
  return {
    functions,
    /** Answers the exports whose signature holds the thrown value, which only the harness reads (#8773). */
    fill(exceptionTag: TagReservation | TagImportReservation | undefined): ReadonlySet<string> {
      const flatGlobalIdx = tx.physicalIndex(buf);
      tx.fillGlobal(buf, [{ op: "ref.null", typeIdx: flatTypeIdx }]);
      tx.fillFunction(kind, { locals: [], body: kindBody(tx, realm, kernel, flatGlobalIdx) });
      tx.fillFunction(chr, buildStdoutCharDefinition({ flatGlobalIdx, flatTypeIdx, dataTypeIdx }));
      tx.defineExport("inspection:kind-export", KIND, kind);
      tx.defineExport("inspection:char-export", CHAR, chr);
      if (exceptionTag) tx.defineExport("publication:exception", TAG, exceptionTag);
      return new Set([KIND, TAG]);
    },
    complete(slots: EmittedNativeRealmSlots): EmittedNativeRealmSlots {
      tx.assertCompletedReservation(buf);
      const readers = functions.map((fn) => Object.freeze({ key: fn.key, index: tx.physicalIndex(fn) }));
      return Object.freeze({
        ...slots,
        functions: Object.freeze([...slots.functions, ...readers]),
        globals: new Set([...slots.globals, tx.physicalIndex(buf)]),
        inspection: Object.freeze([
          Object.freeze({ name: KIND, index: tx.physicalIndex(kind) }),
          Object.freeze({ name: CHAR, index: tx.physicalIndex(chr) }),
        ]),
      });
    },
  };
}
