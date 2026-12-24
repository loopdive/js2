// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) How many types of a file are proven, as text tables.
import type { Refusal } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { type Evidence, isShownByFile, type Spot, type TypeView } from "./spots.mts";

const COLUMNS: readonly (readonly [Evidence, string])[] = [
  ["proven", "proven"],
  ["TypeScript", "TypeScript"],
  ["annotation", "annotation"],
  ["unused", "known, unused"],
  ["partly", "partly known"],
  ["open", "open"],
  ["unreached", "never reached"],
  ["source any", "any in source"],
];

const ROWS: readonly (readonly [Spot["kind"], string])[] = [
  ["parameter", "parameters"],
  ["result", "results"],
  ["variable", "variables"],
  ["expression", "expressions"],
];

export function typeStatistic({ spots, refused, layouts }: TypeView): string {
  const count = (holds: (spot: Spot) => boolean): number => spots.filter(holds).length;
  const types = ROWS.map(([kind, label]) => [
    label,
    count((spot) => spot.kind === kind),
    ...COLUMNS.map(([evidence]) => count((spot) => spot.kind === kind && spot.evidence === evidence)),
  ]);
  const alsoShown = count((spot) => spot.evidence === "TypeScript" && isShownByFile(spot));
  const lines = [table([["", "all", ...COLUMNS.map(([, label]) => label)], ...types])];
  if (alsoShown > 0)
    lines.push(`${alsoShown} of the types from TypeScript also follow from the file, without TypeScript.`);
  if (refused.size > 0) lines.push(`Functions the compiler refuses: ${refused.size}.`);
  const isRefused = (layout: (typeof layouts)[number]): layout is Refusal => "refused" in layout;
  const loose = layouts.filter(isRefused);
  if (layouts.length > 0)
    lines.push(`Constructors with fixed fields: ${layouts.length - loose.length} of ${layouts.length}.`);
  if (loose.length > 0)
    lines.push(table([["no fixed fields", "why"], ...loose.map(({ name, refused }) => [name, refused])]));
  const reasons = openReasons(spots);
  if (reasons.length > 0) lines.push(table([["why open", "names and results", "expressions"], ...reasons]));
  return `${lines.join("\n\n")}\n`;
}

/** By the kind of value an open type goes back to, the most frequent first. */
function openReasons(spots: readonly Spot[]): (string | number)[][] {
  const counts = new Map<string, [declared: number, expressions: number]>();
  for (const { kind, evidence, known } of spots) {
    if (evidence !== "open") continue;
    const { reason } = known.open!;
    const count = counts.get(reason) ?? [0, 0];
    count[kind === "expression" ? 1 : 0]++;
    counts.set(reason, count);
  }
  return [...counts].sort(([, a], [, b]) => b[0] - a[0] || b[1] - a[1]).map(([reason, count]) => [reason, ...count]);
}

function table(rows: readonly (readonly (string | number)[])[]): string {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === 0 ? String(cell).padEnd(widths[0]!) : String(cell).padStart(widths[column]!),
        )
        .join("  "),
    )
    .join("\n");
}
