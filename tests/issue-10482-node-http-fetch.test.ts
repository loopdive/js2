// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { commands, printed } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { runCommand } from "../src/threads.js";

it("reports the supplied total to node:os and keeps the transport variable private", async () => {
  const { binary } = await commands(
    `
    import { totalmem } from "node:os";
    if (totalmem() !== 2 ** 34 || "JS2_WASI_TOTAL_MEMORY" in process.env) throw Error("wrong total");
  `,
    { fileName: "memory.mjs", target: "wasi", platform: "node", ir: true, skipSemanticDiagnostics: true },
  );
  expect(runCommand(binary, { totalMemory: 2 ** 34 })).toBe(0);
}, 180_000);

const server = `
import http from "node:http";
const server = http.createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8").on("data", chunk => { body += chunk; });
  req.on("end", () => {
    console.log("got", req.method, req.url, req.headers["x-flag"], body.length);
    if (req.url === "/go") {
      res.writeHead(303, {Location: "/next#gone"});
      res.end("go");
      return;
    }
    res.writeHead(201, "Created", {"x-echo": req.method, "set-cookie": ["a=b", "a=c"]});
    res.write("hello ");
    res.end(body || "world");
  });
});
server.listen(0, "127.0.0.1", async () => {
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const r = await fetch(base + "/one?two#skip", {method:"POST", headers:{"x-flag":"hey"}, body:"hé!"});
    const copy = r.clone();
    console.log("reply", r.status, r.statusText, r.type, r.url.slice(base.length), r.headers.get("x-echo"),
      r.headers.getSetCookie().join(","), await r.text(), await copy.text());
    const head = await fetch(base + "/head", {method:"HEAD"});
    console.log("head", head.status, head.body === null, await head.text());
    const followed = await fetch(base + "/go", {method:"POST", body:"x"});
    console.log("redirect", followed.redirected, followed.url.slice(base.length), await followed.text());
    const manual = await fetch(base + "/go", {redirect:"manual"});
    console.log(manual.status, manual.redirected, await manual.text());
    try { await fetch(base + "/go", {redirect:"error"}); } catch (e) { console.log(e.name, e.message); }
  } finally {
    server.close(() => console.log("closed"));
  }
});
`;

it.each(["wasi", "linear"] as const)(
  "uses node:http in the same command for fetch on %s",
  async (target) => {
    const out = printed(server.replace('import http from "node:http";', 'const http = require("node:http");'));
    expect(out).toContain("redirect true /next hello world");
    expect(out).toContain("TypeError fetch failed\nclosed");
    const { binary } = await commands(server, {
      fileName: "server.mjs",
      platform: "node",
      target,
      ir: true,
      emitWat: false,
      performanceReport: false,
      skipSemanticDiagnostics: true,
    });
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource));
    expect(new Set(imports.map((item) => item.module))).toEqual(new Set(["wasi_snapshot_preview1"]));
    expect(await runWasiModule(binary)).toEqual({ status: 0, out, err: "" });
  },
  420_000,
);
