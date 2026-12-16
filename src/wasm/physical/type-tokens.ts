// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Name-independent structural tokens of physical type definitions, for questions of isorecursive type identity:
// the shared runtime rec-group hash (src/emit/canonical-recgroup.ts) and which types one `ref.test` covers.
import type { ValType } from "../model/instructions.js";
import type { FieldDef, TypeDef } from "../model/module-records.js";

/** A flat type table member (no nested `rec` wrappers). */
export type FlatTypeDef = Exclude<TypeDef, { kind: "rec" }>;

/**
 * How a token names a referenced type: `localOf` maps an absolute index to its 0-based position in the group being
 * tokenized (undefined outside it); `outside` names a type outside the group. The default `x` is an opaque marker,
 * so the group's own token does not depend on where its neighbours sit.
 */
export interface TypeTokenScope {
  readonly localOf: (absIdx: number) => number | undefined;
  readonly outside?: (absIdx: number) => string;
}

function referenceToken(absIdx: number, scope: TypeTokenScope): string {
  const local = scope.localOf(absIdx);
  return local !== undefined ? `r${local}` : (scope.outside?.(absIdx) ?? "x");
}

function valTypeToken(t: ValType, scope: TypeTokenScope): string {
  switch (t.kind) {
    case "ref":
    case "ref_null":
      return `${t.kind === "ref_null" ? "n" : ""}${referenceToken(t.typeIdx, scope)}`;
    case "i32":
      return t.boolean ? "i32b" : "i32";
    case "i64":
      return t.bigint ? "i64big" : "i64";
    default:
      return t.kind;
  }
}

function fieldToken(f: FieldDef, scope: TypeTokenScope): string {
  return `${f.mutable ? "m" : ""}${valTypeToken(f.type, scope)}`;
}

function supertypeToken(absIdx: number, final: boolean | undefined, scope: TypeTokenScope): string {
  return `sub ${referenceToken(absIdx, scope)}${final ? "!" : ""} `;
}

/** Structural token for a single (already-unwrapped) type def, relative to its group. */
export function structuralToken(t: FlatTypeDef, scope: TypeTokenScope): string {
  switch (t.kind) {
    case "func": {
      const p = t.params.map((v) => valTypeToken(v, scope)).join(",");
      const r = t.results.map((v) => valTypeToken(v, scope)).join(",");
      return `func(${p})->(${r})`;
    }
    case "struct": {
      const sup =
        t.superTypeIdx !== undefined && t.superTypeIdx >= 0
          ? supertypeToken(t.superTypeIdx, t.final, scope)
          : // An omitted superTypeIdx emits a plain (implicitly final) struct,
            // even if unused final metadata is present. Explicit roots follow
            // the subtype header's finality, just like the binary parser.
            t.superTypeIdx !== undefined && !t.final
            ? "open "
            : "";
      const fields = t.fields.map((f) => fieldToken(f, scope)).join(";");
      return `${sup}struct{${fields}}`;
    }
    case "array":
      return `array<${t.mutable ? "m" : ""}${valTypeToken(t.element, scope)}>`;
    case "sub": {
      const sup =
        t.superType !== null
          ? supertypeToken(t.superType, t.final, scope)
          : // A final parentless subtype has the same binary meaning as its
            // plain composite type; only a nonfinal root needs a token prefix.
            t.final
            ? ""
            : "open ";
      return `${sup}${structuralToken(t.type, scope)}`;
    }
  }
}
