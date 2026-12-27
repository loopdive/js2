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

/** Timing output must contain one positive, finite measurement per build. */
export function validTimes(times, count) {
  return (
    Array.isArray(times) && times.length === count && Array.from(times).every((ms) => Number.isFinite(ms) && ms > 0)
  );
}

/** Measure until the program is cleared or has used up its rounds. */
export async function measureRounds(measure) {
  const rounds = [];
  while (rounds.length < MIN_ROUNDS || (rounds.length < MAX_ROUNDS && slowdown(rounds) > LIMIT))
    rounds.push(await measure(rounds.length));
  return rounds;
}

function outcome({ identical, rounds, broken }) {
  if (broken !== undefined) return "broken";
  if (identical === true) return "identical";
  if (
    !Array.isArray(rounds) ||
    rounds.length < MIN_ROUNDS ||
    !Array.from(rounds).every((round) => validTimes(round, 2))
  )
    return "unavailable";
  return slowdown(rounds) > LIMIT ? "regressed" : "timed";
}

const loss = (status) => status === "regressed" || status === "broken";

/** An allowance accepts a loss. It can never supply missing evidence. */
export function judge(result, allowed) {
  const status = outcome(result);
  return loss(status) && allowed.has(result.name) ? "allowed" : status;
}

const ALLOWANCE = /^(\S+)\s*#\s*\S/;

/** The names in `speed-regression-allow:` entries of the form `<program> # <why>`. An entry without a reason counts for nothing. */
export const allowedPrograms = (entries) =>
  new Set([...entries].flatMap((entry) => ALLOWANCE.exec(entry.trim())?.[1] ?? []));

const milliseconds = (value) => `${value.toPrecision(3)} ms`;

function describe({ rounds, broken, unavailable }, status) {
  if (status === "broken") return ["", "", `does not run any more: ${broken}`];
  if (status === "identical") return ["", "", "same code"];
  if (status === "unavailable") return ["", "", unavailable ?? "missing or invalid timings"];
  const [base, head] = [0, 1].map((build) => milliseconds(fastest(rounds, build)));
  const factor = slowdown(rounds);
  const change = factor > 1 ? `${factor.toFixed(2)} times as long` : `${(1 / factor).toFixed(2)} times as fast`;
  return [base, head, change];
}

/** Every requested program has a row, even when a source or base was unavailable. */
export function report(results, allowed, expected = results) {
  const received = new Map(results.map((result) => [result.name, result]));
  const names = { timed: [], identical: [], unavailable: [], regressed: [], broken: [], allowed: [] };
  const failed = [];
  const rows = expected.map(({ name }) => {
    const result = received.get(name) ?? { name, unavailable: "no result" };
    const verdict = judge(result, allowed);
    const status = verdict === "allowed" ? outcome(result) : verdict;
    names[status].push(result.name);
    if (verdict === "allowed") names.allowed.push(result.name);
    else if (loss(status)) failed.push(result.name);
    return [result.name, ...describe(result, status), verdict];
  });
  const timed = names.timed.length + names.regressed.length;
  const coverage = timed + names.identical.length;
  const incomplete = names.unavailable.length > 0 || !rows.length;
  const summary = [
    `Expected ${rows.length}`,
    `timed ${timed}`,
    `identical ${names.identical.length}`,
    `unavailable ${names.unavailable.length}`,
    `regressed ${names.regressed.length}`,
    `broken ${names.broken.length}`,
    `allowed ${names.allowed.length}`,
  ];
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const table = [["Program", "Before", "After", "Change", "Verdict"], Array(5).fill("---"), ...rows]
    .map(line)
    .join("\n");
  return {
    text: `${table}\n\n${summary.join(", ")}.${incomplete ? " Incomplete comparison." : ""}`,
    unavailable: names.unavailable,
    failed,
    exitCode: failed.length ? 1 : incomplete && !coverage ? 2 : 0,
  };
}
