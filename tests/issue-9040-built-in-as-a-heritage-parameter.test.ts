// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9040) A class whose heritage is a parameter constructs whichever built-in the program passes, as Node's
// `makeNodeErrorWithCode(Base, key)` does. Each program runs in node and on the Prepared path.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

describe("#9040 a built-in passed as the heritage of a class", { timeout: 300_000 }, () => {
  it("is an error constructor, by its own name and by another", () =>
    agrees(`
function make(Base, key) {
  return class Coded extends Base {
    code = key;
    constructor(...args) { super(key + args.length); }
    toString() { return this.name + " [" + this.code + "]: " + this.message; }
  };
}
var primordials = { Plain: Error };
primordials.TypeError = TypeError;
var A = make(primordials.TypeError, "A"), B = make(primordials.Plain, "B"), C = make([RangeError][0], "C");
var a = new A(1, 2), b = new B(), c = new C(3);
var out = [a, b, c, a instanceof TypeError, b instanceof TypeError, c instanceof RangeError, a instanceof A,
  Object.getPrototypeOf(A) === TypeError, Object.prototype.toString.call(c)].join();`));

  it("is a collection, or a class of the program's own", () =>
    agrees(`
var mixin = (Base) => class extends Base { get kind() { return "mixed " + this.size; } };
class Own { size = 7; }
var built = [new (mixin(Map))([[1, 2]]), new (mixin(Set))([1, 1, 2]), new (mixin(Own))()];
var out = built.map((value) => value.kind).join() + (built[0] instanceof Map) + built[0].get(1) + built[1].has(2);`));

  it("is the target of a Reflect.construct", () =>
    agrees(`
function construct(target, args, like) { return Reflect.construct(target, args, like); }
function Like() {}
var made = construct(SyntaxError, ["m"], Like);
var out = [made.message, made instanceof Like, made instanceof SyntaxError, Object.prototype.toString.call(made)].join();`));
});
