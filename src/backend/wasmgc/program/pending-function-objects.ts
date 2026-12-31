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
import { isLocalAccess, rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FuncTypeDef,
  ProgramTextSlots,
  StructTypeDef,
  TypeDef,
  WasmFunction,
} from "../../../wasm/model/module-records.js";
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
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { type SharedMetadata, sharedFunctionMetadata } from "./function-metadata.js";
import { freeName } from "./function-names.js";
import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import {
  type Packed,
  type PackedCode,
  type PackedFunction,
  packFunction,
  unpackFunction,
} from "../../../wasm/physical/packed-code.js";

const RECORD_GET = opNumber("record.get");

type Code = readonly NeutralInstr[];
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
  readonly width: number;
  readonly make: number;
}

export function postponeFunctionObjects<
  M extends Packed<PhysicalModuleStorage<NeutralInstr>> & { readonly programTexts?: ProgramTextSlots },
>(mod: M, { closureRoot, initializers, builtinTypes }: FunctionObjectSlots): M {
  const { code } = mod;
  const table = indexPhysicalTypes(mod.types).entries;
  const bag = (table[closureRoot]!.definition as StructTypeDef).fields[CLOSURE_BAG_FIELD_IDX]!.type;
  const types: TypeDef[] = [...mod.types];
  const addType = (type: TypeDef): number => table.length - mod.types.length + types.push(type) - 1;
  const names = new Set(mod.functions.map(({ name }) => name));
  const functions: PackedFunction[] = [...mod.functions];
  const addFunction = (name: string, params: ValType[], results: ValType[], content: FunctionCode): number =>
    functions.push(
      packFunction(code, {
        ...content,
        name: freeName(names, name),
        typeIdx: addType({ kind: "func", name: "", params, results }),
        exported: false,
      }),
    ) - 1;

  const keeper = mod.programTexts?.keepSourceText;
  const sourceInitializer = keeper === undefined ? undefined : physicalFunctionIndex(mod, keeper);
  const pending = initializers.map((index): Pending => {
    const fn = unpackFunction(code, mod.functions[index]!);
    const [closure, ...held] = (table[fn.typeIdx]!.definition as FuncTypeDef).params;
    const type = addType({
      kind: "struct",
      name: "$PendingFunctionObject",
      fields: held.map((value, i) => ({
        name: `held${i}`,
        type: value,
        mutable: false,
        ...(index === sourceInitializer && i === held.length - 1 && { keepsSourceText: true as const }),
      })),
    });
    functions[index] = packFunction(code, {
      ...fn,
      locals: [],
      body: [
        localGet(0),
        objectAs(closureRoot),
        ...held.map((_, i) => localGet(i + 1)),
        { op: "record.new", type },
        recordSet(closureRoot, CLOSURE_BAG_FIELD_IDX),
      ],
    });
    const makes = {
      locals: [...held.map((value, i) => ({ name: `held${i}`, type: value })), ...fn.locals],
      body: [
        ...held.flatMap((_, i) => [localGet(1), objectAs(type), recordGet(type, i), localSet(i + 2)]),
        ...publishedLast(fn, closureRoot).map(behindArguments),
      ],
    };
    return { type, width: held.length, make: addFunction(`${fn.name}:make`, [closure!, bag], [], makes) };
  });

  const read = addFunction("__function_object", [nullableRef(closureRoot), bag], [bag], {
    locals: [],
    body: functionObject(closureRoot, pending),
  });
  // Not only the root's reads: `record-construction.ts` reads a constructor's bag through the type of its captures.
  const closures = subtypesOf(table, canonicalTypes(mod.types, new Map(), { id: 0 }), closureRoot);
  const isBagRead = (row: number): boolean =>
    code.op[row] === RECORD_GET &&
    code.word(row, 1) === CLOSURE_BAG_FIELD_IDX &&
    closures.has(code.word(row, 0)) &&
    !builtinTypes.has(code.word(row, 0));
  const sites = new Map(initializers.map((index, i) => [index, pending[i]!]));
  const metadata = sharedFunctionMetadata(mod.globals, closureRoot);
  const initializerAt = (row: number): Pending | undefined => {
    const callee = code.callee(row);
    return callee === undefined ? undefined : sites.get(physicalFunctionIndex(mod, callee));
  };
  for (const [index, fn] of mod.functions.entries()) {
    if (sites.has(index)) continue;
    const reads = code.some(fn.list, isBagRead);
    if (!reads && !code.some(fn.list, (row) => initializerAt(row) !== undefined)) continue;
    const { params } = table[fn.typeIdx]!.definition as FuncTypeDef;
    const load = reads ? bagReader(closureRoot, bag, pending, read, params.length + fn.locals.length) : undefined;
    const list = replacedSites(code, fn.list, initializerAt, metadata.share, (row) =>
      isBagRead(row) ? load?.body : undefined,
    );
    functions[index] = { ...fn, locals: load ? [...fn.locals, ...load.locals] : fn.locals, list };
  }
  return { ...mod, types, functions, globals: metadata.globals };
}

/**
 * A copy of `body` in which `share` takes the place of each call of an initializer and of the arguments in front of it,
 * where it can, and `load` of the rows for which it answers something.
 */
function replacedSites(
  code: PackedCode,
  body: number,
  initializerAt: (row: number) => Pending | undefined,
  share: SharedMetadata["share"],
  load: (row: number) => Code | undefined,
): number {
  const copy = code.copyOf(body);
  // The names of the shared metadata follow this order.
  for (const list of code.innerFirst(copy)) {
    const replaced = new Map<number, Code>();
    for (let row = code.start(list); row < code.end(list); row++) {
      const loaded = load(row);
      if (loaded) replaced.set(row, loaded);
      const site = initializerAt(row);
      // An operand of the call can stand in front of the block that holds it.
      if (!site || row - site.width < code.start(list)) continue;
      const args = Array.from({ length: site.width }, (_, at) => row - site.width + at);
      const instructions = args.map((at) => code.instruction(at) as NeutralInstr);
      const stored = share(instructions, site.type);
      if (!stored) continue;
      for (const at of args) replaced.set(at, []);
      replaced.set(row, stored);
    }
    code.replaceRows(list, (row) => replaced.get(row));
  }
  return copy;
}

function bagReader(closureRoot: number, bag: ValType, pending: Pending[], read: number, first: number): FunctionCode {
  const { at, locals } = localSlotTable(first, {
    closure: { name: "bagOwner", type: nullableRef(closureRoot) },
    bag: { name: "bag", type: bag },
  });
  return {
    locals,
    body: [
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
    ],
  };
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
