// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934) The Symbol family on the dynamic-value legalization: `Symbol(description)` (§20.4.1.1), the well-known
 * symbols read off the realm's `Symbol`, thisSymbolValue's two methods and `description` (§20.4.3), and the guard of
 * an operation whose protocol property (`@@toStringTag`, `@@species`) the realm does not honour.
 * A Symbol's carrier is the realm's
 * (`native-symbol-carrier.ts`): a well-known one is interned by its id, any other is made once with a fresh id, so
 * strict equality and a property key compare them by identity.
 */
import {
  WELL_KNOWN_SYMBOL_IDS,
  wellKnownSymbolName,
  wellKnownSymbolNamed,
  type WellKnownSymbolName,
} from "../../runtime/contracts/well-known-symbols.js";
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import {
  callbackCall,
  realmCall,
  realmConstructorOf,
  typeErrorAnswer,
  unlessUndefined,
  type RealmConstruction,
  type RealmConstructionBuilders,
} from "./dynamic-realm-calls.js";
import { thisFamilyValue } from "./dynamic-object-constructors.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import {
  MEMBER_ACCESS_ARM,
  holdsFamily,
  isSymbolKind,
  reachesSymbol,
  readsSymbolKey,
  type CarrierKind,
  type LegalizationProgram,
  type ProgramObjects,
  holdsIteratorPrototype,
} from "./dynamic-value-kinds.js";
import { ASYNC_ITERATOR_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import {
  COLLECTION_ITERATOR_KINDS,
  FAMILY_PRIMITIVES,
  FUNCTION_PROTOTYPE_ID,
  SPELLED_SYMBOL_KEYED_VALUES,
  ITERATOR_PROTOTYPE_ID,
  REGEXP_PROTOTYPE_ID,
} from "./builtin-prototype-keys.js";
import { BOOLEAN, CARRIER, STRING, carried, nullConst } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** V8's messages of the TypeError an implicit conversion of a Symbol throws (§7.1.17 step 2, §7.1.4 step 2). */
export const SYMBOL_CONVERSION = {
  string: "Cannot convert a Symbol value to a string",
  number: "Cannot convert a Symbol value to a number",
} as const;

const WELL_KNOWN_SYMBOL = "js.object.well-known-symbol";

/** The well-known symbol `name` into `result`. */
export const wellKnownSymbol = (
  b: Pick<ChainBuilders, "selectorCall">,
  name: WellKnownSymbolName,
  result: IrValueId,
): IrInstr[] => b.selectorCall(WELL_KNOWN_SYMBOL, [], WELL_KNOWN_SYMBOL_IDS[name], result);

/**
 * Get(`object`, `key`) into `value`, a well-known symbol's property, and into `absent` whether it is one of
 * `absentKinds`: the values that leave the operation on its ordinary path.
 */
export const readSymbolProperty = (
  b: Pick<ChainBuilders, "anyKind" | "kinds">,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  absentKinds: readonly CarrierKind[],
  value: IrValueId,
  absent: IrValueId,
): IrInstr[] => [
  objectOperation(b, "get", [object, key, object], value),
  ...b.anyKind(instr, absentKinds, value, absent),
];

/**
 * (#8589) GetMethod(`object`, @@`name`)'s read (§7.3.11): the property into `method`, and into `absent` whether it is
 * `undefined` or `null`, which leave the operation on its ordinary path.
 */
export function getMethod(
  b: Pick<ChainBuilders, "anyKind" | "fresh" | "kinds" | "selectorCall">,
  instr: IrInstr,
  object: IrValueId,
  name: WellKnownSymbolName,
  method: IrValueId,
  absent: IrValueId,
): IrInstr[] {
  const key = b.fresh();
  return [
    ...wellKnownSymbol(b, name, key),
    ...readSymbolProperty(b, instr, object, key, ["undefined", "null"], method, absent),
  ];
}

type OwnerHeld = (program: LegalizationProgram, admitted: readonly CarrierKind[]) => boolean;
/** (#8589) Whether a realm of `program` holds the owner of a {@link SPELLED_SYMBOL_KEYED_VALUES} value, by owner. */
const SPELLED_KEY_OWNER_HELD: ReadonlyMap<string, OwnerHeld> = new Map<string, OwnerHeld>([
  // Function.prototype is on every function's chain, so it counts wherever a value may be a function.
  [FUNCTION_PROTOTYPE_ID, (_program, admitted) => admitted.includes("function")],
  ["%Array.prototype%", (program) => holdsFamily(program, "array")],
  ["%Date.prototype%", (program) => holdsFamily(program, "date")],
  [FAMILY_PRIMITIVES.symbol.prototype, (program) => holdsFamily(program, "symbol")],
  [ITERATOR_PROTOTYPE_ID, holdsIteratorPrototype],
  [ASYNC_ITERATOR_PROTOTYPE_ID, (program) => holdsFamily(program, "asyncGenerator")],
]);

/**
 * (#8589) The values only the source's read of their key by name holds (`SPELLED_SYMBOL_KEYED_VALUES`) whose owner a
 * realm of `program` holds, by symbol, each with its owner: a walk for the key can reach no other.
 */
export const heldSpelledValues = (
  program: LegalizationProgram,
  admitted: readonly CarrierKind[],
): ReadonlyMap<WellKnownSymbolName, ReadonlyMap<string, string>> =>
  new Map(
    [...SPELLED_SYMBOL_KEYED_VALUES].map(([key, values]) => [
      key,
      new Map([...values].filter(([owner]) => SPELLED_KEY_OWNER_HELD.get(owner)!(program, admitted))),
    ]),
  );

/** The ids of the `held` values (`heldSpelledValues`) whose key, `name` where it is given, the source reads. */
export const spelledValuesRead = (
  held: ReturnType<typeof heldSpelledValues>,
  objects: ProgramObjects,
  name?: WellKnownSymbolName,
): string[] =>
  [...held].flatMap(([key, values]) =>
    (name ?? key) === key && readsSymbolKey(objects, key) ? [...values.values()] : [],
  );

/**
 * (#8589) The reads that name each of the `held` values (`heldSpelledValues`) a walk for the key `name` (any
 * well-known symbol where `undefined`) may find because the source reads its key: the realm holds such a value only
 * where a use names it, and the source's own read may be in a function the selector refuses.
 */
export const readSpelledValues = (
  b: Pick<ChainBuilders, "realmIntrinsic" | "fresh">,
  held: ReturnType<typeof heldSpelledValues>,
  objects: ProgramObjects,
  name?: WellKnownSymbolName,
): IrInstr[] => spelledValuesRead(held, objects, name).flatMap((id) => b.realmIntrinsic(id, b.fresh()));

/**
 * The well-known symbol `value` is defined as, if its definition says: the realm's interned one by its constant id
 * (the front end's proven `Symbol.iterator` key, or a read off the realm's `Symbol` this pass wrote).
 */
export function wellKnownSymbolOf(
  value: IrValueId,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  constantKeyOf: (key: IrValueId) => string | undefined,
): WellKnownSymbolName | undefined {
  const definition = definitions.get(value);
  if (definition?.kind === "dyn.member_get") {
    const name = constantKeyOf(definition.key);
    return name !== undefined && realmConstructorOf(definition.recv, definitions)?.family === "symbol"
      ? wellKnownSymbolNamed(name)
      : undefined;
  }
  if (
    definition?.kind !== "call" ||
    irOrdinaryObjectCallableDeclaration(definition.target)?.feature !== WELL_KNOWN_SYMBOL
  )
    return undefined;
  const id = definitions.get(definition.args[0]!);
  return id?.kind === "const" && id.value.kind === "i32" ? wellKnownSymbolName(id.value.value) : undefined;
}

/**
 * The built-in objects a realm of `program` holds whose own property under a well-known symbol (§20.4.2) the realm
 * leaves out, by symbol: a walk for the key that reaches one unanswered has no exact answer. (#8119) A default
 * iterator (`DEFAULT_ITERATORS`: Array.prototype's, %TypedArray%.prototype's, %IteratorPrototype%'s) is held wherever
 * the program reads @@iterator, so no walk for that key finds its owner unanswered; (#8589) Function.prototype's
 * @@hasInstance, Array.prototype's @@unscopables, the @@toPrimitive of (#8903) Date.prototype and (#8994)
 * Symbol.prototype and (#8791) the disposers of %IteratorPrototype% and %AsyncIteratorPrototype% only where the source
 * reads the key (`readsSymbolKey`) and the realm holds their owner (`heldSpelledValues`).
 */
export function unheldSymbolKeyOwners(
  program: LegalizationProgram,
  admitted: readonly CarrierKind[],
): ReadonlyMap<WellKnownSymbolName, readonly string[]> {
  // (#8129) String.prototype's @@iterator, held with the String iterators.
  const string =
    program.objects.wrappers.has("String") && !holdsFamily(program, "stringIterator") ? ["%String.prototype%"] : [];
  const regexp = holdsFamily(program, "regexp") ? [REGEXP_PROTOTYPE_ID] : [];
  // (#8083) Map.prototype's and Set.prototype's @@iterator, (#8126) held with their iterators.
  const iterableCollections =
    holdsFamily(program, "collection") && !holdsFamily(program, "collectionIterator")
      ? COLLECTION_ITERATOR_KINDS.map((name) => `%${name}.prototype%`)
      : [];
  const unread = new Map(
    [...heldSpelledValues(program, admitted)].map(([name, values]) => [
      name,
      readsSymbolKey(program.objects, name) ? [] : [...values.keys()],
    ]),
  );
  return new Map<WellKnownSymbolName, readonly string[]>([
    ["iterator", [...string, ...iterableCollections]],
    ...unread,
  ]);
}

/**
 * `Symbol(description)` into `result`: no description where it is absent or `undefined`, else the program's ToString
 * of it (a Symbol's is the TypeError). The site's own call, or (through a value) the built-in caller's.
 */
export function symbolOf(
  b: RealmConstructionBuilders,
  instr: RealmConstruction,
  description: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  b.kinds.learn(result, ["symbol"]);
  const create = (text: IrValueId, r: IrValueId): IrInstr => realmCall("js.object.symbol-create", [text], r);
  return unlessUndefined(
    b,
    instr,
    description,
    {
      absent: (r) => {
        const none = b.fresh();
        return [nullConst(none), create(none, r)];
      },
      present: (value) => (r) => {
        const [text, held] = [b.fresh(), b.fresh()];
        return [...b.stringOf(instr, value, text), carried(text, held), create(held, r)];
      },
    },
    result,
    CARRIER,
  );
}

/**
 * (#8205) Symbol.for. ToString runs once before the registry lookup, even when it re-enters Symbol.for.
 * The absent argument converts to "undefined", whereas Symbol() creates a symbol without a description.
 */
export function symbolFor(b: RealmConstructionBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [text, key] = [b.fresh(), b.fresh()];
  return [
    ...(args[0] === undefined ? [b.text("undefined", text)] : b.stringOf(instr, args[0], text)),
    carried(text, key),
    realmCall("js.object.symbol-for", [key], result),
  ];
}

/** (#8205) Symbol.keyFor checks the primitive brand without conversion, including on a Proxy. */
export function symbolKeyFor(b: ChainBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const symbol = args[0];
  const reject: Arm = (r) => typeErrorAnswer(b, instr, "Symbol.keyFor requires a symbol", r);
  if (symbol === undefined) return reject(result);
  return b.answeringProxies.splitKinds(
    instr,
    symbol,
    isSymbolKind,
    (r) => {
      const [key, missing] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.symbol-key-for", [symbol], key),
        { kind: "unary", op: "ref.is_null", rand: key, result: missing, resultType: BOOLEAN },
        b.branch(
          missing,
          (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
          (s) => [carried(key, s)],
          r,
          CARRIER,
        ),
      ];
    },
    () => reject,
    result,
    CARRIER,
  );
}

/** `new Symbol(…)` (the TypeError, §20.4.1.1 step 1) or `Symbol(description)`, into the instruction's result. */
export function dynamicSymbolConstruction(
  b: RealmConstructionBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  return instr.kind === "dyn.construct"
    ? typeErrorAnswer(b, instr, "Symbol is not a constructor", instr.result!)
    : symbolOf(b, instr, args[0], instr.result!);
}

/** The builders a Symbol's description is read with. */
type DescriptionBuilders = Pick<ChainBuilders, "fresh" | "intrinsic" | "branch" | "text" | "framed">;

/** The description of the Symbol `symbol`: `present` of the native string it holds, or `absent` where it has none. */
function descriptionOf(
  b: DescriptionBuilders,
  instr: IrInstr,
  symbol: IrValueId,
  arms: { readonly absent: Arm; readonly present: (text: IrValueId) => Arm },
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  const [description, none, text] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    realmCall("js.object.symbol-description", [symbol], description),
    { kind: "unary", op: "ref.is_null", rand: description, result: none, resultType: BOOLEAN },
    b.branch(
      none,
      arms.absent,
      (r) => [b.intrinsic(instr, "js.value.as_string", [description], text), ...arms.present(text)(r)],
      result,
      resultType,
    ),
  ];
}

