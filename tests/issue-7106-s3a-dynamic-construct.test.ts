// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7106, stage 3a) `new K(...)` where `K` is a parameter: what the constructor makes, and what it throws.
import { rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";

rowsAgreeWithNode([
  [
    "one argument",
    `function E(this: any, message: any) { this.message = message; }
    function make(K: any, v: any) { return new K(v); }
    const e = make(E, "boom");
    return e.message + (e instanceof E);`,
  ],
  [
    "none and two arguments",
    `function P(this: any, a: any, b: any) { this.a = a; this.b = b; }
    function Z(this: any) { this.z = 7; }
    function two(K: any, x: any) { return new K(x, 5); }
    function none(K: any) { return new K(); }
    return two(P, "s").a + two(P, "s").b + none(Z).z;`,
  ],
  [
    "a thrown one",
    `function E(this: any, message: any) { this.message = message; }
    function boom(K: any, m: any) { throw new K(m); }
    try { boom(E, "x"); } catch (err: any) { return err.message; }`,
  ],
]);
