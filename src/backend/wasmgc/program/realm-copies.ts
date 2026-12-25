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
 * realm; the routed ones (the built-in caller, `new` of a value), which run in the realm of their callee's [[Realm]],
 * and for a proxy in their caller's, through a route of each copy.
 * A held function is reached only through calls and function references in bodies: the pass refuses a module that
 * names one in a table, the start function or a global of no realm.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import {
  equals,
  i32Const as i32,
  i32Local,
  ifEmpty as when,
  localGet as get,
  localSet as set,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { RealmCopySlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  PhysicalModuleStorage,
} from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, physicalFunctionSignatures } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { BUILTIN_FUNCTION_REALM_FIELD } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import { abortAtPartialReceivers } from "../../../runtime/wasmgc/values/own-key-walk-bodies.js";
import {
  nativeBuiltinFunctionReservationInventory,
  nativeRealmCopyGlobalKeys,
} from "../resources/native-builtin-functions.js";
import { nativePartialReceiverRefusals } from "../resources/native-realm-arrays.js";
import type { nativeRealmReservationInventory } from "./native-realm.js";

/**
 * The kernel's functions that run in the realm of their parameter 0, a function: its [[GetPrototypeOf]], since a source
 * function, which is the module's own realm's, links implicitly to the %Function.prototype% of the realm whose version
 * reads it. A call of a built-in needs none: it calls the function its object holds, which is its realm's.
 */
const ROUTED_ROLES = ["getPrototypeOf"] as const;
/** The realm's entry, whose k-th call answers the k-th copy's global object. */
const CREATE_REALM = "js.object.create-realm";

/**
 * (#8781) Attaches to `module` the slots of the realm copies, where the program's realm serves the entry
 * `js.object.create-realm`. The routed functions are the program's `functions` with a `realmOfParameter`, which run in
 * their callee's realm; `slots` holds the reservation of each function's body.
 */
export function attachRealmCopies<Unit>(
  module: { realmCopies?: RealmCopySlots },
  tx: PhysicalModuleReservations,
  inventory: RealmReservations | undefined,
  realm: { readonly access: { readonly uses: Parameters<typeof realmCopySlots>[2] } } | undefined,
  functions: readonly { readonly unitId: Unit; readonly realmOfParameter?: number }[],
  slots: ReadonlyMap<Unit, FunctionReservation>,
): void {
  if (!inventory || !realm) return;
  const routed = functions.flatMap(({ unitId, realmOfParameter: callee }) =>
    callee === undefined ? [] : [{ handle: slots.get(unitId)!.handle, callee }],
  );
  const copies = realmCopySlots(tx, inventory, realm.access.uses, routed);
  if (copies) module.realmCopies = copies;
}

/**
 * The slots of a program whose realm serves the entry `js.object.create-realm`, else none: from its realm's
 * reservations, and the count of realms each of the entry's `uses` carries as its selector, one per Script. `routed`
 * are the program's functions that run in their callee's realm. A realm's globals are its kernel's, and (#8781) the
 * key count its arrays' prototypes were last checked at (`dense-array-bodies.ts`), which is of the realm's own
 * prototypes.
 */
function realmCopySlots(
  tx: PhysicalModuleReservations,
  { kernel, sourceObjects, arrayCheckedKeys, proxies }: RealmReservations,
  uses: readonly { readonly feature: string; readonly selector?: number }[],
  routed: RealmCopySlots["routed"],
): RealmCopySlots | undefined {
  const entry = sourceObjects.find(({ feature }) => feature === CREATE_REALM)?.token;
  if (!entry) return undefined;
  const counts = new Set(uses.flatMap(({ feature, selector }) => (feature === CREATE_REALM ? [selector] : [])));
  // A compiled library serves every entry, also this one that it never calls.
  if (counts.size === 0) return undefined;
  const [count] = counts;
  if (counts.size !== 1 || count === undefined || count < 1)
    throw new Error("realm copies: a realm entry without one count of realms");
  const globalKeys = nativeRealmCopyGlobalKeys(tx, kernel);
  const globals = [
    ...nativeBuiltinFunctionReservationInventory(tx, kernel).globals,
    ...(arrayCheckedKeys ? [arrayCheckedKeys] : []),
  ];
  return {
    count,
    globals: globals.map((global) => tx.physicalIndex(global)),
    realm: tx.physicalIndex(kernel.globals.realm),
    state: tx.physicalIndex(kernel.globals.state),
    builtins: kernel.entries.map(({ type }) => tx.physicalIndex(type)),
    entry: entry.handle,
    realmOfType: kernel.functions.match.object.typeIdx,
    match: kernel.functions.match.handle,
    ...(kernel.unmodelled && {
      unmodelled: {
        dispatch: kernel.unmodelled.dispatch.handle,
        stops: kernel.unmodelled.rows.map(({ abort }) => abort.handle),
      },
    }),
    routed: [...ROUTED_ROLES.map((role) => ({ handle: kernel.functions[role].handle, callee: 0 })), ...routed],
    refusals: nativePartialReceiverRefusals(tx, kernel, sourceObjects),
    ...(globalKeys && { globalKeys }),
    ...(proxies && { proxies: tx.physicalIndex(proxies) }),
  };
}

