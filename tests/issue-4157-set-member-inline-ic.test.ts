// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
// ES5 constructor functions (acorn's own idiom) — a TS class with typed
// fields pins the receiver and compiles this fixture's writes to direct
// struct.set, which never reserves a dispatcher at all. The fnctor pattern is
// what routes an any-receiver write through __set_member_<name>, and a
// prototype method's compound write-back through the NONSTRICT dispatcher.
function Mono(v) { this.mv = v; this.nv = 5; }
Mono.prototype.bumpNv = function () { this.nv += 3; };
function Bare(v) { this.other = v; this.ov = 6; this.b2 = "x"; this.b3 = "y"; }
function PolyA(v) { this.qv = v; this.pa = 1; this.a2 = "a"; }
function PolyB(v) { this.qv = v; this.pb = 2; this.b2x = "b"; this.b3x = "c"; }
function PolyC(v) { this.qv = v; this.pc = 3; this.c2 = "d"; this.c3 = "e"; this.c4 = "f"; }

function wMv(o, v) { o.mv = v; }
function wNv(o, v) { o.nv = v; }
function wQv(o, v) { o.qv = v; }
function rMv(o) { return o.mv; }
function rNv(o) { return o.nv; }
function rQv(o) { return o.qv; }

// Maps every observed value to a small integer, so the accumulator compares
// values rather than host-specific stringifications.
function code(v) {
  if (v === undefined) return 1;
  if (v === null) return 2;
  if (typeof v === "boolean") return v ? 3 : 4;
  if (typeof v === "function") return 6;
  if (typeof v === "string") return 10 + v.length * 3 + v.charCodeAt(0) % 17;
  if (typeof v === "number") return 100 + v;
  return 7;
}

function mix(acc, v) { return (acc * 1009 + code(v)) % 1000000007; }

export function run() {
  var acc = 0;
  var mono = new Mono("aa");
  var bare = new Bare("bb");
  var pa = new PolyA(31);
  var pb = new PolyB(32);
  var pc = new PolyC(33);
  var lit = { lv: 9, l3: 1, l4: 1, l5: 1, l6: 1, l7: 1, l8: 1 };

  // HIT + arm-tail (f64-unbox): monomorphic f64 slot — the value arrives
  // boxed and the copied arm's tail unboxes it into the slot. Updated in
  // place and read back twice: the guard must read the slot, not a cache.
  wNv(mono, 41);
  acc = mix(acc, rNv(mono));
  wNv(mono, 43);
  acc = mix(acc, rNv(mono));
  acc = mix(acc, rNv(mono) + 1);

  // NONSTRICT COMPOUND: the prototype method's read-modify-write routes
  // through __set_member_nonstrict_nv.
  mono.bumpNv();
  acc = mix(acc, rNv(mono));

  // String slot (mv): its dispatcher arm is runtime-brand-guarded, so the
  // extractor DECLINES it — the write must still answer identically.
  wMv(mono, "zz");
  acc = mix(acc, rMv(mono));

  // SIDECAR MISS: bare has no mv/nv slot — the guard must MISS and the write
  // must land where the dispatcher would have put it (the sidecar), where the
  // read-back finds it.
  wMv(bare, "qq");
  acc = mix(acc, rMv(bare));
  wNv(bare, 17);
  acc = mix(acc, rNv(bare));

  // HASH-BAG MISS: a plain object literal receiver ($Object).
  wMv(lit, "kk");
  acc = mix(acc, rMv(lit));
  wNv(lit, 19);
  acc = mix(acc, rNv(lit));

  // 3-WAY POLYMORPHIC numeric slot: only candidates[0] is speculated on; the
  // other two shapes must miss the inline guard and still hit their slots.
  wQv(pa, 51);
  wQv(pb, 52);
  wQv(pc, 53);
  acc = mix(acc, rQv(pa));
  acc = mix(acc, rQv(pb));
  acc = mix(acc, rQv(pc));
  wQv(pb, 54);
  acc = mix(acc, rQv(pb));

  return acc;
}
`,
];

describe("#4157 member-set call-site inline cache", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
