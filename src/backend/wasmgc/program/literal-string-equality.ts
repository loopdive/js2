// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `value === "text"` compares the length of the literal, which emission knows, before it calls the string equality.
 * (#10168) `value === "c"` compares the one code unit instead, also where the value is known to be a string.
 */
import {
  flatStringStart,
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
} from "../../../runtime/wasmgc/values/string-layouts.js";
import { type Packed, type PackedFunction, withReplacedRows } from "../../../wasm/physical/packed-code.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, LiteralStringEqualitySlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { calleeIn, directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { nativeWtf16LiteralData } from "./literal-property-key.js";

type FlatTypes = ReturnType<typeof indexPhysicalTypes>["entries"];
type LiteralEqualityModule = PhysicalModuleStorage<NeutralInstr> & {
  literalStringEquality?: LiteralStringEqualitySlots;
};

const ANY: ValType = { kind: "anyref" };

function prepareLiteralEquality(mod: LiteralEqualityModule | Packed<LiteralEqualityModule>, flat: FlatTypes) {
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
  if (typeof hashed?.parent !== "number") return;
  const native = struct(hashed.parent);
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
  // The subtype that constructs the literal can narrow its backing. Reads of
  // an arbitrary flat operand must use the parent declaration instead.
  const backing = native.shape.fields[NATIVE_STR_FIELD_DATA]?.type;
  const flatRead =
    native.shape.fields.length === 3 &&
    (backing?.kind === "ref" || backing?.kind === "ref_null") &&
    backing.typeIdx === dataType
      ? { native: hashed.parent, nullable: backing.kind === "ref_null" }
      : undefined;
  return {
    strict,
    string,
    flatRead,
    dataType,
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

// A widened flat string may have no backing array. Resume the original
// comparison before reading any units. Only the enclosing block depth varies.
function requireBacking(local: number, type: number, depth: number): NeutralInstr[] {
  return [
    get(local),
    { op: "record.get", type, field: NATIVE_STR_FIELD_DATA },
    { op: "object.is_null" },
    { op: "br_if", depth },
  ];
}

/** Short literal exclusions can share a single flat-string guard. On an
 * unknown representation or a complete match, leave the enclosing fast
 * path. A mismatch advances to the next literal without a dynamic call. */
export function literalExclusions(mod: LiteralEqualityModule, strict: number) {
  if (!mod.literalStringEquality) return;
  const plan = prepareLiteralEquality(mod, indexPhysicalTypes(mod.types).entries);
  if (!plan?.flatRead || plan.strict !== strict) return;
  const {
    dataType,
    flatRead: { native, nullable },
  } = plan;
  return (indices: readonly number[]) => {
    const words: (readonly number[])[] = [];
    let remaining = 24;
    for (const index of indices) {
      const units = plan.unitsOf(index);
      if (!units || units.length > remaining) return;
      words.push(units);
      remaining -= units.length;
    }
    return { native, dataType, nullable, words };
  };
}

export interface LiteralExclusions {
  readonly native: number;
  readonly dataType: number;
  readonly nullable: boolean;
  readonly words: readonly (readonly number[])[];
}

export function excludeLiterals(
  plan: LiteralExclusions,
  name: number,
  params: number,
  locals: LocalDef[],
): NeutralInstr[] {
  const { native, dataType, words } = plan;
  const flat = params + locals.length;
  const length = flat + 1;
  locals.push({ name: "flat", type: { kind: "ref_null", typeIdx: native } }, { name: "length", type: { kind: "i32" } });
  const n = (value: number): PlainInstr => ({ op: "i32.const", value });
  const read = (field: number): NeutralInstr => ({ op: "record.get", type: native, field });
  const different: NeutralInstr[] = [{ op: "i32.ne" }, { op: "br_if", depth: 0 }];
  return [
    get(name),
    { op: "object.is", type: native },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
    get(name),
    { op: "object.as", type: native },
    { op: "local.tee", index: flat },
    read(NATIVE_STR_FIELD_LEN),
    { op: "local.set", index: length },
    ...(plan.nullable ? requireBacking(flat, native, 0) : []),
    ...words.map(
      (word): NeutralInstr => ({
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(length),
          n(word.length),
          ...different,
          ...word.flatMap((unit, i): NeutralInstr[] => [
            ...flatStringStart(flat, native),
            ...(i ? [n(i), { op: "i32.add" } as const] : []),
            { op: "sequence.get_unsigned", type: dataType },
            n(unit),
            ...different,
          ]),
          { op: "br", depth: 1 },
        ],
      }),
    ),
  ];
}

/** The value is the first parameter, the literal the second, and its length, or its one unit, the third. */
function literalEqualityBody(plan: Plan, shape: LiteralShape): NeutralInstr[] {
  const { string, flatRead, dataType } = plan;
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
  if (shape === "text" || !flatRead) return byCall;
  const flatString = flatRead.native;
  const unit: NeutralInstr[] = [
    ...field(flatText, flatString, NATIVE_STR_FIELD_DATA),
    ...field(flatText, flatString, NATIVE_STR_FIELD_OFF),
    { op: "sequence.get_unsigned", type: dataType },
    get(2),
    { op: "i32.eq" },
  ];
  const oneUnit: NeutralInstr[] = [
    ...lengthOf(flatText, flatString),
    { op: "i32.const", value: 1 },
    { op: "i32.eq" },
    { op: "if", blockType: RESULT, then: unit, else: [ZERO] },
  ];
  if (!flatRead.nullable) return whereIs(flatString, flatText, oneUnit, byCall);
  // A widened backing can be absent. Keep just one copy of the original
  // string comparison for that case and for non-flat strings.
  return [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        get(0),
        { op: "object.is", type: flatString },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
        get(0),
        { op: "object.as", type: flatString },
        { op: "local.set", index: flatText },
        ...requireBacking(flatText, flatString, 0),
        ...oneUnit,
        { op: "return" },
      ],
    },
    ...byCall,
  ];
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
        ...(shape === "unit" && plan.flatRead ? [{ name: "flatString", type: text(plan.flatRead.native) }] : []),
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
    if ((shape === "text" && !isStrict) || (shape === "unit" && !plan.flatRead)) return false;
    if (shape === "empty")
      out.pop(); // The authenticated literal load has no observable effect.
    else out.push({ op: "i32.const", value: shape === "unit" ? units[0]! : units.length });
    out.push({ ...op, funcIdx: helper(shape) });
    return true;
  };
  return { types, functions, equalities: [plan.strict, plan.equals], fuse };
}

