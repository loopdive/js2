// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { RE_FLAG_D, type CompiledRegExpLiteralTable } from "../runtime/contracts/regexp-bytecode.js";
import type { CompiledRegex } from "./bytecode.js";
import { escapeRegExpPattern } from "./source.js";
import { compileStaticRegExpPair } from "./static-pair.js";

export interface RegExpLiteralPair {
  readonly pattern: string;
  readonly flags: string;
}

/**
 * `[count, (group, length, chars…)*]`, and (#8847) under `d`, whose indices are named too, the place of each numbered
 * group's name in the table, 0 for none.
 */
function captureNameTable({ groupNames, nameOfGroup, nGroups, flags }: CompiledRegex): number[] {
  const table = [groupNames.size];
  const places = new Map<string | undefined, number>();
  for (const [name, group] of groupNames) {
    places.set(name, table.length);
    table.push(group, name.length);
    for (let i = 0; i < name.length; i++) table.push(name.charCodeAt(i));
  }
  if (groupNames.size > 0 && (flags & RE_FLAG_D) !== 0)
    for (let group = 1; group < nGroups; group++) table.push(places.get(nameOfGroup.get(group)) ?? 0);
  return table;
}

/** Compile each pattern once per set of flags, whose order says nothing, and keep the first occurrence order. */
export function compileRegExpLiteralTable(
  pairs: readonly RegExpLiteralPair[],
): CompiledRegExpLiteralTable | { readonly kind: "unsupported"; readonly occurrence: number; readonly detail: string } {
  const indexes = new Map<string, number>();
  const rows = [];
  const selectors: number[] = [];
  for (const [occurrence, { pattern, flags }] of pairs.entries()) {
    const key = JSON.stringify([pattern, [...flags].sort()]);
    const existing = indexes.get(key);
    if (existing !== undefined) {
      selectors.push(existing);
      continue;
    }
    const compiled = compileStaticRegExpPair(pattern, flags);
    if ("refusal" in compiled) return { kind: "unsupported" as const, occurrence, detail: compiled.refusal };
    const { flags: bits, prog, classTable, nGroups, nScratch } = compiled.program;
    const captureNames = captureNameTable(compiled.program);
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
