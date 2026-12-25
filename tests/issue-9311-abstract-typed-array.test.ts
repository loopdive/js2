// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const NAME = `var T = Object.getPrototypeOf(Int8Array); function name(f) { try { return typeof f(); } catch (e) { return e.name; } }`;

describe("#9311 %TypedArray% as a value", () => {
  it.each([
    [
      "a call and new of it throw",
      `${NAME} var b = new ArrayBuffer(4), a = new Int8Array(b), out = [name(() => T()), name(() => new T()), name(() => T(1.1)), name(() => new T({})),
         name(() => T(a)), name(() => new T(b)), name(() => T.call(a, 1)), name(() => T.apply(null, [1])), name(() => [1].map(T)), T.name, T.length].join();`,
    ],
    [
      "super() and Reflect.construct of it throw, those of a concrete one do not",
      `${NAME} class M extends T {} class N extends Int8Array {} function F() {}
       var out = [name(() => new M(1)), name(() => Reflect.construct(T, [], Int8Array)), name(() => Reflect.construct(T, [1], F)), new N(2).length,
         Reflect.construct(Int8Array, [3], F) instanceof F, Object.getPrototypeOf(M) === T, M.prototype instanceof T].join();`,
    ],
    [
      "%Iterator% throws as before, and its subclasses do not",
      `${NAME} class I extends Iterator {} var J = [Iterator][0];
       var out = [name(() => new J()), name(() => J()), new I() instanceof Iterator, name(() => Reflect.construct(J, [], J)), name(() => T())].join();`,
    ],
    [
      "it is reached without `Object`, as an inherited `constructor` and by Reflect",
      `function name(f) { try { return typeof f(); } catch (e) { return e.name; } }
       delete Int8Array.prototype.constructor; var T = new Int8Array(1).constructor, R = Reflect.getPrototypeOf(Uint8Array);
       var out = [T === R, name(() => new T()), name(() => T()), name(() => new R(2))].join();`,
    ],
    [
      "new of it throws in a program that constructs nothing else through a value (test262 built-ins/TypedArray/invoked.js)",
      `var T = Object.getPrototypeOf(Int8Array), a = new Int8Array(4);
       function name(f) { try { return String(f()); } catch (e) { return e.name; } }
       var out = [name(function () { return new T(a); }), name(function () { return new T({}); })].join();`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
