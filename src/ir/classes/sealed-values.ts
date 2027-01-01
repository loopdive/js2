// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948, #9045) The two forms of a value in a program with sealed instances: the site's value, which the rest of the
 * lowering knows (a number, a Boolean, a string or the dynamic value), and its content, which a slot, a parameter or a
 * result holds in the type every store has (`SlotStorage`).
 *
 * A dynamic value made of a reference stays known to the builder as such (`boxOperand`). So an instance that goes from
 * a field into an access, an argument or a result is never cast: the dynamic value beside it has no use and is dropped.
 */
import { returnsCallOf } from "../../shared/function-returns.js";
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { isA } from "../core/node-questions.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, irString, irTypeIsBoolean, PROTOTYPE_SLOT, type IrClassShape, type IrType } from "../core/types.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { emitF64Hole, emitF64IsHole } from "../numeric/f64-undefined-marker.js";
import { ABSENCES, type Absence, canBe } from "../analysis/object-flow/sealed-layouts.js";
import {
  characterOf,
  contentOfAbsent,
  contentOfShort,
  EMPTY,
  isAbsent,
  isAbsentAs,
  isTrueCharacter,
  noteCharacter,
  sameCharacter,
  textOfContent,
} from "./sealed-characters.js";
import {
  BOOLEAN,
  CARRIER,
  type CharacterStorage,
  F64,
  type HiddenStorage,
  I32,
  type OptionalNumberStorage,
  type ReferenceStorage,
  referenceTo,
  type SlotStorage,
  type StructShape,
} from "./sealed-shapes.js";
import { Notes } from "./value-notes.js";

/** What a site's value is outside its slot: the slot's own type, a number for an int32, or the dynamic value. */
export function valueType(storage: SlotStorage): IrType {
  const { kind, type } = storage;
  if (kind === "int32") return F64;
  if (kind === "character") return storage.absent === "never" ? irString : irDynamic();
  return kind === "dynamic" || kind === "reference" || kind === "optional-f64" ? irDynamic() : type;
}

export const boxed = (builder: IrFunctionBuilder, value: IrValueId): IrValueId => {
  const type = builder.typeOf(value);
  if (type.kind === "dynamic") return value;
  if (type.kind === "string") return builder.emitBox(value, irDynamic(JS_TAG_IDS.String));
  return builder.emitBox(value, irDynamic(irTypeIsBoolean(type) ? JS_TAG_IDS.Boolean : undefined));
};

/** `value` as `type`, the inverse of {@link boxed}. */
export function unboxed(builder: IrFunctionBuilder, value: IrValueId, type: IrType): IrValueId {
  if (type.kind === "dynamic" || builder.typeOf(value).kind !== "dynamic") return value;
  const operand = builder.boxOperand(value);
  if (operand !== undefined && isSameKind(builder.typeOf(operand), type)) return operand;
  if (builder.numberContent(value) !== undefined) return builder.emitDynToNumber(value);
  if (type.kind === "string") return builder.emitDynToString(value);
  return irTypeIsBoolean(type) ? builder.emitDynTruthy(value) : builder.emitUnbox(value, JS_TAG_IDS.NumberF64);
}

/**
 * (#10725) `value`, which the direct `call` gave, in the type that the declaration answers other calls with: what stores
 * it is planned for that. A `return` converts what it gets, and a tail call has no code behind it (§15.10).
 */
export const resultOfCall = (
  builder: IrFunctionBuilder,
  call: ts.CallExpression,
  value: IrValueId,
  planned: IrType | null | undefined,
): IrValueId => (planned && !returnsCallOf(call) ? unboxed(builder, value, planned) : value);

/** ToNumber of `value` as an f64, which the facts say is a number or undefined. */
export const numberOf = (builder: IrFunctionBuilder, value: IrValueId, mayBeUndefined: boolean): IrValueId => {
  const operand = builder.boxOperand(value) ?? value;
  return mayBeUndefined && builder.typeOf(operand).kind === "dynamic"
    ? builder.emitDynToNumber(value)
    : unboxed(builder, value, F64);
};

/** The dynamic form of `value`, which only the code that uses it makes. */
export function boxedLater(builder: IrFunctionBuilder, value: IrValueId): IrValueId {
  if (builder.typeOf(value).kind === "dynamic") return value;
  const box = builder.deferValue(irDynamic(), () => boxed(builder, value));
  builder.noteBox(box, value);
  return box;
}

