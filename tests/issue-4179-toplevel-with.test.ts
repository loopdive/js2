// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { expectCompiledCompletes, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#4179 `with` in the script itself", () => {
  itCompletesAsNode({
    "a store into a property": `var s = { z: 9 }; with (s) { z = 44; } if (s.z !== 44) throw new Error(s.z);`,
    "a store into an object made at run time": `function mk() { return { x: 1 }; }
var s = mk(); with (s || null) { x = 55; } if (s.x !== 55) throw new Error(s.x);`,
    "a var in its body": `var s = { z: 7 }; with (s) { var hoisted = z; } if (hoisted !== 7) throw new Error(hoisted);`,
  });

  // V8 stores into the outer `x`. ECMA-262 9.1.1.2.5 keeps to the object on which the name was found (test262 S11.13.2_A5).
  it("a getter that deletes its property while it is read", async () => {
    await expectCompiledCompletes(`var x = 0;
var scope = { get x() { delete this.x; return 2; } };
with (scope) { x *= 3; }
if (scope.x !== 6 || x !== 0) throw new Error(scope.x + " " + x);`);
  });
});