/** What the slots read of the realm's reservations (`nativeRealmReservationInventory`). */
type RealmReservations = Pick<
  ReturnType<typeof nativeRealmReservationInventory>,
  "kernel" | "sourceObjects" | "arrayCheckedKeys" | "proxies"
>;

type Module = PhysicalModuleStorage<NeutralInstr>;
type RealmModule = Module & { realmCopies?: RealmCopySlots };
/**
 * A copy: the absolute index of each held function's copy, by the original's position, and of the route the copy's
 * calls of a held routed function take instead, which answers the copy's where it is the caller's; its realm's globals.
 */
interface Realm {
  readonly functions: ReadonlyMap<number, number>;
  readonly routes: ReadonlyMap<number, number>;
  readonly identity: number;
  readonly state: number;
  /** A body of the module's own realm, as the copy's. */
  readonly rename: (body: NeutralInstr[]) => NeutralInstr[];
}

const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const RETURN: NeutralInstr = { op: "return" };
const UNREACHABLE: NeutralInstr = { op: "unreachable" };
/** The stop of a call of the realm entry past the realms the Script makes: a trap's innermost frame names it. */
const PAST_THE_COPIES = "realm-copies:create-realm-past-the-copies";
/** The stop of a function that refuses another realm's receiver that its own realm has no named stop for. */
const ANOTHER_REALMS_PARTIAL_RECEIVER = "realm-copies:partial-receiver-of-another-realm";
/** A shared stop's body that falls through where it does not stop. */
const withoutFinalStop = (body: NeutralInstr[]): NeutralInstr[] => {
  if (body.at(-1)?.op !== "unreachable") throw new Error("realm copies: a shared stop's body does not end in its stop");
  return body.slice(0, -1);
};
const I32_GT: NeutralInstr = { op: "i32.gt_s" };
/** `realm-of`'s answer for a proxy, whose routed function runs in its caller's realm. */
const CALLERS_REALM = -1;
/**
 * The function an instruction calls or takes as a value. Not `record.new`'s `sourceClosure.target`: metadata of the
 * closure's method (`guarded-prototype-methods.ts` reads its `method`), which no body calls, so a copy keeps it.
 */
const calleeOf = (op: NeutralInstr): number | undefined =>
  op.op === "call" || op.op === "return_call" ? op.funcIdx : op.op === "function.value" ? op.function : undefined;
const globalOf = (op: NeutralInstr): number | undefined =>
  op.op === "global.get" || op.op === "global.set" ? op.index : undefined;
const imported = (mod: Module, kind: "func" | "global"): number =>
  mod.imports.filter(({ desc }) => desc.kind === kind).length;

/** The module with a copy of its realm for each realm its program makes; a module without the slots unchanged. */
export function copyRealms<M extends RealmModule>(mod: M): M {
  const slots = mod.realmCopies;
  if (!slots) return mod;
  const space = moduleSpace(mod);
  const held = heldFunctions(mod, slots, space.position);
  const holds = new Set(held);
  refuseUnbodiedReferences(mod, slots, holds, space.position);
  const keeps = new Set(
    [slots.entry, slots.match, ...(slots.unmodelled === undefined ? [] : [slots.unmodelled.dispatch])].map(
      space.position,
    ),
  );
  const routes = slots.routed.map(({ handle }) => space.position(handle)).filter((f) => holds.has(f));
  const realms = Array.from({ length: slots.count }, (_, index) =>
    copyRealm(space, slots, held, routes, keeps, index + 1),
  );
  const dispatch = dispatcher(space, held, realms);
  dispatch.share(slots.match);
  if (slots.unmodelled !== undefined) dispatch.shareStop(slots.unmodelled.dispatch);
  const realmOf = space.add(realmOfFunction(mod, slots, realms));
  for (const { handle, callee } of slots.routed) dispatch.route(handle, [get(callee), call(realmOf)]);
  dispatch.count(slots.entry);
  refuseEveryRealm(space, realms, slots.refusals);
  const { functions, globals, declaredFuncRefs } = space;
  return { ...mod, realmCopies: undefined, functions, globals, declaredFuncRefs };
}