/** A short literal passed just before a receiver view can specialize an
 * already folded predicate. Keep the whole method guard and its fallback,
 * and compare at the original use, after all observable property reads.
 * A private copy has just the direct calls with this immutable argument. */
export function specializeLiteralArguments<M extends LiteralEqualityModule>(
  mod: Packed<M>,
  folded: ReadonlyMap<number, number>,
  identity: number,
): Packed<M> {
  if (!folded.size || mod.imports.length || !mod.literalStringEquality) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const plan = prepareLiteralEquality(mod, types);
  if (!plan?.flatRead) return mod;
  const {
    dataType,
    unitsOf,
    flatRead: { native, nullable },
  } = plan;
  const { code } = mod;
  const callee = calleeIn(mod);
  const variants = new Map<number, Map<number, number>>();
  const extra: PackedFunction[] = [];
  const n = (value: number): NeutralInstr => ({ op: "i32.const", value });

  function variant(target: number, global: number) {
    const known = variants.get(target)?.get(global);
    if (known !== undefined) return known;
    const units = unitsOf(global);
    if (!units?.length || units.length > 8 || extra.length >= 6) return;
    const fn = mod.functions[target]!;
    const sig = types[fn.typeIdx]?.definition;
    if (
      fn.exported ||
      fn.runsLoopPasses ||
      sig?.kind !== "func" ||
      sig.results.length !== 1 ||
      sig.results[0]?.kind !== "i32"
    )
      return;
    const argument = sig.params.length - 2;
    if (sig.params[argument]?.kind !== "anyref") return;
    // Count emitted copies of shared arms. A write anywhere in this
    // function, including a tee or exceptional edge, invalidates the proof.
    const pending = [fn.list];
    let remaining = 128;
    let site: number | undefined;
    while (pending.length) {
      const list = pending.pop()!;
      const start = code.start(list);
      for (let row = start; row < code.end(list); row++) {
        if (--remaining < 0 || code.is(row, "local.set", argument) || code.is(row, "local.tee", argument)) return;
        for (const nested of code.nestedIn(row)) pending.push(nested);
        if (
          row < start + 2 ||
          !code.is(row - 1, "local.get", argument) ||
          !code.is(row - 2, "local.get") ||
          callee(row) !== identity
        )
          continue;
        if (site !== undefined) return;
        site = row;
      }
    }
    if (site === undefined) return;
    const flat = sig.params.length + fn.locals.length;
    const compare: NeutralInstr[] = [];
    for (const [i, unit] of units.entries()) {
      compare.push(...flatStringStart(flat, native));
      if (i) compare.push(n(i), { op: "i32.add" });
      compare.push({ op: "sequence.get_unsigned", type: dataType }, n(unit), { op: "i32.xor" });
      if (i) compare.push({ op: "i32.or" });
    }
    compare.push({ op: "i32.eqz" });
    const list = withReplacedRows(
      code,
      fn.list,
      () => true,
      (row, out) => {
        if (row !== site) return false;
        const original = [row - 2, row - 1, row].map((r) => code.instruction(r) as NeutralInstr);
        const left = original[0]!;
        const checkBacking = nullable ? requireBacking(flat, native, 1) : [];
        out.splice(-2, 2, {
          op: "block",
          blockType: RESULT,
          body: [
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                left,
                { op: "object.is", type: native },
                { op: "i32.eqz" },
                { op: "br_if", depth: 0 },
                left,
                { op: "object.as", type: native },
                { op: "local.tee", index: flat },
                { op: "record.get", type: native, field: NATIVE_STR_FIELD_LEN },
                n(units.length),
                { op: "i32.eq" },
                { op: "if", blockType: RESULT, then: [...checkBacking, ...compare], else: [n(0)] },
                { op: "br", depth: 1 },
              ],
            },
            ...original,
          ],
        });
        return true;
      },
    );
    const index = mod.functions.length + extra.length;
    extra.push({
      typeIdx: fn.typeIdx,
      exported: false,
      name: fn.name + "__literal_" + global,
      locals: [...fn.locals, { name: "flatArgument", type: { kind: "ref_null", typeIdx: native } }],
      list,
    });
    const row = variants.get(target) ?? new Map<number, number>();
    variants.set(target, row.set(global, index));
    return index;
  }

  // Only these two single-instruction operands may occupy the tail of the
  // argument list. Keep the original argument and view on both guard edges.
  const sought = code.holding((row) => {
    const target = callee(row);
    return target !== undefined && folded.has(target);
  });
  const functions = mod.functions.map((fn) => {
    if (!sought(fn.list)) return fn;
    const list = withReplacedRows(code, fn.list, sought, (row, out, start) => {
      if (row < start + 2 || !code.is(row - 2, "global.get") || !code.is(row - 1, "local.get")) return false;
      const target = callee(row);
      if (target === undefined || !folded.has(target)) return false;
      const copy = variant(target, code.word(row - 2, 0));
      if (copy === undefined) return false;
      out.push({ of: row, first: copy });
      return true;
    });
    return list === fn.list ? fn : { ...fn, list };
  });
  return extra.length ? { ...mod, functions: [...functions, ...extra] } : mod;
}
