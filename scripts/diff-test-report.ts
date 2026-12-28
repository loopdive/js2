// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The baseline refresh runs Node's type stripper in a checkout without dependencies.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const CORPUS_DIR = resolve(ROOT, "tests/differential/corpus");

export function corpusFiles(): string[] {
  return readdirSync(CORPUS_DIR, { recursive: true })
    .filter((name) => name.endsWith(".js") && statSync(resolve(CORPUS_DIR, name)).isFile())
    .map((name) => name.replaceAll("\\", "/"))
    .sort();
}

const outcomes = ["match", "mismatch", "compile_error", "runtime_error", "v8_error", "malformed_wasm"] as const;
export type Outcome = (typeof outcomes)[number];
export type FileResult = { file: string; outcome: Outcome; error?: string; match?: boolean };

export interface Report extends Partial<Record<Outcome, number>> {
  generatedAt?: string;
  total: number;
  match: number;
  mismatch: number;
  results: FileResult[];
}

// A baseline describes a past checkout. Only fresh measurements must name exactly
// the files in this checkout, including programs added since the last baseline.
export function readReport(rel: string, kind: "current" | "baseline" = "current"): Report {
  try {
    const report: Report = JSON.parse(readFileSync(resolve(ROOT, rel), "utf8"));
    if (!Array.isArray(report.results) || !report.results.length || report.total !== report.results.length) {
      throw new Error("expected a nonempty results array of the declared length");
    }
    const seen = new Set<string>();
    const counts = new Map<Outcome, number>();
    for (const { file, outcome, match } of report.results) {
      if (typeof file !== "string" || !file.trim() || !outcomes.includes(outcome)) {
        throw new Error(`invalid file or outcome: ${file} (${outcome})`);
      }
      if (seen.has(file)) throw new Error(`duplicate result: ${file}`);
      if (match !== undefined && match !== (outcome === "match")) throw new Error(`contradictory match flag: ${file}`);
      seen.add(file);
      counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
    }
    for (const outcome of outcomes) {
      // Projected baselines store just the match and mismatch totals.
      if (outcome !== "match" && outcome !== "mismatch" && !(outcome in report)) continue;
      if (report[outcome] !== (counts.get(outcome) ?? 0)) throw new Error(`incorrect ${outcome} count`);
    }
    if (kind === "current") {
      for (const file of corpusFiles()) {
        if (!seen.delete(file)) throw new Error(`missing result: ${file}`);
      }
      if (seen.size) throw new Error(`result outside corpus: ${seen.values().next().value}`);
    }
    return report;
  } catch (error) {
    console.error(`Invalid ${rel}: ${(error as Error).message}`);
    process.exit(2);
  }
}
