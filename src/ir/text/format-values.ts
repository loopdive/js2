// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) The text of the parts of an instruction: types, symbolic references, constants and other data fields.

import type { ValType } from "../../wasm/model/instructions.js";
import type { IrClosureSignature, IrType } from "../core/nodes.js";
import { describeIrType } from "../describe-ir-type.js";

/** The name under which the IR distinguishes the brands of one storage kind (`i32` is also a boolean or an uint32). */
function formatVal(val: ValType, signed?: boolean): string {
  if (val.kind === "i32") {
    if (val.boolean) return "bool";
    if (val.symbol) return "symbol";
    return signed === false ? "u32" : "i32";
  }
  if (val.kind === "i64" && val.bigint) return "bigint";
  return "typeIdx" in val ? `${val.kind}<${val.typeIdx}>` : val.kind;
}

export const formatIrType = (type: IrType): string =>
  describeIrType(type, (leaf) => leaf.typeRef?.name ?? formatVal(leaf.val, leaf.signed));

type Shape =
  | { readonly className: string }
  | { readonly constructorName: string }
  | Extract<IrType, { readonly kind: "object" }>["shape"];

function formatShape(shape: Shape): string {
  if ("className" in shape) return shape.className;
  if ("constructorName" in shape) return shape.constructorName;
  return formatIrType({ kind: "object", shape });
}

/** The fields that hold a type or a shape, whatever kind carries them. Everything else is formatted by its data. */
const TYPE_FIELDS: Readonly<Record<string, (value: never) => string>> = {
  ty: formatIrType,
  toType: formatIrType,
  elementType: formatIrType,
  captureFieldTypes: (types: readonly IrType[]) => `[${types.map(formatIrType).join(", ")}]`,
  signature: (signature: IrClosureSignature) => formatIrType({ kind: "closure", signature }),
  tag: (val: ValType) => formatVal(val),
  shape: formatShape,
  parentShape: formatShape,
  targetShape: formatShape,
};

/** The field that says which operation, target or constant an instruction is about: shown first, without its name. */
const SUBJECT_FIELDS: ReadonlySet<string> = new Set(["op", "id", "target", "liftedFunc", "value"]);

export const isSubjectField = (name: string): boolean => SUBJECT_FIELDS.has(name);

/** The value of one data field of an instruction, under its name unless it is the subject. */
export function formatField(name: string, value: unknown): string {
  const format: ((value: never) => string) | undefined = TYPE_FIELDS[name];
  // A constant string keeps its quotes, so that `"x"` and a name differ.
  const isConstant = name === "value" && typeof value === "string";
  const text = format ? format(value as never) : isConstant ? JSON.stringify(value) : formatData(value);
  return isSubjectField(name) ? text : `${name}=${text}`;
}

export const formatName = (name: string): string => (/^[\w$.:#<>-]+$/.test(name) ? name : JSON.stringify(name));

function formatData(value: unknown): string {
  if (typeof value === "string") return formatName(value);
  if (typeof value === "bigint") return `${value}n`;
  if (Object.is(value, -0)) return "-0";
  if (typeof value !== "object" || value === null) return String(value);
  if (Array.isArray(value)) return `[${value.map(formatData).join(", ")}]`;
  if ("binding" in value && "name" in value) return `@${formatName(String(value.name))}`;
  const { kind, ...rest } = value as { readonly kind?: unknown };
  const fields = Object.entries(rest).map(([name, field]) => formatField(name, field));
  // A tagged record, such as the constant `f64 1`.
  return kind === undefined ? `{${fields.join(", ")}}` : [kind, ...fields].join(" ");
}
