// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The value operand of `JSON.stringify`, normalised into the native codec's `anyref` ABI (#2166, #1599, #5269, #7862).
 * The codec reads `$Object`, `$ObjVec` and boxed primitives; the closed carriers the compiler picks for literals,
 * variable-bound object literals and tuples are opened into those here, so the call-site dispatcher
 * (`call-namespace-static.ts`) only chooses a route.
 */
import { ts } from "../../ts-api.js";
import type { TypeFact } from "../../checker/oracle.js";
import type { FieldDef, ValType } from "../../ir/types.js";
import { tupleStructFields } from "../array/tuple-array-carrier.js";
import { reportError } from "../context/errors.js";
import { allocLocal } from "../context/locals.js";
import type { CodegenContext, FunctionContext } from "../context/types.js";
import { jsonIsPrimitive } from "../json-stringify-carriers.js";
import { compileObjectLiteralAsExternref, materializeStructAsDynamicObject } from "../literals.js";
import { ensureObjectRuntime, ensureObjVecBuilders } from "../object-runtime.js";
import { coerceType, compileExpression, skipTransparentExpressions } from "../shared.js";
import { collectInstrs } from "../statements/shared.js";

/**
 * Materialize a syntactic array literal as the existing standalone `$ObjVec`
 * carrier consumed by the native JSON codec. Ordinary array lowering chooses a
 * closed typed vec from the literal's first element; that is the right general
 * representation, but `__json_stringify_value` deliberately consumes the
 * universal `$ObjVec` graph used by JSON.parse/object-runtime. Keep this
 * normalization local to JSON.stringify rather than adding another array
 * representation or teaching the codec every typed-vec element ABI.
 */
function emitJsonArrayLiteralAsObjVec(
  ctx: CodegenContext,
  fctx: FunctionContext,
  literal: ts.ArrayLiteralExpression,
): void {
  const { newIdx, pushIdx } = ensureObjVecBuilders(ctx);
  const vecLocal = allocLocal(fctx, `__json_vec_${fctx.locals.length}`, { kind: "externref" });
  fctx.body.push({ op: "call", funcIdx: newIdx }, { op: "local.set", index: vecLocal });

  for (const element of literal.elements) {
    fctx.body.push({ op: "local.get", index: vecLocal });
    if (ts.isOmittedExpression(element)) {
      // Array holes stringify as null. A null externref is the codec's
      // undefined/hole carrier for an array element.
      fctx.body.push({ op: "ref.null.extern" });
    } else if (ts.isArrayLiteralExpression(element) && !element.elements.some(ts.isSpreadElement)) {
      emitJsonArrayLiteralAsObjVec(ctx, fctx, element);
    } else if (ts.isObjectLiteralExpression(element) && isPlainJsonCodecObjectLiteral(element)) {
      ensureObjectRuntime(ctx);
      coerceJsonCodecElement(ctx, fctx, compileObjectLiteralAsExternref(ctx, fctx, element));
    } else {
      coerceJsonCodecElement(ctx, fctx, compileJsonCodecOperand(ctx, fctx, element, { kind: "externref" }));
    }
    fctx.body.push({ op: "call", funcIdx: pushIdx });
  }

  fctx.body.push({ op: "local.get", index: vecLocal });
}

/**
 * (#7862) A TS tuple lowers to a closed `__tuple_N` struct, which the codec's value ladder has no arm for: open it
 * into the same `$ObjVec` an array literal becomes. Takes the tuple ref from the stack, leaves an externref.
 */
