// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8595) How a suspending body's frame, whose fields are plain scalars, holds a value of each type. */
import { irTypeIsBoolean, irVal, type IrType } from "./types.js";

/** The adapter's kind-only conversions cannot preserve branded/unsigned domains: a frame holds plain scalars. */
export const isFrameScalar = (type: IrType): type is Extract<IrType, { kind: "val" }> =>
  type.kind === "val" &&
  !type.typeRef &&
  type.signed !== false &&
  ["i32", "i64", "f32", "f64", "externref"].includes(type.val.kind) &&
  Reflect.ownKeys(type.val).every((key) => key === "kind");

/**
 * (#8125) What a native frame holds as it is: a plain scalar, or a Boolean on its `i32` carrier. The brand is erasable
 * (`boolean-brand.ts`), and a frame value meets a conversion only at a suspend, a resume or a completion, whose
 * carriers are never a Boolean, so the `i32` keeps its 0/1 domain.
 */
export const isNativeFrameValue = (type: IrType): type is Extract<IrType, { kind: "val" }> =>
  isFrameScalar(type) || irTypeIsBoolean(type);

/** (#8948) A sealed instance or its nullable reference, which a dynamic value holds as its `externref` view. */
export const isInstanceViewed = (type: IrType): boolean =>
  type.kind === "class" || (type.kind === "val" && type.typeRef?.binding.kind === "class");
/** What a native frame holds as its `externref` view: (#8348) a captured cell, a closure, a string, (#9115) a vector or an instance. */
const VIEWED: ReadonlySet<IrType["kind"]> = new Set(["boxed", "closure", "string", "vec"]);
export const isFrameViewed = (type: IrType): boolean => VIEWED.has(type.kind) || isInstanceViewed(type);

/** The type of the frame's field for a value of `type`, or undefined where the frame holds no such value. */
export const frameFieldType = (type: IrType): IrType | undefined =>
  isNativeFrameValue(type) ? type : isFrameViewed(type) ? irVal({ kind: "externref" }) : undefined;
