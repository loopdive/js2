// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Standalone output compared with the embedded wasm32-wasi CPython 3.14.6 guest. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python socket on %s", (backend) => {
  async function run(text: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    const result = await runPython(binary);
    expect(result.error).toBeUndefined();
    return result.output;
  }

  it("exports the 156 integer constants from the WASI guest", async () => {
    const output = await run(String.raw`import _socket
for key in sorted(dir(_socket)):
    value=getattr(_socket,key)
    if key.isupper() and type(value) is int:
        print(key,value)
`);
    expect(createHash("sha256").update(output).digest("hex")).toBe(
      "d4b0ef94609ff6bbda1e9ce238ef065b667e2a0f5ab0d75026b60a72b0810cb7",
    );
  });

  it("resolves guest names and services and converts integer addresses", async () => {
    expect(
      await run(String.raw`import socket as s
print(s.AF_INET,repr(s.SOCK_STREAM),s.has_ipv6)
print(s.getaddrinfo("localhost",80))
print(s.getaddrinfo(None,0,s.AF_INET,s.SOCK_DGRAM,0,s.AI_PASSIVE))
print(s.getaddrinfo("localhost.","https",0,0,0,s.AI_CANONNAME))
print(s.getnameinfo(("127.0.0.1",80),0))
print(s.getnameinfo(("127.0.0.2",443),s.NI_NUMERICSERV))
print(s.gethostbyaddr("localhost"),s.inet_aton("127.1"),s.inet_ntoa(b'\x01\x02\x03\x04'))
print(s.htons(1234),s.ntohl(12345678))
try: s.getaddrinfo("invalid",80)
except s.gaierror as e: print(e.errno,e.strerror)
`),
    ).toBe(String.raw`1 <SocketKind.SOCK_STREAM: 6> False
[(<AddressFamily.AF_INET: 1>, <SocketKind.SOCK_STREAM: 6>, 6, '', ('127.0.0.1', 80)), (<AddressFamily.AF_INET: 1>, <SocketKind.SOCK_DGRAM: 5>, 17, '', ('127.0.0.1', 80))]
[(<AddressFamily.AF_INET: 1>, <SocketKind.SOCK_DGRAM: 5>, 17, '', ('0.0.0.0', 0))]
[(<AddressFamily.AF_INET: 1>, <SocketKind.SOCK_STREAM: 6>, 6, 'localhost', ('127.0.0.1', 443))]
('localhost', 'http')
('127.0.0.2', '443')
('localhost', [], ['127.0.0.1']) b'\x7f\x00\x00\x01' 1.2.3.4
53764 1315027968
-2 Name or service not known
`);
  });

  it("connects the original socketpair and preserves EOF after half-close", async () => {
    expect(
      await run(String.raw`import socket as s, os, select
print(s.AF_INET,repr(s.SOCK_STREAM),s.has_ipv6)
a,b=s.socketpair()
print(a.family,a.type,a.proto,a.getblocking(),a.gettimeout(),a.getsockname(),b.getsockname())
print(a.getpeername()==b.getsockname(),b.getpeername()==a.getsockname())
print(a.send(b'abc'),select.select([b],[],[],0)[0]==[b])
print(b.recv(2),b.recv(1))
a.setblocking(False)
try: a.recv(1)
except OSError as e: print(type(e).__name__,e.errno)
a.shutdown(s.SHUT_WR)
print(b.recv(4))
a.close()
b.close()
`),
    ).toBe(String.raw`1 <SocketKind.SOCK_STREAM: 6> False
1 6 0 True None ('127.0.0.1', 49152) ('127.0.0.1', 49153)
True True
3 True
b'ab' b'c'
BlockingIOError 6
b''
`);
  });

  it("delivers bounded packets, including empty packets and peek", async () => {
    expect(
      await run(String.raw`import socket as s, select
with s.socket(type=s.SOCK_DGRAM) as server, s.socket(type=s.SOCK_DGRAM) as client:
    server.bind(('127.0.0.1',0))
    server.setblocking(False)
    dest=server.getsockname()
    print(client.sendto(b"fish",dest), client.sendto(b"",dest))
    print(server.recvfrom(2,s.MSG_PEEK))
    out=bytearray(b'------')
    print(server.recvfrom_into(out),out)
    print(server.recvfrom(1))
    try: server.recv(2)
    except BlockingIOError as e: print(e.errno)
    client.connect(dest)
    client.sendall(b"hello")
    print(server.recv(5))
    print(server.sendto(b"abc",client.getsockname()),client.recv(2))
`),
    ).toBe(String.raw`4 0
(b'fi', ('127.0.0.1', 49153))
(4, ('127.0.0.1', 49153)) bytearray(b'fish--')
(b'', ('127.0.0.1', 49153))
6
b'hello'
3 b'ab'
`);
  });

  it("shares socket descriptions with selectors, os.read and os.write", async () => {
    expect(
      await run(String.raw`import os, socket as s, select, selectors
a,b=s.socketpair()
with selectors.DefaultSelector() as sel:
    sel.register(b,selectors.EVENT_READ)
    print(sel.select(0))
    copy=a.dup()
    a.close()
    print(os.write(copy.fileno(),b"hello"))
    print([(key.fileobj is b,events) for key,events in sel.select(0)])
    print(b.recv(2,s.MSG_PEEK),b.recv(2),os.read(b.fileno(),3))
    copy.close()
    print(b.recv(1),b.getblocking())
    b.close()
`),
    ).toBe(String.raw`[]
5
[(True, 1)]
b'he' b'he' b'llo'
b'' True
`);
  });

  it("copies mutable buffers and accepts queued connections in order", async () => {
    expect(
      await run(String.raw`import socket as s, os
a,b=s.socketpair()
data=bytearray(b'abc')
a.sendall(data)
data.extend(b'd')
print(data,b.recv(3,s.MSG_WAITALL))
a.send(data)
data.clear()
print(b.recv(4))
a.close()
b.close()
listener=s.socket()
listener.bind(('127.0.0.1',0))
listener.listen(2)
first, second=s.socket(),s.socket()
first.connect(listener.getsockname())
second.connect(listener.getsockname())
first.sendall(b'first')
second.sendall(b'second')
for client in (first,second):
    peer,address=listener.accept()
    print(address==client.getsockname(),peer.recv(8))
    client.close()
    peer.close()
listener.close()
`),
    ).toBe("bytearray(b'abcd') b'abc'\nb'abcd'\nTrue b'first'\nTrue b'second'\n");
  });

  it("keeps the descriptor open while the buffered file owns it", async () => {
    expect(
      await run(String.raw`import socket
a,b=socket.socketpair()
f=b.makefile('rb')
b.close()
a.sendall(b"line 1\nline 2\n")
a.close()
print(f.readline(),f.read())
f.close()
print(b.fileno())
`),
    ).toBe(String.raw`b'line 1\n' b'line 2\n'
-1
`);
  });

  it("runs create_server and create_connection through the same address space", async () => {
    expect(
      await run(String.raw`import socket as s
with s.create_server(('localhost',0)) as server:
    print(server.getsockname(),server.getsockopt(s.SOL_SOCKET,s.SO_ACCEPTCONN))
    with s.create_connection(server.getsockname()) as client:
        peer,address=server.accept()
        with peer:
            print(address,client.getpeername()==peer.getsockname())
            client.sendall(b'hello')
            buf=bytearray(6)
            print(peer.recv_into(buf),buf)
            print(peer.getsockopt(s.SOL_SOCKET,s.SO_TYPE))
            print(peer.getsockopt(s.SOL_SOCKET,s.SO_PROTOCOL))
`),
    ).toBe(String.raw`('127.0.0.1', 49152) 1
('127.0.0.1', 49153) True
5 bytearray(b'hello\x00')
6
6
`);
  });

  it("maps guest errors and transfers ownership with detach", async () => {
    expect(
      await run(String.raw`import socket as s, os, select
def check(f,*args):
    try: print(f(*args))
    except OSError as e: print(type(e).__name__,e.errno)
check(s.socket,s.AF_INET6)
with s.socket() as sock:
    print(sock.getsockname(),os.fstat(sock.fileno()).st_mode)
    check(sock.getpeername)
    check(sock.connect,('127.0.0.1',99))
    print(sock.connect_ex(('192.0.2.1',80)))
    sock.bind(('',0))
    sock.listen()
    sock.setblocking(False)
    check(sock.accept)
    with s.socket() as other: check(other.bind,sock.getsockname())
    check(sock.getsockopt,s.SOL_SOCKET,s.SO_ACCEPTCONN)
    check(sock.getsockopt,s.SOL_SOCKET,s.SO_PROTOCOL)
a,b=s.socketpair()
fd=a.detach()
print(a.fileno())
with s.socket(fileno=fd) as c:
    print(c.family,c.type,c.proto)
    c.sendall(b'x')
    print(b.recv(1))
b.close()
check(b.recv,1)
`),
    ).toBe(String.raw`OSError 5
('0.0.0.0', 0) 49536
OSError 53
ConnectionRefusedError 14
40
BlockingIOError 6
OSError 3
1
6
-1
1 6 6
b'x'
OSError 8
`);
  });

  it("honors errno subclasses, argument parsing and a custom __new__", async () => {
    expect(
      await run(String.raw`import errno, socket
print(socket.gaierror.__base__ is OSError, socket.herror.__base__ is OSError)
print(EnvironmentError is IOError is OSError, socket.timeout is TimeoutError)
for code in (errno.EINPROGRESS, errno.ECONNRESET, errno.ECONNREFUSED, errno.EPIPE, errno.ENOTCAPABLE, errno.EINVAL):
    print(type(OSError(code,"failed")).__name__)
e=BlockingIOError(errno.EAGAIN,"try again",3)
print(e.args,e.filename,e.characters_written)
del e.characters_written
print(hasattr(e,"characters_written"))
class Custom(OSError):
    def __new__(cls,message,tag):
        obj=super().__new__(cls,message)
        obj.tag=tag
        return obj
err=Custom("failed",tag="custom")
print(err.args,err.tag)
`),
    ).toBe(String.raw`True True
True True
BlockingIOError
ConnectionResetError
ConnectionRefusedError
BrokenPipeError
PermissionError
OSError
(6, 'try again', 3) None 3
False
('failed',) custom
`);
  });

  it("converts timeout modes and raises on an empty timed read", async () => {
    expect(
      await run(String.raw`import socket,os
socket.setdefaulttimeout(1.25)
s=socket.socket()
print(s.getblocking(),s.gettimeout(),os.get_blocking(s.fileno()))
s.setblocking(False)
print(s.getblocking(),s.gettimeout())
s.setblocking(True)
print(s.getblocking(),s.gettimeout())
s.close()
socket.setdefaulttimeout(None)
a,b=socket.socketpair()
a.settimeout(0.001)
try:a.recv(4)
except OSError as e: print(type(e).__name__,e.errno)
a.close()
b.close()
`),
    ).toBe(String.raw`True 1.25 False
False 0.0
True None
TimeoutError None
`);
  });

  it("distinguishes poll hangup from per-direction select readiness", async () => {
    expect(
      await run(String.raw`import socket as s, select
def ready(sock):
    p=select.poll()
    p.register(sock,select.POLLIN|select.POLLOUT)
    print([x[1] for x in p.poll(0)])
    print([len(g) for g in select.select([sock],[sock],[],0)])
a,b=s.socketpair()
ready(a)
b.send(b"hi")
ready(a)
b.shutdown(s.SHUT_WR)
ready(a)
print(a.recv(2))
ready(a)
b.close()
ready(a)
a.close()
`),
    ).toBe(String.raw`[2]
[0, 1, 0]
[3]
[1, 1, 0]
[8193]
[1, 1, 0]
b'hi'
[8193]
[1, 1, 0]
[8193]
[1, 0, 0]
`);
  });

  it("rejects unsupported families and out-of-range network integers", async () => {
    expect(
      await run(String.raw`import socket as s,os
def call(f,*args):
    try: print(f(*args))
    except Exception as e: print(type(e).__name__,str(e))
for fn in (s.htons,s.htonl,s.ntohs,s.ntohl):
    for n in [-1,65536,4294967296]: call(fn,n)
for f in [s.AF_INET6,42]:
    call(s.inet_ntop,f,b'0'*16)
    call(s.inet_pton,f,'1.2.3.4')
call(s.getnameinfo,('localhost',80),0)
call(s.inet_pton,s.AF_INET,'127.1')
call(s.getaddrinfo, '127.1',80)
call(s.getaddrinfo, 'localhost',70000)
call(s.gethostbyname,'<broadcast>')
`),
    ).toBe(String.raw`ValueError Cannot convert negative int
OverflowError Python int too large for C uint16_t
OverflowError Python int too large for C uint16_t
ValueError Cannot convert negative int
256
OverflowError Python int too large for C uint32_t
ValueError Cannot convert negative int
OverflowError Python int too large for C uint16_t
OverflowError Python int too large for C uint16_t
ValueError Cannot convert negative int
256
OverflowError Python int too large for C uint32_t
ValueError unknown address family 2
OSError can't use AF_INET6, IPv6 is disabled
ValueError unknown address family 42
OSError [Errno 5] Address family not supported by protocol
gaierror [Errno -2] Name or service not known
OSError illegal IP address string passed to inet_pton
gaierror [Errno -2] Name or service not known
gaierror [Errno -8] Service not supported for socket type
255.255.255.255
`);
  });
});
