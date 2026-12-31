// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10670) Local weak maps used for private instance state.
import { expect, it } from "vitest";
import { holdsPrivateState } from "../src/ir/analysis/object-flow/instance-state.js";
import { ts } from "../src/ts-api.js";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const factory = `function factory() {
  const state = new WeakMap();
  return class Item {
    constructor(value) { state.set(this, value); }
    read() { return state.get(this); }
  };
}`;

function accepted(source: string): boolean {
  const file = ts.createSourceFile("state.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const visit = (node: ts.Node): boolean | undefined =>
    ts.isNewExpression(node) ? holdsPrivateState(node) : ts.forEachChild(node, visit);
  return visit(file) === true;
}

it("only accepts one constructor store and reads of the same class's receiver", () => {
  expect(accepted(factory)).toBe(true);
  for (const [pattern, replacement] of [
    ["WeakMap()", "WeakMap([])"],
    ["WeakMap", "Map"],
    ["this, value", "held, value"],
    ["class Item", "class Item extends Parent"],
    ["state.set", "return state.set"],
    ["constructor", "init"],
    ["read()", "static read()"],
    ["state.get(this)", "state.get(other)"],
    ["return class", "use({state}); return class"],
    ["return class", "class Other { read() { return state.get(this); } } return class"],
    ["return class", "function shadow(state) {} return class"],
    ["state.set", "state.set(this, 0); state.set"],
  ] as const)
    expect(accepted(factory.replace(pattern, replacement)), replacement).toBe(false);
});

it("keeps live entries and separates factories, including frozen keys and reentrant calls", async () => {
  await printsAsNode(
    `
    ${factory.replace("state.set", "Object.freeze(this); if (value === 1) value = new Item(20); state.set")}
    const A = factory(), B = factory();
    const a = new A(12), b = new B(14);
    print(a.read());
    print(b.read());
    print(A.prototype.read.call(b));
    print(B.prototype.read.call(a));
    print(new A(1).read().read());
    const nested = new A(new A(a));
    print(nested.read().read() === a);
    print(Object.keys(a).length);
  `,
    ["wasmgc", "linear"],
  );
});

it("reclaims cyclic instance state while the class and a sibling remain reachable", async () => {
  const actual = await compiledForLinearMemory(
    `
    ${factory.replace("class Item {", "class Item { #self() { return this; }").replace(
      "state.set(this, value);",
      `
      const list = [];
      for (let j = 0; j < 90; j++) list.push({x: value + j});
      state.set(this, {list, self: this.#self()});
    `,
    )}
    const C = factory();
    export function run(n: number) {
      let total = 0;
      let keep = new C(43);
      for (let i = 0; i < n; i++) {
        const item = new C(i);
        if (i === 352) keep = item;
        total += item.read().list[i % 90].x;
      }
      return keep.read().self === keep ? total + keep.read().list[45].x : -1;
    }
  `,
    ["run"],
  );
  expect(actual.run!(8000)).toBe(32351997);
  expect(actual.memory.buffer.byteLength).toBeLessThan(12 * 1024 * 1024);
});

const registration = `const load = register({ init(m) {
  const table = new WeakMap();
  function get(key) { return table.get(key); }
  function put(key, value) { table.set(key, value); }
  function extra(fallback, key) { return table.get(key) || fallback; }
  m.exports = { get, put, extra };
} });`;

it("requires a private binding and distinct readers that take their key as an argument", () => {
  expect(accepted(registration)).toBe(true);
  for (const other of [
    registration.replace("m.exports", "log(table); m.exports"),
    registration.replace("key, value);", "shared, value);"),
    registration.replace("get, put, extra", "get, put, table"),
    registration.replace("table.set", "return table.set"),
    registration.replace("table.set", "table.get(key); table.set"),
    registration.replace("table.get(key)", "table.get(globalKey)"),
  ])
    expect(accepted(other), other).toBe(false);
});

it("bounds the storage of a long-lived key across short-lived maps", async () => {
  const actual = await compiledForLinearMemory(
    `
    function create() {
      const map = new WeakMap();
      function read(key) { return map.get(key); }
      function write(key, value) { map.set(key, value); }
      return { read, write };
    }
    const held = () => 17;
    export function run(n: number) {
      let total = 0;
      for (let i = 0; i < n; i++) {
        const access = create();
        const list = [];
        for (let j = 0; j < 90; j++) list.push({x: i + j});
        access.write(held, list);
        total += access.read(held)[i % 90].x;
      }
      return total + held();
    }
  `,
    ["run"],
  );
  expect(actual.run!(8000)).toBe(32351617);
  expect(actual.memory.buffer.byteLength).toBeLessThan(12 * 1024 * 1024);
});

it("associates values with function identities across independent module accessors", async () => {
  await printsAsNode(
    `
    function register(descriptor) {
      let m;
      return function load() {
        if (!m) {
          m = {};
          descriptor.init(m);
        }
        return m.exports;
      };
    }
    ${registration}
    ${registration.replace("const load", "const other")}
    const f = () => 1;
    const g = () => 2;
    load().put(f, 12);
    load().put(g, 14);
    other().put(f, 42);
    print(load().get(f));
    print(other().get(f));
    print(other().extra(9, g));
    print(load().get(g));
    print(Object.keys(f).length);
  `,
    ["wasmgc", "linear"],
  );
});
