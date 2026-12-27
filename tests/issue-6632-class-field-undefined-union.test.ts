// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6632: a class field of type `string | undefined` or `string | null` keeps which of them it holds.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { answersOfTwoFiles } from "./helpers/two-files.js";

/** What `body` leaves in `__s`; `!` and the message for a throw. */
async function answerOf(body: string): Promise<string> {
  const source = `export function answer(): string {
    let __s = "";
    try { ${body} } catch (e: any) { __s = "!" + e.message; }
    return __s;
  }`;
  return (await js2Exports(source)).answer!() as string;
}

describe("#6632 (#5383 S46) — string | undefined slot resurrection", () => {
  it("typeof a class field typed string|undefined, absent value: 'undefined' not 'object'", async () => {
    const out = await answerOf(`
      class D { era: string | undefined; constructor(e: string | undefined) { this.era = e; } }
      const d = new D(undefined);
      __s = typeof d.era;
    `);
    expect(out).toBe("undefined");
  });

  it("typeof a class field typed string|undefined, present value: 'string'", async () => {
    const out = await answerOf(`
      class D { era: string | undefined; constructor(e: string | undefined) { this.era = e; } }
      const d = new D("hi");
      __s = typeof d.era;
    `);
    expect(out).toBe("string");
  });

  it("CONTROL: typeof a class field typed string|null, null value stays 'object'", async () => {
    const out = await answerOf(`
      class D { era: string | null; constructor(e: string | null) { this.era = e; } }
      const d = new D(null);
      __s = typeof d.era;
    `);
    expect(out).toBe("object");
  });

  it("CONTROL: typeof a plain string field: 'string'", async () => {
    const out = await answerOf(`
      class D { era: string; constructor(e: string) { this.era = e; } }
      const d = new D("x");
      __s = typeof d.era;
    `);
    expect(out).toBe("string");
  });

  it("CONTROL: typeof a class field typed number|undefined, absent value: 'undefined' (pre-existing f64 undefSentinel path, unaffected)", async () => {
    const out = await answerOf(`
      class D { age: number | undefined; constructor(e: number | undefined) { this.age = e; } }
      const d = new D(undefined);
      __s = typeof d.age;
    `);
    expect(out).toBe("undefined");
  });

  it("a dynamic (computed-key) read of a string|undefined field, absent value, via the generic member-get dispatcher: typeof is 'undefined'", async () => {
    const out = await answerOf(`
      class D { era: string | undefined; constructor(e: string | undefined) { this.era = e; } }
      const d = new D(undefined);
      const k = "era";
      const v = (d as any)[k];
      __s = typeof v;
    `);
    expect(out).toBe("undefined");
  });

  it("=== undefined / == null semantics on the resurrected value", async () => {
    const out = await answerOf(`
      class D { era: string | undefined; constructor(e: string | undefined) { this.era = e; } }
      const d = new D(undefined);
      const k = "era";
      const v = (d as any)[k];
      __s = (v === undefined ? "strict-undef" : "no") + "|" + (v == null ? "loose-null" : "no");
    `);
    expect(out).toBe("strict-undef|loose-null");
  });

  it("a getter of another file answers undefined for a field without a value", async () => {
    const provider = `
      export class D {
        _era;
        constructor(e) { this._era = e; }
        get era() { return this._era; }
      }`;
    const [type, equal] = await answersOfTwoFiles(provider, "D", "const d = new D(undefined);", [
      "typeof d.era",
      "d.era === undefined",
    ]);
    expect([type, equal]).toEqual(["undefined", "true"]);
  });
});
