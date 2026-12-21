// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type {
  InvocationContextSlots,
  LiteralStringEqualitySlots,
  FuncTypeDef,
  WasmFunction,
  TypeDef,
} from "../../../wasm/model/module-records.js";
import { preservesProjectedTypeIdentities } from "./canonical-gc-types.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { liftInvocationContext } from "./invocation-context.js";
import type { PropertyReadTrainingRequest } from "./property-read-profile.js";
import { profileOwnDataReads } from "./inline-own-data-read.js";
import { specializeNumberRegions } from "./number-regions.js";
import { fusePropertyReads } from "./fused-property-read.js";
import { outlineFailureArms, outlineRelationalMissArms, outlineTypeErrorThrows } from "./cold-branches.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
} from "../../../runtime/wasmgc/values/string-layouts.js";
import { nativeWtf16LiteralData } from "./literal-property-key.js";
import { fuseBoundTypeTests } from "./bound-type-tests.js";
import { projectMethodSubtypes } from "./method-subtypes.js";
import { registeredI31Difference } from "./number-projection.js";
import { applyTruthinessProfile } from "./truthiness-profile.js";
import { preparedCallTargets, preparedGuardedCallHeat } from "./call-target-profile.js";
import { carryRealmState } from "./realm-state.js";
import { carryLocalReferenceFacts } from "./local-reference-facts.js";
import { planBuiltinSingletonReads, registeredBuiltinRealm } from "./builtin-singleton-reads.js";

type ClosedProjection = PhysicalModuleStorage & {
  invocationContext?: InvocationContextSlots;
  literalStringEquality?: LiteralStringEqualitySlots;
};

/** Complete the backend-only projection before the compiler encodes its standalone module. */
export function finalizeInternalGcProgram<M extends ClosedProjection>(
  mod: M,
  profiling?: PropertyReadTrainingRequest<M>,
  compactRecordParentCache = false,
): M {
  const closed = internalGcCarriers(mod);
  if (closed === mod) return profiling ? profileOwnDataReads(mod, profiling) : mod;
  const targetProfile = preparedCallTargets(mod.types);
  const singletonReads = planBuiltinSingletonReads(mod);
  const realm = registeredBuiltinRealm(mod.types);
  const project = (module: M) => {
    const physical = fuseBoundTypeTests(projectMethodSubtypes(singletonReads?.(module) ?? module));
    return carryLocalReferenceFacts(realm ? carryRealmState(physical, realm) : physical);
  };
  const training = profiling && {
    ...profiling,
    fingerprint: (baseline: M) => profiling.fingerprint(project(baseline)),
  };
  return applyTruthinessProfile(
    mod,
    project(
      fusePropertyReads(
        mod,
        liftInvocationContext(closed, targetProfile),
        training,
        (fused, onProject) =>
          outlineRelationalMissArms(
            specializeNumberRegions(
              mod,
              outlineTypeErrorThrows(outlineFailureArms(fused), mod.invocationContext?.typeError),
              onProject,
            ),
            registeredI31Difference(mod.types),
          ),
        compactRecordParentCache,
        targetProfile,
        preparedGuardedCallHeat(mod.types),
      ),
    ),
  );
}

const ANY: ValType = { kind: "anyref" };
const scalar = (t: ValType) => ["i32", "i64", "f32", "f64"].includes(t.kind);

function prepareLiteralEquality(mod: ClosedProjection, flat: ReturnType<typeof indexPhysicalTypes>["entries"]) {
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
  const strictSignature = flat[mod.functions[strict]!.typeIdx]?.definition;
  const equalsSignature = flat[mod.functions[physicalFunctionIndex(mod, equality.equals)]!.typeIdx]?.definition;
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
  const lengths = new Map<number, number | undefined>();
  const declared = new Set([string, hashed.parent, hashedString]);
  function literalLength(index: number) {
    if (lengths.has(index)) return lengths.get(index);
    const global = mod.globals[index];
    const literal =
      global && (global.type.kind === "ref" || global.type.kind === "ref_null") && declared.has(global.type.typeIdx)
        ? nativeWtf16LiteralData(global, hashedString)
        : undefined;
    const length = literal?.data.typeIdx === dataType ? literal.data.length : undefined;
    lengths.set(index, length);
    return length;
  }
  return {
    strict,
    string,
    equals: equality.equals,
    nonNull: equalsSignature.params.map((t) => t.kind === "ref"),
    literalLength,
  };
}

