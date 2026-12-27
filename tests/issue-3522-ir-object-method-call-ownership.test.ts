// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3522: a method of an object literal as a value: under other names, taken out by a pattern, held by closures.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const BODIES: Record<string, string> = {
  "parameterized direct object-method calls": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value + offset; },
      positive(value: number): boolean { return value > 0; }
    };
    return operations.add(input) + (operations.positive(input) ? 1 : 0);`,
  "an exact object-method value call": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value + offset; }
    };
    const add = operations.add;
    return add(input);`,
  "an exact object-method value through a const alias": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value + offset; }
    };
    const add = operations.add;
    const alias = add;
    const invoke = alias;
    return invoke(input);`,
  "a destructured exact object-method value": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value - offset; }
    };
    const { add } = operations;
    return add(input);`,
  "a renamed destructured method through const aliases": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value + offset; }
    };
    const { add: selected } = operations;
    const alias = selected;
    const invoke = alias;
    return invoke(input);`,
  "mutable object-method value aliases": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    let add = operations.add;
    return add(input);`,
  "a mutable link in an object-method value alias chain": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const add = operations.add;
    let alias = add;
    return alias(input);`,
  "a destructured method through one immutable object alias": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value + offset; }
    };
    const copy = operations;
    const { add } = copy;
    return add(input);`,
  "a method with the name of the object's alias": `
    const operations = {
      copy(value: number): number { return value + 2; }
    };
    const copy = operations;
    const { copy: invoke } = copy;
    return invoke(input);`,
  "destructuring through a mutable object alias": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    let copy = operations;
    const { add } = copy;
    return add(input);`,
  "property-value projection through an object alias": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const add = copy.add;
    return add(input);`,
  "method writes through an object alias": `
    const operations = {
      add(value: number): number { return value + 1; }
    };
    const copy = operations;
    copy.add = (value: number): number => value + 2;
    const { add } = copy;
    return add(input);`,
  "an object alias captured by a nested closure": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const invoke = (value: number): number => {
      const { add } = copy;
      return add(value);
    };
    return invoke(input);`,
  "a second object alias before destructuring": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const second = copy;
    const { add } = second;
    return add(input);`,
  "root method writes after aliasing": `
    const operations = {
      add(value: number): number { return value + 1; }
    };
    const copy = operations;
    operations.add = (value: number): number => value + 2;
    const { add } = copy;
    return add(input);`,
  "a root captured after aliasing": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const observe = (): number => operations.add(input);
    observe();
    const { add } = copy;
    return add(input);`,
  "an object alias escaped through shorthand": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const escaped = { copy };
    const { add } = copy;
    return add(input);`,
  "an unsafe sibling destructure through the root": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { toString } = operations;
    const copy = operations;
    const { add } = copy;
    return add(input);`,
  "an unsafe sibling destructure through the alias": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const { toString } = copy;
    const { add } = copy;
    return add(input);`,
  "two independent aliases of the same root": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const first = operations;
    const second = operations;
    const { add } = first;
    const { add: again } = second;
    return add(input) + again(0) - 2;`,
  "an alias beside a mutable one of the same name in a block": `
    {
      const operations = {
        add(value: number): number { return value + 1; }
      };
      let copy = operations;
      const { add } = copy;
      add(input);
    }
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const copy = operations;
    const { add } = copy;
    return add(input);`,
  "a pattern of an own and an inherited method": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add, toString } = operations;
    return add(input);`,
  "two patterns of one object": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { toString } = operations;
    const { add } = operations;
    return add(input);`,
  "optional calls through destructured methods": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    add?.(input);
    return 42;`,
  "an optional call before a pattern": `
    const other = (value: number): number => value + 1;
    other?.(input);
    const operations = {
      add(value: number): number { return value + 2; }
    };
    operations.add?.(input);
    const { add } = operations;
    return add(input);`,
  "a captured direct-property method alias chain": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const add = operations.add;
    const selected = add;
    const invoke = (value: number): number => selected(value);
    return invoke(input);`,
  "a direct-property method capture two closure owners deep": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const add = operations.add;
    const outer = (value: number): number => {
      const inner = (nested: number): number => add(nested);
      return inner(value);
    };
    return outer(input);`,
  "a direct-property method captured by two sibling closures": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const add = operations.add;
    const selected = add;
    const first = (value: number): number => selected(value);
    const second = (value: number): number => selected(value);
    return first(input) + second(0) - 2;`,
  "an escaped direct-property method capture closure": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const add = operations.add;
    const invoke = (value: number): number => add(value);
    const escaped = { invoke };
    return escaped.invoke(input);`,
  "a destructured method value captured by a nested closure": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    return invoke(input);`,
  "a mutable destructured method capture": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    let { add } = operations;
    const invoke = (value: number): number => add(value);
    add = (value: number): number => value + 3;
    return invoke(input);`,
  "a parameter with the name of a method taken out": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (add: (value: number) => number, value: number): number => add(value);
    return invoke((value: number): number => value + 3, input);`,
  "a captured destructured method alias chain": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const selected = add;
    const invoke = (value: number): number => selected(value);
    return invoke(input);`,
  "one captured method alias shared by two sibling closures": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const selected = add;
    const first = (value: number): number => selected(value);
    const second = (value: number): number => selected(value);
    return first(input) + second(0) - 2;`,
  "a method with its own readonly capture through two sibling closures": `
    const offset: number = 2;
    const operations = {
      add(value: number): number { return value + offset; }
    };
    const { add } = operations;
    const first = (value: number): number => add(value);
    const second = (value: number): number => add(value);
    return first(input) + second(0) - offset;`,
  "two methods of different types captured by two sibling closures": `
    const operations = {
      add(value: number): number { return value + 2; },
      positive(value: number): boolean { return value > 0; }
    };
    const { add, positive } = operations;
    const invokeAdd = (value: number): number => add(value);
    const invokePositive = (value: number): boolean => positive(value);
    return invokeAdd(input) + (invokePositive(input) ? 0 : 1);`,
  "two closures of which one escapes": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const first = (value: number): number => add(value);
    const second = (value: number): number => add(value);
    const escaped = { second };
    return first(input) + escaped.second(0) - 2;`,
  "a captured method closure that escapes through object storage": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    const escaped = { invoke };
    return escaped.invoke(input);`,
  "a captured method closure passed once to an immediate const consumer": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    const consume = (fn: (value: number) => number, value: number): number => fn(value);
    return consume(invoke, input);`,
  "a captured method closure passed through a second callable pass": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    const consume = (fn: (value: number) => number, value: number): number => fn(value);
    const relay = (fn: (value: number) => number, value: number): number => consume(fn, value);
    return relay(invoke, input);`,
  "a captured method closure passed through a callable return": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    const select = (fn: (value: number) => number): ((value: number) => number) => fn;
    const selected = select(invoke);
    return selected(input);`,
  "a captured method closure passed to two immediate consumers": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    const consumeA = (fn: (value: number) => number, value: number): number => fn(value);
    const consumeB = (fn: (value: number) => number, value: number): number => fn(value);
    return consumeA(invoke, input) + consumeB(invoke, input) - 42;`,
  "a defaulted captured method closure across a callable pass": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number = 40): number => add(value);
    const consume = (fn: (value: number) => number, value: number): number => fn(value);
    return consume(invoke, input);`,
  "a method call captured two nested closure owners deep": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const outer = (value: number): number => {
      const inner = (next: number): number => add(next);
      return inner(value);
    };
    return outer(input);`,
  "an optional call through a captured method closure": `
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    invoke?.(input);
    return 42;`,
  "two methods of different types in one closure": `
    const operations = {
      add(value: number): number { return value + 2; },
      positive(value: number): boolean { return value > 0; }
    };
    const { add, positive } = operations;
    const invoke = (value: number): number => add(value) + (positive(value) ? 0 : 1);
    return invoke(input);`,
  "a method beside one with another signature": `
    const checks = {
      positive(value: number): boolean { return value > 0; }
    };
    const allowed = checks.positive(input);
    const operations = {
      add(value: number): number { return value + 2; }
    };
    const { add } = operations;
    const invoke = (value: number): number => add(value);
    return invoke(input) + (allowed ? 0 : 0);`,
  "reassigned method fields destructured later": `
    const operations = {
      add(value: number): number { return value + 1; }
    };
    operations.add = (value: number): number => value + 2;
    const { add } = operations;
    return add(input);`,
  "a bare nested-function alias": `
    function add(value: number): number { return value + 2; }
    const alias = add;
    return alias(input);`,
  "a method taken out as parseInt in a block before a call of parseInt": `
    {
      const operations = {
        add(value: number): number { return value + 1; }
      };
      const { add: parseInt } = operations;
      parseInt(input);
    }
    return parseInt("42");`,
  "receiver-sensitive object methods": `
    const operations = {
      add(value: number): number { return this.double(value) + 2; },
      double(value: number): number { return value * 2; }
    };
    return operations.add(input);`,
  "mixed method/data objects": `
    const operations = {
      offset: 2,
      add(value: number): number { return value + 2; }
    };
    return operations.add(input) + operations.offset;`,
};

describe("#3522 a method of an object literal as a value", () => {
  it.each(Object.entries(BODIES))("%s", async (_title, body) => {
    const { js2, node } = await bothAnswers(`export function run(input: number): number {${body}\n}`, "run", [40]);
    expect(js2).toBe(node);
  });
});
