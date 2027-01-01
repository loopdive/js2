// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { returnNumberCarriers } from "../../../runtime/wasmgc/values/number-bodies.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import {
  type Packed,
  packFunction,
  type PackedFunction,
  type PackedStorage,
} from "../../../wasm/physical/packed-code.js";
import { calleeIn } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { localGet as get, i32Const as bit } from "../../../runtime/wasmgc/values/emit-idioms.js";

export interface NativeNumberSlots {
  readonly methodIdentity?: {
    readonly strictEq: number;
    readonly getters: ReadonlySet<number>;
  };
  readonly isNumber: number;
  readonly boxNumber?: number;
  readonly toBoolean?: number;
  readonly unboxNumber: number;
  readonly boxedNumber: number;
  /** The code unit of a text at an index, as an f64 that is NaN beyond its ends. */
  readonly codeUnitAt?: number;
  readonly primitiveTests: readonly number[];
}

// Only the standalone presentation can establish these native identities.
// Keep them independent of whether the program selected any object access.
const slotsByTypes = new WeakMap<readonly TypeDef[], NativeNumberSlots>();

export const registeredNumberSlots = (types: readonly TypeDef[]) => slotsByTypes.get(types);

export function registerNumberSlots(types: readonly TypeDef[], slots: NativeNumberSlots): void {
  slotsByTypes.set(types, slots);
}

export function copyNumberSlots(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = slotsByTypes.get(original);
  if (slots) registerNumberSlots(copy, slots);
}

/** Classify the immutable carrier without running coercion. The payload is
 * meaningful only on a hit. It preserves NaN, infinities and the sign of zero. */
function projectionBody(box: number): NeutralInstr[] {
  return [...returnNumberCarriers(box, () => [get(0)], "projection"), bit(0), { op: "f64.const", value: 0 }];
}

/** What a program makes of a code unit: a value, or an integer that is 0 beyond the ends of the text. */
type CodeUnitUse = "box" | "integer";

/** `body` of the read of a code unit, with `found` and `missing` in place of its two f64 results. */
function atLeaves(
  body: readonly NeutralInstr[],
  result: ValType,
  found: readonly NeutralInstr[],
  missing: readonly NeutralInstr[],
): NeutralInstr[] {
  const last = body.at(-1);
  if (last?.op === "f64.convert_i32_u") return [...body.slice(0, -1), ...found];
  if (last?.op === "f64.const") return [...body.slice(0, -1), ...missing];
  if (last?.op !== "if") throw new Error("The read of a code unit ends in an unknown way");
  const arm = (ops: readonly NeutralInstr[]) => atLeaves(ops, result, found, missing);
  return [
    ...body.slice(0, -1),
    { ...last, blockType: { kind: "val", type: result }, then: arm(last.then), else: arm(last.else!) },
  ];
}

/**
 * What a step has to know about Numbers and the helpers that it can ask for. A predicate that
 * takes the end of a list is false behind it.
 */
