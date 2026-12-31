// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10001) A read of a primitive whose prototype may have a proxy above it calls the program's one function for it.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 180_000;
const SHARED = "__primitive_get";
// More reads than `inline-small.ts` copies the function to.
const NAMES = Array.from({ length: 24 }, (_, index) => `name${index}`);
const READS = `${NAMES.map((name) => `function read_${name}(o) { return o.${name}; }`).join("\n")}
var log = [];
[{ name1: 1 }, "text", 4, true].forEach(function (o) { log.push(${NAMES.map((name) => `read_${name}(o)`).join()}); });
var out = log.join();`;

async function emittedWat(source: string): Promise<string> {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return result.wat!;
}

const LINKED = `Object.setPrototypeOf(String.prototype, new Proxy({ name2: 2 }, {}));\n${READS}`;

it(
  "holds one function, which every read calls",
  async () => {
    const wat = await emittedWat(LINKED);
    expect(watFunctionNames(wat).filter((name) => name === SHARED)).toHaveLength(1);
    for (const name of NAMES) expect(watCallTargets(wat, watFunction(wat, `read_${name}`)), name).toContain(SHARED);
  },
  SLOW,
);

it(
  "reads through that function as Node does",
  () => agreesWithNode(LINKED, true, runnerOptions(), freshRealmOut),
  SLOW,
);

it.each([
  ["without a proxy", `Object.setPrototypeOf(String.prototype, { name2: 2 });\n${READS}`],
  ["without a changed prototype", `var unused = new Proxy({}, {});\n${READS}`],
])(
  "holds none in a program %s",
  async (_name, source) => expect(watFunctionNames(await emittedWat(source))).not.toContain(SHARED),
  SLOW,
);

it(
  "finds a built-in's member under a constant key behind a changed prototype, as Node does",
  () =>
    agreesWithNode(
      `var unused = new Proxy({}, {});
Object.setPrototypeOf(String.prototype, Object.create(Number));
var out = [typeof "abc".isSafeInteger, "abc".MAX_SAFE_INTEGER, "abc".absent === undefined].join();`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);