function emitTupleStructAsObjVec(ctx: CodegenContext, fctx: FunctionContext, { typeIdx, fields }: TupleStruct): void {
  const { newIdx, pushIdx } = ensureObjVecBuilders(ctx);
  const tupleLocal = allocLocal(fctx, `__json_tuple_${fctx.locals.length}`, { kind: "ref_null", typeIdx });
  const vecLocal = allocLocal(fctx, `__json_vec_${fctx.locals.length}`, { kind: "externref" });
  fctx.body.push({ op: "local.set", index: tupleLocal });
  const build = collectInstrs(fctx, () => {
    fctx.body.push({ op: "call", funcIdx: newIdx }, { op: "local.set", index: vecLocal });
    fields.forEach((field, fieldIdx) => {
      fctx.body.push(
        { op: "local.get", index: vecLocal },
        { op: "local.get", index: tupleLocal },
        { op: "struct.get", typeIdx, fieldIdx },
      );
      coerceJsonCodecElement(ctx, fctx, field.type);
      fctx.body.push({ op: "call", funcIdx: pushIdx });
    });
    fctx.body.push({ op: "local.get", index: vecLocal });
  });
  fctx.body.push(
    { op: "local.get", index: tupleLocal },
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [{ op: "ref.null.extern" }],
      else: build,
    },
  );
}

/**
 * Compile a value for the codec. A tuple-typed operand takes the tuple arm only when every slot holds a value the
 * arm or the generic codec serialises exactly as JSON.stringify does (`tupleArmReads`) and the compiled value is a
 * closed `__tuple_N` struct. Anything else is refused, as #1599 refused every tuple. The operand is compiled without
 * `hint`, which would widen the struct to an opaque ref, and into a detached body, so a refusal leaves no operand on
 * the stack (#3725).
 */
function compileJsonCodecOperand(
  ctx: CodegenContext,
  fctx: FunctionContext,
  operand: ts.Expression,
  hint: ValType,
): ValType | null {
  const fact = ctx.oracle.typeFactOf(operand);
  if (fact.kind !== "tuple") return compileExpression(ctx, fctx, operand, hint);
  if (!tupleArmReads(fact)) return refuseTupleOperand(ctx, operand);
  let compiled = null as ValType | null;
  const instrs = collectInstrs(fctx, () => {
    compiled = compileExpression(ctx, fctx, operand);
  });
  const tuple = compiled === null ? null : tupleStructOf(ctx, compiled);
  if (tuple === null) return refuseTupleOperand(ctx, operand);
  fctx.body.push(...instrs);
  emitTupleStructAsObjVec(ctx, fctx, tuple);
  return { kind: "externref" };
}

function refuseTupleOperand(ctx: CodegenContext, operand: ts.Expression): null {
  reportJsonProviderRefusal(
    ctx,
    operand,
    "stringify",
    "A tuple is serialised only when it is stored as a closed tuple with no optional or rest element, and its " +
      "elements are numbers, strings, booleans, null, undefined, arrays of the first three, number/string unions, or such " +
      "tuples (#7862).",
  );
  return null;
}

/** A fixed-length tuple whose elements are tuples the arm opens in turn, or values `codecReadsExactly`. */
function tupleArmReads(fact: TypeFact & { kind: "tuple" }): boolean {
  return fact.fixedLength && fact.elements.every((e) => (e.kind === "tuple" ? tupleArmReads(e) : codecReadsExactly(e)));
}

/**
 * The element values the tuple arm reads exactly as JSON.stringify does: a `number`, `string`, `boolean`, `null` or
 * `undefined`, an
 * array of the first three, or a `number`/`string` union, optionally with `null`. Everything else is refused, as #1599
 * refused every tuple: the struct stores some kinds lossily (`boolean | undefined` and `void` read back as `false`
 * and `0`, a `symbol[]` element as its id), the codec misreads builtins and nested tuples, `bigint` must throw, and an
 * object or untyped value could hold a tuple.
 */
function codecReadsExactly(fact: TypeFact): boolean {
  switch (fact.kind) {
    case "number":
    case "string":
    case "boolean":
    case "null":
    case "undefined":
      return true;
    case "array":
      return fact.element.kind === "number" || fact.element.kind === "string" || fact.element.kind === "boolean";
    case "union":
      return !fact.undefinable && fact.parts.every((part) => part.kind === "number" || part.kind === "string");
    default:
      return false;
  }
}

/**
 * (#1599) Refuse a `JSON.<method>` shape the native codec cannot serialise correctly. (#3725) STICKY: a bare
 * `return null` is indistinguishable from an ordinary probe miss at `compileExpression`'s rollback, which once turned
 * this refusal into a clean module that trapped on every call.
 */