function literalEqualityBody(plan: NonNullable<ReturnType<typeof prepareLiteralEquality>>, empty: boolean): Instr[] {
  const get = (index: number): Instr => ({ op: "local.get", index });
  const result = { kind: "val", type: { kind: "i32" } } as const;
  const zero: Instr = { op: "i32.const", value: 0 };
  const typed = (local: number, argument: number): Instr[] =>
    plan.nonNull[argument] ? [get(local), { op: "ref.as_non_null" }] : [get(local)];
  const compare: Instr[] = empty
    ? [{ op: "i32.eqz" }]
    : [
        get(2),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: result,
          then: [...typed(3, 0), ...typed(1, 1), { op: "call", funcIdx: plan.equals }],
          else: [zero],
        },
      ];
  return [
    get(0),
    { op: "ref.test", typeIdx: plan.string },
    {
      op: "if",
      blockType: result,
      then: [
        get(0),
        { op: "ref.cast", typeIdx: plan.string },
        ...(empty ? [] : [{ op: "local.tee", index: 3 } as const]),
        { op: "struct.get", typeIdx: plan.string, fieldIdx: NATIVE_STR_FIELD_LEN },
        ...compare,
      ],
      else: [zero],
    },
  ];
}

/** Project a closed Prepared Standalone module's extern carrier onto the GC hierarchy at emission.
 * The embedding only handles numbers or memory. An internal, unexported exception tag cannot be
 * supplied to Exception.getArg outside the module. Imported/exported tags and reference boundaries
 * keep the original model. Preserve producer-owned instructions and sharing between nested bodies.
 */
