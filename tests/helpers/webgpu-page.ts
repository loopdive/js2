// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Runs compiled Python programs in a page of a Chromium without a window, on its software driver for WebGPU. */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import type { PythonOutcome } from "../../src/runtime/python-run.js";

const PAGE = `<script type="module">
import { runPython, webgpuDevice } from "/run.js";
const answer = (result) => fetch("/", { method: "POST", body: JSON.stringify(result) });
try {
  const module = new Uint8Array(await (await fetch("/program.wasm")).arrayBuffer());
  const { output, error } = await runPython(module, await webgpuDevice(navigator.gpu));
  await answer({ output, error });
} catch (thrown) {
  await answer({ fault: String(thrown?.stack ?? thrown) });
}
</script>`;

const FLAGS = [
  "--headless",
  "--no-sandbox",
  "--no-first-run",
  "--enable-unsafe-webgpu",
  "--use-webgpu-adapter=swiftshader",
];

async function runtimeOfPages(): Promise<string> {
  const source = (name: string) => JSON.stringify(resolve(import.meta.dirname, "../../src/runtime", name));
  const contents = `export { runPython } from ${source("python-run.ts")};
    export { webgpuDevice } from ${source("webgpu-kernels.ts")};`;
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: import.meta.dirname },
    bundle: true,
    format: "esm",
    write: false,
  });
  return outputFiles[0]!.text;
}

const bodyOf = async (request: IncomingMessage): Promise<string> =>
  Buffer.concat(await Array.fromAsync(request)).toString("utf8");

/** `chromium`: the executable. */
export async function runOnWebgpu(chromium: string, module: Uint8Array): Promise<PythonOutcome> {
  const runtime = await runtimeOfPages();
  const files: Readonly<Record<string, readonly [type: string, content: string | Uint8Array]>> = {
    "/": ["text/html", PAGE],
    "/run.js": ["text/javascript", runtime],
    "/program.wasm": ["application/wasm", module],
  };
  const { promise, resolve: answered, reject } = Promise.withResolvers<PythonOutcome & { readonly fault?: string }>();
  const server = createServer(async (request, response) => {
    if (request.method === "POST") answered(JSON.parse(await bodyOf(request)));
    const [type, content] = files[request.url!] ?? ["text/plain", ""];
    response.setHeader("content-type", type).end(content);
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const profile = mkdtempSync(join(tmpdir(), "js2-webgpu-"));
  const { port } = server.address() as AddressInfo;
  const browser = spawn(chromium, [...FLAGS, `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/`], {
    stdio: "ignore",
    detached: true,
  });
  const closed = new Promise<void>((done) => browser.once("close", () => done()));
  browser.once("error", reject);
  try {
    const { fault, ...outcome } = await promise;
    if (fault) throw new Error(fault);
    return outcome;
  } finally {
    // Its helper processes too, which would go on writing into the profile.
    if (browser.pid) process.kill(-browser.pid, "SIGKILL");
    await closed;
    server.closeAllConnections();
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
