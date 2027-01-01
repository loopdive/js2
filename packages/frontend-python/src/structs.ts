// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The structs that carry instances and tuples. */
import { irClassTypeRef } from "@loopdive/js2-core/ir/abi-bindings.js";
import { IR_CLASS_SHAPE_CELL, type IrClassFieldDescriptor, type IrType } from "@loopdive/js2-core/ir/core/types.js";
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { IrClassId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";

export interface StructTypes {
  /** A reference that can be null. */
  readonly irType: IrType;
  /** A reference that is surely none. */
  readonly present: Extract<IrType, { kind: "class" }>;
}

/** The types of a struct with `fields`, whose constructor takes them all. Both lists can still grow. */
export function structTypes(
  classId: IrClassId,
  className: string,
  fields: readonly IrClassFieldDescriptor[],
  constructorParams: readonly IrType[],
): StructTypes {
  const shape = { [IR_CLASS_SHAPE_CELL]: true, classId, className, fields, methods: [], constructorParams } as const;
  return {
    irType: { kind: "val", val: { kind: "ref_null", typeIdx: 0 }, typeRef: irClassTypeRef(classId, className) },
    present: { kind: "class", shape },
  };
}

/** Whether `id` is surely a struct and not null, by the type of what carries it. */
export const isStruct = (builder: IrFunctionBuilder, id: IrValueId): boolean => builder.typeOf(id).kind === "class";

/** The struct `id`, which is not null. */
export const structOf = (builder: IrFunctionBuilder, id: IrValueId, { present }: StructTypes): IrValueId =>
  isStruct(builder, id) ? id : builder.emitFrameHeld(id, present);