/** SymbolDescriptiveString (§20.4.3.4.1) of the Symbol `symbol`, a native string, into `result`. */
export function symbolDescriptiveString(
  b: DescriptionBuilders,
  instr: IrInstr,
  symbol: IrValueId,
  result: IrValueId,
): IrInstr[] {
  return descriptionOf(
    b,
    instr,
    symbol,
    { absent: (r) => [b.text("Symbol()", r)], present: (text) => (r) => b.framed("Symbol(", text, ")", r) },
    result,
    STRING,
  );
}

/**
 * `KEY_FUNCTION_NAME_HELPER(key)`: (#8159) the name SetFunctionName gives a function under the property key `key`
 * (§10.2.9 steps 2–4), a native string: a Symbol's description in brackets, or `""` where it has none; a string itself.
 */
export function dynamicKeyFunctionName(
  b: RealmConstructionBuilders,
  instr: Extract<IrInstr, { kind: "call" }>,
): IrInstr[] {
  const key = instr.args[0]!;
  const symbolName: Arm = (r) =>
    descriptionOf(
      b,
      instr,
      key,
      { absent: (s) => [b.text("", s)], present: (text) => (s) => b.framed("[", text, "]", s) },
      r,
      STRING,
    );
  return b.splitKinds(
    instr,
    key,
    isSymbolKind,
    symbolName,
    (strings) => (r) => b.stringOf(instr, key, r, strings),
    instr.result!,
    STRING,
  );
}

