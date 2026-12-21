// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 F1b, #8327) The rows that create a source function object and read what its bag carries: `init-function`
 * (a plain bag), `init-ascii-method` (an `$AsciiMethodBag`, the identity the ASCII loop proof selects by),
 * `init-source-function` (a `$SourceFunctionBag`, the text Function.prototype.toString answers) and `source-text`,
 * which reads that text back or answers null. The parent (`native-source-objects.ts`) gives the operands an init
 * defines its properties with; the realm gives the bag types.
 */
import type { NativeSourceObjectDependencies, NativeSourceObjectRow } from "./native-source-objects.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { GENERATOR_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  buildSourceFunctionInitDefinition,
  sourceTextBody,
} from "../../../runtime/wasmgc/values/source-function-object-bodies.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
const INIT = [EXTERNREF, EXTERNREF, F64, I32, I32] as const;

/** What an init defines a function object's properties with: the kernel, object creation and its literal keys. */
export type SourceFunctionOperands = Pick<
  Parameters<typeof buildSourceFunctionInitDefinition>[0],
  "kernel" | "create" | "prototypeKey" | "constructorKey" | "callerKey"
>;

export function sourceFunctionRows(
  operands: (dependencies: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) => SourceFunctionOperands,
) {
  const bagType = (tx: PhysicalModuleReservations, bag: TypeReservation | undefined, name: string): number => {
    if (!bag) throw new Error(`native source function rows: the realm reserved no ${name}`);
    return tx.physicalIndex(bag);
  };
  const init = (
    dependencies: NativeSourceObjectDependencies,
    tx: PhysicalModuleReservations,
    bag?: { readonly methodBagType: number; readonly sourceText?: true },
  ) => {
    const o = operands(dependencies, tx);
    // (#8038) A realm that holds generator functions holds %GeneratorPrototype%.
    const generatorPrototype = o.kernel.objects.find(({ id }) => id === GENERATOR_PROTOTYPE_ID)?.global;
    return buildSourceFunctionInitDefinition({
      ...o,
      ...bag,
      ...(generatorPrototype !== undefined && { generatorPrototype }),
    });
  };
  return {
    "js.object.init-function": {
      signature: { params: [...INIT], results: [] },
      body: (dependencies, tx) => init(dependencies, tx),
    },
    "js.object.init-ascii-method": {
      signature: { params: [...INIT, EXTERNREF], results: [] },
      body: (d, tx) => init(d, tx, { methodBagType: bagType(tx, d.asciiMethodBag, "ASCII method authorization bag") }),
    },
    "js.object.init-source-function": {
      signature: { params: [...INIT, EXTERNREF], results: [] },
      body: (d, tx) =>
        init(d, tx, { methodBagType: bagType(tx, d.sourceBag, "source function bag"), sourceText: true }),
    },
    "js.object.source-text": {
      signature: { params: [EXTERNREF], results: [EXTERNREF] },
      body: (d, tx) =>
        sourceTextBody(nativeBuiltinFunctionOperands(tx, d.kernel), bagType(tx, d.sourceBag, "source function bag")),
    },
  } satisfies Record<string, NativeSourceObjectRow>;
}
