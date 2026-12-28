// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `value === "text"` compares the length of the literal, which emission knows, before it calls the string equality.
 * (#10168) `value === "c"` compares the one code unit instead, also where the value is known to be a string.
 */
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
} from "../../../runtime/wasmgc/values/string-layouts.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, LiteralStringEqualitySlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { nativeWtf16LiteralData } from "./literal-property-key.js";

type FlatTypes = ReturnType<typeof indexPhysicalTypes>["entries"];
type LiteralEqualityModule = PhysicalModuleStorage<NeutralInstr> & {
  literalStringEquality?: LiteralStringEqualitySlots;
};

const ANY: ValType = { kind: "anyref" };

function prepareLiteralEquality(mod: LiteralEqualityModule, flat: FlatTypes) {
  const equality = mod.literalStringEquality;
  if (!equality) return;
  const { string, hashedString } = equality;
  const struct = (index: number) => {
    const d = flat[index]?.definition;
    const type = d?.kind === "sub" ? d.type : d;
    if (type?.kind === "struct") return { shape: type, parent: d?.kind === "sub" ? d.superType : type.superTypeIdx };
  };
  const root = struct(string);
  const hashed = struct(hashedString);
  const native = typeof hashed?.parent === "number" ? struct(hashed.parent) : undefined;
  const length = root?.shape.fields[NATIVE_STR_FIELD_LEN];
  const offset = hashed?.shape.fields[NATIVE_STR_FIELD_OFF];
  const units = hashed?.shape.fields[NATIVE_STR_FIELD_DATA];
  if (
    native?.parent !== string ||
    hashed?.shape.fields.length !== 8 ||
    length?.type.kind !== "i32" ||
    length.mutable ||
    offset?.type.kind !== "i32" ||
    offset.mutable ||
    (units?.type.kind !== "ref" && units?.type.kind !== "ref_null") ||
    units.mutable
  )
    return;
  const data = flat[units.type.typeIdx]?.definition;
  if (data?.kind !== "array" || data.element.kind !== "i16") return;

  const strict = physicalFunctionIndex(mod, equality.strictEq);
  const equals = physicalFunctionIndex(mod, equality.equals);
  const strictSignature = flat[mod.functions[strict]!.typeIdx]?.definition;
  const equalsSignature = flat[mod.functions[equals]!.typeIdx]?.definition;
  if (
    strictSignature?.kind !== "func" ||
    strictSignature.params.length !== 2 ||
    strictSignature.params.some((t) => t.kind !== "externref" && t.kind !== "anyref") ||
    strictSignature.results.length !== 1 ||
    strictSignature.results[0]?.kind !== "i32" ||
    equalsSignature?.kind !== "func" ||
    equalsSignature.params.length !== 2 ||
    equalsSignature.params.some((t) => (t.kind !== "ref" && t.kind !== "ref_null") || t.typeIdx !== string) ||
    equalsSignature.results.length !== 1 ||
    equalsSignature.results[0]?.kind !== "i32"
  )
    return;

  const dataType = units.type.typeIdx;
  const literals = new Map<number, readonly number[] | undefined>();
  const declared = new Set([string, hashed.parent, hashedString]);
  function unitsOf(index: number) {
    if (literals.has(index)) return literals.get(index);
    const global = mod.globals[index];
    const literal =
      global && (global.type.kind === "ref" || global.type.kind === "ref_null") && declared.has(global.type.typeIdx)
        ? nativeWtf16LiteralData(global, hashedString)
        : undefined;
    const found = literal?.data.type === dataType ? literal.chars.map(({ value }) => value) : undefined;
    literals.set(index, found);
    return found;
  }
  return {
    strict,
    string,
    flatString: hashed.parent as number,
    data: dataType,
    equals,
    nonNull: equalsSignature.params.map((t) => t.kind === "ref"),
    unitsOf,
  };
}
type Plan = NonNullable<ReturnType<typeof prepareLiteralEquality>>;

/** What the helper of a literal compares: nothing but the length, one code unit, or a whole text. */
type LiteralShape = "empty" | "unit" | "text";
const HELPER_NAMES: Readonly<Record<LiteralShape, string>> = {
  empty: "__strict_eq_empty_string",
  unit: "__strict_eq_unit",
  text: "__strict_eq_string_literal",
};
const shapeOf = (length: number): LiteralShape => (length === 0 ? "empty" : length === 1 ? "unit" : "text");

