// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5239: `Object.create` of the prototype of a class of another file.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
const slots = new WeakMap();
const registry = {};
function intrinsic(key) { return registry[key]; }

export class PlainDate {
  constructor() {}
  get year() { const s = slots.get(this); return s ? s.year : -1; }
  label() { const s = slots.get(this); return s ? ("Y" + s.year) : "NOSLOT"; }
  toString(options) { const s = slots.get(this); return s ? ("D" + s.year + (options ? "!" : "")) : "NOSLOT"; }

  /** The minified-bundle shape: the class is a VALUE. */
  static makeDynamic(y) {
    const K = intrinsic("%PlainDate%");
    const o = Object.create(K.prototype);
    slots.set(o, { year: y });
    return o;
  }

  /** The hand-written shape, already lowered to \`struct.new\` before #5239. */
  static makeStatic(y) {
    const o = Object.create(PlainDate.prototype);
    slots.set(o, { year: y });
    return o;
  }
}
registry["%PlainDate%"] = PlainDate;
`;

const PROBES = `
export function dynTypeofMethod() { return typeof PlainDate.makeDynamic(2020).label; }
export function dynGetter() { return String(PlainDate.makeDynamic(2020).year); }
export function dynMethodCall() { return PlainDate.makeDynamic(2020).label(); }
export function dynToStringCall() { return PlainDate.makeDynamic(2020).toString(); }
export function dynStringCoercion() { return String(PlainDate.makeDynamic(2020)); }
export function dynProtoIdentity() { return String(Object.getPrototypeOf(PlainDate.makeDynamic(2020)) === PlainDate.prototype); }
export function staticGetter() { return String(PlainDate.makeStatic(2020).year); }
export function staticMethodCall() { return PlainDate.makeStatic(2020).label(); }
export function staticToStringCall() { return PlainDate.makeStatic(2020).toString(); }
export function plainObjectCreateUntouched() {
  const p = { a: 1 };
  const o = Object.create(p);
  return String(Object.getPrototypeOf(o) === p) + "/" + String(o === p) + "/" + String(Object.create(null) instanceof Object);
}
`;

const EXPECTED: Record<string, unknown> = {
  dynTypeofMethod: "function",
  dynGetter: "2020",
  dynMethodCall: "Y2020",
  dynToStringCall: "D2020",
  dynStringCoercion: "D2020",
  dynProtoIdentity: "true",
  staticGetter: "2020",
  staticMethodCall: "Y2020",
  staticToStringCall: "D2020",
  plainObjectCreateUntouched: "true/false/false",
};

it("#5239 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "PlainDate", PROBES);
  const answers = Object.keys(EXPECTED).map((name) => [name, exports[name]!()]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});
