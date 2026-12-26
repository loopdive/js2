// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8908 — a program that names Temporal gets the library of the compiler.
import { expect, it } from "vitest";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

const TIMEOUT = 120_000;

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
      runnerOptions(),
    );
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
  },
  TIMEOUT,
);