const RESULT = { kind: "val", type: { kind: "i32" } } as const;
const ZERO: NeutralInstr = { op: "i32.const", value: 0 };
const get = (index: number): PlainInstr => ({ op: "local.get", index });
/** `then` where the value is a `type`, which goes to the local variable `into`, else `otherwise`. */
const whereIs = (type: number, into: number, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
  get(0),
  { op: "object.is", type },
  {
    op: "if",
    blockType: RESULT,
    then: [get(0), { op: "object.as", type }, { op: "local.set", index: into }, ...then],
    else: otherwise,
  },
];

/** The value is the first parameter, the literal the second, and its length, or its one unit, the third. */
function literalEqualityBody(plan: Plan, shape: LiteralShape): NeutralInstr[] {
  const { string, flatString, data } = plan;
  const field = (local: number, type: number, index: number): NeutralInstr[] => [
    get(local),
    { op: "record.get", type, field: index },
  ];
  const lengthOf = (local: number, type: number) => field(local, type, NATIVE_STR_FIELD_LEN);
  if (shape === "empty") return whereIs(string, 1, [...lengthOf(1, string), { op: "i32.eqz" }], [ZERO]);
  const [anyText, flatText] = [3, 4];
  const typed = (local: number, argument: number): NeutralInstr[] =>
    plan.nonNull[argument] ? [get(local), { op: "object.non_null" }] : [get(local)];
  const byCall = whereIs(
    string,
    anyText,
    [
      ...lengthOf(anyText, string),
      shape === "unit" ? { op: "i32.const", value: 1 } : get(2),
      { op: "i32.eq" },
      {
        op: "if",
        blockType: RESULT,
        then: [...typed(anyText, 0), ...typed(1, 1), { op: "call", funcIdx: plan.equals }],
        else: [ZERO],
      },
    ],
    [ZERO],
  );
  if (shape === "text") return byCall;
  const unit: NeutralInstr[] = [
    ...field(flatText, flatString, NATIVE_STR_FIELD_DATA),
    ...field(flatText, flatString, NATIVE_STR_FIELD_OFF),
    { op: "sequence.get_unsigned", type: data },
    get(2),
    { op: "i32.eq" },
  ];
  const oneUnit: NeutralInstr[] = [
    ...lengthOf(flatText, flatString),
    { op: "i32.const", value: 1 },
    { op: "i32.eq" },
    { op: "if", blockType: RESULT, then: unit, else: [ZERO] },
  ];
  return whereIs(flatString, flatText, oneUnit, byCall);
}

/**
 * `fuse` writes an equality whose right operand is a literal as a call of a helper of its own, and answers whether it
 * did. The equality of two strings compares lengths itself, so it stays for a whole text. The helpers and their types
 * belong behind those of the module.
 */
export function literalEqualities(mod: LiteralEqualityModule, flat: FlatTypes) {
  const plan = prepareLiteralEquality(mod, flat);
  if (!plan) return;
  const calls = directCallMatcher(mod);
  const types: FuncTypeDef[] = [];
  const functions: WasmFunction<NeutralInstr>[] = [];
  const helpers = new Map<LiteralShape, number>();
  const helper = (shape: LiteralShape): number => {
    const known = helpers.get(shape);
    if (known !== undefined) return known;
    const text = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
    const i32: ValType = { kind: "i32" };
    const typeIdx = flat.length + types.length;
    types.push({ kind: "func", params: shape === "empty" ? [ANY] : [ANY, text(plan.string), i32], results: [i32] });
    const target = mod.functions.length + functions.length;
    functions.push({
      name: HELPER_NAMES[shape],
      typeIdx,
      exported: false,
      locals: [
        { name: "leftString", type: text(plan.string) },
        ...(shape === "unit" ? [{ name: "flatString", type: text(plan.flatString) }] : []),
      ],
      body: literalEqualityBody(plan, shape),
    });
    helpers.set(shape, target);
    return target;
  };
  const fuse = (op: NeutralInstr, out: NeutralInstr[]): boolean => {
    const right = out.at(-1);
    if (right?.op !== "global.get") return false;
    const isStrict = calls(op, plan.strict);
    if (!isStrict && !calls(op, plan.equals)) return false;
    const units = plan.unitsOf(right.index);
    if (units === undefined) return false;
    const shape = shapeOf(units.length);
    if (shape === "text" && !isStrict) return false;
    if (shape === "empty")
      out.pop(); // The authenticated literal load has no observable effect.
    else out.push({ op: "i32.const", value: shape === "unit" ? units[0]! : units.length });
    out.push({ ...op, funcIdx: helper(shape) });
    return true;
  };
  return { types, functions, equalities: [plan.strict, plan.equals], fuse };
}
