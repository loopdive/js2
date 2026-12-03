// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("reads UTF-16 length when a dynamic receiver is a primitive string", async () => {
  await agreesWithNode(
    `function size(value) { return value.length; }
var reads = 0;
var object = { get length() { reads++; return 17; } };
var out = size("a😀") + "|" + size("") + "|" + size(object) + "|" + reads;`,
    true,
    runnerOptions(),
  );
});
