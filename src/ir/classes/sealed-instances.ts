// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The operations on instances of sealed constructors (`sealed-shapes.ts`), site by site: `new F(…)` allocates
 * F's struct, and a member access of an instance reads or writes its slot. Outside this module an instance is a
 * dynamic value and a field a number, a Boolean, a string or a dynamic value (`sealed-values.ts`).
 *
 * A receiver that is none of the site's constructors takes the generic operation, which is what throws the TypeError
 * for null and undefined. Where the facts exclude every other receiver, one that is there all the same ends the program
 * in the run-time abort (`js.value.unsupported`): a claim that does not hold gives no wrong answer.
 */
import ts from "typescript";
import { irDynamic, irTypeEquals, type IrClassShape, type IrType } from "../core/types.js";
import type { IrValueId } from "../core/nodes.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { IrFunctionBuilder } from "../builder.js";
import { declarationBindingWritten } from "../bindings/const-binding-writes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { makeNumberArray, NumberArrayMember, type NumberArraySource } from "./number-array-sites.js";
import { type SealedAddendLowering, sealedAddendLowering } from "./sealed-addends.js";
import { runBody, type SealedBodies, type SealedCallLowering, sealedCallLowering } from "./sealed-calls.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { SealedAccess, SealedView } from "./sealed-facts.js";
import { hoistedVarStorage, localStorage, parameterStorage } from "./sealed-locals.js";
import {
  boxed,
  emptyContent,
  fromContent,
  instanceOf,
  intoContent,
  isInstance,
  knownNullish,
  provenInstance,
  unboxed,
  valueType,
} from "./sealed-values.js";
import {
  BOOLEAN,
  PROTOTYPE_SLOT,
  slotOf,
  type SealedShape,
  type SealedShapes,
  type SealedSlot,
  type SlotStorage,
} from "./sealed-shapes.js";

/** One receiver's slot for the access's key. */
interface Slot {
  readonly shape: IrClassShape;
  readonly storage: SlotStorage;
}

const namedKey = (builder: IrFunctionBuilder, key: string): IrValueId =>
  builder.emitBox(builder.emitStringConst(key), irDynamic(JS_TAG_IDS.String));

/** A slot's content as the site's value. */
const fromSlot = (builder: IrFunctionBuilder, instance: IrValueId, key: string, storage: SlotStorage): IrValueId =>
  fromContent(builder, builder.emitClassGet(instance, slotOf(key), storage.type), storage);

/** What a slot holds before the constructor's body runs. Only a slot that can be read before its store has a say. */
function initialContent(
  builder: IrFunctionBuilder,
  { field, storage }: SealedSlot,
  readPrototype: (key: string) => IrValueId,
): IrValueId {
  return field.isInherited ? intoContent(builder, readPrototype(field.name), storage) : emptyContent(builder, storage);
}

/** The globals that keep what no instance can see change: a constructor's `prototype`, a value found on it. */
export interface SealedHomes {
  prototype(maker: SealedConstructor): IrGlobalRef | undefined;
  inherited(maker: SealedConstructor, key: string): IrGlobalRef | undefined;
}

/** The value `home` keeps, which the first use makes. Until then the global is null or undefined. */
function kept(
  builder: IrFunctionBuilder,
  home: IrGlobalRef,
  make: () => IrValueId,
  isThere: (value: IrValueId) => IrValueId = (value) =>
    builder.emitDynEq(value, builder.emitDynUndefined(), { loose: true, negate: true }),
): IrValueId {
  const value = builder.emitGlobalGet(home, irDynamic());
  const makeOnce = () => {
    const first = make();
    builder.emitGlobalSet(home, first);
    return first;
  };
  return builder.emitIfElseValue(isThere(value), () => value, makeOnce, irDynamic());
}

/**
 * What `new F(…)` needs: F's shape and, where F has one `prototype` for good, its global. Where instances start with
 * values of the prototype, the global holds an instance that none of the program's code gets, for the others to copy:
 * a sealed layout has no field whose value on the prototype changes after the first instance (`sealed-layouts.ts`).
 */
export interface SealedConstructionSite extends SealedShape {
  readonly prototypeHome?: IrGlobalRef;
  /** Runs F's code on the instance, where a direct call can. */
  readonly run?: (builder: IrFunctionBuilder, instance: IrValueId, given: readonly IrValueId[]) => IrValueId;
  /** With `run`: whether F itself is needed only for its `prototype`. */
  readonly isSteady: boolean;
  readonly mayReturnInstance: boolean;
}

