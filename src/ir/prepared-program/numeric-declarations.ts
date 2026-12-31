// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Only the call proof, without the file flow and its closure records.
// The numeric producer independently checks all bodies and their editable operands.
import type { ProvenDeclaration } from "../../shared/proven-types.js";
import { ts } from "../../ts-api.js";

// Inference covers the signatures. Presentation must separately confirm that
// the complete declaration set has ordinary number slots, without hidden
// arguments or additional units. Only a later, checked replay uses that fact.
interface NumberProof {
  readonly sources: readonly ts.SourceFile[];
  readonly restored: boolean;
  presented: boolean;
}
const provenGraphs = new WeakMap<ts.SourceFile, NumberProof>();

/** Never persist declaration identities. The fresh checker needs nodes from its own parse. */
export function numberDeclarations(sources: readonly ts.SourceFile[], restoredEntry?: ts.SourceFile) {
  const declarations: ProvenDeclaration[] = [];
  for (const source of sources) {
    for (const statement of source.statements) {
      if (!ts.isFunctionDeclaration(statement)) continue;
      if (statement.type) return;
      declarations.push({ declaration: statement, type: "number" });
      for (const parameter of statement.parameters) {
        if (parameter.type) return;
        declarations.push({ declaration: parameter, type: "number" });
      }
    }
  }
  if (restoredEntry) provenGraphs.set(restoredEntry, { sources, restored: true, presented: true });
  return declarations;
}

/** Record only an exact cover of all top-level signatures, before withDeclaredTypes adds annotations. */
export function rememberNumbers(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  proven: readonly ProvenDeclaration[],
) {
  if (!proven.length || proven.some(({ type }) => type !== "number")) return;
  const all = numberDeclarations(sources);
  if (!all || all.length !== proven.length) return;
  const numbers = new Set(proven.map(({ declaration }) => declaration));
  if (all.every(({ declaration }) => numbers.has(declaration)))
    provenGraphs.set(entry, { sources, restored: false, presented: false });
}

export function numberProof(sources: readonly ts.SourceFile[], entry: ts.SourceFile) {
  const proof = provenGraphs.get(entry);
  if (proof?.sources.length === sources.length && sources.every((source, i) => proof.sources[i] === source))
    return proof;
}
