// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9487 — a program that only writes a member named `create` holds no proxies, so its property reads stay fused.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const program = (uses: string) => `var out = "", list = [{ a: 1 }, "text", 3];
for (var i = 0; i < 3; i++) out += list[i].a + String(Object.getPrototypeOf(Object(list[i])) === null);
${uses}`;

const holdsProxies = async (uses: string) => {
  const { wat, errors } = await compileAfterRpc(program(uses), { ...runnerOptions(), emitWat: true });
  expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  return watFunctionNames(wat!).some((name) => name.endsWith("js.object.is-proxy"));
};

describe("#9487 a member named create", () => {
  it.each([
    [
      "written",
      `var ns = {}; function make() {} ns.create = make; (ns.create) = null; ({ make: ns.create } = { make: 1 });`,
      false,
    ],
    ["read as a value", `var create = Object.create; out += create(null);`, true],
    ["kept where it has a value", `var ns = Object; ns.create ||= null;`, true],
  ])("%s", async (_, uses, held) => expect(await holdsProxies(uses)).toBe(held), 120_000);
});
