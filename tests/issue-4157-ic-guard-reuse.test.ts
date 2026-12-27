// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
class Mono { mv: string; nv: number; m3: string; constructor(v: string) { this.mv = v; this.nv = 5; this.m3 = "z"; } }
class Alt { mv: string; nv: number; a3: string; a4: string; constructor(v: string) { this.mv = v; this.nv = 9; this.a3 = "p"; this.a4 = "q"; } }

function code(v: any): number {
  if (v === undefined) return 1;
  if (v === null) return 2;
  if (typeof v === "boolean") return v ? 3 : 4;
  if (typeof v === "function") return 6;
  if (typeof v === "string") return 10 + (v as string).length * 3 + (v as string).charCodeAt(0) % 17;
  if (typeof v === "number") return 100 + (v as number);
  return 7;
}
function mix(acc: number, v: any): number { return (acc * 1009 + code(v)) % 1000000007; }

export function run(): number {
  var acc = 0;
  var mono: any = new Mono("aa");
  var alt: any = new Alt("bb");

  // Straight line, one receiver: a leader and two followers.
  acc = mix(acc, mono.mv);
  acc = mix(acc, mono.nv);
  acc = mix(acc, mono.m3);

  // A reassignment between the reads must break the chain.
  var r: any = mono;
  acc = mix(acc, r.mv);
  r = alt;
  acc = mix(acc, r.mv);
  acc = mix(acc, r.nv);

  // A nested arm inherits the guard from the array that dominates it.
  acc = mix(acc, mono.nv);
  if (acc > 0) { acc = mix(acc, mono.mv); acc = mix(acc, mono.m3); }

  // The CAST is cached, not the value: an in-place slot update stays visible.
  acc = mix(acc, mono.nv);
  mono.nv = 41;
  acc = mix(acc, mono.nv);
  return acc;
}

/** Leader before the loop, follower inside it, receiver swapped mid-body. */
export function loopHoist(n: number): number {
  var acc = 0;
  var mono: any = new Mono("aa");
  var alt: any = new Alt("bb");
  var r: any = mono;
  acc = mix(acc, r.mv);
  for (var i = 0; i < n; i++) {
    acc = mix(acc, r.nv);
    acc = mix(acc, r.mv);
    r = alt;
  }
  return acc;
}

/** Leader before the try, follower in the catch, receiver swapped in between. */
export function tryReassign(): number {
  var acc = 0;
  var mono: any = new Mono("aa");
  var alt: any = new Alt("bb");
  var r: any = mono;
  acc = mix(acc, r.mv);
  try {
    r = alt;
    throw "boom";
  } catch (e) {
    acc = mix(acc, r.nv);
    acc = mix(acc, r.mv);
  }
  return acc;
}
`,
];

describe("#4157 cross-IC guard reuse", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source, 5, 2, 3);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