export function reportJsonProviderRefusal(ctx: CodegenContext, node: ts.Node, method: string, reason: string): void {
  reportError(
    ctx,
    node,
    `Codegen error: JSON.${method} of this value is not yet supported by the native JSON provider (#1599). ${reason}`,
    "error",
    { sticky: true },
  );
}

interface TupleStruct {
  readonly typeIdx: number;
  readonly fields: readonly FieldDef[];
}

function tupleStructOf(ctx: CodegenContext, type: ValType): TupleStruct | null {
  if (type.kind !== "ref" && type.kind !== "ref_null") return null;
  const fields = tupleStructFields(ctx, type.typeIdx);
  return fields === null ? null : { typeIdx: type.typeIdx, fields };
}

/** Convert the element of `type` on the stack to the codec's externref element ABI; a failed compile pushes null. */
function coerceJsonCodecElement(ctx: CodegenContext, fctx: FunctionContext, type: ValType | null): void {
  if (type === null) {
    fctx.body.push({ op: "ref.null.extern" });
    return;
  }
  const tuple = tupleStructOf(ctx, type);
  if (tuple !== null) emitTupleStructAsObjVec(ctx, fctx, tuple);
  else if (type.kind !== "externref") coerceType(ctx, fctx, type, { kind: "externref" });
}

export function isPlainJsonCodecObjectLiteral(literal: ts.ObjectLiteralExpression): boolean {
  return literal.properties.every((property) => {
    if (ts.isShorthandPropertyAssignment(property)) return true;
    if (!ts.isPropertyAssignment(property)) return false;
    return (
      ts.isIdentifier(property.name) ||
      ts.isStringLiteral(property.name) ||
      ts.isNoSubstitutionTemplateLiteral(property.name) ||
      ts.isNumericLiteral(property.name)
    );
  });
}

/**
 * (#5269 F3) Is this closed-struct initializer FLAT — is every property's VALUE
 * something the shallow materializer can copy across intact?
 *
 * `materializeStructAsDynamicObject` opens the outer struct into a `$Object`,
 * but it copies each field ACROSS AS-IS (`extern.convert_any`). A nested
 * literal is its own closed struct, so the copy hands the codec a value no arm
 * recognises and `SerializeJSONObject` silently DROPS the key:
 * `var o = {a:1, b:{c:2}}; JSON.stringify(o, {})` answered `{"a":1}` where node
 * answers `{"a":1,"b":{"c":2}}` — and where the base compiler REFUSED the shape
 * outright (#1599). A wrong answer is strictly worse than a refusal.
 *
 * (#5269 R2-1) The first cut asked only about the property initializer's
 * SYNTACTIC KIND, so it saw through the BINDING (`variableInitializerOf` on the
 * `var o = …`) but not through the property VALUE. Six spellings still dropped
 * the key — a nested object reached through an identifier, a shorthand, a
 * parenthesis, a `const`/`let`, a call result, a conditional. So the test now
 * RESOLVES each value the same way the binding is resolved, and — this is the
 * load-bearing half — treats anything it cannot resolve (call result,
 * conditional, parameter, property access) as NOT flat.
 *
 * Refusing conservatively is right here: base refused ALL of these shapes, so a
 * false "not flat" costs only a refusal that already existed, while a false
 * "flat" silently loses data.
 */
