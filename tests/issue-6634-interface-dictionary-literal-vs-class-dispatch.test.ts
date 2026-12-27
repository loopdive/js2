// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6634 interface carrier must not alias to one implementer's struct when another exists", () => {
  itAnswersAsNode([
    [
      "fix-witness (repro13 shape): a Record<string, Iface> holding both a literal and a class instance dispatches each key to its OWN implementer (base tree: both keys answered the class)",
      {
        "/__main.ts": `interface CalImpl {
  isoToDate(req: Record<string, boolean>): any;
}
class NonIsoCalendar implements CalImpl {
  isoToDate(req: Record<string, boolean>): any {
    return { era: "x", year: 1 };
  }
}
const impl: Record<string, CalImpl> = {};
impl["iso8601"] = {
  isoToDate(requestedFields: Record<string, boolean>): any {
    return { era: undefined, year: 999 };
  },
};
impl["gregory"] = new NonIsoCalendar();
function getCalendar(id: string): CalImpl {
  return impl[id];
}
export function probeLiteralYear() {
  const t = "era";
  return getCalendar("iso8601").isoToDate({ [t]: true }).year;
}
export function probeLiteralEraTypeofUndefined() {
  const t = "era";
  const res = getCalendar("iso8601").isoToDate({ [t]: true });
  return typeof res[t] === "undefined" ? 1 : 0;
}
export function probeClassYear() {
  const t = "era";
  return getCalendar("gregory").isoToDate({ [t]: true }).year;
}
export function probeClassEraTypeofString() {
  const t = "era";
  const res = getCalendar("gregory").isoToDate({ [t]: true });
  return typeof res[t] === "string" ? 1 : 0;
}`,
      },
      { probeLiteralYear: [], probeLiteralEraTypeofUndefined: [], probeClassYear: [], probeClassEraTypeofString: [] },
    ],
    [
      "fix-witness (repro9 shape): a SOLE class implementer reached through a function return does not null out (base tree: dereferencing a null pointer)",
      {
        "/__main.ts": `interface Cal {
  isoToDate(): any;
}
class Iso8601 implements Cal {
  isoToDate(): any {
    return 42;
  }
}
function getCalendar(): Cal {
  return new Iso8601();
}
export function probe() {
  const cal = getCalendar();
  return cal.isoToDate();
}`,
      },
      { probe: [] },
    ],
    [
      "fix-witness (three-implementer variant): two classes + one literal, each key answers its OWN implementer",
      {
        "/__main.ts": `interface Shape {
  area(): number;
}
class Square implements Shape {
  side: number;
  constructor(side: number) { this.side = side; }
  area(): number { return this.side * this.side; }
}
class Circle implements Shape {
  radius: number;
  constructor(radius: number) { this.radius = radius; }
  area(): number { return 3 * this.radius * this.radius; } // avoid Math.PI float compare
}
const shapes: Record<string, Shape> = {};
shapes["square"] = new Square(4);
shapes["circle"] = new Circle(2);
shapes["flat"] = { area() { return 0; } };
function getShape(id: string): Shape {
  return shapes[id];
}
export function probeSquare() { return getShape("square").area(); }
export function probeCircle() { return getShape("circle").area(); }
export function probeFlat() { return getShape("flat").area(); }`,
      },
      { probeSquare: [], probeCircle: [], probeFlat: [] },
    ],
    [
      "fix-witness: an interface implemented ONLY by a class (no literal in sight, single implementer, a DIFFERENT interface name) also traps on base — the same struct-carrier defect fires whenever the interface's OWN synthesized struct is used, not only when a literal coexists",
      {
        "/__main.ts": `interface Greeter {
  greet(): string;
}
class English implements Greeter {
  greet(): string { return "hello"; }
}
function getGreeter(): Greeter {
  return new English();
}
export function probe() {
  return getGreeter().greet().length;
}`,
      },
      { probe: [] },
    ],
    [
      "control: an interface implemented ONLY by object literals is unaffected",
      {
        "/__main.ts": `interface Greeter {
  greet(): string;
}
const impl: Record<string, Greeter> = {};
impl["en"] = { greet() { return "hi"; } };
function getGreeter(id: string): Greeter {
  return impl[id];
}
export function probe() {
  return getGreeter("en").greet().length;
}`,
      },
      { probe: [] },
    ],
    [
      "control: a direct `new C().m()` call on the class itself is unaffected by the interface guard",
      {
        "/__main.ts": `interface CalImpl {
  isoToDate(): any;
}
class NonIsoCalendar implements CalImpl {
  isoToDate(): any { return { year: 1 }; }
}
export function probe() {
  return new NonIsoCalendar().isoToDate().year;
}`,
      },
      { probe: [] },
    ],
    [
      "control (repro16 shape): the SAME destructured-parameter object-literal method, with NO class implementer at all, is unaffected (already passed before S49)",
      {
        "/__main.ts": `interface Calc {
  compute(fields: { year: number; month: number; day: number }): number;
}
const impl: Record<string, Calc> = {};
impl["a"] = {
  compute({ year, month, day }: { year: number; month: number; day: number }): number {
    return year + month + day;
  },
};
function getCalc(id: string): Calc {
  return impl[id];
}
export function probe() {
  const c = getCalc("a");
  return c.compute({ year: 1976, month: 11, day: 18 });
}`,
      },
      { probe: [] },
    ],
    [
      "fix-witness (repro17 shape): a destructured-parameter object-literal method PLUS an UNCALLED class implementer of the same interface (base tree: TRAP illegal cast)",
      {
        "/__main.ts": `interface Calc {
  compute(fields: { year: number; month: number; day: number }): number;
}
class ClassCalc implements Calc {
  compute(fields: { year: number; month: number; day: number }): number {
    return fields.year * 100;
  }
}
function keepAlive(): Calc {
  return new ClassCalc();
}
const impl: Record<string, Calc> = {};
impl["a"] = {
  compute({ year, month, day }: { year: number; month: number; day: number }): number {
    return year + month + day;
  },
};
function getCalc(id: string): Calc {
  return impl[id];
}
export function probe() {
  const c = getCalc("a");
  return c.compute({ year: 1976, month: 11, day: 18 });
}
export function probeKeepAliveNotNull() {
  return keepAlive() !== null && keepAlive() !== undefined ? 1 : 0;
}`,
      },
      { probe: [], probeKeepAliveNotNull: [] },
    ],
    [
      "fix-witness (repro17 variant, class implementer CALLED too): the class arm ALSO answers correctly through the same dispatcher (base tree: TRAP illegal cast)",
      {
        "/__main.ts": `interface Calc {
  compute(fields: { year: number; month: number; day: number }): number;
}
class ClassCalc implements Calc {
  compute(fields: { year: number; month: number; day: number }): number {
    return fields.year * 100 + fields.month * 10 + fields.day;
  }
}
const impl: Record<string, Calc> = {};
impl["lit"] = {
  compute({ year, month, day }: { year: number; month: number; day: number }): number {
    return year + month + day;
  },
};
impl["cls"] = new ClassCalc();
function getCalc(id: string): Calc {
  return impl[id];
}
export function probeLiteral() {
  return getCalc("lit").compute({ year: 1976, month: 11, day: 18 });
}
export function probeClass() {
  return getCalc("cls").compute({ year: 5, month: 3, day: 2 });
}`,
      },
      { probeLiteral: [], probeClass: [] },
    ],
    [
      "fix-witness (2-param destructured variant): two destructured-object parameters, class implementer present but uncalled (base tree: TRAP illegal cast)",
      {
        "/__main.ts": `interface Merger {
  merge(a: { x: number; y: number }, b: { x: number; y: number }): number;
}
class ClassMerger implements Merger {
  merge(a: { x: number; y: number }, b: { x: number; y: number }): number {
    return a.x + b.x;
  }
}
function keepAlive(): Merger {
  return new ClassMerger();
}
const impl: Record<string, Merger> = {};
impl["a"] = {
  merge({ x: x1, y: y1 }: { x: number; y: number }, { x: x2, y: y2 }: { x: number; y: number }): number {
    return x1 + y1 + x2 + y2;
  },
};
function getMerger(id: string): Merger {
  return impl[id];
}
export function probe() {
  const m = getMerger("a");
  return m.merge({ x: 1, y: 2 }, { x: 30, y: 40 });
}
export function probeKeepAliveNotNull() {
  return keepAlive() !== null && keepAlive() !== undefined ? 1 : 0;
}`,
      },
      { probe: [], probeKeepAliveNotNull: [] },
    ],
  ]);
});