export function numericProjection<M extends PhysicalModuleStorage<NeutralInstr>>(
  original: Pick<PackedStorage, "types">,
  closed: Packed<M>,
) {
  const slots = slotsByTypes.get(original.types);
  if (!slots || closed.imports.length) return;
  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index: number) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const sole = (types: readonly ValType[]) => (types.length === 1 ? types[0]?.kind : undefined);
  const unary = (index: number | undefined, input: ValType["kind"], result: ValType["kind"]) => {
    const type = index === undefined ? undefined : signature(index);
    return type && sole(type.params) === input && sole(type.results) === result ? type : undefined;
  };
  const box = entries[slots.boxedNumber]?.definition;
  const primitive = new Set([slots.isNumber, ...slots.primitiveTests]);
  if (
    box?.kind !== "struct" ||
    box.fields.length !== 1 ||
    box.fields[0]?.type.kind !== "f64" ||
    box.fields[0].mutable ||
    !unary(slots.unboxNumber, "anyref", "f64") ||
    ![...primitive].every((index) => unary(index, "anyref", "i32"))
  )
    return;

  const { code } = closed;
  const callee = calleeIn(closed);
  const names = (row: number, ...targets: (number | undefined)[]) => {
    const target = callee(row);
    return target !== undefined && targets.includes(target);
  };
  const calls = (target: number | undefined) => (row: number, end: number) =>
    target !== undefined && row < end && callee(row) === target;
  const { boxNumber, toBoolean } = slots;
  const boxer = unary(boxNumber, "f64", "anyref");
  const canBox = boxNumber !== undefined && !!boxer;
  const truth = unary(toBoolean, "anyref", "i32") && toBoolean;
  const helpers: WasmFunction<NeutralInstr>[] = [];
  const types: FuncTypeDef[] = [];
  function helper(name: string, type: FuncTypeDef, body: NeutralInstr[], locals: LocalDef[] = []) {
    const index = closed.functions.length + helpers.length;
    helpers.push({ name, typeIdx: entries.length + types.length, exported: false, locals, body });
    types.push(type);
    return index;
  }
  let projection: number | undefined;
  let signedBox: number | undefined;
  const isNumber = calls(slots.isNumber);
  const isUnbox = calls(slots.unboxNumber);
  const isPrimitiveTest = (row: number) => code.is(row, "object.is_null") || names(row, ...primitive);
  const codeUnits = new Map<CodeUnitUse, number>();
  return {
    signature,
    canBox,
    isNumber,
    isUnbox,
    isPrimitiveTest,
    returnNumber: (local: number, read: "number" | "quiet") =>
      returnNumberCarriers(slots.boxedNumber, () => [get(local)], read),
    /** Whether a body can test a value for being a Number or box one. */
    testsOrBoxes: code.holding((row) => names(row, slots.isNumber, boxNumber)),
    /** Whether a body can turn a value or a code unit into an f64, or an integer into one and back. */
    readsNumbers: code.holding(
      (row) => code.is(row, "f64.convert_i32_s") || names(row, slots.unboxNumber, slots.codeUnitAt),
    ),
    isCodeUnitAt: (row: number) => names(row, slots.codeUnitAt),
    /** The read of a code unit that answers what `use` makes of the f64. */
    codeUnitAs(use: CodeUnitUse): NeutralInstr {
      let index = codeUnits.get(use);
      if (index === undefined) {
        const read = closed.functions[slots.codeUnitAt!]!;
        const result = use === "box" ? boxer!.results[0]! : ({ kind: "i32" } as const);
        const params = signature(slots.codeUnitAt!)!.params;
        const missing: NeutralInstr[] =
          use === "box"
            ? [
                { op: "f64.const", value: Number.NaN },
                { op: "call", funcIdx: boxNumber! },
              ]
            : [bit(0)];
        const found: NeutralInstr[] = use === "box" ? [{ op: "integer.box" }] : [];
        const body = atLeaves(code.unpack(read.list, new Map()) as NeutralInstr[], result, found, missing);
        index = helper("__code_unit_" + use, { kind: "func", params, results: [result] }, body, read.locals);
        codeUnits.set(use, index);
      }
      return { op: "call", funcIdx: index };
    },
    /** Model the closed primitive guard used by ToNumber. The only bypassed
     * instructions are primitive tests on one local and a numeric unbox. The
     * fallback must contain no labels targeting an outer block, since it moves
     * under one additional if. Its calls and writes run in their original order. */
    conversion(start: number, end: number, local: number) {
      let row = start,
        tests = 0,
        number = false;
      while (row + 1 < end && code.is(row, "local.get", local) && isPrimitiveTest(row + 1)) {
        if (tests && (row + 2 >= end || !code.is(row + 2, "i32.or"))) break;
        number ||= isNumber(row + 1, end);
        row += tests ? 3 : 2;
        tests++;
      }
      const part = number && row < end ? code.part(row) : undefined;
      if (part?.op !== "if" || part.blockType.kind !== "val" || part.blockType.type.kind !== "f64") return;
      const [then, otherwise] = code.nestedIn(row);
      const unbox = code.start(then!);
      if (
        code.end(then!) - unbox !== 2 ||
        !code.is(unbox, "local.get", local) ||
        !isUnbox(unbox + 1, code.end(then!)) ||
        otherwise === undefined ||
        !code.rowsOf(otherwise).every((at) => ["local.get", "local.set", "call"].includes(code.name(at)))
      )
        return;
      return { row, blockType: part.blockType, tests };
    },
    isTruth: calls(truth),
    isBox: calls(boxer && boxNumber),
    boxSignedI32: (): NeutralInstr => {
      if (!canBox) throw new Error("Missing native Number boxer");
      const result = boxer.results[0]!;
      signedBox ??= helper("__box_signed_i32", { kind: "func", params: [{ kind: "i32" }], results: [result] }, [
        get(0),
        bit(0x40000000),
        { op: "i32.add" },
        bit(-0x80000000),
        { op: "i32.lt_u" },
        {
          op: "if",
          blockType: { kind: "val", type: result },
          then: [get(0), { op: "integer.box" }],
          else: [get(0), { op: "f64.convert_i32_s" }, { op: "call", funcIdx: boxNumber }],
        },
      ]);
      return { op: "call", funcIdx: signedBox };
    },
    test: (): PlainInstr => ({ op: "call", funcIdx: slots.isNumber }),
    projector: () => projection,
    project: (): NeutralInstr => {
      projection ??= helper(
        "__project_number",
        { kind: "func", params: [{ kind: "anyref" }], results: [{ kind: "i32" }, { kind: "f64" }] },
        projectionBody(slots.boxedNumber),
      );
      return { op: "call", funcIdx: projection };
    },
    finish(functions: PackedFunction[]): Packed<M> {
      if (!helpers.length) return { ...closed, functions };
      const added = helpers.map((fn) => packFunction(code, fn));
      return { ...closed, functions: [...functions, ...added], types: [...closed.types, ...types] };
    },
  };
}

export type NumericProjection = NonNullable<ReturnType<typeof numericProjection>>;