/** Throws where `mod` names a held function outside a function body, where no copy would rename it. */
function refuseUnbodiedReferences(
  mod: Module,
  slots: RealmCopySlots,
  held: ReadonlySet<number>,
  position: (handle: number) => number,
): void {
  const isHeld = (handle: number) => held.has(position(handle));
  const realmGlobals = new Set(slots.globals);
  const offset = imported(mod, "global");
  const inits = mod.globals.filter((_, at) => !realmGlobals.has(offset + at)).map(({ init }) => init);
  const named =
    mod.elements.some(({ funcIndices }) => funcIndices.some(isHeld)) ||
    (mod.startFuncIdx !== undefined && isHeld(mod.startFuncIdx)) ||
    inits.some((init) => {
      let names = false;
      walkInstructionDag(init, (op) => (names ||= op.op === "function.value" && isHeld(op.function)));
      return names;
    });
  if (named) throw new Error("realm copies: a table, the start function or a global names a function of the realm");
}

/** The module's functions, globals and function references as the copies grow them, addressed as the module does. */
function moduleSpace(mod: Module) {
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
    /** A function's absolute index. */
    index: (handle: number): number => physicalFunctionIndex(mod, handle),
    nextFunction: (): number => offset + functions.length,
    nextGlobal: (): number => globalOffset + globals.length,
    original: (g: number) => mod.globals[g - globalOffset]!,
    add: (fn: WasmFunction<NeutralInstr>): number => offset + functions.push(fn) - 1,
    /** Gives the function at absolute index `index` the body `rewrite` makes of its own, and `locals` if given. */
    rewrite: (index: number, rewrite: (body: NeutralInstr[]) => NeutralInstr[], locals?: LocalDef[]): void => {
      const fn = functions[index - offset]!;
      functions[index - offset] = { ...fn, ...(locals && { locals }), body: rewrite(fn.body) };
    },
  };
}
type ModuleSpace = ReturnType<typeof moduleSpace>;

/**
 * Copy `index` of the realm: a global per realm global, a function per held function, renamed to them, and a function
 * per route (`routes`: the held routed functions), whose body the dispatcher writes.
 */
function copyRealm(
  space: ModuleSpace,
  slots: RealmCopySlots,
  held: readonly number[],
  routes: readonly number[],
  keeps: ReadonlySet<number>,
  index: number,
): Realm {
  const suffix = ":realm-" + index;
  const base = space.nextGlobal(),
    first = space.nextFunction();
  const globals = new Map(slots.globals.map((g, at) => [g, base + at] as const));
  const functions = new Map(held.map((f, at) => [f, first + at] as const));
  const routed = new Map(routes.map((f, at) => [f, first + held.length + at] as const));
  const rename = renamer(space.position, new Map([...functions, ...routed]), keeps, globals);
  for (const g of slots.globals) {
    const original = space.original(g);
    const init = g === slots.globalKeys?.global ? [...slots.globalKeys.init] : original.init;
    space.globals.push({ ...original, name: original.name + suffix, init: rename(init) });
  }
  for (const f of held) {
    const original = space.mod.functions[f]!;
    space.add({ ...original, name: original.name + suffix, exported: false, body: rename(original.body) });
  }
  for (const f of routes) {
    const original = space.mod.functions[f]!;
    space.add({ ...original, name: original.name + suffix + ":route", exported: false, locals: [], body: [] });
  }
  for (const handle of space.mod.declaredFuncRefs) {
    const f = space.position(handle);
    const copy = routed.get(f) ?? functions.get(f);
    if (copy !== undefined) space.declaredFuncRefs.push(copy);
  }
  return { functions, routes: routed, identity: globals.get(slots.realm)!, state: globals.get(slots.state)!, rename };
}

/**
 * Has each realm's version of each refusing function (the module's own, and each copy that holds it) refuse every
 * other realm's receivers; one without a named stop of its realm stops in a function named for it.
 */
