// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the operations on dynamic values promise beside the types in their rows. */
import type { ValType } from "../../wasm/model/instructions.js";
import { isFrameViewed, isInstanceViewed } from "../core/frame-forms.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrInstrOf } from "../core/operations/operation.js";
import type { TagDomain } from "../core/tag-domain.js";
import { asVal, closureSignatureEquals, type IrType } from "../core/types.js";
import { describeKind } from "./value-kinds.js";

type UnionType = Extract<IrType, { readonly kind: "union" }>;

/** A member that is no plain Wasm type never matches. */
function unionContains(union: UnionType, target: ValType): boolean {
  return union.members.some((member) => {
    const own = asVal(member);
    if (own?.kind !== target.kind) return false;
    return (own.kind !== "ref" && own.kind !== "ref_null") || own.typeIdx === (target as typeof own).typeIdx;
  });
}
const describeUnion = (union: UnionType): string => `union<${union.members.map(describeKind).join(",")}>`;

export function boxProblems({ value, toType }: IrInstrOf<"box">, typeOf: ReadonlyMap<IrValueId, IrType>): string[] {
  const operand = typeOf.get(value);
  if (toType.kind === "dynamic") return operand?.kind === "dynamic" ? ["box operand is already dynamic"] : [];
  if (toType.kind !== "union") return [`box target must be a union or dynamic, got ${describeKind(toType)}`];
  if (operand?.kind !== "val" || unionContains(toType, operand.val)) return [];
  return [`box operand type ${operand.val.kind} is not a member of ${describeUnion(toType)}`];
}

const REFERENCES: ReadonlySet<string> = new Set([
  "ref",
  "ref_null",
  "externref",
  "ref_extern",
  "eqref",
  "anyref",
  "funcref",
]);

/** (#2949) A dynamic operand is told apart by `tagId`, because texts and objects have the same Wasm type; a union by `tag`. */
export function tagProblems(
  { kind, value, tag, tagId }: IrInstrOf<"unbox" | "tag.test">,
  typeOf: ReadonlyMap<IrValueId, IrType>,
  domain: TagDomain,
): string[] {
  const operand = typeOf.get(value);
  if (!operand) return [];
  if (operand.kind === "union") {
    if (!tag) return [`${kind} on a union operand requires a ValType tag`];
    return unionContains(operand, tag) ? [] : [`${kind} tag ${tag.kind} is not a member of ${describeUnion(operand)}`];
  }
  if (operand.kind !== "dynamic") return [`${kind} operand must be a union or dynamic, got ${describeKind(operand)}`];
  if (tagId === undefined) return [`${kind} on a dynamic operand requires tagId`];
  const partition = domain.nameOf(tagId);
  const payload = domain.carrierKindOf(tagId);
  if (payload === null)
    return kind === "unbox" ? [`unbox with payload-less partition ${partition} is invalid — use tag.test`] : [];
  if (!tag || (payload === "ref" ? REFERENCES.has(tag.kind) : tag.kind === payload)) return [];
  return [`${kind} tag ${tag.kind} is inconsistent with partition ${partition} (payload kind ${payload})`];
}

/** A number of arguments. */
export function countProblems(kind: string, name: string, count: number): string[] {
  return Number.isInteger(count) && count >= 0 ? [] : [`${kind} ${name} must be a non-negative integer, got ${count}`];
}

/**
 * (#8348) Only the `externref` view that a native frame holds becomes the reference again. (#9045) A reference to a
 * sealed instance is one already, and this only proves it more exactly.
 */
export function fromExternrefProblems(
  { value, resultType }: IrInstrOf<"coerce.from_externref">,
  typeOf: ReadonlyMap<IrValueId, IrType>,
): string[] {
  const operand = typeOf.get(value);
  const from = operand && asVal(operand)?.kind;
  const problems: string[] = [];
  if (from && from !== "externref" && !isInstanceViewed(operand))
    problems.push(`coerce.from_externref operand must be externref, got ${from}`);
  if (resultType && !isFrameViewed(resultType))
    problems.push(`coerce.from_externref to ${resultType.kind}, which has no frame view`);
  return problems;
}

/** A callable is an `externref` too. The proof that an ordinary Get gave one is the keyed result's. */
export function toExternrefProblems(
  { value, result, resultType, isKnownCallable }: IrInstrOf<"coerce.to_externref">,
  typeOf: ReadonlyMap<IrValueId, IrType>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
): string[] {
  if (result === null || resultType === null) return [];
  if (resultType.kind !== "callable") {
    const to = asVal(resultType)?.kind;
    return to && to !== "externref"
      ? [`coerce.to_externref resultType must be externref or a callable, got ${to}`]
      : [];
  }
  const input = typeOf.get(value);
  const isFunction = input?.kind === "closure" || input?.kind === "callable";
  if (isFunction && closureSignatureEquals(input.signature, resultType.signature)) return [];
  const isExternal = input?.kind === "val" && !input.typeRef && input.val.kind === "externref";
  if (isExternal && (isKnownCallable || isOrdinaryGet(definitions.get(value)))) return [];
  return ["callable projection requires an exact closure/callable signature or ordinary Get result proof"];
}

const isOrdinaryGet = (instr: IrInstr | undefined): boolean =>
  instr?.kind === "call" &&
  instr.args.length === 3 &&
  instr.target.binding.kind === "intrinsic" &&
  instr.target.binding.symbol === "js.object.get";
