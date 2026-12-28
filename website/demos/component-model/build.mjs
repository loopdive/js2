// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile once for the site. jco splits the downloadable component into browser modules.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { transpile } from "@bytecodealliance/jco";
import { planWasiCommand } from "../../../src/compiler/component/wrap.js";
import { compile } from "../../../src/index.js";

const source = await readFile(new URL("pixel.ts", import.meta.url), "utf8");
const { binary, component, wit, errors } = await compile(source, { target: "wasi", component: true });
if (!binary || !component || !wit) throw new Error(errors.map((e) => e.message).join("\n") || "Missing WASI component");

const { files } = await transpile(component, { name: "pixel", instantiation: "async", base64Cutoff: 0 });
const out = process.argv[2];
await mkdir(out, { recursive: true });
const latest = await planWasiCommand({ component: true, wasiVersion: "latest" }).finish(binary);
await writeFile(join(out, "pixel-p1.wasm"), binary);
await writeFile(join(out, "pixel.wasm"), component);
await writeFile(join(out, "pixel-p3.wasm"), latest.component);
await writeFile(join(out, "pixel.wit"), wit);
for (const [file, bytes] of Object.entries(files)) {
  if (file.endsWith(".wasm") || file === "pixel.js") await writeFile(join(out, file), bytes);
}