const isSameKind = (type: IrType, other: IrType): boolean =>
  type.kind === "val" && other.kind === "val"
    ? type.val.kind === other.val.kind && irTypeIsBoolean(type) === irTypeIsBoolean(other)
    : type.kind === other.kind;

const references = new Notes<ReferenceStorage>();
/** The f64 of a value that is a number or null, with null as a hole. */
const nullableNumbers = new Notes<IrValueId>();

/** The reference that the dynamic `value` was made of, and what its null means. */
function referenceOf(
  builder: IrFunctionBuilder,
  value: IrValueId,
): { readonly content: IrValueId; readonly storage: ReferenceStorage } | undefined {
  const content = builder.boxOperand(value);
  const storage = content === undefined ? undefined : references.get(builder, content);
  return storage && { content: content!, storage };
}

/** (#9698) How the reference that `value` was made of is stored; undefined where it is known as none. */
export const referenceStorage = (builder: IrFunctionBuilder, value: IrValueId): ReferenceStorage | undefined =>
  referenceOf(builder, value)?.storage;

/** The reference that `value` was made of, where its null, if it can be that, stands for undefined. */
export function referenceIn(builder: IrFunctionBuilder, value: IrValueId): IrValueId | undefined {
  const known = referenceOf(builder, value);
  return known && agreeOnNull(known.storage.absent, "undefined") ? known.content : undefined;
}

/** What to make of a reference, by what it stands for. */
interface ReferenceCases {
  null(): IrValueId;
  undefined(): IrValueId;
  instance(reference: IrValueId): IrValueId;
}

/** The dynamic value that `of` makes of the reference `value` is known as; undefined where it is no reference. */
export function fromReference(builder: IrFunctionBuilder, value: IrValueId, of: ReferenceCases): IrValueId | undefined {
  const known = referenceOf(builder, value);
  return known && byReferent(builder, known.content, known.storage, of);
}

function byReferent(
  builder: IrFunctionBuilder,
  content: IrValueId,
  storage: ReferenceStorage,
  of: ReferenceCases,
  type: IrType = irDynamic(),
): IrValueId {
  const { absent } = storage;
  const instance = () => of.instance(content);
  if (absent === "never") return instance();
  const present = () =>
    absent === "both"
      ? builder.emitIfElseValue(isUndefinedInstance(builder, content, storage), of.undefined, instance, type)
      : instance();
  return builder.emitIfElseValue(
    builder.emitRefIsNull(content),
    absent === "undefined" ? of.undefined : of.null,
    present,
    type,
  );
}

/** Whether a null reference means the same in both, or the facts exclude it in one of them. */
const agreeOnNull = (from: ReferenceStorage["absent"], to: ReferenceStorage["absent"]): boolean =>
  from === to || from === "never" || to === "never" || (from !== "undefined" && to !== "undefined");

/** The f64 of `value`, which is a number, or undefined or null as a hole. */
const optionalNumber = (builder: IrFunctionBuilder, value: IrValueId): IrValueId | undefined =>
  builder.numberContent(value) ?? nullableNumbers.get(builder, value);

/** The f64 of `value`, which is known as a number, or as a number or undefined, with that as a hole. */
export function knownNumber(builder: IrFunctionBuilder, value: IrValueId): IrValueId | undefined {
  const operand = builder.boxOperand(value) ?? value;
  const type = builder.typeOf(operand);
  return type.kind === "val" && type.val.kind === "f64"
    ? builder.emitQuietNumber(operand)
    : builder.numberContent(value);
}

/**
 * A number, or undefined or null, as a site's value, whose box only the uses make that need one. ToNumber of undefined
 * reads the f64. That of null is another number.
 */
function fromOptionalNumber(
  builder: IrFunctionBuilder,
  content: IrValueId,
  { absent }: OptionalNumberStorage,
): IrValueId {
  const value = builder.deferValue(irDynamic(), () =>
    builder.emitIfElseValue(
      emitF64IsHole(builder, content),
      () => emitAbsent(builder, absent),
      () => boxed(builder, content),
      irDynamic(),
    ),
  );
  if (absent === "undefined") builder.noteNumberContent(value, content);
  else nullableNumbers.set(builder, value, content);
  return value;
}

