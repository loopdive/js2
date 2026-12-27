// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9471) The object of a source function, made when something first reads it. Each evaluation of a function creates an
 * ordinary object with `length`, `name` and `prototype`, whose value is a second object that points back at the
 * function. Most functions are only ever called, and a call reads none of it. So an initializer
 * (`js.object.init-function`) leaves its arguments in the closure's bag field, and every read of the field first
 * makes the object where those arguments still stand there. The initializers only create fresh
 * objects, and the field gets the new one when it is complete, so a stack overflow on the way leaves the arguments for
 * the next read. The pass comes after every pass that knows an initializer by its body or a bag by its read.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import { isLocalAccess, rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  ifEmpty,
  localGet,
  localSet,
  localSlotTable,
  localTee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { projectionRewriter } from "./closed-projection.js";
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { freeName } from "./function-names.js";
import { rowsOf, seek, codeRows } from "../../../wasm/physical/code-columns.js";

const READS = seek(["record.get"]);

type FunctionCode = Pick<WasmFunction<NeutralInstr>, "locals" | "body">;

/** The closure root, and the initializers of a source function object: `(closure, ...what the object holds)`. */
export interface FunctionObjectSlots {
  readonly closureRoot: number;
  readonly initializers: readonly number[];
  /** The closure types of the built-in functions, which no initializer gets: a read through one meets no arguments. */
  readonly builtinTypes: ReadonlySet<number>;
}

/** An initializer's arguments behind the closure, as the struct `type`, and `make`, which takes `(closure, arguments)`. */
interface Pending {
  readonly type: number;
  readonly make: number;
}

export function postponeFunctionObjects<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  { closureRoot, initializers, builtinTypes }: FunctionObjectSlots,
): M {
  const table = indexPhysicalTypes(mod.types).entries;
  const bag = (table[closureRoot]!.definition as StructTypeDef).fields[CLOSURE_BAG_FIELD_IDX]!.type;
  const types: TypeDef[] = [...mod.types];
  const addType = (type: TypeDef): number => table.length - mod.types.length + types.push(type) - 1;
  const names = new Set(mod.functions.map(({ name }) => name));
  const functions: WasmFunction<NeutralInstr>[] = [...mod.functions];
  const addFunction = (name: string, params: ValType[], results: ValType[], code: FunctionCode): number =>
    functions.push({
      ...code,
      name: freeName(names, name),
      typeIdx: addType({ kind: "func", name: "", params, results }),
      exported: false,
    }) - 1;

  const pending = initializers.map((index): Pending => {
    const fn = mod.functions[index]!;
    const [closure, ...held] = (table[fn.typeIdx]!.definition as FuncTypeDef).params;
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
    const code = {
      locals: [...held.map((value, i) => ({ name: `held${i}`, type: value })), ...fn.locals],
      body: [
        ...held.flatMap((_, i) => [localGet(1), objectAs(type), recordGet(type, i), localSet(i + 2)]),
        ...publishedLast(fn, closureRoot).map(behindArguments),
      ],
    };
    return { type, make: addFunction(`${fn.name}:make`, [closure!, bag], [], code) };
  });

  const read = addFunction("__function_object", [nullableRef(closureRoot), bag], [bag], {
    locals: [],
    body: functionObject(closureRoot, pending),
  });
  // Not only the root's reads: `record-construction.ts` reads a constructor's bag through the type of its captures.
  const closures = subtypesOf(table, canonicalTypes(mod.types, new Map(), { id: 0 }), closureRoot);
  const isBagRead = (op: NeutralInstr) =>
    op.op === "record.get" && op.field === CLOSURE_BAG_FIELD_IDX && closures.has(op.type) && !builtinTypes.has(op.type);
  const readsBag = (body: NeutralInstr[]) =>
    rowsOf(body, READS).some((row) => {
      const { operand, detail } = codeRows();
      const type = operand[row]!;
      return detail[row] === CLOSURE_BAG_FIELD_IDX && closures.has(type) && !builtinTypes.has(type);
    });
  const replaced = new Set(initializers);
  for (const [index, fn] of mod.functions.entries()) {
    if (replaced.has(index)) continue;
    if (!readsBag(fn.body)) continue;
    const { params } = table[fn.typeIdx]!.definition as FuncTypeDef;
    const { at, locals } = localSlotTable(params.length + fn.locals.length, {
      closure: { name: "bagOwner", type: nullableRef(closureRoot) },
      bag: { name: "bag", type: bag },
    });
    const readBag: NeutralInstr[] = [
      localTee(at.closure),
      recordGet(closureRoot, CLOSURE_BAG_FIELD_IDX),
      localTee(at.bag),
      ...isPending(pending, at.bag),
      {
        op: "if",
        blockType: { kind: "val", type: bag },
        then: [localGet(at.closure), localGet(at.bag), { op: "call", funcIdx: read }],
        else: [localGet(at.bag)],
      },
    ];
    const rewrite = projectionRewriter(READS, (ops, child) =>
      ops.flatMap((op) => (isBagRead(op) ? readBag : [rewriteChildren(op, child)])),
    );
    functions[index] = { ...fn, locals: [...fn.locals, ...locals], body: rewrite(fn.body) };
  }
  return { ...mod, types, functions };
}

/** Whether the bag on the stack, which local `bag` holds too, is a pending object. */
const isPending = ([first, ...others]: readonly Pending[], bag: number): NeutralInstr[] => [
  objectIs(first!.type),
  ...others.flatMap(({ type }): NeutralInstr[] => [localGet(bag), objectIs(type), { op: "i32.or" }]),
];

/** `op` of an initializer, whose locals behind the closure move up by one, for the struct with its arguments. */
const behindArguments = (op: NeutralInstr): NeutralInstr =>
  isLocalAccess(op) && op.index > 0
    ? { ...op, index: op.index + 1 }
    : rewriteChildren(op, (ops) => ops.map(behindArguments));

/** The body of the initializer `fn`, which stores its new bag at once and fills it, with the store at the end. */
function publishedLast({ name, body }: WasmFunction<NeutralInstr>, closureRoot: number): NeutralInstr[] {
  const at = body.findIndex((op) => op.op === "record.set" && op.field === CLOSURE_BAG_FIELD_IDX);
  const kept = body[at - 1];
  if (kept?.op !== "local.tee") throw new Error(`${name} keeps its bag in no local`);
  return [
    ...body.slice(0, at),
    { op: "drop" },
    { op: "drop" },
    ...body.slice(at + 1),
    localGet(0),
    objectAs(closureRoot),
    localGet(kept.index),
    recordSet(closureRoot, CLOSURE_BAG_FIELD_IDX),
  ];
}

/** The function object of the closure in local 0, made from the arguments in local 1, which are one of `pending`. */
const functionObject = (closureRoot: number, pending: readonly Pending[]): NeutralInstr[] => [
  ...pending.flatMap(({ type, make }): NeutralInstr[] => [
    localGet(1),
    objectIs(type),
    ifEmpty<NeutralInstr>([localGet(0), localGet(1), { op: "call", funcIdx: make }]),
  ]),
  localGet(0),
  recordGet(closureRoot, CLOSURE_BAG_FIELD_IDX),
];
