// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6677 — which General_Category span table a legacy compile links into the
 * run-time RegExp compiler (`propertySpans`, see
 * src/runtime/wasmgc/values/regexp-pattern-compiler/unicode.ts).
 *
 * The table is enumerated from the host `RegExp` at compile time, so it is
 * compile-time data handed to the generated runtime, and it is linked only
 * when a source file can spell a property escape at all.
 */
import type * as ts from "typescript";
import type { CodegenContext } from "../context/types.js";
import { enumerateClassRanges } from "../../regexp-compiler/unicode.js";
import { GENERAL_CATEGORY_LEAF_NAMES } from "../../runtime/wasmgc/values/regexp-pattern-compiler/unicode.js";

let spanTable: number[] | null = null;
/** The General_Category partition as `start << 5 | category`, sorted. */
function generalCategorySpans(): number[] {
  if (spanTable !== null) return spanTable;
  const spans: Array<[number, number]> = [];
  GENERAL_CATEGORY_LEAF_NAMES.forEach((short, index) => {
    for (const [lo] of enumerateClassRanges(`\\p{${short}}`, "u")) spans.push([lo, index]);
  });
  spans.sort((a, b) => a[0] - b[0]);
  spanTable = spans.map(([lo, cat]) => (lo << 5) | cat);
  return spanTable;
}

const propertySourceCtx = new WeakMap<CodegenContext, boolean>();
/**
 * Record whether a source file can spell a property escape (`\p{` / `\P{`,
 * in a literal, a string, or a template). Only then is the span table linked.
 */
export function noteRegexPropertySource(ctx: CodegenContext, sf: ts.SourceFile): void {
  if (propertySourceCtx.get(ctx) === true) return;
  const text = sf.text;
  if (/\\[pP]\{/.test(text)) propertySourceCtx.set(ctx, true);
}

/** The span table this compile links, or `null` when no source can spell `\p{`. */
export function regexPropertySpans(ctx: CodegenContext): readonly number[] | null {
  return propertySourceCtx.get(ctx) === true ? generalCategorySpans() : null;
}
