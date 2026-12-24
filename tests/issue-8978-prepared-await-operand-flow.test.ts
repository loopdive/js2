// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8978 — the operand of `await` is not a flow of its own: the place that takes the awaited value counts.
import { expect, it } from "vitest";

import { abortBodies, preparedOptions } from "./helpers/prepared-node-agreement.js";
import { preparedLines } from "./helpers/prepared-print-agreement.js";

const SLOW = 600_000;

it.each([
  [
    "a call the lib does not type",
    `let r = await Array.fromAsync.call({}, [1, 2]); print(r.length);
r = await Array.fromAsync.call({}, { length: 1, 0: 7 }); print(r.length + " " + r[0]);`,
    ["2", "1 7"],
  ],
  [
    "a call typed as a union with a promise",
    `let r = await Array.from.call({}, [1, 2]); r = await Array.from.call({}, [3]); print(r.length + " " + r[0]);`,
    ["1 3"],
  ],
  [
    "a variable that held a number, and a field",
    `let r = 1; r = await p; print(typeof r);
class C { x = 1; async m() { this.x = await p; print(typeof this.x); } } await new C().m();`,
    ["string", "string"],
  ],
])(
  "reassigns an awaited dynamic value: %s",
  async (_name, body, lines) => {
    expect(await preparedLines(`async function f(p) { ${body} } f("s");`)).toEqual(lines);
  },
  SLOW,
);

it(
  "still refuses an awaited dynamic value where the program types the place",
  async () => {
    const options = { ...preparedOptions(), fileName: "test.ts", skipSemanticDiagnostics: true };
    const source = `async function f(p: any) { const r: number = await p; console.log(r); } f("s");`;
    expect(await abortBodies(source, options)).toEqual([
      expect.stringContaining("annotated as f64 but initializer is dynamic"),
    ]);
  },
  SLOW,
);
