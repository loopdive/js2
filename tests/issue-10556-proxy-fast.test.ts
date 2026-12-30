// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const source = numberProgramSource([
  `function read(object) { return "key" in object ? object.key : 0; }`,
  `const pair = Proxy.revocable({key: 7}, { get(t, k) { return t[k] + 4; } });
  const parent = {}, child = Object.create(parent);
  let result = read(child) * 1000 + read(pair.proxy) * 100;
  Object.setPrototypeOf(parent, pair.proxy);
  result += read(child) * 10;
  pair.revoke();
  try { read(child); } catch (e) { if (e instanceof TypeError) result++; }
  return result;`,
]);

it.each(["linear", "wasmgc"] as const)(
  "checks the live proxy link before walking prototypes (%s)",
  async (backend) => {
    const { value, wat } = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(value).toBe(expectedNumber(source));
    const name = watFunctionNames(wat!).find((s) => s.endsWith("js.object.is-proxy"));
    const check = watFunction(wat!, name!);
    expect(check).toContain("global.get");
    expect(check).not.toContain("loop");
    expect(watCallTargets(wat!, check)).toEqual([expect.stringMatching(/helper:proxy-walk$/)]);
  },
  180_000,
);
