// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9572) An eval text that declares `eval` in its caller, and `Function` as the new target of Reflect.construct.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

describe("#9572 single cases of eval and Reflect.construct", () => {
  it.each<[string, string]>([
    [
      "a hoisted function calls the `eval` that a text declares",
      `(function () {
         function count(n) { "use strict"; return n === 0 ? "end" : eval(n - 1); }
         eval("var eval = count;");
         print(count(50));
       })();
       print(eval("3"));`,
    ],
    [
      "the name is the realm's function before the text runs",
      `(function () {
         var read = () => eval, before = read();
         print(eval("1 + 1"));
         eval("var eval = 5;");
         print(before === read()); print(read()); print(typeof eval);
       })();`,
    ],
    [
      "a `var` without a value is undefined",
      `(function () {
         var kind = () => typeof eval;
         print(kind()); eval("var eval;"); print(kind());
         try { eval("1"); } catch (e) { print(e.name); }
       })();`,
    ],
    [
      "the text reads its own `eval`",
      `(function () { var kind = () => eval; eval("var eval = typeof eval;"); print(kind()); print(eval); })();`,
    ],
    [
      "a function of the name",
      `(function () {
         function call() { return eval("7"); }
         print(call()); eval("function eval() { return 9; }"); print(call()); print(eval("1"));
       })();`,
    ],
    [
      "Function as the new target",
      `var o = Reflect.construct(function () { this.a = 1; }, [], Function);
       print(o.a); print(o instanceof Function); print(typeof o); print(Object.getPrototypeOf(o) === Function.prototype);`,
    ],
    [
      "Function as the new target through a parameter",
      `function isConstructor(f) {
         try { Reflect.construct(function () {}, [], f); } catch (e) { return false; }
         return true;
       }
       for (var f of [Function, Object, eval, () => 1]) print(isConstructor(f));`,
    ],
  ])("%s", { timeout: 60_000 }, (_title, source) => printsAsNode(source));
});
