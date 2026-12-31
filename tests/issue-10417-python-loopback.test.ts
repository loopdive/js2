// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const start = `import errno, os, select, socket, stat
def rejected(call, code, *args):
    try:
        call(*args)
    except OSError as e:
        if e.errno == code:
            return
        raise
    raise AssertionError((call, code))
`;

describe("#10417 CPython IPv4 loopback", { timeout: 60_000 }, () => {
  it("resolves guest addresses without sending names or traffic to the host", async () => {
    const program =
      start +
      `
addr = '127.0.0.1'
print(socket.gethostname(), socket.gethostbyname('LOCALHOST.'), socket.getfqdn(addr))
print(socket.getnameinfo((addr,443), 0))
print(socket.getaddrinfo(None, 0, socket.AF_INET, socket.SOCK_STREAM, 0, socket.AI_PASSIVE)[0][-1])
pairs = socket.getaddrinfo('localhost', 123)
print([(kind.name, peer) for family, kind, proto, name, peer in pairs])
rejected(socket.gethostbyname, socket.EAI_NONAME, 'example.invalid')
rejected(socket.getaddrinfo, socket.EAI_NONAME, 'localhost', 123, 0, 0, 0, socket.AI_NUMERICHOST)
rejected(socket.socket, errno.EAFNOSUPPORT, socket.AF_INET6)
with socket.socket() as s:
    rejected(s.bind, errno.EADDRNOTAVAIL, ('192.0.2.1', 1234))
    print(s.connect_ex(('192.0.2.1', 1234)) == errno.ENETUNREACH)`;
    expect(await linesOf(program)).toEqual([
      "localhost 127.0.0.1 localhost",
      "('localhost', 'https')",
      "('0.0.0.0', 0)",
      "[('SOCK_STREAM', ('127.0.0.1', 123)), ('SOCK_DGRAM', ('127.0.0.1', 123))]",
      "True",
    ]);
  });

  it("queues connections in order and keeps data sent before accept", async () => {
    const program =
      start +
      `
with socket.socket() as server, socket.socket() as first, socket.socket() as second:
    server.bind(('', 0))
    address = ('localhost', server.getsockname()[1])
    rejected(first.connect, errno.ECONNREFUSED, address)
    rejected(second.bind, errno.EADDRINUSE, address)
    server.listen(1)
    server.setblocking(False)
    rejected(server.accept, errno.EAGAIN)
    first.connect(address)
    first.sendall(b'hello')
    rejected(second.connect, errno.ECONNREFUSED, address)
    print(select.select([server], [], [], 0)[0] == [server])
    peer, source = server.accept()
    second.connect(address)
    with peer:
        print(peer.getpeername() == source == first.getsockname(), peer.getsockname() == first.getpeername())
        print(peer.recv(3, socket.MSG_PEEK), peer.recv(8))
        peer.sendall(b'reply')
    print(first.recv(5), first.recv(1))
    server.close()
    print(second.recv(1))
    rejected(second.send, errno.EPIPE, b'after close')`;
    expect(await linesOf(program)).toEqual(["True", "True True", "b'hel' b'hello'", "b'reply' b''", "b''"]);
  });

  it("shares socket state across dup, readv, writev, half closes and poll", async () => {
    const program =
      start +
      `
left, right = socket.socketpair()
with left, right, socket.socket(fileno=os.dup(left.fileno())) as other:
    print(stat.S_ISSOCK(os.fstat(other.fileno()).st_mode), os.path.sameopenfile(left.fileno(), other.fileno()))
    left.close()
    other.setblocking(False)
    rejected(other.recv, errno.EAGAIN, 1)
    os.writev(right.fileno(), (b'abc', b'def'))
    right.shutdown(socket.SHUT_WR)
    x, y = bytearray(2), bytearray(4)
    print(os.readv(other.fileno(), (x, y)), bytes(x+y), other.recv(1))
    print(select.select([other], [other], [], 0)[:2] == ([other], [other]))
    other.sendall(b'ok')
    print(right.recvfrom(4)[0])
    right.shutdown(socket.SHUT_RD)
    rejected(other.send, errno.EPIPE, b'x')`;
    expect(await linesOf(program)).toEqual(["True True", "6 b'abcdef' b''", "True", "b'ok'"]);
  });

  it("checks exceptional descriptors and delivers queued bytes before a one-shot reset", async () => {
    const program =
      start +
      `
