// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function P(n: number) {
  this.pos = n;
  if (n > 100) { this.rare = n * 2; }
}
P.prototype.get = function () { return this.pos; };
P.prototype.tag = function (v: number) { this.label = v; return this; };
export function test(): number {
  const p: any = new P(41);
  let acc = p.get() + 1;                       // 42 — guaranteed field via method
  acc += p.rare === undefined ? 100 : 0;       // 142 — unset presence-tracked field
  acc += "rare" in p ? 0 : 1000;               // 1142 — presence via \`in\`
  p.tag(7);
  acc += p.label;                              // 1149 — flow-grown field round-trip
  let keys = 0;
  for (const k in p) { keys++; }               // pos + label (no __pad*, no rare)
  acc += keys * 10;
  acc += (p instanceof P) ? 100000 : 0;
  return acc;
}
`,
];

describe("#3927: fnctor pad probe", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
