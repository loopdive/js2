// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3522: constructors, methods, accessors and fields of classes that refer to each other.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const programs: [title: string, source: string, answer: unknown][] = [
  [
    "runs the base constructor before the derived one's own work",
    `
class Base {
  trace: number;
  label: string;
  constructor(label: string, age: number) {
    this.trace = 1;
    this.label = label;
    this.trace = this.trace * 10 + age;
  }
}
class Derived extends Base {
  suffix: string;
  constructor(label: string, age: number, suffix: string) {
    super(label, age);
    this.trace = this.trace * 10 + 3;
    this.suffix = suffix;
  }
}
export function run(): number {
  const value = new Derived("ab", 2, "xyz");
  return value.trace * 100 + value.label.length * 10 + value.suffix.length;
}
`,
    12323,
  ],
  [
    "calls an overridden method from the base constructor",
    `
let observed: number = 0;
class A {
  constructor() { this.tag(); }
  tag(): void { observed = 1; }
}
class B extends A {
  constructor() { super(); }
  tag(): void { observed = 2; }
}
export function run(): number { new B(); return observed; }
`,
    2,
  ],
  [
    "uses its own accessors in a constructor",
    `
class A {
  x: number;
  constructor() {
    this.value = 5;
    this.x = this.value;
  }
  set value(next: number) { this.x = next; }
  get value(): number { return this.x + 1; }
}
export function run(): number { return new A().x; }
`,
    6,
  ],
  [
    "passes and returns a class that is declared later",
    `
class Holder {
  constructor(current: Value) { current.amount = current.amount; }
  replace(next: Value): Value { return next; }
  get held(): Value { return new Value(5); }
  set held(next: Value) { next.amount = next.amount; }
  static keep(next: Value): Value { return next; }
}
class Value {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
export function run(): number {
  const holder = new Holder(new Value(3));
  holder.held = holder.replace(new Value(4));
  return Holder.keep(holder.held).amount;
}
`,
    5,
  ],
  [
    "keeps an object in a field",
    `
class Value {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
class Holder {
  current: Value;
  constructor(current: Value) { this.current = current; }
  read(): number { return this.current.amount; }
}
export function run(): number { return new Holder(new Value(42)).read(); }
`,
    42,
  ],
  [
    "replaces the object in a field whose class is declared later",
    `
class Holder {
  current: Value;
  constructor(current: Value) { this.current = current; }
  replace(next: Value): Value {
    const previous = this.current;
    this.current = next;
    return previous;
  }
}
class Value {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
export function run(): number {
  const holder = new Holder(new Value(2));
  const previous = holder.replace(new Value(5));
  return previous.amount * 10 + holder.current.amount;
}
`,
    25,
  ],
  [
    "initializes a field with a class that is declared later",
    `
class Holder {
  current: Value = new Value(2);
  read(): number { return this.current.amount; }
}
class Value {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
export function run(): number {
  const holder = new Holder();
  const before = holder.read();
  holder.current = new Value(5);
  return before * 10 + holder.read();
}
`,
    25,
  ],
  [
    "keeps objects in a public and a private field",
    `
class Holder {
  first: Value;
  #second: Value;
  constructor(first: Value, second: Value) {
    this.first = first;
    this.#second = second;
  }
  total(): number { return this.first.amount + this.#second.amount; }
}
class Value {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
export function run(): number { return new Holder(new Value(2), new Value(5)).total(); }
`,
    7,
  ],
  [
    "has a default parameter beside such a field",
    `
class Holder {
  current: Value;
  constructor(current: Value) { this.current = current; }
  read(extra: number = 0): number { return this.current.amount + extra; }
}
class Value {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
export function run(): number { return new Holder(new Value(40)).read(2); }
`,
    42,
  ],
  [
    "inherits such a field",
    `
class Amount {
  amount: number;
  constructor(amount: number) { this.amount = amount; }
}
class Base {
  current: Value;
  constructor(current: Value) { this.current = current; }
  read(): number { return this.current.amount; }
}
class Child extends Base {
  other: Value;
  constructor(current: Value, other: Value) {
    super(current);
    this.other = other;
  }
  combined(): number { return this.current.amount + this.other.amount; }
}
class Value extends Amount {
  constructor(amount: number) { super(amount); }
}
export function run(): number {
  const child = new Child(new Value(4), new Value(5));
  return child.read() + child.combined();
}
`,
    13,
  ],
  [
    "has two classes that hold each other",
    `
class Left {
  right!: Right;
  constructor() {}
  attach(right: Right): void { this.right = right; }
  value(): number { return this.right.amount; }
}
class Right {
  left!: Left;
  amount: number;
  constructor(amount: number) { this.amount = amount; }
  attach(left: Left): void { this.left = left; }
}
export function run(): number {
  const left = new Left();
  const right = new Right(7);
  left.attach(right);
  right.attach(left);
  return left.value() + right.left.value();
}
`,
    14,
  ],
  [
    "has a class that holds itself",
    `
class Node {
  next!: Node;
  value: number;
  constructor(value: number) { this.value = value; }
  link(next: Node): void { this.next = next; }
  sum(): number { return this.value + this.next.value; }
}
export function run(): number {
  const first = new Node(3);
  const second = new Node(4);
  first.link(second);
  return first.sum();
}
`,
    7,
  ],
  [
    "calls an inherited method",
    `
class Base {
  value: number = 10;
  getValue(): number { return this.value; }
}
class Child extends Base {
  extra: number = 20;
  sum(): number { return this.getValue() + this.extra; }
}
export function run(): number { return new Child().sum(); }
`,
    30,
  ],
];

it.each(programs)("%s", async (_title, source, answer) => {
  expect(await bothAnswers(source, "run")).toEqual({ js2: answer, node: answer });
});
