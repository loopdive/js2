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

  it("rejects a socket without a valid descriptor", async () => {
    const program = `import errno, socket, ssl
ctx = ssl.create_default_context()
s = socket.socket.__new__(socket.socket)
try: ctx._wrap_socket(s, False, "localhost")
except OSError as error: print(error.errno == errno.EBADF)`;
    expect(await linesOf(program)).toEqual(["True"]);
  });

  it("sends a TLS ClientHello through a non-owning socket BIO and rejects an unverified peer", async () => {
    const program = `import socket, ssl
ctx = ssl.create_default_context()
client, peer = socket.socketpair()
client.setblocking(False)
with peer, ctx.wrap_socket(client, server_hostname='localhost', do_handshake_on_connect=False) as tls:
    try: tls.do_handshake()
    except ssl.SSLWantReadError: print("needs peer")
    request = peer.recv(4096)
    print(request[0] == 22, b'localhost' in request)
    peer.shutdown(socket.SHUT_WR)
    try: tls.do_handshake()
    except ssl.SSLEOFError: print("no verified peer")`;
    expect(await linesOf(program)).toEqual(["needs peer", "True True", "no verified peer"]);
  });

  it("honors nonblocking mode set via a duplicate after wrapping a socket", async () => {
    const program = `import os, socket, ssl
ctx = ssl.create_default_context()
client, peer = socket.socketpair()
with peer, ctx.wrap_socket(client, server_hostname='localhost', do_handshake_on_connect=False) as tls:
    other = os.dup(tls.fileno())
    try: os.set_blocking(other, False)
    finally: os.close(other)
    print(tls.gettimeout(), os.get_blocking(tls.fileno()))
    try: tls.do_handshake()
    except ssl.SSLWantReadError: print("needs peer")
    print(peer.recv(1) == bytes([22]))`;
    expect(await linesOf(program)).toEqual(["None False", "needs peer", "True"]);
  });

  it("reports failed connect_ex as terminal even when the BIO would normally retry", async () => {
    const program = `import errno, socket, ssl
ctx = ssl.create_default_context()
with ctx.wrap_socket(socket.socket(), server_hostname='localhost') as tls:
    tls.setblocking(False)
    print(tls.connect_ex(('127.0.0.1', 1)) == errno.ECONNREFUSED)
    try: tls.send(b'x')
    except OSError as e: print(e.errno == errno.ENOTCONN)`;
    expect(await linesOf(program)).toEqual(["True", "True"]);
  });
});
