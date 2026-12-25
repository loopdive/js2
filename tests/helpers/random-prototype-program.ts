// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9252) Random methods on a prototype so large that the receivers get a layout of their own. The methods read, write,
// test and pass on fields of `this`, and later meet a receiver whose fields have another form.

import { seededPick } from "./seeded-pick.js";

/** The prototype needs 128 names before a receiver gets a layout. */
const METHODS = 132;
/** The methods after these only fill the prototype. */
const RANDOM_METHODS = 14;
const FIELDS = ["pos", "end", "type", "value", "start", "last"];
const FLAGS = ["loop", "label", "keyword"];
const OPTIONS = ["wide", "deep", "odd"];
const VALUES = ["x", "x + 1", "0.5", "-0", "NaN", '"text"', "x > 2", "null", "undefined"];

/** What makes a receiver miss once the methods have seen the usual one. */
const CHANGES = [
  "delete m.FIELD;",
  'Object.defineProperty(m, "FIELD", { get() { calls++; return 11; }, set(v) { calls += 2; }, configurable: true });',
  'Object.defineProperty(m, "FIELD", { value: 12, writable: false, configurable: true });',
  "delete m.FIELD; Machine.prototype.FIELD = i;",
  "Object.freeze(m);",
  "m.extra = i; delete m.extra;",
  "m.type = kinds[i % 3];",
  "m.type = null;",
  'Object.defineProperty(m.type, "FLAG", { get() { calls++; return i > 6; }, configurable: true });',
  "delete m.type.FLAG;",
  "m.options = { odd: 1 };",
  'Object.defineProperty(m.options, "OPTION", { get() { calls++; return i > 6; }, configurable: true });',
  "m.options = Object.create({ wide: 0, deep: 1 });",
  'Object.defineProperty(m, "options", { get() { calls++; return { wide: i > 7 }; }, configurable: true });',
  "m.METHOD = function (x) { return x; };",
  "Machine.prototype.METHOD = function (x) { return x + 1; };",
  "machines[i % machines.length] = Object.create(m);",
  "machines[i % machines.length] = new Machine(i);",
  "machines[i % machines.length] = Object.assign(Object.create(Machine.prototype), { value: i, pos: 1, type: kinds[1] });",
];

const HELPERS = `"use strict";
let calls = 0;
let h = 7;
function Kind(label, options) { this.label = label; this.loop = !!options.loop; this.keyword = options.keyword; }
function Machine(start) {
  this.pos = start; this.end = start + 9; this.type = kinds[0]; this.value = null; this.start = 0; this.last = start;
  this.list = []; this.options = { wide: true, deep: 0, odd: start === 2 };
}
var Node = function Node(owner, pos) { this.kind = ""; this.pos = pos; this.end = 0; if (owner.type.loop) this.range = [pos, 0]; };
function swap(o, x, y) { const before = o.kind; o.kind = x; o.end = y; return before; }
function finish(node, end) { node.kind = "done"; node.end = end; node.pos = 0; return node; }
function text(v) {
  if (v !== null && typeof v === "object") return Object.keys(v).join();
  return typeof v + (v === 0 && 1 / v < 0 ? "-0" : String(v));
}
function code(h, v) { const s = text(v); for (let j = 0; j < s.length; j++) h = (h * 31 + s.charCodeAt(j)) % 1000003; return h; }
Machine.prototype.begin = function (pos) { return new Node(this, pos); };
function see(v) { h = code(h, v); }
let kinds = [];
function reset() {
  calls = 0; h = 7;
  kinds = [new Kind("a", { loop: true }), new Kind("b", { keyword: "if" }), new Kind("", { loop: false, keyword: "do" })];
  for (const field of ${JSON.stringify(FIELDS)}) delete Machine.prototype[field];
  for (let j = 0; j < usual.length; j++) Machine.prototype["m" + j] = usual[j];
}
`;