/** `symbol.description` (§20.4.3.2) of the Symbol `symbol`, a carrier, into `result`. */
export function symbolDescription(
  b: DescriptionBuilders,
  instr: IrInstr,
  symbol: IrValueId,
  result: IrValueId,
): IrInstr[] {
  return descriptionOf(
    b,
    instr,
    symbol,
    {
      absent: (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
      present: (text) => (r) => [carried(text, r)],
    },
    result,
    CARRIER,
  );
}

/**
 * Symbol.prototype's `valueOf` / `toString` called on `receiver` (of `kinds`): thisSymbolValue, then the value or its
 * descriptive string.
 */
export function symbolMethodAnswer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: "toString" | "valueOf",
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
): Arm {
  const [symbol, text] = [b.fresh(), b.fresh()];
  return (r) => [
    ...thisFamilyValue(b, instr, "symbol", name, receiver, kinds, symbol),
    ...(name === "valueOf"
      ? [carried(symbol, r)]
      : [...symbolDescriptiveString(b, instr, symbol, text), carried(text, r)]),
  ];
}

/** (#8994) §20.4.3.5 Symbol.prototype[@@toPrimitive]: thisSymbolValue, whatever the hint. */
export const symbolToPrimitive: Algorithm = (b, { instr, receiver, detached }, result) =>
  thisFamilyValue(b, instr, "symbol", "[@@toPrimitive]", receiver, receiverKinds(b, receiver, detached), result);

