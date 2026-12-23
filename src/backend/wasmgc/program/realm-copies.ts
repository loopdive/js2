// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) The realms a program makes (`$262.createRealm`, `ir/realm/realm-entry.ts`), as copies of its one native
 * realm in the finished module. The kernel's bodies are written once, for one realm; a copy is every function that the
 * realm's entry or a routed function reaches and that reaches a global of the realm, with its calls and globals renamed
 * to the copy's. What is not the realm's stays one per module: the exception tag, `undefined`, the symbols and their
 * registry, the job queue, the call registers.
 *
 * Three kinds of function keep their index and answer for every realm: the entry, whose k-th call answers the k-th
 * copy's global object; the shared ones (the built-in `match`, the unmodelled rows' dispatch), which ask each live
 * realm; the routed ones (the built-in caller, `new` of a value), which run in the realm of their callee's [[Realm]].
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { RealmCopySlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  PhysicalModuleStorage,
} from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { BUILTIN_FUNCTION_REALM_FIELD } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  nativeBuiltinFunctionReservationInventory,
  type NativeBuiltinFunctionReservations,
} from "../resources/native-builtin-functions.js";

/** The kernel's [[Call]] and [[Construct]] of a built-in function, its parameter 0: they run in the built-in's realm. */
const ROUTED_ROLES = ["callVector", "construct", "method0", "method1", "method2", "method3"] as const;

/**
 * The slots of a program that makes `count` realms, from its kernel and its entry; `routed` are the program's
 * functions that run in their callee's realm.
 */
export function realmCopySlots(
  tx: PhysicalModuleReservations,
  kernel: NativeBuiltinFunctionReservations,
  entry: FunctionReservation,
  count: number,
  routed: RealmCopySlots["routed"],
): RealmCopySlots {
  return {
    count,
    globals: nativeBuiltinFunctionReservationInventory(tx, kernel).globals.map((global) => tx.physicalIndex(global)),
    realm: tx.physicalIndex(kernel.globals.realm),
    state: tx.physicalIndex(kernel.globals.state),
    builtins: kernel.entries.map(({ type }) => tx.physicalIndex(type)),
    entry: entry.handle,
    shared: [kernel.functions.match.handle, ...(kernel.unmodelled ? [kernel.unmodelled.dispatch.handle] : [])],
    routed: [...ROUTED_ROLES.map((role) => ({ handle: kernel.functions[role].handle, callee: 0 })), ...routed],
  };
}

type RealmModule = PhysicalModuleStorage & { realmCopies?: RealmCopySlots };
/** A copy: the absolute index of each held function's copy, by the original's position, and its realm's globals. */
interface Realm {
  readonly functions: ReadonlyMap<number, number>;
  readonly identity: number;
  readonly state: number;
}