/** One of the methods: `next` names those it may call, so that no call goes round in a circle. */
function randomMethod(index: number, pick: ReturnType<typeof seededPick>): string {
  const field = (): string => pick(FIELDS);
  const value = (): string => pick([pick(VALUES), `this.${field()}`]);
  const call = (): string =>
    index + 1 < RANDOM_METHODS
      ? `this.m${index + 1 + Math.floor(pick([0, 0.3, 0.6, 0.9]) * (RANDOM_METHODS - index - 1))}(${pick(["x", "this.pos", "r"])})`
      : `this.${field()}`;
  const step = (): string =>
    pick<() => string>([
      () => `r = this.${field()};`,
      () => `this.${field()} = ${value()};`,
      () => `this.${field()} = this.${field()}; this.${field()} = this.${field()};`,
      () => `if (this.type.${pick(FLAGS)}) r = ${value()};`,
      () => `if (this.type.${pick(FLAGS)} || this.type.${pick(FLAGS)} || this.type.${pick(FLAGS)}) return ${value()};`,
      () => `if (this.options.${pick(OPTIONS)}) r = ${value()};`,
      () => `if (this.${field()}) { r = ${call()}; }`,
      () => `if (this.${field()} === ${value()}) r = ${call()};`,
      () => {
        const first = field();
        const second = pick(FIELDS.filter((name) => name !== first));
        return `{ const before = this.${first}; this.${first} = ${value()}; this.${second} = ${pick(["x", "r"])}; r = before; }`;
      },
      () => `r = ${call()};`,
      () =>
        `{ const node = this.begin(this.pos); node.end = this.${field()}; node.kind = "n"; r = node.${pick(["end", "pos", "kind", "range"])}; }`,
      () => `r = swap(this, ${value()}, ${value()}); if (r === ${value()}) return this.begin(this.pos);`,
      () => `{ const node = this.begin(x); see(swap(node, ${value()}, ${value()})); see(node.kind); r = node.end; }`,
      () => `r = finish(this.begin(${value()}), ${value()});`,
      () => `this.list.push(${value()}); r = this.list.${pick(["length", "pop()", "push(x)"])};`,
      () => `this.pos = this.pos + 1; if (this.pos >= this.end) this.pos = this.start;`,
      () => `if (this.m${METHODS - 1 - pick([0, 1, 2, 3, 4, 5])}(x)) r = x;`,
    ])();
  return `Machine.prototype.m${index} = function (x) {
  let r = x;
  ${Array.from({ length: pick([3, 4, 5]) }, step).join("\n  ")}
  return r;
};
`;
}

/** The constructor and its methods, and `count` functions which run them on machines that change. */
export function randomPrototypeProgram(seed: number, names: readonly string[]): string {
  const pick = seededPick(seed);
  const methods = Array.from({ length: METHODS }, (_, i) =>
    i < RANDOM_METHODS
      ? randomMethod(i, pick)
      : `Machine.prototype.m${i} = function (x) { ${pick([
          `return this.${pick(FIELDS)} === x;`,
          "return x === 3;",
          `if (this.options.${pick(OPTIONS)}) return x; return this.pos;`,
        ])} };\n`,
  );
  const run = (name: string): string => {
    const change = (): string =>
      pick(CHANGES)
        .replaceAll("FIELD", pick(FIELDS))
        .replaceAll("FLAG", pick(FLAGS))
        .replaceAll("OPTION", pick(OPTIONS))
        .replaceAll("METHOD", `m${pick([1, 5, 9, 12])}`);
    const called = Array.from({ length: 5 }, () => pick([0, 1, 2, 3, 4, 6, 8, 10]));
    return `export function ${name}() {
  reset();
  const machines = [new Machine(1), new Machine(2), new Machine(3)];
  for (let i = 0; i < 12; i++) {
    const m = machines[i % machines.length];
    ${called.map((index) => `try { see(m.m${index}(i)); } catch (e) { see(e instanceof TypeError); }`).join("\n    ")}
    try {
      if (i === 3) { ${change()} }
      if (i === 5) { ${change()} }
      if (i === 7) { ${change()} }
    } catch (e) { see(e instanceof TypeError); }
  }
  for (const m of machines) { see(m); see(m.pos); see(m.value); see(m.last); }
  see(calls);
  return h;
}
`;
  };
  const usual = `const usual = [${Array.from({ length: RANDOM_METHODS }, (_, i) => `Machine.prototype.m${i}`).join(", ")}];\n`;
  return HELPERS + methods.join("") + usual + names.map(run).join("");
}
