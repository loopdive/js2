// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9208) An indirect eval in the initializer of a class field, and one whose text names `arguments`, against Node. */
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

agree({
  "a field's initializer: `this` and `arguments` are the script's": `
    var arguments = "script";
    class C {
      own = (0, eval)("this"); static shared = (0, eval)("this");
      named = (0, eval)("arguments"); arrow = () => (0, eval)("arguments;");
      plain = (0, eval)("Math.max(1, 2)");
    }
    var c = new C();
    print([c.own === this, C.shared === this, c.named, c.arrow(), c.plain].join());`,
  "a private field's initializer": `
    var arguments = 1;
    class C { #x = (0, eval)("arguments + 1;"); x() { return this.#x; } }
    print([new C().x(), arguments].join());`,
  "a field's text that declares a variable of the global object": `
    class C { x = (0, eval)("var q = 1; q"); static y = (0, eval)("var r = 2; r"); }
    var c = new C();
    print([c.x, typeof q, C.y, typeof r, "q" in c, "r" in C].join());`,
  "a field's text with `arguments` of its own, or as a key": `
    class C {
      key = (0, eval)("({ arguments: 1 }).arguments");
      count = (0, eval)("'use strict'; (function () { return arguments.length; })(1, 2)");
    }
    print([new C().key, new C().count].join());`,
  "a static block, and `arguments` that a loop declares": `
    for (var arguments = 3; arguments < 4; arguments++);
    class C { static { this.x = (0, eval)("arguments"); this.y = (0, eval)("this"); } }
    print([C.x, C.y === this].join());`,
  "a function with its own arguments": `
    var arguments = "script";
    function g() { return arguments.length + (0, eval)("arguments"); }
    print([g(5)].join());`,
});
