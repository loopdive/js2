import { describe, expect, it } from "vitest";
import { programOnPackage, textOf } from "./helpers/program-on-package.js";

const PRELUDE = `
  class K { constructor(a) { this.a = a === undefined ? 1 : a; } static stat() { return 1; } ident() { return 2; } }
  class Sub extends K { constructor() { super(7); } }
  function plain() { this.a = 3; }
  const fexpr = function () { this.a = 4; };
  const iife = (function () { return function NullObject() { this.a = 5; }; })();
  const arrow = (x) => x + 1;
  const lit = { meth() { return 6; } };
  const nw0 = function (F) { return new F(); };
  const nw1 = function (F, a) { return new F(a); };
  const probe = function (F) {
    try {
      const o = nw0(F);
      if (o === null) return "null";
      return typeof o === "object" ? "obj" : "prim";
    } catch (e) {
      return e && e.name ? e.name : "throw";
    }
  };`;

/** One `/`-joined group of single-module probes, each callee an expression. */
function group(callees: string[]): string {
  return `(() => { ${PRELUDE}
    return [${callees.join(", ")}].map(function (F) { return probe(F); }).join("/"); })()`;
}

const PROVIDER = `
  export class PD {
    constructor(y) { this.y = y === undefined ? 0 : y; }
    static compare(a, b) { return 0; }
    static from(x) { return new PD(1); }
    ident() { return "pd"; }
  }
  export const NS = Object.freeze({
    __proto__: null,
    PD: PD,
    arrow: (x) => x + 1,
  });`;

const CONSUMER = `
  function code(f) {
    try {
      const o = f();
      if (o === null) return -2;
      return 0;
    } catch (e) { return e && e.name === "TypeError" ? 1 : -3; }
  }
  export function newStaticMethod() { return code(function () { return new NS.PD.compare(); }); }
  export function newStaticFrom() { return code(function () { return new NS.PD.from(); }); }
  export function newProtoMethod() { return code(function () { return new NS.PD.prototype.ident(); }); }
  export function newForeignArrow() { return code(function () { return new NS.arrow(); }); }
  export function newForeignClass() {
    try { const o = new NS.PD(5); return o === null ? -2 : o.y; } catch (e) { return -1; }
  }
  export function evaluatesArgumentsBeforeThrowing() {
    let seen = 0;
    const t = function (v) { seen = seen * 11 + v; return v; };
    try { new NS.PD.compare(t(1), t(2), t(3)); } catch (e) { /* expected on branch */ }
    return seen;
  }
`;

describe("#6612 — §13.3.5.1 step 5 IsConstructor for dynamic `new`, standalone", () => {
  it("throws TypeError for a callable that has no [[Construct]] (single module)", async () => {
    await expect(textOf(group(["arrow", "K.stat", "K.prototype.ident", "lit.meth", "Math.max"]))).resolves.toBe(
      "TypeError/TypeError/TypeError/TypeError/TypeError",
    );
  });

  it("a bound ARROW is still not a constructor, a bound plain function still is", async () => {
    await expect(textOf(group(["arrow.bind(null)", "plain.bind(null)"]))).resolves.toBe("TypeError/obj");
  });

  it("every constructible callee still constructs", async () => {
    await expect(
      textOf(group(["K", "Sub", "plain", "fexpr", "iife", "Set", "Map", "Error", "Date", "RegExp"])),
    ).resolves.toBe("obj/obj/obj/obj/obj/obj/obj/obj/obj/obj");
  });

  it("the constructed values are the right values, not merely objects", async () => {
    await expect(
      textOf(`(() => { ${PRELUDE}
        const a = nw1(K, 9);
        const b = nw0(Sub);
        const c = nw0(plain);
        const d = nw0(Set);
        return a.a + "/" + b.a + "/" + c.a + "/" + typeof d + "/" + d.size; })()`),
    ).resolves.toBe("9/7/3/object/0");
  });

  it("Reflect.construct and the species paths are unchanged", async () => {
    await expect(
      textOf(`(() => { ${PRELUDE}
        const r = Reflect.construct(plain, []);
        const m = [1, 2, 3].map((x) => x * 2).join(",");
        let threw = "no";
        try { Reflect.construct(function () {}, [], arrow); } catch (e) { threw = (e && e.name) || "throw"; }
        return r.a + "/" + m + "/" + threw; })()`),
    ).resolves.toBe("3/2,4,6/TypeError");
  });

  it("throws TypeError across the link, and evaluates the arguments first", async () => {
    const ex = await programOnPackage(PROVIDER, CONSUMER);
    expect(ex.evaluatesArgumentsBeforeThrowing()).toBe(146);
    expect(ex.newForeignClass()).toBe(5);
    expect(ex.newStaticMethod()).toBe(1);
    expect(ex.newStaticFrom()).toBe(1);
    expect(ex.newProtoMethod()).toBe(1);
    expect(ex.newForeignArrow()).toBe(1);
  });
});