/** What `new` gives: `instance`, unless the constructor's `result` is another one. */
export const constructedBy = (
  builder: IrFunctionBuilder,
  { shape, mayReturnInstance }: SealedConstructionSite,
  instance: IrValueId,
  result: IrValueId,
): IrValueId =>
  mayReturnInstance
    ? builder.emitIfElseValue(
        isInstance(builder, result, shape),
        () => result,
        () => instance,
        irDynamic(),
      )
    : instance;

/** `new F(…)`: the instance before the constructor's body runs on it. `readPrototype` is the [[Get]] of F.prototype. */
export function allocateSealedInstance(
  builder: IrFunctionBuilder,
  site: SealedConstructionSite,
  readPrototype: () => IrValueId,
): IrValueId {
  const { shape, slots, prototypeHome } = site;
  if (!prototypeHome) return firstInstance(builder, site, readPrototype());
  if (![...slots.values()].some(({ field }) => field.isInherited))
    return firstInstance(builder, site, kept(builder, prototypeHome, readPrototype));
  const make = () => firstInstance(builder, site, readPrototype());
  const isThere = (value: IrValueId) => builder.emitClassInstanceOf(value, shape);
  const model = instanceOf(builder, kept(builder, prototypeHome, make, isThere), shape);
  const contents = shape.fields.map(({ name, type }) => builder.emitClassGet(model, name, type));
  return builder.emitBox(builder.emitClassNew(shape, contents), irDynamic());
}

/** An instance with what it finds on `prototype`. */
function firstInstance(builder: IrFunctionBuilder, { shape, slots }: SealedShape, prototype: IrValueId): IrValueId {
  const inherited = (key: string) => builder.emitDynMemberGet(prototype, namedKey(builder, key));
  const contents = [...slots.values()].map((slot) => initialContent(builder, slot, inherited));
  return builder.emitBox(
    builder.emitClassNew(shape, [builder.emitCoerceToExternref(prototype), ...contents]),
    irDynamic(),
  );
}

/** What an access finds on the instances of one constructor. */
interface Alternative {
  readonly shape: IrClassShape;
  readonly type: IrType;
  readonly read: () => IrValueId;
}

/** The operations at an access whose receiver has a struct. An element access gives the dynamic value of its `key`. */
export interface MemberSite {
  /** The [[Get]]: a number, a Boolean or a string where every receiver holds one, else the dynamic value. */
  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId;
  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId;
  /** The [[Set]] of `value`, which was evaluated after the receiver and the key. */
  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void;
}

