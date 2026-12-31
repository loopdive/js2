// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
class Mono { mv: string; nv: number; constructor(v: string) { this.mv = v; this.nv = 5; } }
class Bare { other: string; ov: number; b2: string; b3: string; constructor(v: string) { this.other = v; this.ov = 6; this.b2 = "x"; this.b3 = "y"; } }
class PolyA { pv: string; qv: number; a2: string; constructor(v: string) { this.pv = v; this.qv = 31; this.a2 = "a"; } }
class PolyB { pv: string; qv: number; p2: string; p3: string; p4: string; constructor(v: string) { this.pv = v; this.qv = 32; this.p2 = "b"; this.p3 = "c"; this.p4 = "d"; } }
class Getter { hidden: number; h2: string; h3: string; h4: string; h5: string; constructor() { this.hidden = 7; this.h2 = "e"; this.h3 = "f"; this.h4 = "g"; this.h5 = "h"; } get gv(): number { return this.hidden; } }
class Meth { q1: string; q2: string; q3: string; q4: string; q5: string; q6: string; constructor() { this.q1 = "i"; this.q2 = "j"; this.q3 = "k"; this.q4 = "l"; this.q5 = "m"; this.q6 = "n"; } mm(): number { return 11; } }

function rMv(o: any): any { return o.mv; }
function rNv(o: any): any { return o.nv; }
function rOv(o: any): any { return o.ov; }
function rQv(o: any): any { return o.qv; }
function rPv(o: any): any { return o.pv; }
function rGv(o: any): any { return o.gv; }
function rMm(o: any): any { return o.mm; }
function rOther(o: any): any { return o.other; }

// Maps every observed value to a small integer. Stringifying instead would
// compare \`String(fn)\` source text, which differs between Node and the
// compiled build for reasons unrelated to this feature.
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
  var bare: any = new Bare("bb");
  var pa: any = new PolyA("cc");
  var pb: any = new PolyB("dd");
  var getter: any = new Getter();
  var meth: any = new Meth();
  var lit: any = { gv: 8, lv: 9, l3: 1, l4: 1, l5: 1, l6: 1, l7: 1 };

  // Monomorphic reference field.
  acc = mix(acc, rMv(mono));
  // Same name on a struct with no such slot: MISS -> dispatcher.
  acc = mix(acc, rMv(bare));
  // Same name on a plain hash-bag receiver: MISS -> dispatcher -> __extern_get.
  acc = mix(acc, rMv(lit));

  // Monomorphic NUMERIC fields — these also reserve the #3673 typed-f64 twin,
  // so the second read below goes through a differently-shaped inlined arm.
  acc = mix(acc, rNv(mono));
  acc = mix(acc, rNv(mono) + 1);
  acc = mix(acc, rOv(bare));

  // Polymorphic names: one receiver is candidate[0], the other is not.
  acc = mix(acc, rQv(pa));
  acc = mix(acc, rQv(pb));
  acc = mix(acc, rPv(pa));
  acc = mix(acc, rPv(pb));
  acc = mix(acc, rPv(mono));

  // Get-accessor name, also carried by a plain object literal. An inline field
  // arm here would shadow the getter.
  acc = mix(acc, rGv(getter));
  acc = mix(acc, rGv(lit));
  acc = mix(acc, rGv(mono));

  // Method value: no struct field carries the name, and the canonical singleton
  // identity must hold through the dynamic path.
  acc = mix(acc, rMm(meth));
  acc = mix(acc, rMm(meth) === meth.mm);
  acc = mix(acc, rMm(mono));

  acc = mix(acc, rOther(bare));
  acc = mix(acc, rOther(mono));

  // READ/WRITE AGREEMENT (#2674). Writing \`mv\` onto a receiver with no \`mv\`
  // slot lands in the sidecar; reading it back must see the written value, not
  // the inline guard's opinion.
  bare.mv = "zz";
  acc = mix(acc, rMv(bare));
  lit.mv = "qq";
  acc = mix(acc, rMv(lit));
  // ...and an in-place update of a REAL slot must stay visible through the
  // guard, which is why the arm reads the slot instead of caching a value.
  mono.mv = "ww";
  acc = mix(acc, rMv(mono));
  mono.nv = 41;
  acc = mix(acc, rNv(mono));
  acc = mix(acc, rNv(mono) + 1);

  return acc;
}

/** The speculation-MISS cases. Base build is the oracle — see the file header. */
export function runDyn(): number {
  var acc = 0;
  var mono: any = new Mono("aa");
  var bare: any = new Bare("bb");
  var pa: any = new PolyA("cc");
  var lit: any = { gv: 8, lv: 9, l3: 1, l4: 1, l5: 1, l6: 1, l7: 1 };
  acc = mix(acc, rNv(bare));
  acc = mix(acc, rNv(lit));
  acc = mix(acc, rOv(mono));
  acc = mix(acc, rQv(mono));
  acc = mix(acc, rQv(pa));
  bare.nv = 12;
  acc = mix(acc, rNv(bare));
  return acc;
}
`,
];

describe("#4157 member-get call-site inline cache", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
