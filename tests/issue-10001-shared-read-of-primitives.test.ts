// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10001) A read of a primitive whose prototype may have a proxy above it calls the program's one function for it.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunctionNames } from "./helpers/wat-functions.js";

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

it(
  "holds one function that the reads call",
  async () => {
    const wat = await emittedWat(`Object.setPrototypeOf(String.prototype, new Proxy({ name2: 2 }, {}));\n${READS}`);
    expect(watFunctionNames(wat).filter((name) => name === SHARED)).toHaveLength(1);
    expect(watCallTargets(wat, wat).filter((name) => name === SHARED).length).toBeGreaterThanOrEqual(NAMES.length);
  },
  SLOW,
);

it(
  "holds none where no proxy can be above a prototype",
  async () => expect(watFunctionNames(await emittedWat(READS))).not.toContain(SHARED),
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
