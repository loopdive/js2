// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9222) Eval texts that store into a strict script's variables, and writes of the global functions' names, on the
// Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`), 120_000);
};

describe("#9222 a sloppy text's stores into a strict script's variables", () => {
  agree({
    "store a function the text declares": `"use strict";
      var initial = null;
      (0, eval)("initial = f; function f() { return 234; }");
      print(typeof initial + initial() + f());`,
    "read the old value first": `"use strict";
      var a = "1", b = 5, c;
      (0, eval)("var static; c = a += b = 7, b -= 2, a <<= 1\\n c **= 2");
      print([a, b, c, typeof a].join());`,
    "are what the text completes with": `"use strict";
      var count = 1;
      print(String((0, eval)("var static; count += 1;")) + count);`,
    "reach a variable of any name": `"use strict";
      var value = 1, other = 1;
      (0, eval)("var static; value = 5; value += 2; other = 3; value = other + value");
      print([value, other].join());`,
    "leave names of the text's own scopes alone": `"use strict";
      var a = 1;
      (0, eval)("var static; (function (a) { a = 5; })(1); { let a = 2; a = 3; }");
      print(a);`,
  });
});

describe("#9222 writes of a global function's name", () => {
  agree({
    "update it": `var r = eval++; print(String(r) + eval); --isNaN; print(isNaN);`,
    "store into it beside code with a direct eval": `function run(s) { return eval(s); } eval = 1; print(eval); eval += 2; print(eval);`,
    "leave the built-in to the names that hold it": `var e = eval; eval--; print(String(eval) + e("1 + 1"));`,
    "leave a parameter of the name alone": `function g(eval) { return ++eval; } print(g(3) + typeof eval);`,
    "throw in strict code once the property is gone": `"use strict";
      var gone = { valueOf() { delete globalThis.isNaN; return 2; } };
      try { isNaN += gone; print("stored"); } catch (e) { print(e.name + typeof isNaN); }`,
    "create no other name": `try { missing += 1; } catch (e) { print(e.name); } try { missing++; } catch (e) { print(e.name); }`,
  });
});

describe("#9222 an invalid eval text in a module", () => {
  const thrown = async (call: string): Promise<unknown> => {
    const source = `let name = 0; try { ${call}; } catch (e) { name = e instanceof SyntaxError ? 1 : 2; } export { name };`;
    const result = await compile(`${source}\nexport function answer() { return name; }`, {
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      target: "standalone",
      allowJs: true,
      fileName: "module.js",
      inferModuleStrictArguments: true,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
    });
    expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
    const exports = instantiatePreparedArtifact(result).instance.exports as Record<string, () => unknown>;
    exports.__module_init!();
    return exports.answer!();
  };
  for (const call of ['eval("export default 1")', "(0, eval)(\"import v from './x.js'\")", 'eval("import.meta")'])
    it(call, async () => expect(await thrown(call)).toBe(1), 120_000);
});
