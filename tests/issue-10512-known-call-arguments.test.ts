// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10512) Preserve array proofs through an identified Function.prototype.call.
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { expected, program, runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";

const prefix = `function add(a) { return this.bias + a[0]; } const values = [1.5];`;
const forward = `function send(f, x) { return f.call({bias: 2}, x); } return send(add, values);`;
const changed = `add.call = function (self, a) { a[0] = "changed"; return a[0].length; };
  return add.call({}, values);`;
const getter = `let order = 0;
  Object.defineProperty(add, "call", {get() { order = order * 10 + 1; return Function.prototype.call; }});
  function arg() { order = order * 10 + 2; return values; }
  return add.call({bias: 3}, arg()) + order;`;

function proofs(body: string) {
  const result = checkArrays(`function test() { ${prefix} ${body} } test();`);
  expect(result.thrown).toBeUndefined();
  expect(result.wrong).toEqual([]);
  return result.ofNumbers;
}

describe("#10512 arrays passed through Function.prototype.call", () => {
  it.each([
    "return add.call({bias: 2}, values);",
    "const alias = add; return alias.call({bias: 2}, values);",
    forward,
    "function write(x) { x[0] = -x[0]; } write.call(null, values); return values[0];",
  ])("keeps a local numeric array for %s", (body) => {
    expect(proofs(body)).toEqual(["[1.5]"]);
  });

  it.each<[string, string]>([
    ["thisArg", "function head() { return this[0]; } return head.call(values);"],
    ["shadowing", changed],
    ["a getter returning the original", getter],
    [
      "a changed prototype",
      `Function.prototype.call = function (self, a) { a[0] = "changed"; };
      add.call({}, values); return values[0];`,
    ],
    ["argument escape", "function take() { arguments[0][0] = 'x'; } take.call({}, values);"],
    [
      "a bridge alias",
      "function __js2b_take(x) { return x[0]; } const alias = __js2b_take; return alias.call({}, values);",
    ],
    ["spread", "return add.call({bias: 1}, ...[values]);"],
  ])("does not assume forwarding for %s", (_, body) => {
    expect(proofs(body)).not.toContain("[1.5]");
  });

  it.each<VectorProgramTarget>(["standalone", "linear"])(
    "agrees with JS for parameter passing, method replacement and evaluation order on %s",
    async (target) => {
      for (const body of [forward, changed, getter]) {
        const source = program(`${prefix} ${body}`);
        const { values } = await runAll(source, ["run"], target);
        expect(values).toEqual([expected(source)]);
      }
    },
    180_000,
  );
});
