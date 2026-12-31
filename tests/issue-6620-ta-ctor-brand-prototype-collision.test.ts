// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { textOnPackage } from "./helpers/program-on-package.js";

const PROVIDER = `
  class C0 {} class C1 {} class C2 {} class C3 {} class C4 {}
  class C5 {} class C6 {} class C7 {} class C8 {} class C9 {} class C10 {}
  export class PD {
    ident() { return "pd"; }
  }
  function mkTA(k) { return new k(4); }
  var __internalTA = mkTA(Uint8Array);
  var __keepAlive = [C0, C1, C2, C3, C4, C5, C6, C7, C8, C9, C10];
  export const NS = Object.freeze({ __proto__: null, PD: PD });`;

/** `ident(p)` distinguishes null / undefined / a real `PD.prototype` (has `.ident`) / a wrong TA-glue object. */
const IDENT = `function ident(p) {
  if (p === null) return "null";
  if (p === undefined) return "undef";
  return "hasIdent=" + (typeof p.ident) + " ctorName=" + (p.constructor && p.constructor.name);
}`;

describe("#6620 — `$__ta_ctor` bare ref.test collides with a field-less provider class's root shape", () => {
  it(
    "a dynamic `.prototype` read on the provider class answers the REAL prototype, not `undef`, " +
      "when an UNRELATED dynamic `new <any>(...)` elsewhere arms the consumer (base tree: `undef`)",
    async () => {
      const out = await textOnPackage(
        PROVIDER,
        `(function(){ ${IDENT} class Local { constructor(y) { this.y = y; } } ` +
          `function dynNew(k) { return new k(1); } var __armed = dynNew(Local); ` +
          `return ident(NS.PD.prototype); })()`,
      );
      expect(out).toBe("hasIdent=function ctorName=PD");
    },
  );

  it("the SAME unrelated arming does not corrupt an ORDINARY named member read on the same receiver (control)", async () => {
    const out = await textOnPackage(
      PROVIDER,
      `(function(){ class Local { constructor(y) { this.y = y; } } ` +
        `function dynNew(k) { return new k(1); } var __armed = dynNew(Local); ` +
        `return typeof NS.PD.name + ":" + NS.PD.name; })()`,
    );
    expect(out).toBe("string:PD");
  });

  it("a lone `.prototype` read with NO dynamic `new` anywhere stays correct (control, unchanged both trees)", async () => {
    const out = await textOnPackage(PROVIDER, `(function(){ ${IDENT} return ident(NS.PD.prototype); })()`);
    expect(out).toBe("hasIdent=function ctorName=PD");
  });

  it(
    "a GENUINE TypedArray constructor's `.prototype`/`.BYTES_PER_ELEMENT` still answer correctly " +
      "(control — the fix narrows the arm's receiver test, it must not disable it)",
    async () => {
      const out = await textOnPackage(
        PROVIDER,
        `(function(){ var ctors = [Uint8Array, Int32Array]; ` +
          `function dynBpe(c) { return c.BYTES_PER_ELEMENT; } ` +
          `function dynProto(c) { return typeof c.prototype; } ` +
          `return "bpe=" + dynBpe(ctors[1]) + " proto=" + dynProto(ctors[0]); })()`,
      );
      expect(out).toBe("bpe=4 proto=object");
    },
  );
});