function refuseEveryRealm(space: ModuleSpace, realms: readonly Realm[], refusing: RealmCopySlots["refusals"]) {
  let stop: number | undefined;
  const stopOf = (): number =>
    (stop ??= space.add({
      name: ANOTHER_REALMS_PARTIAL_RECEIVER,
      typeIdx: voidType(space.mod),
      exported: false,
      locals: [],
      body: [UNREACHABLE],
    }));
  for (const { handle, receivers } of refusing) {
    const f = space.position(handle);
    const refusals = [undefined, ...realms].map((realm) =>
      abortAtPartialReceivers(
        receivers.map(({ receiver, abort }) => ({
          receiver: realm ? realm.rename([...receiver]) : [...receiver],
          abort: abort === undefined ? stopOf() : (realm?.functions.get(space.position(abort)) ?? abort),
        })),
        [get(0)],
      ),
    );
    const versions = [space.index(handle), ...realms.map(({ functions }) => functions.get(f))];
    versions.forEach((index, own) => {
      if (index !== undefined)
        space.rewrite(index, (body) => [...refusals.filter((_, realm) => realm !== own).flat(), ...body]);
    });
  }
}

/** The bodies of the functions that keep their index and answer for every realm. */
function dispatcher(space: ModuleSpace, held: readonly number[], realms: readonly Realm[]) {
  const { mod, position } = space;
  const holds = new Set(held);
  const signature = functionSignatures(mod);
  const typeOf = (handle: number) => signature(mod.functions[position(handle)]!.typeIdx);
  const forward = (handle: number): NeutralInstr[] => typeOf(handle).params.map((_, at) => get(at));
  const inRealm = (realm: Realm, handle: number): NeutralInstr[] => [
    ...forward(handle),
    call(realm.functions.get(position(handle))!),
  ];
  /** Copy k's answer where `ordinal` (an i32 the arm reads) is k. */
  const byRealm = (ordinal: NeutralInstr, handle: number): NeutralInstr[] =>
    realms.flatMap((realm, at) => [ordinal, i32(at + 1), { op: "i32.eq" }, when([...inRealm(realm, handle), RETURN])]);
  /**
   * Gives `handle` the body `answer` writes, around its own realm's body, moved to a function of its own; the absolute
   * index of that function, or none for a function no copy holds.
   */
  const answerForEveryRealm = (handle: number, locals: LocalDef[], answer: (own: NeutralInstr[]) => NeutralInstr[]) => {
    const f = position(handle);
    if (!holds.has(f)) return undefined;
    const own = space.add({ ...mod.functions[f]!, name: mod.functions[f]!.name + ":realm-0", exported: false });
    space.functions[f] = { ...mod.functions[f]!, locals, body: answer([...forward(handle), call(own)]) };
    return own;
  };
  const initialized = (realm: Realm): NeutralInstr[] => [{ op: "global.get", index: realm.state }, i32(0), I32_GT];
  /** `ask` of each initialized realm's body, the module's own (`own`) first. */
  const askEach = (
    handle: number,
    own: NeutralInstr[],
    ask: (asked: NeutralInstr[]) => NeutralInstr[],
  ): NeutralInstr[] => [
    ...ask(own),
    ...realms.flatMap((realm) => [...initialized(realm), when(ask(inRealm(realm, handle)))]),
  ];
  return {
    /** The first nonzero answer of the realms among those initialized. */
    share(handle: number): void {
      const answer = typeOf(handle).params.length;
      const ask = (asked: NeutralInstr[]): NeutralInstr[] => [
        ...asked,
        { op: "local.tee", index: answer },
        when([get(answer), RETURN]),
      ];
      answerForEveryRealm(handle, [i32Local("answer")], (own) => [...askEach(handle, own, ask), i32(0)]);
    },
    /**
     * The stop of the first realm whose body stops, among those initialized: each realm's body, its own final stop
     * removed, falls through where it is not the one; past the last, the stop.
     */
    shareStop(handle: number): void {
      const own = answerForEveryRealm(handle, [], (own) => [...askEach(handle, own, (asked) => asked), UNREACHABLE]);
      if (own === undefined) return;
      for (const index of [own, ...realms.map(({ functions }) => functions.get(position(handle))!)])
        space.rewrite(index, withoutFinalStop);
    },
    /** The answer of the realm `realmOf` names: the handle's for the module's own realm, each route's for its copy's. */
    route(handle: number, realmOf: NeutralInstr[]): void {
      const local = typeOf(handle).params.length;
      const locals = [i32Local("realm")];
      const inRealmOf =
        (caller: number) =>
        (own: NeutralInstr[]): NeutralInstr[] => [
          ...realmOf,
          set(local),
          ...(caller === 0 ? [] : [...equals(local, CALLERS_REALM), when([i32(caller), set(local)])]),
          ...byRealm(get(local), handle),
          ...own,
        ];
      const own = answerForEveryRealm(handle, locals, inRealmOf(0));
      if (own === undefined) return;
      realms.forEach((realm, at) => {
        const route = realm.routes.get(position(handle));
        if (route !== undefined) space.rewrite(route, () => inRealmOf(at + 1)([...forward(handle), call(own)]), locals);
      });
    },
    /** The k-th call answers copy k; a call past the copies stops, in a function named for it. */
    count(handle: number): void {
      const made = space.nextGlobal();
      space.globals.push({ name: "realm:made", type: { kind: "i32" }, mutable: true, init: [i32(0)] });
      const read: NeutralInstr = { op: "global.get", index: made };
      const entry = mod.functions[position(handle)]!;
      const past = space.add({ ...entry, name: PAST_THE_COPIES, exported: false, locals: [], body: [UNREACHABLE] });
      space.functions[position(handle)] = {
        ...entry,
        locals: [],
        body: [
          read,
          i32(1),
          { op: "i32.add" },
          { op: "global.set", index: made },
          ...byRealm(read, handle),
          ...forward(handle),
          call(past),
        ],
      };
    },
  };
}