/** Null or undefined as a dynamic value. */
const emitAbsent = (builder: IrFunctionBuilder, which: Absence): IrValueId =>
  which === "null" ? emitNull(builder) : builder.emitDynUndefined();

const isTaggedAs = (builder: IrFunctionBuilder, value: IrValueId, which: Absence): IrValueId =>
  builder.emitTagTest(boxed(builder, value), which === "null" ? JS_TAG_IDS.Null : JS_TAG_IDS.Undefined);

/** `ofAbsent` where the value is null or undefined, as `is` tells for each that it can be, else `other`. */
function unlessAbsent(
  builder: IrFunctionBuilder,
  { absent }: CharacterStorage,
  type: IrType,
  is: (which: Absence) => IrValueId,
  ofAbsent: (which: Absence) => IrValueId,
  other: () => IrValueId,
): IrValueId {
  const otherwise = ABSENCES.filter((which) => canBe(absent, which)).reduce(
    (rest, which) => () => builder.emitIfElseValue(is(which), () => ofAbsent(which), rest, type),
    other,
  );
  return otherwise();
}

/** A text of at most one unit, null or undefined, as a site's value. */
function fromCharacter(builder: IrFunctionBuilder, content: IrValueId, storage: CharacterStorage): IrValueId {
  const character = { content, absent: storage.absent };
  const text = builder.deferValue(irString, () => textOfContent(builder, content));
  noteCharacter(builder, text, character);
  if (storage.absent === "never") return text;
  const is = (which: Absence) => isAbsentAs(builder, character, which);
  const ofAbsent = (which: Absence) => emitAbsent(builder, which);
  const value = builder.deferValue(irDynamic(), () =>
    unlessAbsent(builder, storage, irDynamic(), is, ofAbsent, () => boxed(builder, text)),
  );
  noteCharacter(builder, value, character);
  return value;
}

/** A site's value, which is such a text or what `absent` says, as its content. */
function intoCharacter(builder: IrFunctionBuilder, value: IrValueId, storage: CharacterStorage): IrValueId {
  const known = characterOf(builder, value);
  if (known) return known.content;
  const ofText = (): IrValueId => {
    const text = unboxed(builder, value, irString);
    // Code that the facts say never gets here can have a number.
    const isString = builder.typeOf(text).kind === "string";
    return contentOfShort(builder, isString ? text : builder.emitStringConst(""));
  };
  if (builder.typeOf(builder.boxOperand(value) ?? value).kind === "string") return ofText();
  const is = (which: Absence) => isTaggedAs(builder, value, which);
  return unlessAbsent(builder, storage, I32, is, (which) => contentOfAbsent(builder, which), ofText);
}

/** The null reference of a type. */
export const nullOf = (builder: IrFunctionBuilder, type: IrType): IrValueId =>
  builder.emitConst({ kind: "null", ty: type }, type);

/** The dynamic value null. */
export const emitNull = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitBox(nullOf(builder, CARRIER), irDynamic());

/** A site's value, which is a number or what `absent` says, as the f64 whose hole stands for that. */
function intoOptionalNumber(
  builder: IrFunctionBuilder,
  value: IrValueId,
  { absent }: OptionalNumberStorage,
): IrValueId {
  const known = optionalNumber(builder, value);
  if (known !== undefined) return known;
  const operand = builder.typeOf(builder.boxOperand(value) ?? value);
  const number = () => builder.emitQuietNumber(unboxed(builder, value, F64));
  if (operand.kind === "val" && operand.val.kind === "f64") return number();
  return builder.emitIfElseValue(isTaggedAs(builder, value, absent), () => emitF64Hole(builder), number, F64);
}

/** The site's value of a slot's content. */
export function fromContent(builder: IrFunctionBuilder, content: IrValueId, storage: SlotStorage): IrValueId {
  if (storage.kind === "dynamic") return boxed(builder, content);
  if (storage.kind === "int32") return builder.emitUnary("f64.convert_i32_s", content, F64);
  if (storage.kind === "optional-f64") return fromOptionalNumber(builder, content, storage);
  if (storage.kind === "character") return fromCharacter(builder, content, storage);
  if (storage.kind !== "reference") return content;
  references.set(builder, content, storage);
  const box = () => builder.emitBox(content, irDynamic());
  const { absent } = storage;
  if (absent === "never" || absent === "null") return box();
  const cases = { null: box, undefined: () => builder.emitDynUndefined(), instance: box };
  const value = builder.deferValue(irDynamic(), () => byReferent(builder, content, storage, cases));
  builder.noteBox(value, content);
  return value;
}

