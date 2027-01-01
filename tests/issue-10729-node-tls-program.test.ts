// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10729: both ends of `node:tls` in one WASI command, and what a program without TLS holds of it. */
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { freeNames } from "../src/ir/realm/realm-script-names.js";
import { RUNTIME } from "../src/node/library/generated/node-files.js";
import { shippedFiles, wholeModules } from "../src/node/library/library-text.js";
import { WASI_LIBRARY } from "../src/node/library/shipped-library.js";
import { ts } from "../src/ts-api.js";
import { certificate } from "./helpers/certificates.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

describe("#10729 what a program holds", () => {
  const held = (module: string, ...words: string[]) =>
    shippedFiles(WASI_LIBRARY, wholeModules([module]), (name) => words.includes(name)).bindings.map(({ name }) => name);
  const TLS = ["tls/wrap", "tls/secure-context", "tls/roots", "tls-protocol/connection"];

  it("has TLS only where its text names it, though http2 loads Node's files for that", () => {
    expect(held("http2", "createServer")).not.toEqual(expect.arrayContaining(TLS));
    for (const name of TLS) expect(held("http2", "createServer")).not.toContain(name);
    expect(held("http2", "createSecureServer")).toEqual(expect.arrayContaining(TLS));
    expect(held("tls", "tls")).toEqual(expect.arrayContaining(TLS));
  });
  it("does not take an address in a text for the module", () => {
    for (const module of ["http2", "crypto"])
      expect(held(module, "https", "tls").filter((name) => /^tls(-protocol)?\/(?!class|default)/.test(name))).toEqual(
        [],
      );
  });
  it("has no binding that takes a global of Node, which a simulation has and a program may lack", () => {
    const taking = Object.entries(RUNTIME).flatMap(([name, text]) => {
      const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
      const taken = freeNames(file).filter(({ text }) => text === "Buffer" || text === "process");
      const declared = /^(const|import|class|function) [^=(]*\b(Buffer|process)\b/m.test(text);
      return taken.length > 0 && !declared ? [name] : [];
    });
    expect(taking).toEqual([]);
  });
});

const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const cert = new X509Certificate(certificate({ keys })).toString();
const PROGRAM = `import { duplexPair } from "node:stream";
import tls from "node:tls";
const key = ${JSON.stringify(keys.privateKey.export({ type: "pkcs8", format: "pem" }))};
const cert = ${JSON.stringify(cert)};
const log = (...parts) => console.log(parts.map(String).join(" "));
async function meet(name, given) {
  const [near, far] = duplexPair();
  const server = new tls.TLSSocket(far, { isServer: true, key, cert, ALPNProtocols: ["b", "a"] });
  server.on("data", (bytes) => server.write(bytes));
  server.on("end", () => server.end("bye"));
  server.on("error", () => {});
  const client = tls.connect({
    socket: near, ca: cert, ecdhCurve: "X25519", ALPNProtocols: ["a"], checkServerIdentity: () => undefined, ...given,
  });
  let got = "";
  client.setEncoding("utf8");
  client.on("data", (text) => { got += text; });
  client.on("secureConnect", () => {
    log(name, client.authorized, client.getProtocol(), client.getCipher().name, client.alpnProtocol);
    client.end("x".repeat(20000));
  });
  await new Promise((done) => {
    client.on("end", done);
    client.on("error", (error) => { log(name, error.code); done(); });
  });
  log(name, got.length, got.slice(-4));
}
await meet("newest", {});
await meet("before", { maxVersion: "TLSv1.2", ecdhCurve: "X25519:P-256" });
await meet("no curve", { maxVersion: "TLSv1.2" });
await meet("unknown", { ca: undefined });
`;

it("#10729 speaks TLS 1.3 and 1.2 with itself and refuses a stranger, as in Node", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(node.lines.length).toBeGreaterThan(7);
  expect(wasi.lines).toEqual(node.lines);
});