export function internalGcCarriers<M extends ClosedProjection>(mod: M): M {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref"))
    return mod;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = new Set<number>();
  const addressTaken = new Set<number>();
  const addr = (index: number) => addressTaken.add(mod.functions[physicalFunctionIndex(mod, index)]!.typeIdx);
  for (const { desc } of mod.exports) {
    switch (desc.kind) {
      case "memory":
        break;
      case "global":
        if (!scalar(mod.globals[desc.index]!.type)) return mod;
        break;
      case "func": {
        const index = mod.functions[physicalFunctionIndex(mod, desc.index)]!.typeIdx;
        const d = flat[index]!.definition,
          t = d.kind === "sub" ? d.type : d;
        if (t.kind !== "func" || !t.params.every(scalar) || !t.results.every(scalar)) return mod;
        publicTypes.add(index);
        break;
      }
      default:
        return mod;
    }
  }

  let eligible = true,
    conversions = 0;
  const value = (t: ValType): ValType => {
    if (t.kind === "ref_extern" || ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)) eligible = false; // Preserve non-null extern signatures.
    return t.kind === "externref" ? ANY : t;
  };
  const definition = (t: TypeDef): TypeDef => {
    switch (t.kind) {
      case "func":
        return { ...t, params: t.params.map(value), results: t.results.map(value) };
      case "array":
        return { ...t, element: value(t.element) };
      case "struct":
        return { ...t, fields: t.fields.map((f) => ({ ...f, type: value(f.type) })) };
      case "sub":
        return { ...t, type: definition(t.type) as typeof t.type };
      case "rec":
        return { ...t, types: t.types.map(definition) };
    }
  };
  const types = mod.types.map(definition);
  if (!eligible) return mod;
  const boolean = mod.invocationContext?.booleanDemand;
  const calls = directCallMatcher(mod);
  const check = boolean && physicalFunctionIndex(mod, boolean.check);
  const box = boolean && physicalFunctionIndex(mod, boolean.box);
  const literalEquality = prepareLiteralEquality(mod, flat);
  const helperTypes: FuncTypeDef[] = [];
  const helpers: WasmFunction[] = [];
  const literalHelpers = new Map<boolean, number>();
  function literalHelper(empty: boolean) {
    const existing = literalHelpers.get(empty);
    if (existing !== undefined) return existing;
    const string: ValType = { kind: "ref_null", typeIdx: literalEquality!.string };
    const i32: ValType = { kind: "i32" };
    const typeIdx = flat.length + helperTypes.length;
    helperTypes.push({ kind: "func", params: empty ? [ANY] : [ANY, string, i32], results: [i32] });
    const target = mod.functions.length + helpers.length;
    helpers.push({
      name: empty ? "__strict_eq_empty_string" : "__strict_eq_string_literal",
      typeIdx,
      exported: false,
      locals: empty ? [] : [{ name: "leftString", type: string }],
      body: literalEqualityBody(literalEquality!, empty),
    });
    literalHelpers.set(empty, target);
    return target;
  }
  const memo = new WeakMap<Instr[], Instr[]>();
  function body(ops: Instr[]): Instr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: Instr[] = [];
    memo.set(ops, out);
    for (let op of ops) {
      if (op.op === "extern.convert_any" || op.op === "any.convert_extern") {
        conversions++;
        continue;
      }
      if ("blockType" in op && op.blockType.kind === "val")
        op = { ...op, blockType: { kind: "val", type: value(op.blockType.type) } };
      switch (op.op) {
        case "block":
        case "loop":
        case "try_table":
          op = { ...op, body: body(op.body) };
          break;
        case "if":
          op = { ...op, then: body(op.then), ...(op.else && { else: body(op.else) }) };
          break;
        case "try":
          op = {
            ...op,
            body: body(op.body),
            catches: op.catches.map((c) => ({ ...c, body: body(c.body) })),
            ...(op.catchAll && { catchAll: body(op.catchAll) }),
          };
          break;
        case "ref.func":
          addr(op.funcIdx);
          break;
        case "ref.null.extern":
          // eqref is a subtype of anyref and has the same null value; the model has a
          // dedicated ref.null.eq instruction with both binary and text encodings.
          op = { op: "ref.null.eq", sourcePos: op.sourcePos };
          break;
        case "ref.null":
          if (op.typeIdx === -17) op = { op: "ref.null.eq", sourcePos: op.sourcePos };
          else if (op.typeIdx === -14) op = { ...op, typeIdx: -15 };
          break;
        case "ref.cast":
        case "ref.cast_null":
        case "ref.test":
          // Signed Wasm abstract heap codes: extern -> any, noextern -> none.
          if (op.typeIdx === -17 || op.typeIdx === -14) op = { ...op, typeIdx: op.typeIdx - 1 };
          break;
      }
      // The interned box is only consumed here. Its i32 input can be any
      // value, while the result of ToBoolean is always canonical 0 or 1.
      if (op.op === "call" && check !== undefined && box !== undefined && calls(op, check) && calls(out.at(-1), box)) {
        const boxed = out.pop()!;
        out.push({ op: "i32.eqz", sourcePos: boxed.sourcePos }, { op: "i32.eqz", sourcePos: op.sourcePos });
      } else if (op.op === "call" && literalEquality && calls(op, literalEquality.strict)) {
        const right = out.at(-1);
        const length = right?.op === "global.get" ? literalEquality.literalLength(right.index) : undefined;
        if (length === undefined) out.push(op);
        else {
          if (length === 0)
            out.pop(); // The authenticated literal load has no observable effect.
          else out.push({ op: "i32.const", value: length });
          out.push({ ...op, funcIdx: literalHelper(length === 0) });
        }
      } else {
        out.push(op);
      }
    }
    return out;
  }

  const functions = mod.functions.map((f) => ({
    ...f,
    locals: f.locals.map((l) => ({ ...l, type: value(l.type) })),
    body: body(f.body),
  }));
  const globals = mod.globals.map((g) => ({ ...g, type: value(g.type), init: body(g.init) }));
  const elements = mod.elements.map((e) => {
    e.funcIndices.forEach(addr);
    return { ...e, offset: body(e.offset) };
  });
  if (!eligible || !conversions) return mod;

  if (!preservesProjectedTypeIdentities(mod.types, types, publicTypes, addressTaken)) return mod;
  return { ...mod, types: [...types, ...helperTypes], functions: [...functions, ...helpers], globals, elements };
}
