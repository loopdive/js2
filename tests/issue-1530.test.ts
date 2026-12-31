// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

describe("#1530: the native messaging example as a WASI command", () => {
  it("asks its host only for WASI", async () => {
    const entry = fileURLToPath(new URL("../examples/native-messaging/nm_js2wasm_node_fs.ts", import.meta.url));
    const result = await compileProject(entry, { target: "wasi" });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(result.binary as BufferSource));
    expect(new Set(imports.map(({ module }) => module))).toEqual(new Set(["wasi_snapshot_preview1"]));
  });
});

describe("#389: a large raw write grows the memory", () => {
  it("writes 1 MiB to the standard output", async () => {
    const { out, status } = await runWasiCommand(`
      const bytes = new Uint8Array(1048576);
      for (let i = 0; i < bytes.length; i++) bytes[i] = 32 + (i % 90);
      process.stdout.write(bytes);`);
    expect(status).toBe(0);
    expect(out.length).toBe(1048576);
    expect([...out].every((letter, i) => letter.charCodeAt(0) === 32 + (i % 90))).toBe(true);
  });
});
