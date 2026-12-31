// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10053) Checks an instruction against the row of its operation, and against the rules that no row can say. */
import { fieldOf, rowOf, valuesOf, type OperationRow } from "../core/instruction-fields.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { TagDomain } from "../core/tag-domain.js";
import type { IrType } from "../core/types.js";
import {
  boxProblems,
  countProblems,
  fromExternrefProblems,
  tagProblems,
  toExternrefProblems,
} from "./dynamic-verification.js";
import { aggregateProblems, classCallProblems, fnctorProblems } from "./object-verification.js";
import { verifyIrIntrinsicInstruction } from "./intrinsic-verification.js";
import { stringRepeatProblems } from "./string-repeat-verification.js";
import { describeKind } from "./value-kinds.js";
import { choiceProblems, constantProblems, operatorProblems, switchProblems } from "./value-verification.js";
import { vectorProblems } from "./vector-verification.js";
import { memoryProblems } from "./verify-memory.js";

interface KnownValues {
  readonly typeOf: ReadonlyMap<IrValueId, IrType>;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  readonly numSlots: number;
  readonly domain: TagDomain;
}

/** The lowering emits a bare `local.get` for each of these slots, so one the function lacks is invalid Wasm. */
function slotProblems(instr: IrInstr, names: readonly string[], numSlots: number): string[] {
  const problems: string[] = [];
  for (const name of names) {
    const slot = fieldOf<number>(instr, name);
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= numSlots)
      problems.push(`${instr.kind} ${name} ${slot} out of bounds (function has ${numSlots} slots)`);
  }
  return problems;
}

const NONE: readonly string[] = [];

/**
 * Any other kind without a rule of its own does not compile below. The rules of `global.*`, `call`, `br.label` and
 * `loop.param` in `verify.ts` look at the whole function, that of `early.return` at its result. Nobody checks that the slots
 * exist which the catch clause of `try` and the delegation of `gen.yield` name.
 */
type RowSaysAll =
  | `${"global" | "slot" | "refcell" | "extern"}.${string}`
  | `object.${"get" | "set" | "temporary"}`
  | `closure.${"cap" | "call"}`
  | `class.${"get" | "set" | "instanceof" | "static_call" | "super_call"}`
  | `string.${"const" | "concat" | "eq" | "len" | "char_at" | "char_code_at"}`
  | `memory.${"bulk" | "grow"}`
  | `forof.${"string" | "iter"}`
  | `${"while" | "for"}.loop`
  | `${"iter" | "gen" | "async"}.${string}`
  | "call"
  | "raw.wasm"
  | "loop.param"
  | "br.label"
  | "if.stmt"
  | "labeled.block"
  | "early.return"
  | "throw"
  | "try"
  | "await"
  | `dyn.${"truthy" | "undefined" | "typeof" | "to_string" | "json_stringify" | "object_tag" | "string_carrier"}`
  | `dyn.${"construct" | "current_this" | "global_object" | "instanceof" | "own_property" | "to_number" | "eq"}`
  | `dyn.${"member_get" | "member_set"}`;

function ownProblems(instr: IrInstr, { typeOf, definitions, domain }: KnownValues): readonly string[] {
  switch (instr.kind) {
    case "const":
      return constantProblems(instr);
    case "binary":
    case "unary":
      return operatorProblems(instr, typeOf);
    case "intrinsic":
      return verifyIrIntrinsicInstruction(instr, typeOf);
    case "if":
    case "select":
      return choiceProblems(instr, typeOf);
    case "switch":
      return switchProblems(instr, typeOf);
    case "box":
      return boxProblems(instr, typeOf);
    case "unbox":
    case "tag.test":
      return tagProblems(instr, typeOf, domain);
    case "dyn.arguments_length":
      return countProblems(instr.kind, "formals", instr.formals);
    case "dyn.publish_argc":
      return countProblems(instr.kind, "count", instr.count);
    case "dyn.instanceof_fn":
      return instr.target.binding.kind === "unit"
        ? NONE
        : [`dyn.instanceof_fn target must be an exact source unit, got ${instr.target.binding.kind}`];
    case "coerce.to_externref":
      return toExternrefProblems(instr, typeOf, definitions);
    case "coerce.from_externref":
      return fromExternrefProblems(instr, typeOf);
    case "object.new":
    case "closure.new":
    case "class.new":
    case "class.super_init":
      return aggregateProblems(instr, typeOf);
    case "class.call":
      return classCallProblems(instr, typeOf);
    case "fnctor.new":
    case "fnctor.get":
      return fnctorProblems(instr, typeOf);
    case "string.repeat":
      return stringRepeatProblems(instr, definitions);
    case "memory.load":
    case "memory.store":
      return memoryProblems(instr, typeOf);
    case "vec.len":
    case "vec.get":
    case "vec.set":
    case "vec.set_length":
    case "vec.new_fixed":
    case "buffer.value":
    case "buffer.get":
    case "buffer.set":
    case "buffer.fill":
    case "buffer.copy":
    case "buffer.matches":
    case "forof.vec":
      return vectorProblems(instr, typeOf);
    default:
      instr.kind satisfies RowSaysAll;
      return NONE;
  }
}

function resultProblems({ kind, result, resultType }: IrInstr, wanted: OperationRow["result"]): readonly string[] {
  if (wanted === undefined) return NONE;
  if (wanted === "none") return result === null && resultType === null ? NONE : [`${kind} must not produce a value`];
  const type = resultType ? describeKind(resultType) : "none";
  return type === wanted ? NONE : [`${kind} resultType must be ${wanted}, got ${type}`];
}

/** Hands each problem to `report`. The type of an operand that is not known is none. */
export function checkOperation(instr: IrInstr, known: KnownValues, report: (problem: string) => void): void {
  const { operands, result, slotFields } = rowOf(instr.kind);
  for (const { name, type: wanted } of operands) {
    if (!wanted) continue;
    for (const value of valuesOf(instr, name)) {
      const type = known.typeOf.get(value);
      if (type && describeKind(type) !== wanted)
        report(`${instr.kind} ${name} must be ${wanted}, got ${describeKind(type)}`);
    }
  }
  resultProblems(instr, result).forEach(report);
  if (slotFields.length > 0) slotProblems(instr, slotFields, known.numSlots).forEach(report);
  ownProblems(instr, known).forEach(report);
}
