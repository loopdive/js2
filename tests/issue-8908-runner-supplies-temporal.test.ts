// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8908 — the libraries the test262 worker supplies: a program that names Temporal gets ours, any other is unchanged.
import { expect, it } from "vitest";
import { TEST262_REALM_LIBRARIES } from "../scripts/test262-realm-libraries.mjs";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

const TIMEOUT = 120_000;
const options = runnerOptions();
const supplied = { ...options, realmLibraries: TEST262_REALM_LIBRARIES };

it(
  "gives Temporal, with the attributes of a built-in, to a program that names it",
  async () => {
    await yieldToRpc();
    const result = await compile(
      `var date = Temporal.PlainDate.from("2024-02-29").add({ years: 1 });
if (date.toString() !== "2025-02-28") throw 1;
if (new Date(5).toTemporalInstant().epochMilliseconds !== 5) throw 2;
var key = Object.getOwnPropertyDescriptor(globalThis, "Temporal");
if (key.enumerable || !key.writable || !key.configurable) throw 3;`,
      supplied,
    );
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
  },
  TIMEOUT,
);

it(
  "leaves a program that does not name it byte for byte",
  async () => {
    const source = `var list = [1, 2]; if (new Date(5).getTime() + list.length !== 7) throw 1;`;
    await yieldToRpc();
    const without = await compile(source, options);
    await yieldToRpc();
    const withSupply = await compile(source, supplied);
    expect(without.binary.length).toBeGreaterThan(0);
    expect(Buffer.from(withSupply.binary).equals(Buffer.from(without.binary))).toBe(true);
  },
  TIMEOUT,
);