/** A site's value as what the slot stores. */
export function intoContent(builder: IrFunctionBuilder, value: IrValueId, storage: SlotStorage): IrValueId {
  if (storage.kind === "dynamic") {
    const dynamic = boxed(builder, value);
    return storage.type.kind === "dynamic" ? dynamic : builder.emitCoerceToExternref(dynamic);
  }
  if (storage.kind === "int32") return builder.int32s.emit(unboxed(builder, value, F64));
  if (storage.kind === "optional-f64") return intoOptionalNumber(builder, value, storage);
  if (storage.kind === "character") return intoCharacter(builder, value, storage);
  if (storage.kind !== "reference") return unboxed(builder, value, storage.type);
  const { absent } = storage;
  const known = referenceOf(builder, value);
  if (known && agreeOnNull(known.storage.absent, absent)) {
    if (known.storage.classId === storage.classId) return known.content;
    if (known.storage.absent !== "both") return builder.emitFrameHeld(known.content, storage.type);
  }
  // An instance that stands for undefined is of the storage's own class, so that no test takes it for another.
  if (known && absent !== "never") {
    const cases = {
      null: () => nullOf(builder, storage.type),
      undefined: () => emptyContent(builder, storage),
      instance: (content: IrValueId) => builder.emitFrameHeld(content, storage.type),
    };
    return byReferent(builder, known.content, known.storage, cases, storage.type);
  }
  // Code that the facts say never gets here can have a number.
  const dynamic = boxed(builder, value);
  const reference = (from = dynamic) => builder.emitFrameHeld(from, storage.type);
  // (#10750) A cast to the class itself traps for null. The optimizer then drops the one to the storage's type, which has
  // null, and the tests for null at later reads.
  if (absent === "never") return reference(instanceOf(builder, dynamic, storage.target().shape));
  if (!canBe(absent, "undefined")) return reference();
  return builder.emitIfElseValue(
    builder.emitTagTest(dynamic, JS_TAG_IDS.Undefined),
    () => emptyContent(builder, storage),
    reference,
    storage.type,
  );
}

/** What stands for no value: `undefined` where the storage holds it, else what the type starts with. */
export function emptyContent(builder: IrFunctionBuilder, storage: SlotStorage | HiddenStorage): IrValueId {
  switch (storage.kind) {
    case "f64":
      return builder.emitConst({ kind: "f64", value: 0 }, storage.type);
    case "optional-f64":
      return emitF64Hole(builder);
    case "elements":
      return builder.emitVecNewFixed([], storage.element, storage.type);
    case "object":
    case "numbers":
      return nullOf(builder, storage.type);
    case "int32":
      return builder.emitConst({ kind: "i32", value: 0 }, storage.type);
    case "boolean":
      return builder.emitConst({ kind: "bool", value: false }, storage.type);
    case "string":
      return builder.emitStringConst("");
    case "character":
      return canBe(storage.absent, "undefined")
        ? contentOfAbsent(builder, "undefined")
        : builder.emitConst({ kind: "i32", value: EMPTY }, I32);
    case "reference":
      return storage.absent === "both" ? undefinedInstance(builder, storage) : nullOf(builder, storage.type);
    case "dynamic":
      return builder.emitCoerceToExternref(builder.emitDynUndefined());
  }
}

/** A reference that can be null and undefined: null is the null reference, undefined an instance without a prototype. */
function undefinedInstance(builder: IrFunctionBuilder, storage: ReferenceStorage): IrValueId {
  const { shape, slots } = storage.target();
  const contents = [...slots.values()].map(({ storage: slot }) =>
    slot.kind === "reference" ? nullOf(builder, slot.type) : emptyContent(builder, slot),
  );
  const made = builder.emitClassNew(shape, [nullOf(builder, CARRIER), ...contents]);
  return builder.emitFrameHeld(builder.emitCoerceToExternref(made), storage.type);
}

/** Whether `one` holds, or else `other`, which only runs then. */
export const either = (builder: IrFunctionBuilder, one: IrValueId, other: () => IrValueId): IrValueId =>
  builder.emitIfElseValue(one, () => one, other, builder.typeOf(one));

