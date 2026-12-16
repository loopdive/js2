// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { REGEXP_I32_ARRAY_CHUNK, type CompiledRegExpLiteralTable } from "../runtime/contracts/regexp-bytecode.js";
import { escapeRegExpPattern } from "./source.js";
import { compileStaticRegExpPair } from "./static-pair.js";

export interface RegExpLiteralPair {
  readonly pattern: string;
  readonly flags: string;
}

/** Compile each exact pair once and keep the first occurrence order. */
export function compileRegExpLiteralTable(
  pairs: readonly RegExpLiteralPair[],
): CompiledRegExpLiteralTable | { readonly kind: "unsupported"; readonly occurrence: number; readonly detail: string } {
  const indexes = new Map<string, number>();
  const rows = [];
  const selectors: number[] = [];
  for (const [occurrence, { pattern, flags }] of pairs.entries()) {
    const key = JSON.stringify([pattern, flags]);
    const existing = indexes.get(key);
    if (existing !== undefined) {
      selectors.push(existing);
      continue;
    }
    const compiled = compileStaticRegExpPair(pattern, flags);
    if ("refusal" in compiled) return { kind: "unsupported" as const, occurrence, detail: compiled.refusal };
    const { flags: bits, prog, classTable, nGroups, nScratch } = compiled.program;
    const captureNames = [compiled.program.groupNames.size];
    for (const [name, group] of compiled.program.groupNames) {
      captureNames.push(group, name.length);
      for (let i = 0; i < name.length; i++) captureNames.push(name.charCodeAt(i));
    }
    if (
      captureNames.length > REGEXP_I32_ARRAY_CHUNK ||
      prog.length > REGEXP_I32_ARRAY_CHUNK ||
      classTable.length > REGEXP_I32_ARRAY_CHUNK
    )
      return { kind: "unsupported", occurrence, detail: "RegExp literal exceeds constant-array storage" };
    const selector = rows.length;
    const source = escapeRegExpPattern(pattern);
    rows.push(
      Object.freeze({
        pattern,
        flags,
        program: Object.freeze({
          source,
          ...(source !== pattern ? { originalSource: pattern } : {}),
          flags: bits,
          prog: Object.freeze(prog),
          classTable: Object.freeze(classTable),
          ...(captureNames[0] ? { captureNames: Object.freeze(captureNames) } : {}),
          nGroups,
          nScratch,
        }),
      }),
    );
    indexes.set(key, selector);
    selectors.push(selector);
  }
  return Object.freeze({ kind: "compiled" as const, rows: Object.freeze(rows), selectors: Object.freeze(selectors) });
}
