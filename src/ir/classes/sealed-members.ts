// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The access of a member that instances of sealed constructors (`sealed-shapes.ts`) reach: it reads or writes
 * the slot, runs the accessor (#9512), or finds what the prototypes have.
 *
 * A receiver that is none of the site's constructors takes the generic operation, which is what throws the TypeError
 * for null and undefined. Where the facts exclude every other receiver, one that is there all the same ends the program
 * in the run-time abort (`js.value.unsupported`): a claim that does not hold gives no wrong answer.
 */
import type ts from "typescript";
import { propertySlot } from "../../shared/contracts/property-slots.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, irTypeEquals, type IrClassShape, type IrType } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import { namedKey, readNamed, storeNamed } from "../dynamic/named-keys.js";
import { PROPERTY_KEY_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { propertyErrorText } from "../program/dynamic-property-errors.js";
import { emitThrowTypeErrorAlways } from "../realm/throw-type-error.js";
import { holderOr, prototypeOfInstance, prototypeOr, prototypeSlot } from "./element-holders.js";
import { throwUnlessInstance } from "./present-values.js";
import type { KeptHome, KeptProperty } from "./kept-properties.js";
import { runBody, type SealedBodies } from "./sealed-calls.js";
import type { SealedCallable, SealedSource } from "./sealed-callables.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { Running, SealedAccess } from "./sealed-facts.js";
import type { SealedShapes, SealedSlot, SlotStorage } from "./sealed-shapes.js";
import {
  boxed,
  fromContent,
  instanceOf,
  intoContent,
  isInstance,
  provenInstance,
  unboxed,
  valueType,
} from "./sealed-values.js";

/** Where the instances of one constructor, or those of every receiver, have the access's key. */
interface Slot {
  readonly shape: IrClassShape;
  readonly storage: SlotStorage;
  readonly isReadOnly: boolean;
}

/** (#9512) Or the getter or setter that the access runs instead. */
type Place = Slot | { readonly shape: IrClassShape; readonly accessor: SealedCallable };

const slotIn = (shape: IrClassShape, { storage, field: { isReadOnly } }: SealedSlot): Slot => ({
  shape,
  storage,
  isReadOnly,
});

/** A slot's content as the site's value. */
const fromSlot = (builder: IrFunctionBuilder, instance: IrValueId, key: string, storage: SlotStorage): IrValueId =>
  fromContent(builder, builder.emitClassGet(instance, propertySlot(key), storage.type), storage);

/** Who has homes: a constructor of structs, or (#9698) the code of one that `new` runs directly on general objects. */
export type HomeOwner = SealedConstructor | SealedSource;

/** The globals that keep what no instance can see change: a constructor's `prototype`, a value found on it. */
export interface SealedHomes {
  prototype(maker: HomeOwner): IrGlobalRef | undefined;
  inherited(maker: SealedConstructor, key: string): IrGlobalRef | undefined;
  property(property: KeptProperty): KeptHome | undefined;
  /** The home of the property that the assignment to `access` gives a value. */
  stored(access: ts.Node): KeptHome | undefined;
}

/** The value `home` keeps, which the first use makes. Until then the global is null or undefined. */
export function kept(
  builder: IrFunctionBuilder,
  home: IrGlobalRef,
  make: () => IrValueId,
  isThere: (value: IrValueId) => IrValueId = (value) =>
    builder.emitDynEq(value, builder.emitDynUndefined(), { loose: true, negate: true }),
  type: IrType = irDynamic(),
): IrValueId {
  const value = builder.emitGlobalGet(home, type);
  const makeOnce = () => {
    const first = make();
    builder.emitGlobalSet(home, first);
    return first;
  };
  return builder.emitIfElseValue(isThere(value), () => value, makeOnce, type, undefined, true);
}

/** Where an access finds its key. `count`: how many classes to tell apart, one where all have the key in one place. */
interface Places {
  readonly places: readonly Place[];
  readonly count: number;
}

/** What an access finds on the instances of one constructor. */
interface Alternative {
  readonly shape: IrClassShape;
  readonly type: IrType;
  readonly read: () => IrValueId;
}

/** The operations at an access whose receiver has a struct. An element access always gives the dynamic value of its `key`. */
export interface MemberSite {
  /** (#9698) Its read finds the element without the value of the key. */
  readonly knowsKey?: boolean;
  /** The [[Get]]: a number, a Boolean or a string where every receiver holds one, else the dynamic value. */
  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId;
  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId;
  /** The [[Set]] of `value`, which was evaluated after the receiver and the key. */
  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void;
}

/** (#9530) A private name that nothing but null and undefined reaches, on which every access throws. */
export class MissingMember implements MemberSite {
  constructor(private readonly key: string) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    return builder.emitDynMemberGet(receiver, namedKey(builder, this.key));
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    return this.read(builder, receiver);
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean): void {
    builder.emitDynMemberSet(receiver, namedKey(builder, this.key), boxed(builder, value), sloppy);
  }
}

/** What `key` is as the key of a property, for which `undefined`, `null` and the Booleans become texts. */
export const propertyKey = (builder: IrFunctionBuilder, key: IrValueId): IrValueId =>
  builder.emitCall(irRuntimeFuncRef(PROPERTY_KEY_HELPER), [boxed(builder, key)], irDynamic())!;

/** The names that a key can have without being a text. */
const NAMES_OF_VALUES: ReadonlySet<string> = new Set(["undefined", "null", "true", "false"]);

/**
 * (#10719) An element access whose key can be several names, by the member that each of them is. (#10885) The analysis
 * does not know of every undefined, as where an array has a hole, so another key is looked up.
 */
export class NamedMembers implements MemberSite {
  readonly #names: readonly string[];

  constructor(
    private readonly members: ReadonlyMap<string, SealedMember>,
    private readonly header: IrClassShape,
  ) {
    this.#names = [...members.keys()];
  }

  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    const name = this.#keyOf(builder, key!);
    return readNamed(
      builder,
      name,
      this.#names,
      (each) => this.members.get(each)!.readDynamic(builder, receiver),
      () => builder.emitDynMemberGet(prototypeOr(builder, receiver, this.header), name),
    );
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    return this.read(builder, receiver, key);
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void {
    const name = this.#keyOf(builder, key!);
    storeNamed(
      builder,
      name,
      this.#names,
      (each) => this.members.get(each)!.write(builder, receiver, value, sloppy),
      () => builder.emitDynMemberSet(receiver, name, boxed(builder, value), sloppy),
    );
  }

  #keyOf(builder: IrFunctionBuilder, key: IrValueId): IrValueId {
    return this.#names.some((name) => NAMES_OF_VALUES.has(name)) ? propertyKey(builder, key) : boxed(builder, key);
  }
}