const I32: ValType = { kind: "i32" };
const get = (index: number): Instr => ({ op: "local.get", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
const when = (then: Instr[]): Instr => ({ op: "if", blockType: { kind: "empty" }, then });
const RETURN: Instr = { op: "return" };
const UNREACHABLE: Instr = { op: "unreachable" };
const I32_GT: Instr = { op: "i32.gt_s" };
const calleeOf = (op: Instr): number | undefined =>
  op.op === "call" || op.op === "return_call" || op.op === "ref.func" ? op.funcIdx : undefined;
const globalOf = (op: Instr): number | undefined =>
  op.op === "global.get" || op.op === "global.set" ? op.index : undefined;
const imported = (mod: PhysicalModuleStorage, kind: "func" | "global"): number =>
  mod.imports.filter(({ desc }) => desc.kind === kind).length;

/** The module with a copy of its realm for each realm its program makes; a module without the slots unchanged. */
export function copyRealms<M extends RealmModule>(mod: M): M {
  const slots = mod.realmCopies;
  if (!slots) return mod;
  const { realmCopies: _, ...rest } = mod;
  const space = moduleSpace(mod);
  const held = heldFunctions(mod, slots, space.position);
  const keeps = new Set(
    [slots.entry, ...slots.shared, ...slots.routed.map(({ handle }) => handle)].map(space.position),
  );
  const realms = Array.from({ length: slots.count }, (_, index) => copyRealm(space, slots, held, keeps, index + 1));
  const dispatch = dispatcher(space, held, realms);
  for (const handle of slots.shared) dispatch.share(handle);
  const realmOf = space.add(realmOfFunction(mod, slots, realms));
  for (const { handle, callee } of slots.routed) dispatch.route(handle, [get(callee), call(realmOf)]);
  dispatch.count(slots.entry);
  const { functions, globals, declaredFuncRefs } = space;
  return { ...rest, functions, globals, declaredFuncRefs } as unknown as M;
}

/** The module's functions, globals and function references as the copies grow them, addressed as the module does. */
function moduleSpace(mod: PhysicalModuleStorage) {
  const offset = imported(mod, "func"),
    globalOffset = imported(mod, "global");
  const functions = [...mod.functions];
  const globals = [...mod.globals];
  return {
    mod,
    functions,
    globals,
    declaredFuncRefs: [...mod.declaredFuncRefs],
    /** A function's position among the module's own. */
    position: (handle: number): number => physicalFunctionIndex(mod, handle) - offset,
    nextFunction: (): number => offset + functions.length,
    nextGlobal: (): number => globalOffset + globals.length,
    original: (g: number) => mod.globals[g - globalOffset]!,
    add: (fn: WasmFunction): number => offset + functions.push(fn) - 1,
  };
}
type ModuleSpace = ReturnType<typeof moduleSpace>;

/** Copy `index` of the realm: a global per realm global, a function per held function, renamed to them. */
function copyRealm(
  space: ModuleSpace,
  slots: RealmCopySlots,
  held: readonly number[],
  keeps: ReadonlySet<number>,
  index: number,
): Realm {
  const suffix = ":realm-" + index;
  const base = space.nextGlobal(),
    first = space.nextFunction();
  const globals = new Map(slots.globals.map((g, at) => [g, base + at] as const));
  const functions = new Map(held.map((f, at) => [f, first + at] as const));
  const rename = renamer(space.position, functions, keeps, globals);
  for (const g of slots.globals) {
    const original = space.original(g);
    space.globals.push({ ...original, name: original.name + suffix, init: rename(original.init) });
  }
  for (const f of held) {
    const original = space.mod.functions[f]!;
    space.add({ ...original, name: original.name + suffix, exported: false, body: rename(original.body) });
  }
  for (const handle of space.mod.declaredFuncRefs) {
    const copy = functions.get(space.position(handle));
    if (copy !== undefined) space.declaredFuncRefs.push(copy);
  }
  return { functions, identity: globals.get(slots.realm)!, state: globals.get(slots.state)! };
}

/** The bodies of the functions that keep their index and answer for every realm. */
function dispatcher(space: ModuleSpace, held: readonly number[], realms: readonly Realm[]) {
  const { mod, position } = space;
  const holds = new Set(held);
  const signature = functionSignatures(mod);
  const typeOf = (handle: number) => signature(mod.functions[position(handle)]!.typeIdx);
  const forward = (handle: number): Instr[] => typeOf(handle).params.map((_, at) => get(at));
  const inRealm = (realm: Realm, handle: number): Instr[] => [
    ...forward(handle),
    call(realm.functions.get(position(handle))!),
  ];
  /** Copy k's answer where `ordinal` (an i32 the arm reads) is k. */
  const byRealm = (ordinal: Instr, handle: number): Instr[] =>
    realms.flatMap((realm, at) => [ordinal, i32(at + 1), { op: "i32.eq" }, when([...inRealm(realm, handle), RETURN])]);
  /** Gives `handle` the body `answer` writes, around its own realm's body, moved to a function of its own. */
  const answerForEveryRealm = (handle: number, locals: LocalDef[], answer: (own: Instr[]) => Instr[]): void => {
    const f = position(handle);
    if (!holds.has(f)) return;
    const own = space.add({ ...mod.functions[f]!, name: mod.functions[f]!.name + ":realm-0", exported: false });
    space.functions[f] = { ...mod.functions[f]!, locals, body: answer([...forward(handle), call(own)]) };
  };
  return {
    /** The first nonzero answer of the realms, in order, among those initialized; or each one's effect. */
    share(handle: number): void {
      const answers = typeOf(handle).results.length > 0;
      const answer = typeOf(handle).params.length;
      const ask = (asked: Instr[]): Instr[] =>
        answers ? [...asked, { op: "local.tee", index: answer }, when([get(answer), RETURN])] : asked;
      const initialized = (realm: Realm): Instr[] => [{ op: "global.get", index: realm.state }, i32(0), I32_GT];
      answerForEveryRealm(handle, answers ? [{ name: "answer", type: I32 }] : [], (own) => [
        ...ask(own),
        ...realms.flatMap((realm) => [...initialized(realm), when(ask(inRealm(realm, handle)))]),
        ...(answers ? [i32(0)] : []),
      ]);
    },
    /** The answer of the realm `realmOf` names (0: the module's own). */
    route(handle: number, realmOf: Instr[]): void {
      const local = typeOf(handle).params.length;
      answerForEveryRealm(handle, [{ name: "realm", type: I32 }], (own) => [
        ...realmOf,
        { op: "local.set", index: local },
        ...byRealm(get(local), handle),
        ...own,
      ]);
    },
    /** The k-th call answers copy k; a call past the copies stops. */
    count(handle: number): void {
      const made = space.nextGlobal();
      space.globals.push({ name: "realm:made", type: I32, mutable: true, init: [i32(0)] });
      const read: Instr = { op: "global.get", index: made };
      space.functions[position(handle)] = {
        ...mod.functions[position(handle)]!,
        locals: [],
        body: [
          read,
          i32(1),
          { op: "i32.add" },
          { op: "global.set", index: made },
          ...byRealm(read, handle),
          UNREACHABLE,
        ],
      };
    },
  };
}

/**
 * The positions of the functions a copy holds: those the entry and the routed functions reach, through calls and
 * function references, that reach a global of the realm.
 */
function heldFunctions(mod: PhysicalModuleStorage, slots: RealmCopySlots, position: (handle: number) => number) {
  const realmGlobals = new Set(slots.globals);
  const callers = mod.functions.map((): number[] => []);
  const callees = mod.functions.map(() => new Set<number>());
  const reaches = new Set<number>();
  mod.functions.forEach((fn, f) =>
    walkInstructionDag(fn.body, (op) => {
      const callee = calleeOf(op);
      const target = callee === undefined ? -1 : position(callee);
      if (target >= 0) {
        callers[target]!.push(f);
        callees[f]!.add(target);
      }
      const g = globalOf(op);
      if (g !== undefined && realmGlobals.has(g)) reaches.add(f);
    }),
  );
  for (const f of reaches) for (const caller of callers[f]!) reaches.add(caller);
  const roots = [slots.entry, ...slots.routed.map(({ handle }) => handle)].map(position);
  const held = new Set(roots.filter((f) => reaches.has(f)));
  for (const f of held) for (const callee of callees[f]!) if (reaches.has(callee)) held.add(callee);
  return [...held].sort((a, b) => a - b);
}

/** A body's copy in one realm: its calls of a held function that does not answer for every realm, and its globals. */
function renamer(
  position: (handle: number) => number,
  copies: ReadonlyMap<number, number>,
  keeps: ReadonlySet<number>,
  globals: ReadonlyMap<number, number>,
): (body: Instr[]) => Instr[] {
  const memo = new Map<Instr[], Instr[]>();
  const rename = (body: Instr[]): Instr[] => {
    const known = memo.get(body);
    if (known) return known;
    const copied = body.map((op): Instr => {
      const next = rewriteChildren(op, rename);
      const callee = calleeOf(op);
      const copy = callee === undefined || keeps.has(position(callee)) ? undefined : copies.get(position(callee));
      if (copy !== undefined) return { ...next, funcIdx: copy } as Instr;
      const g = globalOf(op);
      return g !== undefined && globals.has(g) ? ({ ...next, index: globals.get(g)! } as Instr) : next;
    });
    memo.set(body, copied);
    return copied;
  };
  return rename;
}

/** The function signature of a type index. */
function functionSignatures(mod: PhysicalModuleStorage) {
  const entries = indexPhysicalTypes(mod.types).entries;
  return (typeIdx: number) => {
    const d = entries[typeIdx]!.definition,
      t = d.kind === "sub" ? d.type : d;
    if (t.kind !== "func") throw new Error("realm copies: a function without a function type");
    return t;
  };
}

/**
 * `(value) -> realm`: 1 to n for a built-in function of a copy, by its [[Realm]], else 0. Its type is that of the
 * built-in `match`, the first shared function, `(value) -> i32` too.
 */
function realmOfFunction(mod: PhysicalModuleStorage, slots: RealmCopySlots, realms: readonly Realm[]): WasmFunction {
  const realm = mod.globals[slots.realm - imported(mod, "global")]!.type;
  return {
    name: "realm-copies:realm-of",
    typeIdx: mod.functions[physicalFunctionIndex(mod, slots.shared[0]!) - imported(mod, "func")]!.typeIdx,
    exported: false,
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "realm", type: realm },
    ],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "local.set", index: 1 },
      {
        op: "block",
        blockType: { kind: "empty" },
        body: slots.builtins.flatMap((typeIdx): Instr[] => [
          get(1),
          { op: "ref.test", typeIdx },
          when([
            get(1),
            { op: "ref.cast", typeIdx },
            { op: "struct.get", typeIdx, fieldIdx: BUILTIN_FUNCTION_REALM_FIELD },
            { op: "local.set", index: 2 },
            { op: "br", depth: 1 },
          ]),
        ]),
      },
      // A value that is no built-in function: a copy not yet initialized has a null identity too.
      get(2),
      { op: "ref.is_null" },
      when([i32(0), RETURN]),
      ...realms.flatMap(({ identity }, at): Instr[] => [
        get(2),
        { op: "global.get", index: identity },
        { op: "ref.eq" },
        when([i32(at + 1), RETURN]),
      ]),
      i32(0),
    ],
  };
}
