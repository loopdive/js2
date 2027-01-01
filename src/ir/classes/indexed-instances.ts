// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10187) The elements of instances of sealed constructors (`sealed-shapes.ts`), at accesses that arrays reach as well.
 *
 * A struct has no place for them, so another object holds them (`element-holders.ts`). Every lookup that starts where
 * the struct has its prototype finds the elements, and then what the prototype has; no struct gets larger. Only names
 * that no spelled access of the instance can mean get into it (`AbstractObject.tellsElementsFrom`), (#10886) or those
 * for which the struct has no slot (`namesBeside`), and only the console lists them.
 *
 * (#10751) A read whose key can be a name compares it with those of the fields first.
 */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { namedKey, readNamed } from "../dynamic/named-keys.js";
import { holderOr, inheritingFrom, prototypeOr, prototypeSlot } from "./element-holders.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import { type MemberSite, propertyKey } from "./sealed-members.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

export class IndexedInstance implements MemberSite {
  /** `named`: the reads of the names that the key can mean and the instances have. `isAny`: it can be every name. */
  constructor(
    private readonly shapes: SealedShapes,
    private readonly receivers: readonly SealedConstructor[],
    private readonly named: ReadonlyMap<string, MemberSite>,
    private readonly isAny: boolean,
  ) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    const value = boxed(builder, key!);
    if (this.named.size === 0 && !this.isAny)
      return builder.emitDynMemberGet(prototypeOr(builder, receiver, this.shapes.header), value);
    return builder.emitIfElseValue(
      builder.emitClassInstanceOf(receiver, this.shapes.header),
      () => this.#readNamed(builder, receiver, value),
      () => builder.emitDynMemberGet(receiver, value),
      irDynamic(),
    );
  }

  /** What `instance` has under the key, which becomes a text or a symbol once. */
  #readNamed(builder: IrFunctionBuilder, instance: IrValueId, value: IrValueId): IrValueId {
    const key = propertyKey(builder, value);
    const above = () => prototypeSlot(builder, instance, this.shapes.header);
    // The getter of `__proto__` tells the prototype of the object that it gets, so it gets another one like the instance.
    const parent = () => builder.emitDynMemberGet(inheritingFrom(builder, above()), key);
    return readNamed(
      builder,
      key,
      this.isAny ? [...this.named.keys(), "__proto__"] : [...this.named.keys()],
      (name) => this.named.get(name)?.readDynamic(builder, instance) ?? parent(),
      () => builder.emitDynMemberGet(above(), key),
    );
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    return this.read(builder, receiver, key);
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void {
    const holder = holderOr(builder, receiver, this.shapes, this.receivers);
    builder.emitDynMemberSet(holder, boxed(builder, key!), boxed(builder, value), sloppy);
  }
}
