// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { strict as assert } from "node:assert";
import { test } from "vitest";
import { needsIteratorBinding } from "../scripts/test262-iterator-binding.mjs";

test("messages, tag strings, comments and tests of two realms do not require a global Iterator", () => {
  for (const source of [
    'assert.sameValue(done, true, "Iterator was closed.");',
    'var s = "Array Iterator";',
    "/* Iterator.prototype.drop */ let it = [][Symbol.iterator]();",
    "class Iterator {}",
    "$262.createRealm().global.Iterator === Iterator;",
  ])
    assert.equal(needsIteratorBinding(source), false, source);
});

test("preserves binding uses, explicit keys, dynamic code and uncertain syntax", () => {
  for (const source of [
    "let it = Iterator.from([]);",
    "var s = `name ${Iterator.name}`;",
    'globalThis["Iterator"];',
    'eval("Iterator.from([])");',
    'Function("return Iterator")();',
    "!@ Iterator",
  ])
    assert.equal(needsIteratorBinding(source), true, source);
});