export function isFlatClosedCodecLiteral(ctx: CodegenContext, literal: ts.ObjectLiteralExpression): boolean {
  const valueIsFlat = (expr: ts.Expression, depth: number): boolean => {
    // Bounded: a resolution chain this long is pathological, and refusing is
    // the safe answer anyway.
    if (depth > 4) return false;
    const value = skipTransparentExpressions(expr);
    // A literal of either kind is the original defect.
    if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) return false;
    // An identifier is flat only if what it is BOUND to is flat. An identifier
    // with no resolvable initializer (a parameter, an import, a reassigned
    // binding) is not something this can reason about — refuse.
    if (ts.isIdentifier(value)) {
      const init = ctx.oracle.variableInitializerOf(value);
      return init === undefined ? false : valueIsFlat(init, depth + 1);
    }
    // Primitives are the only values the shallow copy is known to carry.
    return (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value) ||
      ts.isNumericLiteral(value) ||
      value.kind === ts.SyntaxKind.TrueKeyword ||
      value.kind === ts.SyntaxKind.FalseKeyword ||
      value.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isPrefixUnaryExpression(value) &&
        value.operator === ts.SyntaxKind.MinusToken &&
        ts.isNumericLiteral(value.operand))
    );
  };

  return literal.properties.every((property) => {
    // `{ a: 1, c }` — the shorthand's VALUE is the binding `c` names, which is
    // exactly the spelling that slipped through before.
    if (ts.isShorthandPropertyAssignment(property)) return valueIsFlat(property.name, 0);
    if (!ts.isPropertyAssignment(property)) return false;
    return valueIsFlat(property.initializer, 0);
  });
}

/**
 * Normalize the bounded JSON.stringify value shapes into the existing codec's
 * `anyref` ABI. This keeps literal-carrier selection out of the namespace
 * dispatcher and gives compact/replacer routes one identical conversion path.
 */
export function emitJsonCodecValueAsAnyref(
  ctx: CodegenContext,
  fctx: FunctionContext,
  value: ts.Expression,
  opts?: { materializeClosedStruct?: boolean },
): boolean {
  const unwrapped = skipTransparentExpressions(value);
  let valueType: ValType | null = { kind: "externref" };
  if (ts.isArrayLiteralExpression(unwrapped) && !unwrapped.elements.some(ts.isSpreadElement)) {
    emitJsonArrayLiteralAsObjVec(ctx, fctx, unwrapped);
  } else if (ts.isObjectLiteralExpression(unwrapped) && isPlainJsonCodecObjectLiteral(unwrapped)) {
    ensureObjectRuntime(ctx);
    valueType = compileObjectLiteralAsExternref(ctx, fctx, unwrapped);
  } else {
    // (#5269 G-3) A `var o = {…}` binding lowers to a CLOSED struct, which the
    // codec's value ladder has no arm for — it serialises as the literal
    // `null`. The replacer routes reach this with the binding's identifier
    // (the static fold, which resolves the literal, is skipped whenever a
    // replacer is observable), so open the struct into a `$Object` first.
    // Narrow on purpose: only an identifier whose own initializer is a plain
    // object literal, never a vec / class instance / dynamic value.
    const closedLiteralInit =
      (opts?.materializeClosedStruct ?? false) && ts.isIdentifier(unwrapped)
        ? ctx.oracle.variableInitializerOf(unwrapped)
        : undefined;
    const closedLiteralStruct =
      closedLiteralInit !== undefined &&
      ts.isObjectLiteralExpression(closedLiteralInit) &&
      isPlainJsonCodecObjectLiteral(closedLiteralInit);
    if (closedLiteralStruct) {
      const raw = compileExpression(ctx, fctx, value);
      if (raw === null) return false;
      const mat =
        (raw.kind === "ref" || raw.kind === "ref_null") && materializeStructAsDynamicObject(ctx, fctx, raw.typeIdx);
      if (mat) {
        valueType = { kind: "externref" };
      } else {
        valueType = raw;
      }
    } else if (jsonIsPrimitive(ctx, unwrapped)) {
      valueType = compileExpression(ctx, fctx, value, { kind: "externref" });
      if (valueType !== null && valueType.kind !== "externref") {
        coerceType(ctx, fctx, valueType, { kind: "externref" });
        valueType = { kind: "externref" };
      }
    } else {
      valueType = compileJsonCodecOperand(ctx, fctx, value, { kind: "anyref" });
    }
  }
  if (valueType === null) return false;
  if (valueType.kind === "externref" || valueType.kind === "ref_extern") {
    fctx.body.push({ op: "any.convert_extern" });
  } else if (valueType.kind !== "anyref") {
    coerceType(ctx, fctx, valueType, { kind: "anyref" });
  }
  return true;
}
