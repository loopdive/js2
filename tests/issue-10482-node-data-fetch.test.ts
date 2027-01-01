// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { commands, printed } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const source = `
async function main() {
  console.log(typeof fetch, fetch.name, fetch.length, Object.keys(globalThis).includes("fetch"));
  const r = await fetch(new Request("data:TEXT/PLAIN;CharSet=UTF-8,hé%20there+?q#skip"));
  const copy = r.clone();
  console.log(r.url, copy.url, r.type, copy.type, r.status, r.statusText, r.ok, r.redirected);
  console.log(r.headers.get("content-type"), await r.text(), r.bodyUsed, copy.bodyUsed, await copy.text());
  for (const response of [r, copy]) {
    try { response.headers.set("x", "1"); } catch (e) { console.log(e.name); }
  }
  const bytes = await (await fetch("data:,%00%FF%2B%xx")).bytes();
  console.log(bytes.join(","));
  for (const url of ["data:;base64,SGk", "data:;base64,QQ%3D%3D", "data:;charset=utf-8,hé", "data:bad,a"]) {
    const response = await fetch(url);
    console.log(response.headers.get("content-type"), await response.text());
  }
  const head = await fetch("data:,body", {method:"HEAD"});
  console.log(head.body === null, await head.text(), head.bodyUsed);
  for (const url of ["data:bad", "data:;base64,a", "data:;base64,@@", "/relative"]) {
    try { await fetch(url); } catch (e) { console.log(e.name, e.message); }
  }
  try { await fetch("data:,x", {signal: AbortSignal.abort("stop")}); } catch (e) { console.log(e); }
  const controller = new AbortController();
  const pending = fetch("data:,x", {signal: controller.signal});
  controller.abort("changed");
  try { await pending; } catch (e) { console.log(e); }
  try { await fetch(); } catch (e) { console.log(e.name); }
  console.log("done");
}
const result = main();
`;

it.each(["wasi", "linear"] as const)(
  "fetches self-contained responses like Node on %s",
  async (target) => {
    const out = printed(source);
    expect(out).toContain("changed\nTypeError\ndone");
    // Run transport checks only in the guest. The native reference never needs a network.
    const unsupported = `
      async function check() {
        for (const [url, init] of [["https://example.invalid/"], ["data:,body", { integrity: "sha256-bad" }]]) {
          try { await fetch(url, init); } catch (error) { console.log(error.name, error.cause.message); }
        }
      }`;
    const program = source + unsupported + "result.then(check);";
    const { binary } = await commands(program, { platform: "node", target, ir: true, skipSemanticDiagnostics: true });
    expect(await runWasiModule(binary)).toEqual({
      status: 0,
      out:
        out +
        "TypeError js2 fetch has no transport for this URL\nTypeError js2 fetch cannot verify subresource integrity\n",
      err: "",
    });
  },
  300_000,
);
