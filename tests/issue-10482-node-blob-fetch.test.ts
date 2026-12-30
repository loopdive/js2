// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { commands, printed } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

it("loads Node object URLs for global calls without a node: import", async () => {
  const source = `
    async function read() {
      const id = URL.createObjectURL(new Blob(["<svg></svg>"], { type:"image/svg+xml" }));
      const result = await (await fetch(id)).blob();
      URL.revokeObjectURL(id);
      console.log(result.size, result.type, await result.text());
    }
    read();
  `;
  const { binary } = await commands(source, {
    platform: "node",
    target: "wasi",
    ir: true,
    emitWat: false,
    performanceReport: false,
    skipSemanticDiagnostics: true,
  });
  expect(await runWasiModule(binary)).toEqual({ status: 0, out: "11 image/svg+xml <svg></svg>\n", err: "" });
}, 300_000);

const script = `import {Blob as NodeBlob, File as NodeFile, resolveObjectURL} from "node:buffer";
import {URL as NodeURL} from "node:url";
async function run() {
  console.log("same",URL===NodeURL,new NodeURL("https://a.test/").searchParams instanceof URLSearchParams);
  console.log("data",await (await fetch("data:,hi%20there")).text());
  const b = new Blob(["A€xyz"], {type:"TEXT/PLAIN"});
  const url = URL.createObjectURL(b);
  console.log(Blob === NodeBlob, File === NodeFile, url.startsWith("blob:nodedata:"), await resolveObjectURL(url).text());
  const r = await fetch(url + "#frag");
  const clone = r.clone();
  const blob = await r.blob();
  console.log("body", r.url===url, r.type, r.status, r.statusText, r.headers.get("content-type"),
    r.headers.get("content-length"), blob instanceof NodeBlob, await blob.text(), await clone.text());
  try { r.headers.append("x","a"); } catch (e) { console.log(e.name); }
  for(const range of ["bytes=1-3","bytes=-3","bytes=0-","bytes=0-77","bytes=2-1","bytes=80-90","bad"]) {
    try {
      const part = await fetch(url,{headers:{range}});
      console.log(part.status, part.statusText, part.headers.get("content-range"),part.headers.get("content-length"), await part.text());
    } catch(e) { console.log("range",e.name,e.message,e.cause?.message); }
  }
  for(const [suffix,method] of [["?query","GET"],["","POST"],["","HEAD"]]) {
    try { await fetch(url+suffix,{method}); } catch(e) { console.log(method,e.name,e.message,e.cause?.message); }
  }
  const pending = fetch(url);
  NodeURL.revokeObjectURL(url);
  console.log("pending",await (await pending).text());
  try { await fetch(url); } catch (e) { console.log("revoked",e.name,e.message); }
  const second = NodeURL.createObjectURL(new NodeFile([new Uint8Array([0,255,42])],"abc"));
  console.log("bytes", (await (await fetch(second)).bytes()).join(","));
  URL.revokeObjectURL(second);
  console.log("copied",await new Response(b).text(),await new Request("data:,", {method:"POST",body:b}).text());
  const controller = new AbortController();
  const third = URL.createObjectURL(b);
  const stopped = fetch(third,{signal:controller.signal});
  controller.abort("stopped");
  try { await stopped; } catch (e) { console.log(e); }
  URL.revokeObjectURL(third);
  const multi = URL.createObjectURL(new Blob(["a", "bb", "ccc"]));
  const reader = (await fetch(multi)).body.getReader();
  const sizes = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    sizes.push(chunk.value.length);
  }
  URL.revokeObjectURL(multi);
  console.log("chunks",sizes.join(","));
  const form = new FormData();
  form.set("image",b,"a.txt");
  const parsed = await new Response(form).formData();
  console.log("form",parsed.get("image").name, await parsed.get("image").text());
  console.log("done");
}
run().catch(e=>console.log("top",e.name,e.message));`;

it.each(["wasi", "linear"] as const)(
  "shares Node Blob registrations with fetch on %s",
  async (target) => {
    const out = printed(
      script
        .replace(
          /^import .* from "node:buffer";/m,
          'const {Blob:NodeBlob,File:NodeFile,resolveObjectURL}=require("node:buffer");',
        )
        .replace(/^import .* from "node:url";/m, 'const {URL:NodeURL}=require("node:url");'),
    );
    expect(out).toContain("same true true\ndata hi there");
    expect(out).toContain("206 Partial Content bytes 1-3/7 3 €");
    expect(out).toContain("pending A€xyz\nrevoked TypeError fetch failed");
    expect(out).toContain("chunks 1,2,3");
    expect(out).toContain("form a.txt A€xyz\ndone");
    const { binary } = await commands(script, {
      fileName: "blob.mjs",
      platform: "node",
      target,
      ir: true,
      emitWat: false,
      performanceReport: false,
      skipSemanticDiagnostics: true,
    });
    expect(await runWasiModule(binary)).toEqual({ status: 0, out, err: "" });
  },
  420_000,
);
