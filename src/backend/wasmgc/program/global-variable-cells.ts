// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9030) The `var`s of a Script whose binding is a property of the global object. The realm defines each one while it
 * starts, as a data property that is not configurable: it can neither go away nor become an accessor, and the entry of
 * the object's table that holds it stays the same. So the module keeps each of the entries in a global, and the
 * program's reads and writes by a literal name go to the entry instead of searching the object for it. A program can
 * still make a variable read-only, so a write asks the entry.
 */
import {
  ifEmpty,
  i32Const,
  localGet as get,
  localSet as setLocal,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { stackEffects } from "../../../wasm/physical/stack-effect.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { operandStart } from "./operand-start.js";
import { literalLocals } from "./receiver-helper-sites.js";

export interface GlobalVariableSlots {
  /** The global that holds the global object, and those of the variables' names. */
  readonly object: number;
  readonly names: readonly number[];
  readonly objectType: number;
  readonly entryType: number;
  readonly get: number;
  readonly set?: number;
  readonly findOwn: number;
  /** The function that starts the realm, and so defines the variables. */
  readonly initialize: number;
}

/** One access: object, name, (the value,) object, call. The realm's functions take the receiver last. */
interface Access {
  readonly name: number;
  readonly reads: boolean;
  /** Where the code of the object begins. */
  readonly start: number;
  /** Where the code behind the name begins, which computes the value of a write. */
  readonly valueStart: number;
}

/** `(entry, value) -> i32`: whether the variable took the value. */
const writeVariable = (entry: number): NeutralInstr[] => [
  get(0),
  { op: "record.get", type: entry, field: PROP_ENTRY_FIELD.flags },
  i32Const(flags.writable),
  { op: "i32.and" },
  { op: "i32.eqz" },
  ifEmpty([i32Const(0), { op: "return" }]),
  get(0),
  get(1),
  { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value },
  i32Const(1),
];

/** Finds the accesses in the instruction lists of one function. */
function accessFinder(mod: PhysicalModuleStorage<NeutralInstr>, slots: GlobalVariableSlots) {
  const isCall = directCallMatcher(mod);
  const names = new Set(slots.names);
  const { entries: types } = indexPhysicalTypes(mod.types);
  const effectOf = stackEffects(mod);
  return (fn: WasmFunction<NeutralInstr>) => {
    const type = types[fn.typeIdx]!.definition;
    const parameters = type.kind === "func" ? type.params.length : 0;
    const loaded = literalLocals(fn);
    /** The global whose value the instruction leaves on the stack. The IR writes each of its locals before it reads it. */
    const globalOf = (op: NeutralInstr | undefined): number | undefined => {
      if (op?.op === "global.get") return op.index;
      const local = op?.op === "local.get" || op?.op === "local.tee" ? op.index : -1;
      return local >= parameters ? loaded.get(local) : undefined;
    };
    return (ops: NeutralInstr[], call: number): Access | undefined => {
      const reads = isCall(ops[call]!, slots.get);
      if (!reads && !(slots.set !== undefined && isCall(ops[call]!, slots.set))) return undefined;
      if (globalOf(ops[call - 1]) !== slots.object) return undefined;
      const valueStart = reads ? call - 1 : operandStart((at) => effectOf(ops[at]!), 0, call - 1);
      if (valueStart === undefined) return undefined;
      const name = globalOf(ops[valueStart - 1]);
      if (name === undefined || !names.has(name)) return undefined;
      // A compound assignment keeps the name in a local, for its second access.
      const start = valueStart - (ops[valueStart - 1]!.op === "local.tee" ? 3 : 2);
      return globalOf(ops[start]) === slots.object ? { name, reads, start, valueStart } : undefined;
    };
  };
}

/** Sends the reads and writes of the variables to their entries. */
export function readVariablesFromCells<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: GlobalVariableSlots,
): M {
  const accessesOf = accessFinder(mod, slots);
  const cells = new Map<number, number>();
  const write = mod.functions.length;
  let writes = false;

  /** The entry of the variable and the access to it, in place of the object, the name and the call. */
  function throughCell(ops: NeutralInstr[], { name, reads, start, valueStart }: Access, operand: NeutralInstr[]) {
    const cell = cells.get(name) ?? mod.globals.length + cells.size;
    cells.set(name, cell);
    writes ||= !reads;
    const [object, literal, saved] = ops.slice(start, valueStart);
    return [
      ...(object!.op === "local.tee" ? [setLocal(object!.index)] : []),
      ...(saved?.op === "local.tee" ? [literal!, setLocal(saved.index)] : []),
      { op: "global.get", index: cell },
      ...operand,
      reads
        ? { op: "record.get", type: slots.entryType, field: PROP_ENTRY_FIELD.value }
        : { op: "call", funcIdx: write },
    ] satisfies NeutralInstr[];
  }
  const functions = mod.functions.map((fn) => {
    const accessAt = accessesOf(fn);
    let changed = false;
    const rewritten = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const existing = rewritten.get(ops);
      if (existing) return existing;
      const out: NeutralInstr[] = [];
      rewritten.set(ops, out);
      /** Where the code of each instruction of `ops` begins in `out`. */
      const starts: number[] = [];
      for (const [i, op] of ops.entries()) {
        starts.push(out.length);
        const access = accessAt(ops, i);
        if (!access) {
          out.push(rewriteChildren(op, rewrite));
          continue;
        }
        changed = true;
        const operand = out.slice(starts[access.valueStart], starts[i - 1]);
        out.length = starts[access.start]!;
        out.push(...throughCell(ops, access, operand));
      }
      return out;
    };
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
  if (cells.size === 0) return mod;

  const entry = { kind: "ref_null", typeIdx: slots.entryType } as const;
  const initialize = functions[slots.initialize]!;
  // It returns early where the realm has started, and throws where it cannot.
  functions[slots.initialize] = {
    ...initialize,
    body: [
      ...initialize.body,
      ...[...cells].flatMap(([name, cell]): NeutralInstr[] => [
        { op: "global.get", index: slots.object },
        { op: "object.as", type: slots.objectType },
        { op: "global.get", index: name },
        { op: "call", funcIdx: slots.findOwn },
        { op: "global.set", index: cell },
      ]),
    ],
  };
  if (writes)
    functions.push({
      name: "__write_global_variable",
      typeIdx: indexPhysicalTypes(mod.types).entries.length,
      locals: [],
      body: writeVariable(slots.entryType),
      exported: false,
    });
  return {
    ...mod,
    functions,
    globals: [
      ...mod.globals,
      ...[...cells].map(
        ([name]): GlobalDef<NeutralInstr> => ({
          name: `${mod.globals[name]!.name}:variable`,
          type: entry,
          mutable: true,
          init: [{ op: "object.null", type: slots.entryType }],
        }),
      ),
    ],
    types: writes
      ? [...mod.types, { kind: "func", params: [entry, { kind: "anyref" }], results: [{ kind: "i32" }] }]
      : mod.types,
  };
}
