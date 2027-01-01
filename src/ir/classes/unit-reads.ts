// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10985) The reads of one unit of a text, `text[at]`, `text.charAt(at)` and `text.substring(at, at + 1)`, which give a
 * character (`sealed-characters.ts`), and `character.charCodeAt(0)`, which needs no text.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { placeOfUnit } from "../analysis/object-flow/characters.js";
import { isOnlyNumber, isOnlyText } from "../analysis/object-flow/sealed-layouts.js";
import { i32LiteralValue } from "../analysis/i32-slots.js";
import { emitIsExactIndex } from "../arrays/array-element-lowering.js";
import { i32, I32 } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irString } from "../core/types.js";
import type { SealedCallSource } from "./sealed-calls.js";
import {
  characterOf,
  contentAt,
  contentOfShort,
  emptyAsUndefined,
  isTrueCharacter,
  unitOf,
} from "./sealed-characters.js";
import type { SealedView } from "./sealed-facts.js";
import { F64 } from "./sealed-shapes.js";
import { fromContent, numberOf, unboxed } from "./sealed-values.js";

type Way = "index" | "charAt" | "substring";

interface UnitRead {
  readonly text: ts.Expression;
  readonly place: ts.Expression;
  readonly way: Way;
}

/** The text before the dot of a call that always runs the method of the language. */
function textOfCall(
  call: ts.CallExpression,
  method: string,
  { callees, typeOf }: SealedView,
): ts.Expression | undefined {
  const callee = skipOuterExpressions(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || ts.isOptionalChain(call)) return undefined;
  const isMethod = isOnlyText(typeOf(callee.expression)) && callees.isAlways(callee, `String.prototype.${method}`);
  return isMethod ? callee.expression : undefined;
}

function unitRead(read: ts.Expression, facts: SealedView): UnitRead | undefined {
  if (facts.typeOf(read).kind !== "character") return undefined;
  if (ts.isElementAccessExpression(read)) {
    const { expression: text, argumentExpression: place } = read;
    return isOnlyText(facts.typeOf(text)) && !ts.isOptionalChain(read) ? { text, place, way: "index" } : undefined;
  }
  if (!ts.isCallExpression(read)) return undefined;
  for (const way of ["charAt", "substring"] as const) {
    const place = placeOfUnit(read, way);
    const text = place && textOfCall(read, way, facts);
    if (text) return { text, place, way };
  }
  return undefined;
}

/** The i32 at which the text has the unit, if any: -1 where `place`, which has no fraction for `substring`, is none. */
function indexOf(builder: IrFunctionBuilder, place: IrValueId, way: Way): IrValueId {
  const index = builder.emitUnary("i32.trunc_sat_f64_s", place, I32);
  // (§22.1.3.1) NaN and what is above -1 mean the first unit.
  if (way === "charAt") return index;
  return builder.emitSelect(emitIsExactIndex(index, place, builder), index, i32(builder, -1), I32);
}

/** The character that `read` gives, where it reads one unit of a text. */
export function readUnit(
  read: ts.Expression,
  builder: IrFunctionBuilder,
  facts: SealedView,
  source: Pick<SealedCallSource, "value">,
): IrValueId | undefined {
  const unit = unitRead(read, facts);
  const placeType = unit && facts.typeOf(unit.place);
  if (!placeType || !isOnlyNumber(placeType)) return undefined;
  const { way } = unit;
  const text = unboxed(builder, source.value(unit.text), irString);
  const place = numberOf(builder, source.value(unit.place), false);
  const index = placeType.kind === "int32" ? builder.int32s.emit(place) : indexOf(builder, place, way);
  const content = contentAt(builder, text, index);
  if (way !== "index") return fromContent(builder, content, { kind: "character", type: I32, absent: "never" });
  return fromContent(builder, emptyAsUndefined(builder, content), {
    kind: "character",
    type: I32,
    absent: "undefined",
  });
}

/** The number of the only unit of a character, `character.charCodeAt(0)`. */
export function readCodeOfCharacter(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  facts: SealedView,
  source: Pick<SealedCallSource, "value">,
): IrValueId | undefined {
  const [place, ...others] = call.arguments;
  if (!place || others.length > 0 || i32LiteralValue(place) !== 0) return undefined;
  const text = textOfCall(call, "charCodeAt", facts);
  if (!text || facts.typeOf(text).kind !== "character") return undefined;
  const value = source.value(text);
  const character = characterOf(builder, value) ?? {
    content: contentOfShort(builder, unboxed(builder, value, irString)),
    absent: "never",
  };
  return builder.emitIfElseValue(
    isTrueCharacter(builder, character),
    () => builder.emitUnary("f64.convert_i32_s", unitOf(builder, character.content), F64),
    () => builder.emitConst({ kind: "f64", value: Number.NaN }, F64),
    F64,
  );
}
