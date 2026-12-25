// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9471) The object of a source function, made when something first reads it. Each evaluation of a function creates an
 * ordinary object with `length`, `name` and `prototype`, whose value is a second object that points back at the
 * function. Most functions are only ever called, and a call reads none of it. So an initializer
 * (`js.object.init-function`) leaves its arguments in the closure's bag field, and every read of the field goes through
 * one function that first makes the object where those arguments still stand there. The initializers only create fresh
 * objects, so a program cannot tell when they run. The pass comes after every pass that knows an initializer by its body
 * or a bag by its read.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  ifEmpty,
  localGet,
  localTee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { freeName } from "./function-names.js";
import { retypeCode } from "./retype-module.js";

/** The closure root, and the initializers of a source function object: `(closure, ...what the object holds)`. */
export interface FunctionObjectSlots {
  readonly closureRoot: number;
  readonly initializers: readonly number[];
}

/** An initializer's arguments behind the closure, as the struct `type`, and `make`, the body that takes them. */
interface Pending {
  readonly type: number;
  readonly make: number;
  readonly held: readonly ValType[];
}

export function postponeFunctionObjects<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  { closureRoot, initializers }: FunctionObjectSlots,
): M {
  const table = indexPhysicalTypes(mod.types).entries;
  const root = table[closureRoot]!.definition as StructTypeDef;
  const types: TypeDef[] = [...mod.types];
  const addType = (type: TypeDef): number => table.length - mod.types.length + types.push(type) - 1;
  const names = new Set(mod.functions.map(({ name }) => name));
  const functions: WasmFunction<NeutralInstr>[] = [...mod.functions];
  const addFunction = (fn: WasmFunction<NeutralInstr>, name: string): number =>
    functions.push({ ...fn, name: freeName(names, name), exported: false }) - 1;

  const pending = initializers.map((index): Pending => {
    const fn = mod.functions[index]!;
    const { params } = table[fn.typeIdx]!.definition as Extract<TypeDef, { kind: "func" }>;
    const held = params.slice(1);
    const type = addType({
      kind: "struct",
      name: "$PendingFunctionObject",
      fields: held.map((value, i) => ({ name: `held${i}`, type: value, mutable: false })),
    });
    functions[index] = {
      ...fn,
      locals: [],
      body: [
        localGet(0),
        objectAs(closureRoot),
        ...held.map((_, i) => localGet(i + 1)),
        { op: "record.new", type },
        recordSet(closureRoot, CLOSURE_BAG_FIELD_IDX),
      ],
    };
    return { type, make: addFunction(fn, `${fn.name}:make`), held };
  });

  const bag = root.fields[CLOSURE_BAG_FIELD_IDX]!.type;
  const read = addFunction(
    {
      name: "",
      typeIdx: addType({ kind: "func", name: "$function_object", params: [nullableRef(closureRoot)], results: [bag] }),
      locals: [{ name: "bag", type: bag }],
      body: functionObject(closureRoot, pending),
      exported: false,
    },
    "__function_object",
  );
  const closures = subtypesOf(table, canonicalTypes(mod.types, new Map(), { id: 0 }), closureRoot);
  const code = retypeCode(
    mod,
    (type) => type,
    (op, out) =>
      out.push(
        op.op === "record.get" && op.field === CLOSURE_BAG_FIELD_IDX && closures.has(op.type)
          ? { op: "call", funcIdx: read }
          : op,
      ),
  );
  const replaced = new Set(initializers);
  return {
    ...mod,
    ...code,
    types,
    functions: functions.map((fn, i) => (replaced.has(i) ? fn : (code.functions[i] ?? fn))),
  };
}

/** The bag of the closure in local 0, its function object made where one of `pending` still stands for it. */
function functionObject(closureRoot: number, pending: readonly Pending[]): NeutralInstr[] {
  const bag = [localGet(0), recordGet(closureRoot, CLOSURE_BAG_FIELD_IDX)];
  return [
    ...bag,
    localTee(1),
    ...pending.flatMap(({ type, make, held }): NeutralInstr[] => [
      objectIs(type),
      ifEmpty<NeutralInstr>([
        localGet(0),
        ...held.flatMap((_, field) => [localGet(1), objectAs(type), recordGet(type, field)]),
        { op: "call", funcIdx: make },
        ...bag,
        { op: "return" },
      ]),
      localGet(1),
    ]),
  ];
}
