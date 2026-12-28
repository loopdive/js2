// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { probe } from "../website/public/demos/native-sandbox/run.js";

const path = resolve(import.meta.dirname, "../website/public/demos/native-sandbox/probe.wasm");
const guest = new WebAssembly.Module(readFileSync(path) as BufferSource);

describe("native sandbox demo", () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 7])("applies permission mask %i to the guest", (mask) => {
    const env = Boolean(mask & 1);
    const read = Boolean(mask & 2);
    const write = Boolean(mask & 4);
    const input = "<hello> 🌐";
    expect(probe(guest, { env, read, write, input })).toEqual({
      stdout: [
        "2 + 3 = 5",
        env ? "DEMO_KEY demo-42" : "DEMO_KEY hidden",
        read ? `read ${input}` : "read denied",
        write ? "write succeeded" : "write denied",
        "",
      ].join("\n"),
      written: write ? "hello from js2" : null,
    });
  });
  it("drops files and the environment before the next run", () => {
    probe(guest, { env: true, read: true, write: true, input: "previous" });
    expect(probe(guest, { env: false, read: false, write: false, input: "" })).toEqual({
      stdout: "2 + 3 = 5\nDEMO_KEY hidden\nread denied\nwrite denied\n",
      written: null,
    });
  });
});
