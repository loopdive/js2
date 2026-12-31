// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

const PROVIDER_SOURCE = `
const registry = new Map();
function intrinsic(key) { return registry.get(key); }

export class K {
  constructor(a, b, c, d, e, f) {
    this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
  }
  get sum() { return this.a + this.b + this.c + this.d + this.e + this.f; }
  label() { return "K" + this.a + "|" + this.b + "|" + this.c + "|" + this.d + "|" + this.e + "|" + this.f; }
  toString() { return "T" + this.a; }
}
registry.set("%K%", K);

/*
 * DEFAULT parameters — Temporal's Duration shape, and the reason the bridge
 * carries an explicit argc. <Class>_new tells an omitted argument from an
 * explicit undefined through the mutable module global __argc; a bridge that
 * does not write it inherits whatever the last compiled call site left there.
 * Both stale values are silently wrong and look unrelated: -1 means "caller
 * unknown" so nothing defaults and the padding arrives as NaN, while a stale
 * small count defaults every parameter past the first and DISCARDS the real
 * arguments.
 */
export class D {
  constructor(a = 0, b = 0, c = 0, d = 0, e = 0, f = 0) {
    this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
  }
  read() { return [this.a, this.b, this.c, this.d, this.e, this.f].join(","); }
}
registry.set("%D%", D);

export function defaultedDynamicFull() { const C = intrinsic("%D%"); return new C(11, 12, 13, 14, 15, 16).read(); }
/** The INLINE construct spelling — no local binding between the lookup and \`new\`. */
export function defaultedInlineFull() { return new (intrinsic("%D%"))(11, 12, 13, 14, 15, 16).read(); }
export function defaultedDynamicPartial() { const C = intrinsic("%D%"); return new C(11, 12).read(); }
export function defaultedDirectFull() { return new D(11, 12, 13, 14, 15, 16).read(); }
export function defaultedDirectPartial() { return new D(11, 12).read(); }

/** The minified-bundle shape: the class is a VALUE. */
export function makeDynamic(base) {
  const C = intrinsic("%K%");
  return new C(base, base + 1, base + 2, base + 3, base + 4, base + 5);
}

/** The hand-written shape, lowered without ever reaching the host mirror. */
export function makeDirect(base) {
  return new K(base, base + 1, base + 2, base + 3, base + 4, base + 5);
}

/** Constructed through the class VALUE while the module is still initialising. */
const AT_INIT = makeDynamic(7).label();
export function initConstructed() { return AT_INIT; }
`;

const CONSUMER_PROBES = `
export function viaRegistryLabel() { return makeDynamic(1).label(); }
export function viaRegistryField() { return String(makeDynamic(1).a) + "/" + String(makeDynamic(1).f); }
export function viaRegistryGetter() { return String(makeDynamic(1).sum); }
export function viaRegistryToString() { return String(makeDynamic(1)); }
export function viaRegistryAtInit() { return initConstructed(); }
export function directLabel() { return makeDirect(1).label(); }
export function directGetter() { return String(makeDirect(1).sum); }
export function directToString() { return String(makeDirect(1)); }
export function defaultedFull() { return defaultedDynamicFull(); }
export function defaultedPartial() { return defaultedDynamicPartial(); }
export function defaultedFullControl() { return defaultedDirectFull(); }
export function defaultedPartialControl() { return defaultedDirectPartial(); }
export function defaultedInline() { return defaultedInlineFull(); }
`;

/** What Node answers for every probe. */
const EXPECTED: Record<string, unknown> = {
  viaRegistryLabel: "K1|2|3|4|5|6",
  viaRegistryField: "1/6",
  viaRegistryGetter: "21",
  viaRegistryToString: "T1",
  viaRegistryAtInit: "K7|8|9|10|11|12",
  directLabel: "K1|2|3|4|5|6",
  directGetter: "21",
  directToString: "T1",
  // Parameter defaults must behave EXACTLY as they do on the direct-`new`
  // control — same values supplied, same values omitted.
  defaultedFull: "11,12,13,14,15,16",
  defaultedPartial: "11,12,0,0,0,0",
  defaultedFullControl: "11,12,13,14,15,16",
  defaultedPartialControl: "11,12,0,0,0,0",
  defaultedInline: "11,12,13,14,15,16",
};

describe("#5242 — constructing a compiled class reached as a value", () => {
  it("a class of another module reached as a value constructs a real instance", async () => {
    const program = await programOnPackage(
      PROVIDER_SOURCE,
      CONSUMER_PROBES,
      "makeDynamic, makeDirect, initConstructed, defaultedInlineFull, defaultedDynamicFull, defaultedDynamicPartial, defaultedDirectFull, defaultedDirectPartial",
    );
    const answers = Object.fromEntries(Object.keys(EXPECTED).map((name) => [name, program[name]!()]));
    expect(answers).toEqual(EXPECTED);
  });
});