/**
 * The positions of the functions a copy holds: those the entry and the routed functions reach, through calls and
 * function references, that reach a global or a named stop of the realm.
 */
function heldFunctions(mod: Module, slots: RealmCopySlots, position: (handle: number) => number) {
  const realmGlobals = new Set(slots.globals);
  const callers = mod.functions.map((): number[] => []);
  const callees = mod.functions.map(() => new Set<number>());
  const reaches = new Set((slots.unmodelled?.stops ?? []).map(position));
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
): (body: NeutralInstr[]) => NeutralInstr[] {
  const memo = new Map<NeutralInstr[], NeutralInstr[]>();
  const rename = (body: NeutralInstr[]): NeutralInstr[] => {
    const known = memo.get(body);
    if (known) return known;
    const copied = body.map((op): NeutralInstr => {
      const next = rewriteChildren(op, rename);
      const callee = calleeOf(op);
      const copy = callee === undefined || keeps.has(position(callee)) ? undefined : copies.get(position(callee));
      if (copy !== undefined)
        return { ...next, [op.op === "function.value" ? "function" : "funcIdx"]: copy } as NeutralInstr;
      const g = globalOf(op);
      return g !== undefined && globals.has(g) ? ({ ...next, index: globals.get(g)! } as NeutralInstr) : next;
    });
    memo.set(body, copied);
    return copied;
  };
  return rename;
}

/** The function signature of a type index of `mod`. */
const functionSignatures = (mod: Module) =>
  physicalFunctionSignatures(indexPhysicalTypes(mod.types).entries, "realm copies: a function without a function type");

/** The type of the module's functions of no parameter and no result. */
function voidType(mod: Module): number {
  const signature = functionSignatures(mod);
  const fn = mod.functions.find(({ typeIdx }) => {
    const { params, results } = signature(typeIdx);
    return params.length === 0 && results.length === 0;
  });
  if (!fn) throw new Error("realm copies: a module without a function of no parameter and no result");
  return fn.typeIdx;
}

/**
 * `(value) -> realm`: 1 to n for a built-in function of a copy, by its [[Realm]]; {@link CALLERS_REALM} for a proxy;
 * else 0, the module's own realm.
 */
function realmOfFunction(mod: Module, slots: RealmCopySlots, realms: readonly Realm[]): WasmFunction<NeutralInstr> {
  const realm = mod.globals[slots.realm - imported(mod, "global")]!.type;
  return {
    name: "realm-copies:realm-of",
    typeIdx: slots.realmOfType,
    exported: false,
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "realm", type: realm },
    ],
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "local.set", index: 1 },
      ...(slots.proxies === undefined
        ? []
        : [get(1), { op: "object.is", type: slots.proxies } as const, when([i32(CALLERS_REALM), RETURN])]),
      {
        op: "block",
        blockType: { kind: "empty" },
        body: slots.builtins.flatMap((type): NeutralInstr[] => [
          get(1),
          { op: "object.is", type },
          when([
            get(1),
            { op: "object.as", type },
            { op: "record.get", type, field: BUILTIN_FUNCTION_REALM_FIELD },
            { op: "local.set", index: 2 },
            { op: "br", depth: 1 },
          ]),
        ]),
      },
      // A value that is no built-in function: a copy not yet initialized has a null identity too.
      get(2),
      { op: "object.is_null" },
      when([i32(0), RETURN]),
      ...realms.flatMap(({ identity }, at): NeutralInstr[] => [
        get(2),
        { op: "global.get", index: identity },
        { op: "object.same" },
        when([i32(at + 1), RETURN]),
      ]),
      i32(0),
    ],
  };
}
