// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The class above those of all sealed instances (`classes/sealed-shapes.ts`): its one slot holds the prototype.
 * (#10837) It is the same one in every program, so that the vectors whose elements are instances can name it.
 */
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import { createIrBindingId } from "../../shared/contracts/identity-values.js";
import { typeRef } from "./type-references.js";
import { IR_CLASS_SHAPE_CELL, type IrClassShape, type IrType, irVal, PROTOTYPE_SLOT } from "./types.js";

const classId = "ir-class:v1:runtime:sealed-header" as IrClassId;
const bindingId = createIrBindingId({ ownerId: classId, domain: "class", role: "layout" });

const prototype = irVal({ kind: "externref" });

export const SEALED_HEADER: IrClassShape = {
  [IR_CLASS_SHAPE_CELL]: true,
  classId,
  className: "SealedInstance",
  fields: [{ name: PROTOTYPE_SLOT, type: prototype }],
  methods: [],
  constructorParams: [prototype],
};

/** A reference to any sealed instance, or null. */
export const ANY_INSTANCE: IrType = Object.freeze({
  kind: "val",
  val: Object.freeze({ kind: "ref_null", typeIdx: 0 }),
  typeRef: typeRef("sealed instance", { kind: "class", classId, bindingId }),
});

export const isAnyInstance = (type: IrType): boolean =>
  type.kind === "val" && type.typeRef?.binding.kind === "class" && type.typeRef.binding.classId === classId;
