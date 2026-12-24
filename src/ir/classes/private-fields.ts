// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8458) A class's private fields (§7.3.27 to §7.3.31): where an object lists the class (`private-elements.ts`), it
 * holds their values too, by the field's index among the private fields of its placement. The initializer unit adds
 * each after its initializer has run, so one that is read earlier is not there yet.
 */
import { ts } from "../../ts-api.js";
import {
  classFields,
  isPrivateField,
  placementOf,
  type ClassPlacement,
  type PrivateFieldDeclaration,
} from "../../shared/class-syntax.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { privateElementsKey } from "./class-record.js";

type PrivateFieldIndices = ReadonlyMap<ts.PropertyDeclaration, number>;

const EXTERNAL = irVal({ kind: "externref" });
const I32 = irVal({ kind: "i32" });

/** PrivateElementFind's answer (§7.3.27) for a value: whether it has the element, and the element's read and write. */
export interface FoundPrivateElement {
  readonly present: IrValueId;
  read(): IrValueId;
  write(value: IrValueId): void;
}

const placedFields = new WeakMap<ts.ClassLikeDeclaration, Record<ClassPlacement, PrivateFieldIndices>>();

/** The index of each private field an object of `field`'s placement has, kept per class since every access asks. */
function privateFieldsBeside(field: PrivateFieldDeclaration): PrivateFieldIndices {
  const owner = field.parent as ts.ClassLikeDeclaration;
  let placed = placedFields.get(owner);
  if (!placed) {
    const indices = (placement: ClassPlacement) =>
      new Map(
        classFields(owner, placement)
          .filter(isPrivateField)
          .map((each, index) => [each, index]),
      );
    placedFields.set(owner, (placed = { instance: indices("instance"), static: indices("static") }));
  }
  return placed[placementOf(field)];
}

const indexConst = (b: IrFunctionBuilder, value: number): IrValueId => b.emitConst({ kind: "i32", value }, I32);

/**
 * PrivateFieldAdd (§7.3.28) of `field` with its initial `value` to `receiver`: a TypeError where it has it already or is
 * not extensible.
 */
export function addPrivateField(
  b: IrFunctionBuilder,
  receiver: IrValueId,
  record: IrValueId,
  field: PrivateFieldDeclaration,
  value: IrValueId,
): void {
  const fields = privateFieldsBeside(field);
  const operands = [
    receiver,
    b.emitCoerceToExternref(privateElementsKey(b, record, placementOf(field))),
    indexConst(b, fields.get(field)!),
    indexConst(b, fields.size),
    b.emitCoerceToExternref(value),
  ];
  const added = b.emitCall(irIntrinsicFuncRef("js.object.private-field-add"), operands, irBool())!;
  const message = `Cannot add ${field.name.text} to an object that has it already or is not extensible`;
  emitThrowTypeErrorIf(b, b.emitUnary("i32.eqz", added, irBool()), message, REALM_TYPE_ERROR);
}

/** PrivateElementFind of `field` on `value`. */
export function findPrivateField(
  b: IrFunctionBuilder,
  record: IrValueId,
  field: PrivateFieldDeclaration,
  value: IrValueId,
): FoundPrivateElement {
  const operands = [
    ...[value, privateElementsKey(b, record, placementOf(field))].map((each) => b.emitCoerceToExternref(each)),
    indexConst(b, privateFieldsBeside(field).get(field)!),
  ];
  const found = b.emitCall(irIntrinsicFuncRef("js.object.private-field-find"), operands, EXTERNAL)!;
  return {
    present: b.emitUnary("i32.eqz", b.emitRefIsNull(found), irBool()),
    read: () => b.emitCall(irIntrinsicFuncRef("js.object.private-field-read"), [found], irDynamic())!,
    write: (stored) =>
      void b.emitCall(
        irIntrinsicFuncRef("js.object.private-field-write"),
        [found, b.emitCoerceToExternref(stored)],
        null,
      ),
  };
}