/** A member access that instances of sealed constructors reach. */
export class SealedMember implements MemberSite {
  constructor(
    private readonly access: SealedAccess,
    private readonly shapes: SealedShapes,
    private readonly homes: SealedHomes,
  ) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const { key, hasOtherReceivers, receivers } = this.access;
    const get = () => builder.emitDynMemberGet(receiver, namedKey(builder, key));
    const present = this.withoutNullish(builder, receiver, get);
    if (present) return present.read(builder, receiver);
    const slots = this.slots();
    const found = slots.length > 0 ? this.fields(builder, receiver, slots) : this.inherited(builder, receiver);
    const isComplete = found.length === receivers.length;
    const [first, ...others] = found.map(({ type }) => type);
    const isOneType = isComplete && !hasOtherReceivers && others.every((type) => irTypeEquals(type, first!));
    const result = isOneType ? first! : irDynamic();
    const into = (value: IrValueId) =>
      result.kind === "dynamic" ? boxed(builder, value) : unboxed(builder, value, result);
    const from = (index: number): IrValueId => {
      const alternative = found[index];
      if (!alternative) {
        const start = isComplete ? receiver : this.prototypeOf(builder, receiver);
        return into(builder.emitDynMemberGet(start, namedKey(builder, key)));
      }
      const own = () => into(alternative.read());
      if (this.isLast(index)) return own();
      const isOwn = isInstance(builder, receiver, alternative.shape);
      return builder.emitIfElseValue(isOwn, own, () => from(index + 1), result);
    };
    return from(0);
  }

  private fields(builder: IrFunctionBuilder, receiver: IrValueId, slots: readonly Slot[]): Alternative[] {
    return slots.map(({ shape, storage }, index) => ({
      shape,
      type: valueType(storage),
      read: () => fromSlot(builder, this.instanceAt(builder, receiver, shape, index), this.access.key, storage),
    }));
  }

  /** What each receiver finds on its prototypes, or nothing where one needs a lookup. */
  private inherited(builder: IrFunctionBuilder, receiver: IrValueId): Alternative[] {
    const { key, receivers } = this.access;
    const homes = receivers.map((maker) => this.homes.inherited(maker, key));
    if (homes.includes(undefined)) return [];
    const find = () =>
      builder.emitDynMemberGet(prototypeSlot(builder, receiver, this.shapes.header), namedKey(builder, key));
    return receivers.map((maker, index) => ({
      shape: this.shapes.of.get(maker)!.shape,
      type: irDynamic(),
      read: () => kept(builder, homes[index]!, find),
    }));
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    return boxed(builder, this.read(builder, receiver));
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean): void {
    const { key } = this.access;
    const set = () => builder.emitDynMemberSet(receiver, namedKey(builder, key), boxed(builder, value), sloppy);
    const present = this.withoutNullish(builder, receiver, set);
    if (present) {
      present.write(builder, receiver, value, sloppy);
      return;
    }
    const slots = this.slots();
    const from = (index: number): void => {
      const slot = slots[index];
      if (!slot) {
        set();
        return;
      }
      const own = () => {
        const content = intoContent(builder, value, slot.storage);
        builder.emitClassSet(this.instanceAt(builder, receiver, slot.shape, index), slotOf(key), content);
      };
      if (this.isLast(index)) {
        own();
        return;
      }
      const cond = isInstance(builder, receiver, slot.shape);
      const then = builder.collectBodyInstrs(own);
      builder.emitIfStmt({ cond, then, else: builder.collectBodyInstrs(() => from(index + 1)) });
    };
    from(0);
  }

  /**
   * The access of a receiver that is known as a reference and that a test here shows to be no null or undefined, for
   * which `generic` throws. Undefined where the receiver has another form or is never null.
   */
  private withoutNullish(
    builder: IrFunctionBuilder,
    receiver: IrValueId,
    generic: () => void,
  ): SealedMember | undefined {
    if (!this.access.mayBeNullish || this.access.hasOtherReceivers) return undefined;
    const cond = knownNullish(builder, receiver);
    if (cond === undefined) return undefined;
    builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(generic), else: [] });
    return new SealedMember({ ...this.access, mayBeNullish: false }, this.shapes, this.homes);
  }

  /** The slots of the receivers that have the key as a field. */
  private slots(): Slot[] {
    return this.access.receivers.flatMap((maker) => {
      const { shape, slots } = this.shapes.of.get(maker)!;
      const slot = slots.get(this.access.key);
      return slot ? [{ shape, storage: slot.storage }] : [];
    });
  }

  /** The receiver as an instance of alternative `index`, which a test has shown unless it is the last one. */
  private instanceAt(builder: IrFunctionBuilder, receiver: IrValueId, shape: IrClassShape, index: number): IrValueId {
    return this.isLast(index) ? provenInstance(builder, receiver, shape) : instanceOf(builder, receiver, shape);
  }

  /** Whether every receiver that got as far as alternative `index` is its constructor's. */
  private isLast(index: number): boolean {
    const { receivers, hasOtherReceivers, mayBeNullish } = this.access;
    return index === receivers.length - 1 && !hasOtherReceivers && !mayBeNullish;
  }

  /** Where the lookup of a key that no instance has as its own starts: at the prototype. */
  private prototypeOf(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const { header } = this.shapes;
    if (!this.access.hasOtherReceivers && !this.access.mayBeNullish)
      return prototypeOfInstance(builder, provenInstance(builder, receiver, header), header);
    const own = () => prototypeSlot(builder, receiver, header);
    return builder.emitIfElseValue(builder.emitClassInstanceOf(receiver, header), own, () => receiver, irDynamic());
  }
}

const prototypeOfInstance = (builder: IrFunctionBuilder, instance: IrValueId, header: IrClassShape): IrValueId =>
  builder.emitBox(builder.emitClassGet(instance, PROTOTYPE_SLOT, header.fields[0]!.type), irDynamic());

const prototypeSlot = (builder: IrFunctionBuilder, value: IrValueId, header: IrClassShape): IrValueId =>
  prototypeOfInstance(builder, instanceOf(builder, value, header), header);

