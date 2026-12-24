// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The figures of a corpus run, from its rows. Pure. */
import { gapKind } from "../ir-census/gap-kind.mjs";

export interface Call {
  readonly call: string;
  readonly ok: boolean;
  /** How the call ended without a result: a thrown value, a trap or an abort. */
  readonly stopped?: string;
  readonly expected?: string;
  readonly got?: string;
}

/** A package's row; one lost to a timeout or a crash has a `status` and no calls. */
export interface Row {
  readonly file: string;
  readonly compileMs?: number;
  readonly refusal?: { readonly detail: string; readonly file?: string; readonly line?: number };
  readonly calls?: readonly Call[];
  readonly status?: string;
  readonly error?: string;
}

const passes = ({ calls }: Row): boolean => calls !== undefined && calls.every(({ ok }) => ok);

/** The first reason a package is not right. */
function reasonOf(row: Row): string {
  if (row.refusal) return `refused: ${gapKind(row.refusal.detail)}`;
  const failed = row.calls?.find(({ ok }) => !ok);
  if (!failed) return `${row.status}: ${row.error}`;
  return failed.stopped === undefined ? "wrong answer" : gapKind(failed.stopped);
}

export function renderSummary(rows: readonly Row[]): string {
  const calls = rows.flatMap((row) => row.calls ?? []);
  const reasons = new Map<string, string[]>();
  for (const row of rows.filter((candidate) => !passes(candidate)))
    reasons.set(reasonOf(row), [...(reasons.get(reasonOf(row)) ?? []), row.file]);
  return [
    `packages with every call right: ${rows.filter(passes).length}/${rows.length}`,
    `calls right:                    ${calls.filter(({ ok }) => ok).length}/${calls.length}`,
    "",
    ...[...reasons]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([reason, names]) => `${String(names.length).padStart(4)}  ${reason}\n      ${names.join(", ")}`),
  ].join("\n");
}

/** The calls that `before` gets right and `after` does not. */
export function lostCalls(before: readonly Row[], after: readonly Row[]): string[] {
  const rightIn = (rows: readonly Row[]) =>
    rows.flatMap((row) => (row.calls ?? []).filter(({ ok }) => ok).map(({ call }) => `${row.file}: ${call}`));
  const measured = new Set(after.map(({ file }) => file));
  const right = new Set(rightIn(after));
  return rightIn(before.filter(({ file }) => measured.has(file))).filter((call) => !right.has(call));
}