/** Whether `content`, which is not null, stands for undefined ({@link undefinedInstance}). */
function isUndefinedInstance(builder: IrFunctionBuilder, content: IrValueId, storage: ReferenceStorage): IrValueId {
  const { shape } = storage.target();
  const instance = builder.emitFrameHeld(content, { kind: "class", shape });
  return builder.emitRefIsNull(builder.emitClassGet(instance, PROTOTYPE_SLOT, CARRIER));
}

/** Whether the value, which a slot of `storage` held, is undefined; undefined where the storage excludes that. */
export function undefinedTest(
  builder: IrFunctionBuilder,
  value: IrValueId,
  storage: SlotStorage,
): IrValueId | undefined {
  const canBeUndefined = storage.kind === "dynamic" || ("absent" in storage && canBe(storage.absent, "undefined"));
  return canBeUndefined
    ? (absenceTest(builder, value, "undefined") ?? isTaggedAs(builder, value, "undefined"))
    : undefined;
}

/** Whether the value is null or undefined, where that shows without its dynamic value. */
export function nullishTest(builder: IrFunctionBuilder, value: IrValueId): IrValueId | undefined {
  const character = characterOf(builder, value);
  if (character) return isAbsent(builder, character);
  const content = optionalNumber(builder, value);
  return content === undefined ? knownNullish(builder, value) : emitF64IsHole(builder, content);
}

/** What the hole of an optional number stands for. */
const absentIn = (builder: IrFunctionBuilder, value: IrValueId): Absence =>
  nullableNumbers.get(builder, value) === undefined ? "undefined" : "null";

/** Whether the value is `which` alone (`=== undefined`), where that shows without its dynamic value. */
export function absenceTest(builder: IrFunctionBuilder, value: IrValueId, which: Absence): IrValueId | undefined {
  const character = characterOf(builder, value);
  if (character) return isAbsentAs(builder, character, which);
  const never = () => builder.emitConst({ kind: "bool", value: false }, BOOLEAN);
  const number = optionalNumber(builder, value);
  if (number !== undefined) return absentIn(builder, value) === which ? emitF64IsHole(builder, number) : never();
  const known = referenceOf(builder, value);
  if (!known || known.storage.absent === "never") return undefined;
  const { content, storage } = known;
  const isNull = builder.emitRefIsNull(content);
  if (storage.absent !== "both") return storage.absent === which ? isNull : never();
  if (which === "null") return isNull;
  return builder.emitIfElseValue(isNull, never, () => isUndefinedInstance(builder, content, storage), I32);
}

/** Whether the value is null or undefined, where it is known as a reference. */
export function knownNullish(builder: IrFunctionBuilder, value: IrValueId): IrValueId | undefined {
  const known = referenceOf(builder, value);
  if (!known) return undefined;
  const { content, storage } = known;
  const isNull = builder.emitRefIsNull(content);
  return storage.absent === "both"
    ? either(builder, isNull, () => isUndefinedInstance(builder, content, storage))
    : isNull;
}

/** Whether the value is true (§7.1.2), where that shows without its dynamic value. */
export function knownTruth(builder: IrFunctionBuilder, value: IrValueId): IrValueId | undefined {
  const character = characterOf(builder, value);
  if (character) return isTrueCharacter(builder, character);
  // (#9045) An instance is true.
  const nullish = knownNullish(builder, value);
  return nullish === undefined ? undefined : builder.emitUnary("i32.eqz", nullish, BOOLEAN);
}

/** Whether the value is known as a reference to an instance, undefined or null. */
export const isReference = (builder: IrFunctionBuilder, value: IrValueId): boolean =>
  referenceOf(builder, value) !== undefined;

/** `value`, which is neither undefined nor null from here on. */
export function presentReference(builder: IrFunctionBuilder, value: IrValueId): IrValueId {
  const known = referenceOf(builder, value);
  if (!known || known.storage.absent === "never") return value;
  const { content, storage } = known;
  // A value of its own: what is known of `content` holds in other code too.
  return fromContent(builder, builder.emitFrameHeld(content, storage.type), { ...storage, absent: "never" });
}

/** Whether the type of the reference says that what it refers to, if anything, is of `shape`. */
const isKnownAs = (known: ReturnType<typeof referenceOf>, shape: IrClassShape): boolean =>
  known !== undefined && isA(known.storage.target().shape, shape.classId);

