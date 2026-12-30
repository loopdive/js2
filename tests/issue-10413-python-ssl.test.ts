// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10413 CPython TLS in guest memory", { timeout: 60_000 }, () => {
  it("uses the built-in module with client verification and no host trust store", async () => {
    const program = `import _ssl, ssl, sys
print(_ssl.__spec__.origin, "_ssl" in sys.builtin_module_names)
ctx = ssl.create_default_context()
print(ctx.check_hostname, ctx.verify_mode == ssl.CERT_REQUIRED)
print(ssl.OPENSSL_VERSION.startswith("OpenSSL 3."), bool(ctx.get_ciphers()))
try: ctx.load_verify_locations(cadata="not a certificate")
except ssl.SSLError: print("invalid certificate")
print(ctx.cert_store_stats()["x509_ca"], ssl.RAND_status())`;
    expect(await linesOf(program)).toEqual([
      "built-in True",
      "True True",
      "True True",
      "invalid certificate",
      "0 True",
    ]);
  });

  it("starts a client handshake over memory BIOs and rejects an EOF before peer verification", async () => {
    const program = `import ssl
ctx = ssl.create_default_context()
incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
client = ctx.wrap_bio(incoming, outgoing, server_hostname="localhost")
try: client.do_handshake()
except ssl.SSLWantReadError: print("needs peer")
print(client.server_hostname, outgoing.pending > 0, incoming.pending)
print(len(outgoing.read()) > 0, outgoing.pending)
incoming.write_eof()
print(incoming.eof)
try: client.do_handshake()
except ssl.SSLEOFError: print("no verified peer")`;
    expect(await linesOf(program)).toEqual(["needs peer", "localhost True 0", "True 0", "True", "no verified peer"]);
  });

  it("refuses socket attachment even for a socket object created without a descriptor", async () => {
    const program = `import socket, ssl
ctx = ssl.create_default_context()
s = socket.socket.__new__(socket.socket)
try: ctx._wrap_socket(s, False, "localhost")
except NotImplementedError as error: print(error)`;
    expect(await linesOf(program)).toEqual(["TLS sockets are unavailable on WASI"]);
  });
});
