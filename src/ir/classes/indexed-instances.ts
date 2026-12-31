// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10187) The elements of instances of sealed constructors (`sealed-shapes.ts`), at accesses that arrays reach as well.
 *
 * A struct has no place for them. The first store makes an ordinary object that holds them, inherits from the prototype
 * and takes the prototype's place in the struct. So every lookup that starts there finds the elements, and then what
 * the prototype has; no struct gets larger. Only names that no spelled access of the instance can mean get into it
 * (`AbstractObject.tellsElementsFrom`), and nothing lists them.
 *
 * (#10751) A read whose key can be a name compares it with those of the fields first.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { HOLDS_ELEMENTS } from "../analysis/object-flow/sealed-layouts.js";
import type { IrValueId } from "../core/nodes.js";
import { type IrClassShape, irDynamic, PROTOTYPE_SLOT } from "../core/types.js";
import { PROPERTY_KEY_HELPER } from "../program/dynamic-realm-calls.js";
import { type MemberSite, namedKey, prototypeOr, prototypeSlot } from "./sealed-members.js";
import { boxed, instanceOf } from "./sealed-values.js";

/** A new ordinary object with this prototype. */
const inheritingFrom = (builder: IrFunctionBuilder, prototype: IrValueId): IrValueId =>
  builder.emitCall(
    irIntrinsicFuncRef("js.object.create-with-prototype"),
    [builder.emitCoerceToExternref(prototype)],
    irDynamic(),
  )!;

export class IndexedInstance implements MemberSite {
  /** `named`: the reads of the names that the key can mean and the instances have. `isAny`: it can be every name. */
  constructor(
    private readonly header: IrClassShape,
    private readonly named: ReadonlyMap<string, MemberSite>,
    private readonly isAny: boolean,
  ) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    const value = boxed(builder, key!);
    if (this.named.size === 0 && !this.isAny)
      return builder.emitDynMemberGet(prototypeOr(builder, receiver, this.header), value);
    return builder.emitIfElseValue(
      builder.emitClassInstanceOf(receiver, this.header),
      () => this.#readNamed(builder, receiver, value),
      () => builder.emitDynMemberGet(receiver, value),
      irDynamic(),
    );
  }

  /** What `instance` has under the key, which becomes a text or a symbol once. */
  #readNamed(builder: IrFunctionBuilder, instance: IrValueId, value: IrValueId): IrValueId {
    const key = builder.emitCall(irRuntimeFuncRef(PROPERTY_KEY_HELPER), [value], irDynamic())!;
    const above = () => prototypeSlot(builder, instance, this.header);
    const reads: (readonly [string, () => IrValueId])[] = [...this.named].map(([name, site]) => [
      name,
      () => site.readDynamic(builder, instance),
    ]);
    // The getter of `__proto__` tells the prototype of the object that it gets, so it gets another one like the instance.
    if (this.isAny) reads.push(["__proto__", () => builder.emitDynMemberGet(inheritingFrom(builder, above()), key)]);
    return reads.reduceRight<() => IrValueId>(
      (others, [name, read]) =>
        () =>
          builder.emitIfElseValue(
            builder.emitDynEq(key, namedKey(builder, name), { loose: false, negate: false }),
            read,
            others,
            irDynamic(),
          ),
      () => builder.emitDynMemberGet(above(), key),
    )();
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    return this.read(builder, receiver, key);
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void {
    const holder = builder.emitIfElseValue(
      builder.emitClassInstanceOf(receiver, this.header),
      () => this.#holderIn(builder, receiver),
      () => receiver,
      irDynamic(),
    );
    builder.emitDynMemberSet(holder, boxed(builder, key!), boxed(builder, value), sloppy);
  }

  /** The object that holds the elements of `instance`. */
  #holderIn(builder: IrFunctionBuilder, instance: IrValueId): IrValueId {
    const mark = namedKey(builder, HOLDS_ELEMENTS);
    const above = prototypeSlot(builder, instance, this.header);
    return builder.emitIfElseValue(
      builder.emitDynTruthy(builder.emitDynMemberGet(above, mark)),
      () => above,
      () => {
        // Every prototype is an ordinary object (`isPlainBelow`).
        const holder = inheritingFrom(builder, above);
        const own = instanceOf(builder, instance, this.header);
        builder.emitClassSet(own, PROTOTYPE_SLOT, builder.emitCoerceToExternref(holder));
        builder.emitDynMemberSet(holder, mark, mark, false);
        return holder;
      },
      irDynamic(),
    );
  }
}