/** A member access that instances of sealed constructors reach. */
export class SealedMember implements MemberSite {
  constructor(
    private readonly access: SealedAccess,
    private readonly shapes: SealedShapes,
    private readonly homes: SealedHomes,
    private readonly bodies: SealedBodies,
  ) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const { key, getters, hasOtherReceivers } = this.access;
    const get = () => builder.emitDynMemberGet(receiver, namedKey(builder, key));
    if (this.isNullishOrProven()) return this.present().read(builder, this.instance(builder, receiver, get));
    const { places, count } = this.placesOf(getters);
    const own = places.map((place, index) => this.alternativeAt(builder, receiver, place, this.isLast(index, count)));
    const found = own.length > 0 ? own : this.inherited(builder, receiver);
    const isComplete = found.length === count;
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
      if (this.isLast(index, count)) return own();
      const isOwn = isInstance(builder, receiver, alternative.shape);
      return builder.emitIfElseValue(isOwn, own, () => from(index + 1), result);
    };
    return from(0);
  }

  /** What a read finds in the place: the content of a slot, or what a getter gives. */
  private alternativeAt(builder: IrFunctionBuilder, receiver: IrValueId, place: Place, isLast: boolean): Alternative {
    const { shape } = place;
    if ("accessor" in place) {
      const body = this.bodies.get(place.accessor)!;
      const { result } = body.signature;
      const read = () => runBody(builder, body, receiver, []);
      return { shape, type: result ? valueType(result) : irDynamic(), read };
    }
    const { storage } = place;
    const read = () => fromSlot(builder, this.instanceAt(builder, receiver, shape, isLast), this.access.key, storage);
    return { shape, type: valueType(storage), read };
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
    const { key, setters, receivers } = this.access;
    const set = (target: IrValueId) =>
      builder.emitDynMemberSet(target, namedKey(builder, key), boxed(builder, value), sloppy);
    if (this.isNullishOrProven()) {
      const present = this.instance(builder, receiver, () => set(receiver));
      this.present().write(builder, present, value, sloppy);
      return;
    }
    const { places, count } = this.placesOf(setters);
    const from = (index: number): void => {
      const place = places[index];
      if (!place) {
        // The property is with the elements, or (#9589) has a getter alone, which lets nothing be stored.
        const isKeptBeside = receivers.some(({ layout }) => layout.beside.has(key));
        set(isKeptBeside ? holderOr(builder, receiver, this.shapes, receivers) : this.prototypeOf(builder, receiver));
        return;
      }
      const isLast = this.isLast(index, count);
      const own = () => {
        if ("accessor" in place) {
          runBody(builder, this.bodies.get(place.accessor)!, receiver, [value]);
          return;
        }
        if (place.isReadOnly && !this.access.isFirstStore) {
          const error = propertyErrorText({ access: "assign", kind: "object" }, key);
          if (!sloppy) emitThrowTypeErrorAlways(builder, error, REALM_TYPE_ERROR);
          return;
        }
        const content = intoContent(builder, value, place.storage);
        builder.emitClassSet(this.instanceAt(builder, receiver, place.shape, isLast), propertySlot(key), content);
      };
      if (isLast) {
        own();
        return;
      }
      const cond = isInstance(builder, receiver, place.shape);
      const then = builder.collectBodyInstrs(own);
      builder.emitIfStmt({ cond, then, else: builder.collectBodyInstrs(() => from(index + 1)) });
    };
    from(0);
  }

  /** Whether the receiver can be null or undefined, but nothing else that is no instance. */
  private isNullishOrProven(): boolean {
    const { mayBeNullish, hasOtherReceivers } = this.access;
    return mayBeNullish && !hasOtherReceivers;
  }

  /** The receiver, once `operation` has thrown for null and undefined. */
  private instance(builder: IrFunctionBuilder, receiver: IrValueId, operation: () => void): IrValueId {
    return throwUnlessInstance(builder, receiver, this.shapes.commonOf(this.access.receivers), operation);
  }

  /** The access of a receiver that is neither. */
  present(): SealedMember {
    return new SealedMember({ ...this.access, mayBeNullish: false }, this.shapes, this.homes, this.bodies);
  }

  /** The receivers that have the key as a field or among the `accessors`. */
  private placesOf(accessors: Running): Places {
    const { receivers, key, hasOtherReceivers } = this.access;
    // Keep the closest proven receiver. A wider cast here loses the concrete class
    // of an inlined getter when the loop checks its receiver (#10010).
    const common = this.shapes.commonOf(receivers);
    const shared = common.slots.get(key);
    if (shared) return { places: [slotIn(common.shape, shared)], count: 1 };
    const first = accessors.get(receivers[0]!);
    if (first && !hasOtherReceivers && receivers.every((maker) => accessors.get(maker) === first))
      return { places: [{ shape: common.shape, accessor: first }], count: 1 };

    // Merge only the field alternatives in a split dispatch. Count misses
    // so the last test can still fall through to the prototype.
    const distinct = new Map<IrClassShape, Place>();
    let missing = 0;
    for (const maker of receivers) {
      const receiver = this.shapes.of.get(maker)!;
      const slot = receiver.slots.get(key);
      const shape = slot?.declaredBy ?? receiver.shape;
      if (distinct.has(shape)) continue;
      const accessor = accessors.get(maker);
      if (slot) distinct.set(shape, slotIn(shape, slot));
      else if (accessor) distinct.set(shape, { shape, accessor });
      else missing++;
    }
    return { places: [...distinct.values()], count: distinct.size + missing };
  }

  /** The receiver as an instance of an alternative, which a test has shown unless it is the last one. */
  private instanceAt(builder: IrFunctionBuilder, receiver: IrValueId, shape: IrClassShape, isLast: boolean): IrValueId {
    return isLast ? provenInstance(builder, receiver, shape) : instanceOf(builder, receiver, shape);
  }

  /** Whether every receiver that got as far as alternative `index` is its constructor's. */
  private isLast(index: number, count: number): boolean {
    const { hasOtherReceivers, mayBeNullish } = this.access;
    return index === count - 1 && !hasOtherReceivers && !mayBeNullish;
  }

  /** Where the lookup of a key that no instance has as its own starts: at the prototype. */
  private prototypeOf(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const { header } = this.shapes;
    return this.access.hasOtherReceivers || this.access.mayBeNullish
      ? prototypeOr(builder, receiver, header)
      : prototypeOfInstance(builder, provenInstance(builder, receiver, header), header);
  }
}
