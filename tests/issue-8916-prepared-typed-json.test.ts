// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8916, #8999) JSON read and written through declared types on the Prepared path, which compiles the JavaScript a
// typed module denotes (`stripTypes`): a declared type changes no value.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compilePreparedBenchmark, stripTypes } from "../src/benchmarks/prepared-compile.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const PROGRAM = `
interface Line { id: string; qty: number; note?: string | null }
interface Order { lines: Line[]; customer: { name: string } }
const line = JSON.parse('{"id":"ab","qty":3}') as Line;
console.log(String([line.qty, line.id.length, line.note === undefined]));
const order: Order = JSON.parse('{"lines":[{"id":"x","qty":3},{"id":"y","qty":1,"note":null}],"customer":{"name":"Bob"}}');
console.log(String([order.lines.filter((l: Line) => l.qty > 2).length, order.customer.name.toUpperCase()]));
let total = 0;
for (const { qty } of order.lines) total += qty;
console.log(String([total, order.lines.map((l) => l.id).join("+"), order.lines[1]!.note === null]));
line.qty += 1.5;
console.log(JSON.stringify(line));
function local(): string { const made: Line = { id: "z", qty: 5 }; return JSON.stringify(made); }
const made: Line = { id: "z", qty: 6 };
const lines: Line[] = []; lines.push(made);
const wrapped = (p: Line): string => JSON.stringify({ p });
class Counter { x = 3 }
console.log([local(), JSON.stringify(made), JSON.stringify(lines), wrapped(made), JSON.stringify(new Counter())].join(" "));
`;

it.each(["standalone", "linear"] as const)(
  "prints what node prints on %s",
  async (target) => {
    const module = stripTypes(PROGRAM);
    const lines: string[] = [];
    runInNewContext(module, { console: { log: (text: string) => lines.push(`${text}\n`) } });
    await yieldToRpc();
    const build = await compilePreparedBenchmark({ files: { "main.mjs": module }, entry: "main.mjs" }, { target });
    if (!build.ok) throw new Error(build.error);
    expect(lines).toHaveLength(5);
    expect(printedBy(build.binary)).toBe(lines.join(""));
  },
  240_000,
);
