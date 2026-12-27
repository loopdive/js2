// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10074) In a script the name of a variable may be a member: of the global object, or of the object of a `with`. */
import { describe, expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const SCRIPTS: Readonly<Record<string, string>> = {
  "the object of a `with`":
    "function f(join) { with ([5, 6]) return join(1); } var r = f(3); if (r !== '516') throw r;",
  "a function in a `with`":
    "function f(join) { with ([5, 6]) return (function () { return join(1); })(); } var r = f(3); if (r !== '516') throw r;",
  "a key of the global object":
    "var at = 3, r = 0; for (var k in this) if (k.length === 2 && k > 'as' && k < 'au') r = [5, 6][k](1); if (r !== 6) throw r;",
  "a method the global object inherits, beside a block's function":
    "function f() { var a = hasOwnProperty; { let hasOwnProperty = 1; { function hasOwnProperty() {} } } return a.call([5], 0); } if (f() !== true) throw 1;",
  "a method the global object inherits": "if (hasOwnProperty.call([5], 0) !== true) throw 1;",
};

describe("variables of a script", () => {
  it.each(Object.entries(SCRIPTS))("%s", async (_name, source) => {
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  });
});
