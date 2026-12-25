// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9487 — a program that only writes a member named `create` holds no proxies, so its property reads stay fused.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const program = (uses: string) => `var out = "", list = [{ a: 1 }, "text", 3];
for (var i = 0; i < 3; i++) out += list[i].a + String(Object.getPrototypeOf(Object(list[i])) === null);
${uses}`;

const holdsProxies = async (uses: string) => {
  const { wat, errors } = await compileAfterRpc(program(uses), { ...runnerOptions(), emitWat: true });
  expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  return watFunctionNames(wat!).some((name) => name.endsWith("js.object.is-proxy"));
};

const TAKES = [
  "({ create: ns.create } = Object);",
  "({ create: ns.create = null } = Object);",
  "({ o: { create: (ns.create) } } = { o: Object });",
  "for ({ create: ns.create } of [Object]);",
  "var { create } = Object; ns.create = create;",
];

describe("#9487 a member named create", () => {
  it.each([
    [
      "written",
      `var ns = {}; function make() {} ns.create = make; (ns.create) = null; ({ make: ns.create } = { make: 1 });`,
      false,
    ],
    ["a key of an object literal", `var ns = { create: function () {} }; out += typeof ns;`, false],
    ["taken by an assignment pattern", `var ns = {}; ({ create: ns.make } = Object); out += ns.make(null);`, true],
    ["taken by a nested pattern", `var ns = {}; for ({ o: { create: (ns.create) = null } } of [{ o: Object }]);`, true],
    ["taken by its own name", `var create; ({ create } = Object); out += create(null);`, true],
    ["read as a value", `var create = Object.create; out += create(null);`, true],
    ["kept where it has a value", `var ns = Object; ns.create ||= null;`, true],
  ])("%s", async (_, uses, held) => expect(await holdsProxies(uses)).toBe(held), 120_000);

  it.each(TAKES)(
    "links a function by %s",
    async (take) =>
      printsAsNode(`function lib(a) { return a + 1; } lib.extra = 5;
var ns = {}, protoOf = Object.getPrototypeOf;
${take}
var o = ns.create(protoOf(lib)); print([typeof o, typeof o.call, protoOf(o) === Function.prototype].join()); print("end");`),
    120_000,
  );
});