import struct
a, b = socket.socketpair()
with a, b:
    linger = struct.pack("ii", 1, 0)
    a.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, linger)
    print(a.getsockopt(socket.SOL_SOCKET, socket.SO_LINGER, len(linger)) == linger)
    print(select.select([b], [], [b], 0))
    a.sendall(b'x')
    a.close()
    print(select.select([b], [], [b], 0) == ([b], [], []))
    print(b.recv(1))
    rejected(b.recv, errno.ECONNRESET, 1)
    print(b.recv(1))
for read, write, exceptional in (([255], [], []), ([], [255], []), ([], [], [255])):
    rejected(select.select, errno.EBADF, read, write, exceptional, 0)`;
    expect(await linesOf(program)).toEqual(["True", "([], [], [])", "True", "b'x'", "b''"]);
  });

  it("keeps datagram boundaries, empty messages, senders and port namespaces separate", async () => {
    const program =
      start +
      `
with socket.socket() as tcp, socket.socket(type=socket.SOCK_DGRAM) as server, socket.socket(type=socket.SOCK_DGRAM) as client:
    tcp.bind(('127.0.0.1', 0))
    address = tcp.getsockname()
    server.bind(address)
    client.sendto(b'datagram', address)
    source = client.getsockname()
    client.sendto(b'', address)
    print(server.recvfrom(4, socket.MSG_PEEK) == (b'data', source))
    print(server.recvfrom(3) == (b'dat', source), server.recvfrom(8) == (b'', source))
    server.connect(source)
    client.connect(address)
    with socket.socket(type=socket.SOCK_DGRAM) as stranger:
        stranger.sendto(b'ignored', address)
    os.writev(client.fileno(), (b'one', b'two'))
    print(server.recv(8))
    server.send(b'abc')
    print(client.recvfrom(12) == (b'abc', address))
    rejected(client.sendto, errno.ENETUNREACH, b'private', ('192.0.2.1', 53))
    rejected(client.send, errno.EMSGSIZE, b'.'*65508)
    client.send(b'.'*65507)
    print(len(server.recv(65507)))
    server.setblocking(False)
    rejected(server.recv, errno.EAGAIN, 1)`;
    expect(await linesOf(program)).toEqual(["True", "True True", "b'onetwo'", "True", "65507"]);
  });

  it("preserves short WAITALL input until more bytes arrive or the peer closes", async () => {
    const program =
      start +
      `
a, b = socket.socketpair()
with a, b:
    a.send(b'x')
    rejected(b.recv, errno.EDEADLK, 2, socket.MSG_WAITALL)
    a.send(b'y')
    print(b.recv(2, socket.MSG_WAITALL))
    a.send(b'z')
    b.setblocking(False)
    print(b.recv(2, socket.MSG_WAITALL))
    a.send(b'w')
    a.shutdown(socket.SHUT_WR)
    b.setblocking(True)
    print(b.recv(2, socket.MSG_WAITALL))`;
    expect(await linesOf(program)).toEqual(["b'xy'", "b'z'", "b'w'"]);
  });

  it("routes datagrams on a shared port to the socket connected to each sender", async () => {
    const program = `import socket
def udp(port=0):
    s = socket.socket(type=socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.setblocking(False)
    s.bind(('127.0.0.1', port))
    return s
with udp() as x, udp() as y, udp() as a, udp(a.getsockname()[1]) as b:
    a.connect(x.getsockname())
    b.connect(y.getsockname())
    x.sendto(b'x', a.getsockname())
    y.sendto(b'y', b.getsockname())
    print(a.recv(1), b.recv(1))`;
    expect(await linesOf(program)).toEqual(["b'x' b'y'"]);
  });

  it("keeps a pending stream when accept runs out of descriptors", async () => {
    const program =
      start +
      `
with socket.create_server(('127.0.0.1', 0)) as listener:
    with socket.create_connection(listener.getsockname()) as client:
        client.sendall(b'pending')
        copies = []
        try:
            while True: copies.append(os.dup(listener.fileno()))
        except OSError as e:
            if e.errno != errno.EMFILE: raise
        rejected(listener.accept, errno.EMFILE)
        os.close(copies.pop())
        peer, address = listener.accept()
        with peer: print(peer.recv(10), address == client.getsockname())
        for fd in copies: os.close(fd)`;
    expect(await linesOf(program)).toEqual(["b'pending' True"]);
  });
});
