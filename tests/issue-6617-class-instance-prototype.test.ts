// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6617: `Object.getPrototypeOf` of a class instance that the type checker cannot narrow.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { answersOfTwoFiles } from "./helpers/two-files.js";

/** What `expression` answers as text; `!` and the message for a throw. */
async function answerOf(prelude: string, expression: string): Promise<string> {
  const source = `${prelude}
    export function answer() { try { return "" + (${expression}); } catch (e) { return "!" + e.message; } }`;
  return (await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true })).answer!() as string;
}

/** What `expression` answers as text in a program whose NS comes from the file `provider`. */
async function inTwoFiles(provider: string, expression: string): Promise<string> {
  return (await answersOfTwoFiles(provider, "NS", "", [expression]))[0]!;
}

/**
 * `dynv(k)` is the narrowing barrier: the checker types it as a union, so no
 * static getPrototypeOf fold can claim the argument and the call reaches the
 * native helper — which is the whole point of the reduction.
 */
const CLASSES = `
  function mark(v) { if (v === undefined) return "undef"; if (v === null) return "null"; return "val"; }
  class C { constructor(y) { this.y = y === undefined ? 0 : y; } ident() { return "c"; } }
  class D extends C { d() { return "d"; } }
  class E { constructor(w) { this.w = w === undefined ? 0 : w; } }
  const NS = { C: C, D: D, E: E };
  function dynv(k) { return k === 1 ? new C(1) : (k === 2 ? new D(2) : (k === 3 ? C : new E(5))); }`;

const PROVIDER = `
  export class PD {
    constructor(y) { this.y = y === undefined ? 0 : y; }
    static from(x) { return new PD(1); }
    ident() { return "pd"; }
  }
  export const NS = Object.freeze({ __proto__: null, PD: PD });`;

describe("#6617 — the prototype of a compiled class instance, standalone", () => {
  it("answers a prototype at all for an instance the checker cannot narrow", async () => {
    await expect(answerOf(CLASSES, `mark(Object.getPrototypeOf(dynv(1)))`)).resolves.toBe("val");
  });

  it("answers the SAME object `C.prototype` does (ref.eq identity, not a copy)", async () => {
    await expect(answerOf(CLASSES, `Object.getPrototypeOf(dynv(1)) === C.prototype ? "same" : "diff"`)).resolves.toBe(
      "same",
    );
  });

  it("answers the MOST DERIVED class for a subclass instance", async () => {
    await expect(answerOf(CLASSES, `Object.getPrototypeOf(dynv(2)) === D.prototype ? "same" : "diff"`)).resolves.toBe(
      "same",
    );
  });

  it("does not answer the BASE class's prototype for a subclass instance", async () => {
    await expect(answerOf(CLASSES, `Object.getPrototypeOf(dynv(2)) === C.prototype ? "base" : "ok"`)).resolves.toBe(
      "ok",
    );
  });

  it("tells two structurally identical classes apart by `__tag`", async () => {
    await expect(answerOf(CLASSES, `Object.getPrototypeOf(dynv(5)) === E.prototype ? "same" : "diff"`)).resolves.toBe(
      "same",
    );
  });

  it("still does not answer `C.prototype` for a class OBJECT — `getPrototypeOf(C)` is not `C.prototype`", async () => {
    await expect(answerOf(CLASSES, `mark(Object.getPrototypeOf(dynv(3)))`)).resolves.toBe("val");
    await expect(answerOf(CLASSES, `Object.getPrototypeOf(dynv(3)) === C.prototype ? "wrong" : "ok"`)).resolves.toBe(
      "ok",
    );
  });

  it("leaves the statically folded query byte-for-byte alone", async () => {
    await expect(answerOf(CLASSES, `Object.getPrototypeOf(new C(1)) === C.prototype ? "same" : "diff"`)).resolves.toBe(
      "same",
    );
  });

  it("terminates the prototype chain walk instead of looping on itself", async () => {
    await expect(
      answerOf(
        CLASSES,
        `(function(){ let p = Object.getPrototypeOf(dynv(1)); let n = 0; while (p !== null && p !== undefined && n < 10) { p = Object.getPrototypeOf(p); n++; } return "steps" + n; })()`,
      ),
    ).resolves.toBe("steps2");
  });

  it("answers across the LINK for an instance the provider minted", async () => {
    await expect(
      inTwoFiles(
        PROVIDER,
        `(function(){ const p = Object.getPrototypeOf(new NS.PD(1)); return p === null ? "null" : (p === undefined ? "undef" : "val"); })()`,
      ),
    ).resolves.toBe("val");
  });

  it("answers the same object `NS.PD.prototype` does, ACROSS the link", async () => {
    await expect(
      inTwoFiles(PROVIDER, `Object.getPrototypeOf(new NS.PD(1)) === NS.PD.prototype ? "same" : "diff"`),
    ).resolves.toBe("same");
  });

  it("answers for an instance a provider FACTORY returned, not just `new`", async () => {
    await expect(
      inTwoFiles(PROVIDER, `Object.getPrototypeOf(NS.PD.from(1)) === NS.PD.prototype ? "same" : "diff"`),
    ).resolves.toBe("same");
  });

  it("the #6617 link-boundary prototype terminal still declines a provider class OBJECT (a DIFFERENT terminal now answers it)", async () => {
    await expect(
      inTwoFiles(
        PROVIDER,
        `(function(){ const p = Object.getPrototypeOf(NS.PD); return p === null ? "null" : (p === NS.PD.prototype ? "OWN-PROTO" : "other"); })()`,
      ),
    ).resolves.toBe("other");
  });

  it("leaves the `constructor` back-link across the link untouched", async () => {
    await expect(inTwoFiles(PROVIDER, `(new NS.PD(1)).constructor === NS.PD ? "same" : "diff"`)).resolves.toBe("same");
  });
});
