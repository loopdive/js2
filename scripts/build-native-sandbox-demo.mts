// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Regenerate the browser guest with node --import tsx scripts/build-native-sandbox-demo.mts
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileProject } from "../src/index.js";

const page = resolve(import.meta.dirname, "../website/public/demos/native-sandbox");
const result = await compileProject(resolve(page, "probe.js"), {
  target: "linear",
  environment: "wasi",
  laneWidth: "open",
  emulateNode: true,
  prefer: "fast",
  optimize: 4,
});
if (!result.success) throw new Error(result.errors.map((error) => error.message).join("\n"));
const module = new WebAssembly.Module(result.binary as BufferSource);
if (WebAssembly.Module.imports(module).some((entry) => entry.module !== "wasi_snapshot_preview1"))
  throw new Error("The browser demo requires only WASI Preview 1 imports");
writeFileSync(resolve(page, "probe.wasm"), result.binary);
