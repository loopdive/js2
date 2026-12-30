// Times a Python file beside it as a native program and prints what scripts/python-import/itself.py prints for CPython.
import { run } from "./program.py";

/** Read for every round, so that no optimizer can calculate one result for all rounds. */
const round = (): number => run(Number(process.argv[2]));

function time(rounds: number): number {
  const before = performance.now();
  for (let i = 0; i < rounds; i++) round();
  return performance.now() - before;
}

console.log(round());
// The first result comes out when the program ends, so its time is taken from a program that ends there.
if (process.argv[3] === "once") process.exit(0);
let rounds = 1;
while (time(rounds) < 40) rounds *= 2;
let best = time(rounds);
for (let i = 1; i < 5; i++) best = Math.min(best, time(rounds));
console.log((best * 1000) / rounds);
