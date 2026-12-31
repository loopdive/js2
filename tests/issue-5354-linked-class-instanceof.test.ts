// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5354: `instanceof`, the prototype and `constructor` of an instance whose class is in another file.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
export class Point {
  constructor(x, y) { this.x = x; this.y = y; }
  label() { return "P" + this.x + ":" + this.y; }
  static make(x, y) { return new Point(x, y); }
}
export class Point3 extends Point {
  constructor(x, y, z) { super(x, y); this.z = z; }
}
`;

const PROBES = `
export function instOf() { return new Point(1,2) instanceof Point; }
export function protoIsProto() { return Object.getPrototypeOf(new Point(1,2)) === Point.prototype; }
export function protoStable() { return Point.prototype === Point.prototype; }
export function ctorTypeof() { return typeof new Point(1,2).constructor; }
export function ctorIsPoint() { return new Point(1,2).constructor === Point; }
export function protoConstructorTypeof() { return typeof Point.prototype.constructor; }
export function protoOfProtoDesc() { const p = Point.prototype; const q = Object.getPrototypeOf(p); return q === null ? "null" : typeof q; }
export function madeInstOf() { return Point.make(1,2) instanceof Point; }
export function madeCtorIsPoint() { return Point.make(1,2).constructor === Point; }
export function instOfObject() { return new Point(1,2) instanceof Object; }
export function subInstOfSub() { return new Point3(1,2,3) instanceof Point3; }
export function subInstOfBase() { return new Point3(1,2,3) instanceof Point; }
export function baseNotInstOfSub() { return new Point(1,2) instanceof Point3; }
export function methodStillWorks() { return new Point(1,2).label(); }
export function madeLabel() { return Point.make(1,2).label(); }
`;

const EXPECTED: Record<string, unknown> = {
  instOf: true,
  protoIsProto: true,
  protoStable: true,
  ctorTypeof: "function",
  ctorIsPoint: true,
  protoConstructorTypeof: "function",
  protoOfProtoDesc: "object",
  madeInstOf: true,
  madeCtorIsPoint: true,
  instOfObject: true,
  subInstOfSub: true,
  subInstOfBase: true,
  baseNotInstOfSub: false,
  methodStillWorks: "P1:2",
  madeLabel: "P1:2",
};

it("#5354 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "Point, Point3", PROBES);
  const answers = Object.keys(EXPECTED).map((name) => [
    name,
    typeof EXPECTED[name] === "boolean" ? Boolean(exports[name]!()) : exports[name]!(),
  ]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});