type EqualityTest = (
  builder: IrFunctionBuilder,
  one: IrValueId,
  other: IrValueId,
  isLoose: boolean,
) => IrValueId | undefined;

/** (#10764) Whether two values are equal, or with `negate` are not; undefined where that takes more than what is known. */
export function knownEquality(
  builder: IrFunctionBuilder,
  one: IrValueId,
  other: IrValueId,
  { loose, negate }: { readonly loose: boolean; readonly negate: boolean },
): IrValueId | undefined {
  const values = [builder, one, other, loose] as const;
  const same = sameCharacter(...values) ?? sameReference(...values) ?? sameNumber(...values);
  return same !== undefined && negate ? builder.emitUnary("i32.eqz", same, BOOLEAN) : same;
}

/**
 * For two values that are each a number, or a hole that stands for undefined or null. A hole equals no number. By `==` it
 * equals any other hole, by `===` only one that stands for the same.
 */
const sameNumber: EqualityTest = (builder, one, other, isLoose) => {
  const [optional, otherOptional] = [optionalNumber(builder, one), optionalNumber(builder, other)];
  const [left, right] = [optional ?? knownNumber(builder, one), otherOptional ?? knownNumber(builder, other)];
  if (left === undefined || right === undefined) return undefined;
  const isEqual = builder.emitBinary("f64.eq", left, right, BOOLEAN);
  if (optional === undefined || otherOptional === undefined) return isEqual;
  if (!isLoose && absentIn(builder, one) !== absentIn(builder, other)) return isEqual;
  const isHole = emitF64IsHole(builder, optional);
  const areHoles = builder.emitBinary("i32.and", isHole, emitF64IsHole(builder, otherOptional), BOOLEAN);
  return builder.emitBinary("i32.or", isEqual, areHoles, BOOLEAN);
};

/**
 * Whether two values that are known as references are equal, or undefined where one is not. Null references say it
 * alone, except that `undefined` beside null is an instance: any two of those are equal.
 */
const sameReference: EqualityTest = (builder, one, other, isLoose) => {
  const [left, right] = [referenceOf(builder, one), referenceOf(builder, other)];
  if (!left || !right) return undefined;
  const isSame = () => builder.emitBinary("ref.eq", left.content, right.content, BOOLEAN);
  if (![left, right].some(({ storage }) => storage.absent === "both"))
    return isLoose || agreeOnNull(left.storage.absent, right.storage.absent) ? isSame() : undefined;
  if (!isLoose) return undefined;
  const areNullish = () =>
    builder.emitIfElseValue(
      knownNullish(builder, one)!,
      () => knownNullish(builder, other)!,
      () => builder.emitConst({ kind: "bool", value: false }, BOOLEAN),
      BOOLEAN,
    );
  return either(builder, isSame(), areNullish);
};

/** Whether `value` is an instance of `shape`, or of any sealed constructor where that is the header. */
export function isInstance(builder: IrFunctionBuilder, value: IrValueId, shape: IrClassShape): IrValueId {
  const known = referenceOf(builder, value);
  return isKnownAs(known, shape)
    ? builder.emitUnary("i32.eqz", knownNullish(builder, value)!, I32)
    : builder.emitClassInstanceOf(known?.content ?? value, shape);
}

/** `value` as the instance that a test has shown it to be. */
export const instanceOf = (builder: IrFunctionBuilder, value: IrValueId, shape: IrClassShape): IrValueId =>
  builder.emitFrameHeld(referenceOf(builder, value)?.content ?? value, { kind: "class", shape });

/** `value`, which a test has shown to be an instance of `target`, as a reference that later accesses know. */
export function shownInstance(builder: IrFunctionBuilder, value: IrValueId, target: StructShape): IrValueId {
  const storage = referenceTo(target.shape.classId, () => target, "never");
  return fromContent(builder, builder.emitFrameHeld(value, storage.type), storage);
}

/** `value`, which the facts say is an instance of `shape`. Where it is none, the program ends here. */
export function provenInstance(builder: IrFunctionBuilder, value: IrValueId, shape: IrClassShape): IrValueId {
  // The cast of a reference traps.
  if (referenceOf(builder, value)) return instanceOf(builder, value, shape);
  const checked = builder.emitIfElseValue(
    builder.emitClassInstanceOf(value, shape),
    () => value,
    () => builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic()),
    irDynamic(),
  );
  return instanceOf(builder, checked, shape);
}
