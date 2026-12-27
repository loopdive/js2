// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";

export const irValidationAnalysisReceiptPath = "tests/helpers/ir-validation-analysis-relocation.json";
export const irValidationAnalysisSha256 = (source: string | Uint8Array): string =>
  createHash("sha256").update(source).digest("hex");
export const irValidationAnalysisGitBlob = (source: string | Uint8Array): string =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(source)}\0`)
    .update(source)
    .digest("hex");

interface Pin {
  readonly bytes: number;
  readonly sha256: string;
  readonly gitBlob: string;
}
interface Declaration extends Pin {
  readonly path: string;
  readonly kind: string;
  readonly name: string;
  readonly occurrence: number;
  readonly ordinal: number;
  readonly startByte: number;
  readonly statementStartByte: number;
  readonly endByte: number;
}
interface ImportToken extends Pin {
  readonly ordinal: number;
  readonly qualifier: string | null;
  readonly module: string;
  readonly startByte: number;
  readonly endByte: number;
}
interface Transfer {
  readonly id: number;
  readonly before: Declaration;
  readonly current: Declaration;
  readonly inlineImports: readonly { readonly before: ImportToken; readonly current: ImportToken }[];
}
type Piece = { readonly literal: string } | { readonly transfer: number };
interface Record extends Pin {
  readonly path: string;
  readonly declarations: readonly Declaration[];
  readonly recipe: readonly Piece[];
}
export interface IrValidationAnalysisRelocationReceipt {
  readonly schema: number;
  readonly kind: string;
  readonly base: string;
  readonly freezeManifestSha256: string;
  readonly candidateProvenance: string;
  readonly canonicalDeclarationCount: number;
  readonly retainedWrapperNames: readonly string[];
  readonly inlineTypeImportChangeCount: number;
  readonly originals: readonly Record[];
  readonly current: readonly Record[];
  readonly transfers: readonly Transfer[];
}

function fail(detail: string): never {
  throw new Error(`validation analysis relocation: ${detail}`);
}
/** Component diagnostic only; readers always supply pins from the fixed authenticated receipt. */
export function assertIrValidationAnalysisSource(source: string | Uint8Array, expected: Pin, label: string): void {
  if (Buffer.byteLength(source) !== expected.bytes || irValidationAnalysisSha256(source) !== expected.sha256)
    fail(`complete SHA256/length mismatch: ${label}`);
  if (irValidationAnalysisGitBlob(source) !== expected.gitBlob) fail(`complete Git blob mismatch: ${label}`);
}
