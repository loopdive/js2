// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6621: `new C(...args)` where C is a class of another file and the length of args is known at run time.

import { describe, expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

/** What `expression` answers as text in a program whose NS comes from the file `provider`. */
async function inTwoFiles(provider: string, expression: string): Promise<string> {
  return (await answersOfTwoFiles(provider, "NS", "", [expression]))[0]!;
}

/** A field-bearing linked class, small on purpose — the defect is about the
 * construct MECHANISM, not any Temporal-specific shape. */
const PROVIDER = `
export class PD {
  constructor(y) { this.y = y; }
  tagIt() { return "PD" + this.y; }
}
export const NS = Object.freeze({ __proto__: null, PD: PD });`;

const TAG = `function tag(v) { return v === null ? "null" : v === undefined ? "undef" : typeof v; }`;

/** `tag(inst)/inst.y/inst.tagIt()` — "-" for the two latter when `inst` is
 * null/undefined or lacks the field/method (the pre-fix bogus placeholder). */
const REPORT = (name: string): string =>
  `tag(${name}) + "/" + (${name} && ${name}.y !== undefined ? ${name}.y : "-") + "/" + (${name} && ${name}.tagIt ? ${name}.tagIt() : "-")`;

describe("#6621 — runtime-length spread into a linked/foreign dynamic construct answered null", () => {
  it(
    "fix-witness: `new construct(...constructArgs)` through TWO parameters (the exact test262 " +
      "`checkSubclassConstructorNotObject` shape) constructs a real, field-populated instance " +
      "(base: `null/-/-`)",
    async () => {
      const out = await inTwoFiles(
        PROVIDER,
        `(function(){ ${TAG} function dynNew(C, args) { return new C(...args); } ` +
          `var inst = dynNew(NS.PD, [7]); return ${REPORT("inst")}; })()`,
      );
      expect(out).toBe("object/7/PD7");
    },
  );

  it(
    "fix-witness twin: a rest-param spread (`function dynNew(C, ...a) { return new C(...a); }`) " +
      "(base: `null/-/-`)",
    async () => {
      const out = await inTwoFiles(
        PROVIDER,
        `(function(){ ${TAG} function dynNew(C, ...a) { return new C(...a); } ` +
          `var inst = dynNew(NS.PD, 8); return ${REPORT("inst")}; })()`,
      );
      expect(out).toBe("object/8/PD8");
    },
  );

  it("control: the SAME callee with a fixed (non-spread) argument (unaffected, unchanged both trees)", async () => {
    const out = await inTwoFiles(
      PROVIDER,
      `(function(){ ${TAG} function dynNew(C, y) { return new C(y); } ` +
        `var inst = dynNew(NS.PD, 9); return ${REPORT("inst")}; })()`,
    );
    expect(out).toBe("object/9/PD9");
  });

  it("control: the direct member-access spelling with no spread (unaffected, unchanged both trees)", async () => {
    const out = await inTwoFiles(
      PROVIDER,
      `(function(){ ${TAG} var inst = new NS.PD(10); return ${REPORT("inst")}; })()`,
    );
    expect(out).toBe("object/10/PD10");
  });

  it(
    "control: a STATICALLY-flattenable literal-array spread (`new NS.PD(...[11])`) — already " +
      "handled by `flattenCallArgs`, must stay on its existing path (unchanged both trees)",
    async () => {
      const out = await inTwoFiles(
        PROVIDER,
        `(function(){ ${TAG} var inst = new NS.PD(...[11]); return ${REPORT("inst")}; })()`,
      );
      expect(out).toBe("object/11/PD11");
    },
  );
});
