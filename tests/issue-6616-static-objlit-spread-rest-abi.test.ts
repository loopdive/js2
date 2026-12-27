// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { textOf, textOnPackage } from "./helpers/program-on-package.js";

const MARK = `function mark(v) { if (v === undefined) return "undef"; if (v === null) return "null"; return "" + v; }`;

describe("#6616 — spread + rest ABI for static and object-literal callees, standalone", () => {
  it("flattens a spread into an OBJECT-LITERAL method (the harness's own forwarding idiom)", async () => {
    const prelude = `${MARK}
      const H = {
        m2(a, b) { return mark(a) + "/" + mark(b); },
        fwd(...args) { return this.m2(...args); },
      };`;
    await expect(textOf(`H.fwd(1, 2)`, prelude)).resolves.toBe("1/2");
  });

  it("flattens a spread whose source is an inline ARRAY LITERAL (a tuple struct, not a vec)", async () => {
    const prelude = `${MARK}
      const H = { m3(a, b, c) { return mark(a) + "/" + mark(b) + "/" + mark(c); } };`;
    await expect(textOf(`H.m3(...[1, 2, 3])`, prelude)).resolves.toBe("1/2/3");
  });

  it("flattens a spread into a STATIC method reached through its class object", async () => {
    const prelude = `${MARK}
      class K { static s2(a, b) { return mark(a) + "/" + mark(b); } }
      const xs = [1, 2];`;
    await expect(textOf(`K.s2(...xs)`, prelude)).resolves.toBe("1/2");
  });

  it("materialises the hidden REST vec for a static method — no spread at the call site", async () => {
    const prelude = `class K { static f(...args) { return args === null ? "NULL" : "len" + args.length; } }`;
    await expect(textOf(`K.f(1, 2)`, prelude)).resolves.toBe("len2");
  });

  it("composes: a static rest formal forwarded by spread into another static method", async () => {
    const prelude = `${MARK}
      class K {
        static m2(a, b) { return mark(a) + "/" + mark(b); }
        static fwd(...args) { return K.m2(...args); }
      }`;
    await expect(textOf(`K.fwd(1, 2)`, prelude)).resolves.toBe("1/2");
  });

  it("the arms that were already right are still right", async () => {
    const prelude = `${MARK}
      class K { m2(a, b) { return mark(a) + "/" + mark(b); } }
      const H = { f(...args) { return "len" + args.length; } };
      function plain2(a, b) { return mark(a) + "/" + mark(b); }
      const xs = [1, 2];`;
    await expect(textOf(`new K().m2(...xs)`, prelude)).resolves.toBe("1/2");
    await expect(textOf(`plain2(...xs)`, prelude)).resolves.toBe("1/2");
    await expect(textOf(`H.f(1, 2)`, prelude)).resolves.toBe("len2");
  });

  it("a positional call to the same callees is unchanged", async () => {
    // The regression this change could plausibly cause is at the ORDINARY call
    // site, which must not notice. Byte-identical on both lanes.
    const prelude = `${MARK}
      const H = { m2(a, b) { return mark(a) + "/" + mark(b); } };
      class K { static s2(a, b) { return mark(a) + "/" + mark(b); } }`;
    await expect(textOf(`H.m2(1, 2)`, prelude)).resolves.toBe("1/2");
    await expect(textOf(`K.s2(1, 2)`, prelude)).resolves.toBe("1/2");
    // A MISSING argument still gets its default, not a flattened nothing.
    await expect(textOf(`H.m2(1)`, prelude)).resolves.toBe("1/undef");
  });

  it("LINKED: an object-literal method in the CONSUMER spreads into a provider static", async () => {
    const provider = `
      export class PD {
        constructor(y) { this.y = y === undefined ? 0 : y; }
        static from(x) { return new PD(x); }
      }
      export const NS = Object.freeze({ __proto__: null, PD: PD });`;
    const consumer = `(function () {
      const H = {
        check(construct, method, args) { return construct[method].apply(undefined, args).y; },
        fwd(...args) { return H.check(...args); },
      };
      try { return H.fwd(NS.PD, "from", [7]); } catch (e) { return "!" + (e && e.message ? e.message : e); }
    })()`;
    await expect(textOnPackage(provider, consumer)).resolves.toBe("7");
  });
});