/** What the lowering of one source asks about its sites. */
export interface SealedSites {
  readonly call: SealedCallLowering;
  readonly addend: SealedAddendLowering;
  member(access: ts.Node): MemberSite | undefined;
  /** (#9115) The array that `expr` makes, where it is one of numbers. */
  numberArray(expr: ts.Expression, builder: IrFunctionBuilder, source: NumberArraySource): IrValueId | undefined;
  /** The primitive type that every value of `expr` has by the facts, also where the checker says `any`. */
  primitiveOf(expr: ts.Expression): Primitive | undefined;
  /** Whether every value of `expr` is a number, or a number or undefined where the program has arrays of them. */
  numericOf(expr: ts.Expression): "number" | "optional" | undefined;
  constantOf: SealedView["constantOf"];
  /** Whether every value of `expr` is an int32, and none is -0. */
  isInt32(expr: ts.Expression): boolean;
  /**
   * Whether only the dynamic value fits a local that starts with a value of one proven type: it gets another type later,
   * or it is a string that is stored again, for which there is no slot.
   */
  changesType(local: ts.VariableDeclaration): boolean;
  /** What the slot of a reassigned local holds, where the facts give all its values one type (`sealed-locals.ts`). */
  localStorage(local: ts.VariableDeclaration | ts.BindingElement): SlotStorage | undefined;
  /** (#9115) The same of a parameter, and of a `var` that the entry of the function binds. */
  parameterStorage(parameter: ts.ParameterDeclaration): SlotStorage | undefined;
  hoistedVarStorage(
    name: string,
    body: ts.Block,
    place: "cell" | "slot",
    checker: ts.TypeChecker,
  ): SlotStorage | undefined;
  /** The constructor's shape where `expr` makes an instance of a sealed constructor. */
  construction(expr: ts.NewExpression): SealedConstructionSite | undefined;
  /**
   * `value instanceof target` in a program with sealed instances. The generic walk knows the prototypes from the first
   * one on, so an instance's is compared here, after the walk that also refuses a `target` that is no constructor.
   */
  isInstanceOf(
    builder: IrFunctionBuilder,
    value: IrValueId,
    target: IrValueId,
    readPrototype: () => IrValueId,
  ): IrValueId;
}

type Primitive = "number" | "boolean" | "string";

const primitiveOf = ({ kind, nullable }: FieldType): Primitive | undefined => {
  if (nullable !== "never" || kind === "dynamic" || kind === "instance" || kind === "numbers") return undefined;
  return kind === "int32" ? "number" : kind;
};

export function sealedSites(
  facts: SealedView,
  shapes: SealedShapes,
  homes: SealedHomes,
  bodies: SealedBodies,
): SealedSites {
  const { accesses, constructions } = facts;
  return {
    call: sealedCallLowering(facts.calls, shapes, bodies),
    addend: sealedAddendLowering(facts.addends, shapes, bodies),
    member(node) {
      const access = accesses.get(node);
      if (access) return new SealedMember(access, shapes, homes);
      const mayBeNullish = facts.numberArrays.accesses.get(node);
      return mayBeNullish === undefined ? undefined : new NumberArrayMember(mayBeNullish, shapes.numbers);
    },
    numberArray: (expr, builder, source) =>
      facts.numberArrays.isMadeAt(expr) ? makeNumberArray(builder, expr, shapes.numbers, source) : undefined,
    constantOf: facts.constantOf,
    numericOf(expr) {
      const { kind, nullable } = facts.typeOf(expr);
      if (kind !== "int32" && kind !== "number") return undefined;
      if (nullable === "never") return "number";
      return nullable === "undefined" && facts.numberArrays.exist ? "optional" : undefined;
    },
    primitiveOf: (expr) => primitiveOf(facts.typeOf(expr)),
    isInt32(expr) {
      const { kind, nullable } = facts.typeOf(expr);
      return kind === "int32" && nullable === "never";
    },
    changesType(local) {
      const first = local.initializer && primitiveOf(facts.typeOf(local.initializer));
      if (first === "string") return declarationBindingWritten(local);
      return first !== undefined && first !== primitiveOf(facts.typeOfLocal(local));
    },
    localStorage: (local) => localStorage(local, facts, shapes),
    parameterStorage: (parameter) =>
      facts.numberArrays.exist ? parameterStorage(parameter, facts, shapes) : undefined,
    hoistedVarStorage: (name, body, place, checker) =>
      facts.numberArrays.exist ? hoistedVarStorage(name, body, place, checker, facts, shapes) : undefined,
    construction(node) {
      const known = constructions.get(node);
      if (!known) return undefined;
      const { maker, callable, isSteady, mayReturnInstance } = known;
      const body = callable && bodies.get(callable)!;
      const run: SealedConstructionSite["run"] =
        body && ((builder, instance, given) => runBody(builder, body, instance, given));
      const prototypeHome = homes.prototype(maker);
      return { ...shapes.of.get(maker)!, prototypeHome, run, isSteady, mayReturnInstance };
    },
    isInstanceOf(builder, value, target, readPrototype) {
      const { header } = shapes;
      const generic = (operand: IrValueId) => builder.emitDynInstanceOf(operand, target);
      const ofInstance = (): IrValueId => {
        const prototype = prototypeSlot(builder, value, header);
        const inherits = generic(prototype);
        return builder.emitIfElseValue(
          inherits,
          () => inherits,
          () => builder.emitDynEq(prototype, readPrototype(), { loose: false, negate: false }),
          builder.typeOf(inherits),
        );
      };
      const isInstance = builder.emitClassInstanceOf(value, header);
      return builder.emitIfElseValue(isInstance, ofInstance, () => generic(value), BOOLEAN);
    },
  };
}
