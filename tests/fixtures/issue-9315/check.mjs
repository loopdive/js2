// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9315) Every expected answer in this directory is that of Endo's package ses 2.4.1 in Node 22: beside an installed ses,
// `node <program>.mjs` prints the same line as the program that js2 makes of it.
let failures = 0;
let count = 0;
/** Prints where `run` does not answer `expected`, the class of an error it throws included. */
export function check(name, expected, run) {
  let answer;
  try {
    answer = String(run());
  } catch (error) {
    answer = "threw " + error.name;
  }
  count++;
  if (answer === expected) return;
  failures++;
  console.log(name + ": " + answer + ", not " + expected);
}
/** One letter for each value: f where it is frozen. */
export const frozen = (...values) => values.map((value) => (Object.isFrozen(value) ? "f" : "-")).join("");
export const summary = () => console.log(count + " cases, " + failures + " failures");
