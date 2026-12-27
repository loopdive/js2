// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10187) The elements of instances of sealed constructors (`sealed-shapes.ts`), at accesses that arrays reach as well.
 *
 * A struct has no place for them. The first store makes an ordinary object that holds them, inherits from the prototype
 * and takes the prototype's place in the struct. So every lookup that starts there finds the elements, and then what
 * the prototype has; no struct gets larger. Only names that no spelled access of the instance can mean get into it
 * (`AbstractObject.tellsElementsFrom`), and nothing lists them.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { type IrClassShape, irDynamic } from "../core/types.js";
import { type MemberSite, namedKey, prototypeOr, prototypeSlot } from "./sealed-members.js";
import { PROTOTYPE_SLOT } from "./sealed-shapes.js";
import { boxed, instanceOf } from "./sealed-values.js";

/** What only an object that holds elements has. No access of a sealed instance spells it (`canNameSlot`). */
const HOLDS_ELEMENTS = "#elements";

export class IndexedInstance implements MemberSite {
  constructor(private readonly header: IrClassShape) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    return builder.emitDynMemberGet(prototypeOr(builder, receiver, this.header), boxed(builder, key!));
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
        const create = irIntrinsicFuncRef("js.object.create-with-prototype");
        // Every prototype is an ordinary object (`isPlainBelow`).
        const holder = builder.emitCall(create, [builder.emitCoerceToExternref(above)], irDynamic())!;
        const own = instanceOf(builder, instance, this.header);
        builder.emitClassSet(own, PROTOTYPE_SLOT, builder.emitCoerceToExternref(holder));
        builder.emitDynMemberSet(holder, mark, mark, false);
        return holder;
      },
      irDynamic(),
    );
  }
}
