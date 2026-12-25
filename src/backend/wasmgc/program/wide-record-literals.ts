// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9359) An object literal with constant keys makes one wide record: a function for each list of keys takes the values,
// and remembers the shape the keys lead to.
import {
  globalGet,
  globalSet,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  objectAs,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { groupLiterals, type LiteralCalls } from "./record-literals.js";
import { allocateWideRecord, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { MAX_KEYS } from "./wide-record-shapes.js";

const isNull = { op: "object.is_null" } as const;
const ret = { op: "return" } as const;

/** The operations a maker calls: the empty object's own (`body` is its body), and the two that lead to a shape. */
export interface LiteralMakerParts extends LiteralCalls {
  readonly body: readonly NeutralInstr[];
  readonly root: number;
  readonly step: number;
}

/** The type of the function that makes the object of `count` keys. */
const literalMakerType = (create: FuncTypeDef, define: FuncTypeDef, count: number): FuncTypeDef => ({
  kind: "func",
  params: Array.from({ length: count }, () => define.params[2]!),
  results: create.results,
});

/** (values…): the object of `keys`, whose shape the global `known` remembers. */
function literalMaker(
  d: WideLayout,
  typeIdx: number,
  { create, define, body, root, step }: LiteralMakerParts,
  keys: readonly number[],
  known: number,
): WasmFunction<NeutralInstr> {
  const [prototype, shape, object] = [keys.length, keys.length + 1, keys.length + 2];
  // Without a shape the object is the ordinary one the program asked for.
  const ordinary: NeutralInstr[] = [
    { op: "call", funcIdx: create },
    set(object),
    ...keys.flatMap((key, i): NeutralInstr[] => [
      get(object),
      globalGet(key),
      get(i),
      { op: "f64.const", value: FULL_DATA_DESCRIPTOR },
      { op: "call", funcIdx: define },
    ]),
    get(object),
    ret,
  ];
  // Where a step fails, the shape without keys says that there is no use in asking again.
  const findShape: NeutralInstr[] = [
    get(prototype),
    objectAs(d.object),
    { op: "call", funcIdx: root },
    tee(shape),
    isNull,
    ifEmpty(ordinary),
    get(shape),
    globalSet(known),
    ...keys.flatMap((key): NeutralInstr[] => [
      get(shape),
      globalGet(key),
      objectAs(d.hashedString),
      { op: "call", funcIdx: step },
      tee(shape),
      isNull,
      ifEmpty(ordinary),
    ]),
    get(shape),
    globalSet(known),
  ];
  return {
    name: "__wide_literal",
    typeIdx,
    exported: false,
    locals: [
      { name: "prototype", type: { kind: "anyref" } },
      { name: "shape", type: nullableRef(d.shape) },
      { name: "object", type: { kind: "anyref" } },
    ],
    body: [
      ...body.slice(0, -1),
      set(prototype),
      globalGet(known),
      tee(shape),
      isNull,
      ifEmpty(findShape),
      get(shape),
      recordGet(d.shape, SHAPE.count),
      n(keys.length),
      { op: "i32.ne" },
      ifEmpty(ordinary),
      ...allocateWideRecord(
        d,
        prototype,
        shape,
        keys.map((_, i) => get(i)),
      ),
    ],
  };
}

type Parts = Pick<PhysicalModuleStorage<NeutralInstr>, "types" | "functions" | "globals">;

/** Make the object literals of `mod` wide records. The module gets its own arrays and may grow behind their ends. */
export function wideLiterals<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: WideLayout,
  calls: Pick<LiteralMakerParts, "root" | "step">,
): M {
  const { createDefault: create, defineData: define } = d.records!;
  if (create === undefined || define === undefined) return mod;
  const { body, locals } = mod.functions[create]!;
  const last = body.at(-1);
  if (last?.op !== "call" || physicalFunctionIndex(mod, last.funcIdx) !== d.createWithPrototype || locals.length > 0)
    return mod;
  const signatures = indexPhysicalTypes(mod.types).entries;
  const typeOf = (index: number) => signatures[mod.functions[index]!.typeIdx]!.definition as FuncTypeDef;
  const parts = { ...calls, create, define, body };
  const added: Pick<Parts, "types" | "globals"> & { functions: WasmFunction<NeutralInstr>[] } = {
    types: [],
    globals: [],
    functions: [],
  };
  const makerOf = (keys: readonly number[]): number => {
    const type =
      signatures.length + added.types.push(literalMakerType(typeOf(create), typeOf(define), keys.length)) - 1;
    const known = { name: "literalShape", type: nullableRef(d.shape), mutable: true, init: [objectNull(d.shape)] };
    const global = mod.globals.length + added.globals.push(known) - 1;
    return mod.functions.length + added.functions.push(literalMaker(d, type, parts, keys, global)) - 1;
  };
  const functions = groupLiterals(mod, d, { create, define }, MAX_KEYS, makerOf, rewriteChildren);
  return {
    ...mod,
    types: [...mod.types, ...added.types],
    globals: [...mod.globals, ...added.globals],
    functions: [...functions, ...added.functions],
  };
}
