// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9322) What the speed guard concludes from its measurements.

/** A program that takes this many times as long stops the merge. How it was chosen: plan/issues/9322-*.md. */
export const LIMIT = 1.25;

/**
 * Each round is a fresh process: about one in four runs the very same code up to 1.5 times as long from start to end,
 * so a build is judged by its fastest round. Two rounds clear a program; a suspicious one gets more chances.
 */
export const MIN_ROUNDS = 2;
export const MAX_ROUNDS = 6;

const fastest = (rounds, build) => Math.min(...rounds.map((round) => round[build]));

/** How many times as long the new build takes. A round is `[base, head]` in milliseconds. */
export const slowdown = (rounds) => fastest(rounds, 1) / fastest(rounds, 0);

/** Measure until the program is cleared or has used up its rounds. */
export async function measureRounds(measure) {
  const rounds = [];
  while (rounds.length < MIN_ROUNDS || (rounds.length < MAX_ROUNDS && slowdown(rounds) > LIMIT))
    rounds.push(await measure(rounds.length));
  return rounds;
}

/** `allowed` holds the program names the PR accepts a loss for. */
export function judge({ name, rounds, broken }, allowed) {
  const lost = broken !== undefined || (rounds !== undefined && slowdown(rounds) > LIMIT);
  if (!lost) return "ok";
  return allowed.has(name) ? "allowed" : "failed";
}

const ALLOWANCE = /^(\S+)\s*#\s*\S/;

/** The names in `speed-regression-allow:` entries of the form `<program> # <why>`. An entry without a reason counts for nothing. */
export const allowedPrograms = (entries) =>
  new Set([...entries].flatMap((entry) => ALLOWANCE.exec(entry.trim())?.[1] ?? []));

const milliseconds = (value) => `${value.toPrecision(3)} ms`;

function describe({ rounds, broken, note }) {
  if (broken !== undefined) return ["", "", `does not run any more: ${broken}`];
  if (!rounds) return ["", "", note];
  const [base, head] = [0, 1].map((build) => milliseconds(fastest(rounds, build)));
  const factor = slowdown(rounds);
  const change = factor > 1 ? `${factor.toFixed(2)} times as long` : `${(1 / factor).toFixed(2)} times as fast`;
  return [base, head, change];
}

/** A Markdown table with one row per program. */
export function report(results, allowed) {
  const rows = results.map((result) => [result.name, ...describe(result), judge(result, allowed)]);
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return [["Program", "Before", "After", "Change", "Verdict"], Array(5).fill("---"), ...rows].map(line).join("\n");
}
