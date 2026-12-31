// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10787) What the measured compile times say, as text for a PR.

/** Two equal compilers measured up to this far apart, see plan/issues/10787-*.md. */
export const NOISE = 0.02;

const sum = (values) => values.reduce((total, value) => total + value, 0);
const ratio = (pairs) => sum(pairs.map((pair) => pair[1])) / sum(pairs.map((pair) => pair[0]));
const percent = (factor) => `${factor < 1 ? "−" : "+"}${Math.abs((factor - 1) * 100).toFixed(1)} %`;

/** Per program all its measurements. `runs` has one list per process, `[base, head]` or null per program. */
function perProgram(files, runs) {
  const rows = files.map((file, index) => ({ file, pairs: runs.map((rows) => rows[index]) }));
  return {
    measured: rows.filter(({ pairs }) => !pairs.includes(null)),
    refused: rows.filter(({ pairs }) => pairs.includes(null)),
  };
}

function headline(factor) {
  if (Math.abs(factor - 1) <= NOISE) return `**Compile time: unchanged** (${percent(factor)}, within the noise)`;
  return `**Compile time: ${percent(factor)}**`;
}

/** The factor of the whole set, undefined where nothing could be compared, and the report. */
export function report(files, runs, base) {
  const { measured, refused } = perProgram(files, runs);
  if (measured.length === 0)
    return { text: "**Compile time: not measured.** No program compiles with both compilers." };
  const factor = ratio(measured.flatMap(({ pairs }) => pairs));
  const rows = measured
    .map(({ file, pairs }) => {
      const seconds = (build) => (sum(pairs.map((pair) => pair[build])) / pairs.length / 1000).toFixed(1);
      return { factor: ratio(pairs), cells: [`\`${file}\``, seconds(0), seconds(1), percent(ratio(pairs))] };
    })
    .sort((a, b) => b.factor - a.factor)
    .map(({ cells }) => `| ${cells.join(" | ")} |`);
  const text = [
    `${headline(factor)} for ${measured.length} test262 programs, against \`${base.slice(0, 10)}\`, the commit before ` +
      `this PR in the merge queue. For information only: it holds nothing up. A longer compile makes every queue round longer.`,
    "",
    `<details><summary>Per program (CPU seconds, mean of ${runs.length}; one row alone is noisy)</summary>`,
    "",
    "| Program | Before | After | Change |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    ...refused.map(({ file }) => `- \`${file}\` does not compile with both.`),
    `Reproduce: \`npm run check:compile-time -- --base ${base.slice(0, 10)}\``,
    "</details>",
  ].join("\n");
  return { factor, text };
}
