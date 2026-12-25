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
  "a function with its own arguments": `
    var arguments = "script";
    function g() { return arguments.length + (0, eval)("arguments"); }
    print([g(5)].join());`,
});
