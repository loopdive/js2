// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10225) A program that looks up names in its own objects doesn't bring in the names of all of the page's members.
import { afterEach, expect, it } from "vitest";

import { build, load } from "./helpers/web-page.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

const START = `const key = ["tag", "Name"].join(""), page = document.createElement("i");\n`;

it.each([
  ["an object", 'const own = { a: "x" }; page.title = own[document.body.id] ?? "";'],
  [
    "a list of its own type",
    'const own: Record<string, string> = { a: "x" }; page.title = own[document.body.id] ?? "";',
  ],
  ["an object without a prototype", 'const own = Object.create(null); own[key] = 1; page.title = "" + own[key];'],
])("%s has no name of the page", async (_, code) => {
  const { wat } = await build(START + code, "standalone", { emitWat: true });
  // A name that only the list of all members holds.
  expect(wat).not.toContain("requestPointerLock");
});

it.each([
  ["Object.create", "Object.create(page)"],
  ["Object.setPrototypeOf", "Object.setPrototypeOf({}, page)"],
  ["a class's prototype", "(() => { function Own() {} Own.prototype = page; return new Own(); })()"],
  ["a constructor's answer", "new (class { constructor() { return page; } })()"],
])("an object finds the page's members through %s", async (_, object) => {
  const { api } = await load(
    `${START}const own = ${object}; export function found() { return String(key in own); }`,
    "standalone",
  );
  expect(api.found!()).toBe("true");
});