/**
 * (#8441) Whether a constructor of the program may have a @@species: the program holds Symbols, so it can define one, or
 * a class has a heritage, which may be a built-in whose getter it inherits, also one that arrives through a variable;
 * (#9020) so may a function that is given that built-in as its prototype.
 */
export const readsSpecies = (b: Pick<ObjectStaticBuilders, "admitted" | "program">): boolean =>
  b.admitted.includes("symbol") || b.program.objects.derivedClasses === true || b.program.objects.setsPrototypeOf;

/** (#9842) Whether the program may give an object a property of its own under the well-known symbol `name`. */
export const mayDefineUnder = (
  { admitted, program }: Pick<ObjectStaticBuilders, "admitted" | "program">,
  name: WellKnownSymbolName,
): boolean => admitted.includes("symbol") && reachesSymbol(program.objects, name);

/**
 * Get(`ctor`, @@species): `absent` where it is `undefined` or `null`, else `present` of it. (#8541) A Proxy as the
 * species is the run-time abort, unless `b` answers proxies: IsConstructor of the other callers' constructions takes none.
 */
export const readSpecies =
  (b: ChainBuilders, instr: IrInstr, ctor: IrValueId, absent: Arm, present: (species: IrValueId) => Arm): Arm =>
  (r) => {
    const [key, species] = [b.fresh(), b.fresh()];
    return [
      ...wellKnownSymbol(b, "species", key),
      objectOperation(b, "get", [ctor, key, ctor], species),
      ...b.splitKinds(
        instr,
        species,
        (kind) => MEMBER_ACCESS_ARM[kind] === "type-error",
        absent,
        () => present(species),
        r,
        CARRIER,
      ),
    ];
  };

