// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The operations on instances of sealed constructors (`sealed-shapes.ts`), site by site: `new F(…)` allocates
 * F's struct, and a member access of an instance reads or writes its slot. Outside this module an instance is a
 * dynamic value and a field a number, a Boolean, a string or a dynamic value; no reference to a struct leaves it.
 *
 * A receiver that is none of the site's constructors takes the generic operation, which is what throws the TypeError
 * for null and undefined. Where the facts exclude every other receiver, one that is there all the same ends the program
 * in the run-time abort (`js.value.unsupported`): a claim that does not hold gives no wrong answer.
 */
import ts from "typescript";
import { irDynamic, irTypeEquals, irTypeIsBoolean, irVal, type IrClassShape, type IrType } from "../core/types.js";
import type { IrValueId } from "../core/nodes.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { IrFunctionBuilder } from "../builder.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { SealedAccess, SealedConstructor, SealedFacts } from "./sealed-facts.js";
import {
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

/** What a site's value is outside its slot: the slot's own type, or the dynamic value. */
const valueType = (storage: SlotStorage): IrType =>
  storage.kind === "dynamic" || storage.kind === "reference" ? irDynamic() : storage.type;

const namedKey = (builder: IrFunctionBuilder, key: string): IrValueId =>
  builder.emitBox(builder.emitStringConst(key), irDynamic(JS_TAG_IDS.String));

const boxed = (builder: IrFunctionBuilder, value: IrValueId): IrValueId => {
  const type = builder.typeOf(value);
  if (type.kind === "dynamic") return value;
  if (type.kind === "string") return builder.emitBox(value, irDynamic(JS_TAG_IDS.String));
  return builder.emitBox(value, irDynamic(irTypeIsBoolean(type) ? JS_TAG_IDS.Boolean : undefined));
};

/** `value` as `type`, the inverse of {@link boxed}. */
function unboxed(builder: IrFunctionBuilder, value: IrValueId, type: IrType): IrValueId {
  if (type.kind === "dynamic" || builder.typeOf(value).kind !== "dynamic") return value;
  if (type.kind === "string") return builder.emitDynToString(value);
  return irTypeIsBoolean(type) ? builder.emitDynTruthy(value) : builder.emitUnbox(value, JS_TAG_IDS.NumberF64);
}

/** A slot's content as the site's value. A null reference is the field's own nullish value. */
function fromSlot(builder: IrFunctionBuilder, instance: IrValueId, key: string, storage: SlotStorage): IrValueId {
  const content = builder.emitClassGet(instance, slotOf(key), storage.type);
  if (storage.kind === "dynamic") return builder.emitBox(content, irDynamic());
  if (storage.kind !== "reference") return content;
  if (storage.absent !== "undefined") return builder.emitBox(content, irDynamic());
  return builder.emitIfElseValue(
    builder.emitRefIsNull(content),
    () => builder.emitDynUndefined(),
    () => builder.emitBox(content, irDynamic()),
    irDynamic(),
  );
}

/** A site's value as what the slot stores. */
function intoSlot(builder: IrFunctionBuilder, value: IrValueId, storage: SlotStorage): IrValueId {
  if (storage.kind !== "reference") {
    return storage.kind === "dynamic"
      ? builder.emitCoerceToExternref(boxed(builder, value))
      : unboxed(builder, value, storage.type);
  }
  const reference = () => builder.emitFrameHeld(value, storage.type);
  if (storage.absent !== "undefined") return reference();
  return builder.emitIfElseValue(
    builder.emitTagTest(value, JS_TAG_IDS.Undefined),
    () => builder.emitConst({ kind: "null", ty: storage.type }, storage.type),
    reference,
    storage.type,
  );
}

/** What a slot holds before the constructor's body runs. Only a slot that can be read before its store has a say. */
function initialContent(
  builder: IrFunctionBuilder,
  { field, storage }: SealedSlot,
  readPrototype: (key: string) => IrValueId,
): IrValueId {
  if (field.isInherited) return intoSlot(builder, readPrototype(field.name), storage);
  switch (storage.kind) {
    case "f64":
      return builder.emitConst({ kind: "f64", value: 0 }, storage.type);
    case "boolean":
      return builder.emitConst({ kind: "bool", value: false }, storage.type);
    case "string":
      return builder.emitStringConst("");
    case "reference":
      return builder.emitConst({ kind: "null", ty: storage.type }, storage.type);
    case "dynamic":
      return builder.emitCoerceToExternref(builder.emitDynUndefined());
  }
}

/** The globals that keep what no instance can see change: a constructor's `prototype`, a value found on it. */
export interface SealedHomes {
  prototype(maker: SealedConstructor): IrGlobalRef | undefined;
  inherited(maker: SealedConstructor, key: string): IrGlobalRef | undefined;
}

/** The value `home` keeps, which the first use reads. */
function kept(builder: IrFunctionBuilder, home: IrGlobalRef, read: () => IrValueId): IrValueId {
  const value = builder.emitGlobalGet(home, irDynamic());
  // Until the module's top-level code starts, the global is null, and then undefined.
  const isEmpty = builder.emitDynEq(value, builder.emitDynUndefined(), { loose: true, negate: false });
  const readOnce = () => {
    const first = read();
    builder.emitGlobalSet(home, first);
    return first;
  };
  return builder.emitIfElseValue(isEmpty, readOnce, () => value, irDynamic());
}

/** What `new F(…)` needs: F's shape and, where F has one `prototype` for good, its global. */
export interface SealedConstructionSite extends SealedShape {
  readonly prototypeHome?: IrGlobalRef;
}

/** `new F(…)`: the instance before the constructor's body runs on it. `readPrototype` is the [[Get]] of F.prototype. */
export function allocateSealedInstance(
  builder: IrFunctionBuilder,
  { shape, slots, prototypeHome }: SealedConstructionSite,
  readPrototype: () => IrValueId,
): IrValueId {
  const prototype = prototypeHome ? kept(builder, prototypeHome, readPrototype) : readPrototype();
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

/** A member access that instances of sealed constructors reach. */
export class SealedMember {
  constructor(
    private readonly access: SealedAccess,
    private readonly shapes: SealedShapes,
    private readonly homes: SealedHomes,
  ) {}

  /** The [[Get]]: a number, a Boolean or a string where every receiver holds one, else the dynamic value. */
  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const { key, hasOtherReceivers, receivers } = this.access;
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
      const isInstance = builder.emitClassInstanceOf(receiver, alternative.shape);
      return builder.emitIfElseValue(isInstance, own, () => from(index + 1), result);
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

  /** The [[Set]] of `value`, which was evaluated after the receiver. */
  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean): void {
    const { key } = this.access;
    const slots = this.slots();
    const from = (index: number): void => {
      const slot = slots[index];
      if (!slot) {
        builder.emitDynMemberSet(receiver, namedKey(builder, key), boxed(builder, value), sloppy);
        return;
      }
      const own = () => {
        const content = intoSlot(builder, value, slot.storage);
        builder.emitClassSet(this.instanceAt(builder, receiver, slot.shape, index), slotOf(key), content);
      };
      if (this.isLast(index)) {
        own();
        return;
      }
      const cond = builder.emitClassInstanceOf(receiver, slot.shape);
      const then = builder.collectBodyInstrs(own);
      builder.emitIfStmt({ cond, then, else: builder.collectBodyInstrs(() => from(index + 1)) });
    };
    from(0);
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

const instanceOf = (builder: IrFunctionBuilder, value: IrValueId, shape: IrClassShape): IrValueId =>
  builder.emitFrameHeld(value, { kind: "class", shape });

/** `value`, which the facts say is an instance of `shape`. Where it is none, the program ends here. */
function provenInstance(builder: IrFunctionBuilder, value: IrValueId, shape: IrClassShape): IrValueId {
  const checked = builder.emitIfElseValue(
    builder.emitClassInstanceOf(value, shape),
    () => value,
    () => builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic()),
    irDynamic(),
  );
  return instanceOf(builder, checked, shape);
}

const prototypeOfInstance = (builder: IrFunctionBuilder, instance: IrValueId, header: IrClassShape): IrValueId =>
  builder.emitBox(builder.emitClassGet(instance, PROTOTYPE_SLOT, header.fields[0]!.type), irDynamic());

const prototypeSlot = (builder: IrFunctionBuilder, value: IrValueId, header: IrClassShape): IrValueId =>
  prototypeOfInstance(builder, instanceOf(builder, value, header), header);

/** What the lowering of one source asks about its sites. */
export interface SealedSites {
  member(access: ts.Node): SealedMember | undefined;
  /** Whether `expr` reads a field, so that its value can have a type that the checker does not know. */
  readsField(expr: ts.Expression): boolean;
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

export function sealedSites(facts: SealedFacts, shapes: SealedShapes, homes: SealedHomes): SealedSites {
  const { accesses, constructions } = facts;
  const isField = ({ key, receivers }: SealedAccess): boolean =>
    receivers.every((maker) => shapes.of.get(maker)!.slots.has(key));
  return {
    member(node) {
      const access = accesses.get(node);
      return access && new SealedMember(access, shapes, homes);
    },
    readsField(expr) {
      const reads = (node: ts.Node): boolean => {
        const access = accesses.get(node);
        return (access !== undefined && isField(access)) || ts.forEachChild(node, reads) === true;
      };
      return reads(expr);
    },
    construction(node) {
      const maker = constructions.get(node);
      return maker && { ...shapes.of.get(maker)!, prototypeHome: homes.prototype(maker) };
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
      return builder.emitIfElseValue(isInstance, ofInstance, () => generic(value), irVal({ kind: "i32" }));
    },
  };
}
