// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

const PROVIDER_SOURCE = `
export class Point {
  constructor(x, y) { this.x = x; this.y = y; }
  get sum() { return this.x + this.y; }
  label() { return "P" + this.x + ":" + this.y; }
  static make(x, y) { return new Point(x, y); }
}
`;

const CONSUMER_PROBES = `
export function protoMethodType() { return typeof Point.prototype.label; }
export function protoNames() { return Object.getOwnPropertyNames(Point.prototype).sort().join(","); }
export function newLabel() { return new Point(1, 2).label(); }
export function newSum() { return new Point(1, 2).sum; }
export function staticMadeLabel() { return Point.make(1, 2).label(); }
export function staticMadeSum() { return Point.make(1, 2).sum; }
export function protoCallOnNew() { return Point.prototype.label.call(new Point(1, 2)); }
export function protoCallOnMade() { return Point.prototype.label.call(Point.make(1, 2)); }
`;

/** What Node answers for every probe. */
const EXPECTED: Record<string, unknown> = {
  protoMethodType: "function",
  protoNames: "constructor,label,sum",
  newLabel: "P1:2",
  newSum: 3,
  staticMadeLabel: "P1:2",
  staticMadeSum: 3,
  protoCallOnNew: "P1:2",
  protoCallOnMade: "P1:2",
};

describe("#5237 — compiled class members resolve against the OWNING module", () => {
  it("a class of another module keeps its members", async () => {
    const program = await programOnPackage(PROVIDER_SOURCE, CONSUMER_PROBES, "Point");
    const answers = Object.fromEntries(Object.keys(EXPECTED).map((name) => [name, program[name]!()]));
    expect(answers).toEqual(EXPECTED);
  });
});