/** {@link readSpecies} of a caller that constructs a species that is a proxy by its [[Construct]]. */
export const readProxySpecies = (
  b: ChainBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  absent: Arm,
  present: (species: IrValueId) => Arm,
): Arm => readSpecies({ ...b, splitKinds: b.answeringProxies.splitKinds }, instr, ctor, absent, present);

/**
 * §7.1.1 GetMethod followed by Call. Only a nullish method permits ordinary conversion.
 * `holder`: where the lookup starts (`methodHolder`).
 */
export function exoticToPrimitive(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  { object, holder }: { readonly object: IrValueId; readonly holder: IrValueId },
  hint: string,
  primitives: readonly CarrierKind[],
  ordinary: Arm,
  result: IrValueId,
): IrInstr[] {
  const [method, absent] = [b.fresh(), b.fresh()];
  const convert: Arm = (r) => {
    const callable = b.callable(instr, method);
    const invoke: Arm = (dest) => {
      const text = b.fresh(),
        arg = b.fresh(),
        answer = b.fresh(),
        primitive = b.fresh();
      return [
        b.text(hint, text),
        carried(text, arg),
        ...callbackCall({ abort: b.abort, program }, instr, "@@toPrimitive", method, object, [arg], answer),
        ...b.anyKind(instr, primitives, answer, primitive),
        b.branch(
          primitive,
          (v) => [carried(answer, v)],
          (v) => typeErrorAnswer(b, instr, "Cannot convert object to primitive value", v),
          dest,
          CARRIER,
        ),
      ];
    };
    return [
      ...callable.instrs,
      b.branch(callable.cond, invoke, (v) => typeErrorAnswer(b, instr, "@@toPrimitive is not callable", v), r, CARRIER),
    ];
  };
  return [
    ...getMethod(b, instr, holder, "toPrimitive", method, absent),
    b.branch(absent, ordinary, convert, result, CARRIER),
  ];
}
