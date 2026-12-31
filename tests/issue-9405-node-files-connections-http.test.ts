// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9405: the files and the connections that a program on Node's modules has within itself, and HTTP/1 on them. Neither a
// checkout of Node nor a compile: js2's own files run in the Node that runs the tests, against its `fs` where it can say
// what is right.
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { nodeBindings, UVException } from "./helpers/node-bindings.js";

describe("#9405 files", () => {
  const directory = fs.mkdtempSync(join(tmpdir(), "js2-files-"));
  afterAll(() => fs.rmSync(directory, { recursive: true }));
  const { internalBinding, settle } = nodeBindings();
  const binding = internalBinding("fs");
  const { O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_WRONLY, O_TRUNC, O_APPEND, O_DIRECTORY } = fs.constants;

  const outcome = (work: () => unknown) => {
    try {
      return work() ?? "done";
    } catch (error: any) {
      const { errno, syscall } = error instanceof UVException ? error.context : error;
      return { errno, syscall };
    }
  };
  const kindOf = (mode: number, size: number, links: number) => ({ mode: mode.toString(8), size, links });
  type Files = Record<string, (...args: any[]) => unknown>;
  const real: Files = {
    ...(fs as any),
    mkdir: fs.mkdirSync,
    rmdir: fs.rmdirSync,
    unlink: fs.unlinkSync,
    rename: fs.renameSync,
    link: fs.linkSync,
    readlink: (path) => fs.readlinkSync(path),
    symlink: (path, target) => fs.symlinkSync(target, path),
    copy: fs.copyFileSync,
    list: (path) => fs.readdirSync(path).sort(),
    read: (path) => fs.readFileSync(path, "utf8"),
    resize: (path, size) => fs.truncateSync(path, size),
    chmod: fs.chmodSync,
    write(path, text, flags) {
      const descriptor = fs.openSync(path, flags);
      fs.writeSync(descriptor, text);
      fs.closeSync(descriptor);
    },
    stat: (path) => {
      const { mode, size, nlink } = fs.lstatSync(path);
      // Linux counts the directory itself, its parent entry and each child's "..".
      if (process.platform !== "linux" && (mode & fs.constants.S_IFMT) === fs.constants.S_IFDIR) {
        const children = fs.readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory());
        return kindOf(mode, 0, 2 + children.length);
      }
      return kindOf(mode, mode & fs.constants.S_IFREG && !(mode & 0o20000) ? size : 0, nlink);
    },
  };
  const own: Files = {
    ...binding,
    mkdir: (path) => binding.mkdir(path, 0o777, false),
    symlink: (path, target) => binding.symlink(target, path, 0),
    copy: (path, dest) => binding.copyFile(path, dest, 0),
    list: (path) => binding.readdir(path, "utf8", false),
    read: (path) => binding.readFileUtf8(path, O_RDONLY),
    resize(path, size) {
      const descriptor = binding.open(path, O_RDWR, 0o666);
      binding.ftruncate(descriptor, size);
      binding.close(descriptor);
    },
    write: (path, text, flags) => binding.writeFileUtf8(path, text, flags, 0o666),
    stat(path) {
      const [, mode, links, , , , , , size] = binding.lstat(path, false);
      return kindOf(mode, mode & fs.constants.S_IFREG && !(mode & 0o20000) ? size : 0, links);
    },
  };
  const NEW = O_WRONLY | O_CREAT | O_TRUNC;
  // These failures depend on Linux path semantics or errno values. In particular, rmdir("/ln/")
  // on macOS removes the target, changing the tree for every subsequent step.
  type Step = [string, ...unknown[]];
  const linuxFailure = (errno: number, ...step: Step) => ({
    step,
    error: { errno, syscall: step[0] === "read" ? "open" : step[0] },
  });
  // prettier-ignore
  const steps: (Step | ReturnType<typeof linuxFailure>)[] = [
    ["mkdir", "/a"], ["mkdir", "/a"], ["mkdir", "/b/c"], ["write", "/a/f", "hello", NEW], ["read", "/a/f"],
    ["write", "/a/f", "no", O_WRONLY | O_CREAT | O_EXCL], ["write", "/a/f", " you", O_WRONLY | O_APPEND], ["read", "/a/f"],
    ["write", "/a/f", "J", O_WRONLY], ["read", "/a/f"], ["write", "/a/none", "x", O_WRONLY], ["write", "/a", "x", NEW],
    ["stat", "/a"], ["stat", "/a/f"], ["link", "/a/f", "/a/g"], ["stat", "/a/g"], ["chmod", "/a/g", 0o600], ["stat", "/a/f"],
    ["symlink", "/a/s", "f"], ["readlink", "/a/s"], ["readlink", "/a/f"], ["read", "/a/s"], ["write", "/a/s", "by link", NEW],
    ["read", "/a/g"], ["symlink", "/loop", "loop"], linuxFailure(-40, "read", "/loop"), ["symlink", "/dangling", "a/made"],
    ["write", "/dangling", "made", NEW], ["read", "/a/made"], ["list", "/a"], ["list", "/a/f"], ["read", "/a/f/x"],
    ["read", "/a"], ["resize", "/a/g", 2], ["read", "/a/f"], ["resize", "/a/g", 5], ["read", "/a/f"], ["copy", "/a/f", "/a/h"],
    ["copy", "/a/f", "/a"], ["rename", "/a/h", "/a/g"], ["stat", "/a/f"], linuxFailure(-39, "rmdir", "/a"),
    ["rmdir", "/a/f"], ["mkdir", "/a/d"],
    ["rename", "/a", "/a/d/e"], ["rename", "/a/f", "/a/d"], ["rename", "/a/d", "/a/f"], ["rename", "/a/d", "/d"],
    ["stat", "/a"], ["read", "/a/../d/../a/s"], ["read", "/a/f/"], ["unlink", "/a/f"], ["read", "/a/s"], ["unlink", "/a/f"],
    ["list", "/"], ["mkdir", "/real"], ["symlink", "/ln", "real"],
    linuxFailure(-20, "rmdir", "/ln/"), linuxFailure(-20, "rename", "/ln/", "/q"), linuxFailure(-20, "unlink", "/ln/"),
    linuxFailure(-21, "unlink", "/d/"), linuxFailure(-22, "rmdir", "/real/."), linuxFailure(-39, "rmdir", "/real/.."),
    ["mkdir", "/x/."], linuxFailure(-17, "mkdir", "/ln/"), ["mkdir", "/y/"], ["rename", "/y/", "/z/"],
    linuxFailure(-16, "rename", "/real/.", "/q"), ["list", "/"],
    linuxFailure(-36, "mkdir", `/${"é".repeat(200)}`), linuxFailure(-36, "mkdir", `/${"x".repeat(256)}`),
    ["write", "/d/", "x", NEW], ["read", ""],
  ];

  it("answers as the files of a Linux system do", () => {
    const mask = process.umask(0o22);
    try {
      const run = (files: Files, root: string) =>
        steps.map((item) => {
          const [name, ...args] = Array.isArray(item) ? item : item.step;
          if (!Array.isArray(item) && files === real && process.platform !== "linux") return [name, args, item.error];
          const isPath = (arg: unknown) => typeof arg === "string" && arg.startsWith("/");
          const placed = args.map((arg) => (isPath(arg) ? `${root}${arg}` : arg));
          const result = outcome(() => files[name]!(...placed));
          if (!Array.isArray(item) && files === real) expect(result, item.step.join(" ")).toEqual(item.error);
          return [name, args, result];
        });
      binding.mkdir("/root", 0o777, false);
      expect(run(own, "/root")).toEqual(run(real, directory));
    } finally {
      process.umask(mask);
    }
  });

  it("keeps a file that is open after its last name is gone, with one place for all who share a descriptor", () => {
    const descriptor = binding.open("/open", O_RDWR | O_CREAT, 0o666);
    binding.writeString(descriptor, "abcdef", null, "utf8");
    binding.unlink("/open");
    const bytes = Buffer.alloc(4);
    expect(binding.read(descriptor, bytes, 0, 4, 1)).toBe(4);
    expect(bytes.toString()).toBe("bcde");
    expect(binding.read(descriptor, bytes, 0, 4, -1)).toBe(0);
    binding.close(descriptor);
    expect(outcome(() => binding.close(descriptor))).toMatchObject({ errno: -9, syscall: "close" });
    expect(() => binding.writeString(1, "x")).toThrow("absent operations on a standard stream");
    expect(outcome(() => binding.open("/none", O_DIRECTORY, 0))).toMatchObject({ errno: -2 });
  });

  it("answers thrown, as a promise and in a later turn", async () => {
    const promise = binding.unlink("/none", binding.kUsePromises);
    settle();
    await expect(promise).rejects.toThrow("unlink");
    const request = Object.assign(new binding.FSReqCallback(), { oncomplete: vi.fn() });
    binding.unlink("/none", request);
    expect(request.oncomplete).not.toHaveBeenCalled();
    settle();
    expect(request.oncomplete.mock.calls[0]![0].context.errno).toBe(-2);
  });

  it("tells who watches a directory of what comes, changes and goes", () => {
    const { FSEvent } = internalBinding("fs_event_wrap");
    const seen: string[] = [];
    const watcher = Object.assign(new FSEvent(), {
      onchange: (_: number, kind: string, name: string) => seen.push(`${kind} ${name}`),
    });
    binding.mkdir("/watched", 0o777, false);
    watcher.start("/watched", true, false, "utf8");
    binding.writeFileUtf8("/watched/f", "x", NEW, 0o666);
    binding.unlink("/watched/f");
    settle();
    watcher.close();
    binding.writeFileUtf8("/watched/g", "x", NEW, 0o666);
    settle();
    expect(seen).toEqual(["rename f", "change f", "rename f"]);
  });
});

describe("#9405 connections", () => {
  /** Two ends of a connection, with what each has heard. */
  function connect() {
    const node = nodeBindings();
    const { TCP, TCPConnectWrap } = node.internalBinding("tcp_wrap");
    const { WriteWrap, ShutdownWrap, streamBaseState, kReadBytesOrError } = node.internalBinding("stream_wrap");
    const uv = node.internalBinding("uv");
    const listen = (socket: any) => {
      const heard: unknown[] = [];
      socket.onread = (buffer?: ArrayBuffer) => {
        const count = streamBaseState[kReadBytesOrError];
        heard.push(count < 0 ? count : Buffer.from(buffer!).subarray(0, count).toString());
      };
      socket.readStart();
      return heard;
    };
    const server = new TCP(1);
    let accepted: any;
    server.onconnection = (_: number, handle: unknown) => (accepted = handle);
    server.bind("127.0.0.1", 0);
    server.listen(10);
    const place: any = {};
    server.getsockname(place);
    const client = new TCP(0);
    const request = Object.assign(new TCPConnectWrap(), { oncomplete: vi.fn() });
    client.connect(request, "127.0.0.1", place.port);
    node.settle();
    expect(request.oncomplete.mock.calls[0]![0]).toBe(0);
    return { node, uv, server, client, accepted, place, listen, TCP, TCPConnectWrap, WriteWrap, ShutdownWrap };
  }

  it("carries bytes both ways and tells of the end, and the program waits only for open ends", () => {
    const { node, uv, server, client, accepted, listen, WriteWrap, ShutdownWrap } = connect();
    const [atClient, atServer] = [listen(client), listen(accepted)];
    client.writeUtf8String(new WriteWrap(), "ping");
    node.settle();
    accepted.writeUtf8String(new WriteWrap(), "pong");
    client.shutdown(Object.assign(new ShutdownWrap(), { oncomplete() {} }));
    node.settle();
    expect(atServer).toEqual(["ping", uv.UV_EOF]);
    expect(atClient).toEqual(["pong"]);
    expect(node.activeHandles.size).toBeGreaterThan(0);
    for (const handle of [client, accepted, server]) handle.close();
    node.settle();
    expect(node.activeHandles.size).toBe(0);
  });

  it("tells of the end also where the program leaves while its last bytes wait", () => {
    const { node, uv, client, accepted, listen, WriteWrap, ShutdownWrap } = connect();
    const wrap = (Wrap: any) => Object.assign(new Wrap(), { oncomplete() {} });
    for (let count = 0; count < 3; count++) client.writeBuffer(wrap(WriteWrap), new Uint8Array(600_000));
    client.shutdown(wrap(ShutdownWrap));
    client.close();
    node.settle();
    const heard = listen(accepted);
    node.settle();
    expect(heard.at(-1)).toBe(uv.UV_EOF);
    accepted.close();
  });

  it("tells a server of a connection before its client, who may close the server", () => {
    const { node, server, place, TCP, TCPConnectWrap } = connect();
    const heard: string[] = [];
    server.onconnection = () => heard.push("server");
    const request = Object.assign(new TCPConnectWrap(), { oncomplete: () => heard.push("client") });
    new TCP(0).connect(request, "127.0.0.1", place.port);
    node.settle();
    expect(heard).toEqual(["server", "client"]);
  });

  it("(#9540) calls each end with the stores it was made with, whoever wrote", () => {
    const { node, server, place, TCP, TCPConnectWrap, WriteWrap } = connect();
    const storage = new AsyncLocalStorage<string>();
    const heard: string[] = [];
    const log = (name: string) => heard.push(`${name} ${storage.getStore()}`);
    server.onconnection = (_: number, other: any) => {
      log("connection");
      other.onread = () => log("server");
      other.readStart();
      storage.run("answer", () => other.writeUtf8String(new WriteWrap(), "pong"));
    };
    const client = storage.run("client", () => new TCP(0));
    client.onread = () => log("client");
    const oncomplete = () => {
      log("request");
      client.readStart();
      client.writeUtf8String(new WriteWrap(), "ping");
    };
    const request = Object.assign(new TCPConnectWrap(), { oncomplete });
    storage.run("connect", () => client.connect(request, "127.0.0.1", place.port));
    node.settle();
    expect(heard).toEqual(["connection undefined", "request connect", "client client", "server undefined"]);
  });

  it("tells a client that closes before it hears of its connection that this was canceled", () => {
    const { node, uv, server, place, TCP, TCPConnectWrap } = connect();
    const client = new TCP(0);
    server.onconnection = () => client.close();
    const request = Object.assign(new TCPConnectWrap(), { oncomplete: vi.fn() });
    client.connect(request, "127.0.0.1", place.port);
    node.settle();
    expect(request.oncomplete.mock.calls.map(([status]) => status)).toEqual([uv.UV_ECANCELED]);
  });

  it("frees the port of a client that closes", () => {
    const { node, place, TCP, TCPConnectWrap } = connect();
    for (let count = 0; count < 2; count++) {
      const client = new TCP(0);
      const request = Object.assign(new TCPConnectWrap(), { oncomplete: vi.fn() });
      client.bind("0.0.0.0", 40_000);
      expect(client.connect(request, "127.0.0.1", place.port)).toBe(0);
      node.settle();
      client.close();
    }
  });

  it("knows an address from a text that is none", () => {
    const { canonical } = nodeBindings().internalBinding("net/addresses");
    // prettier-ignore
    expect(["1:0:0::a", "::FFFF:1.2.3.4", "::1%lo", "1z::", "1::2::3", "1:2:3:4:5:6:7:8::1", "1:2", "256.1.1.1"].map(canonical))
      .toEqual(["1::a", "::ffff:1.2.3.4", "::1", undefined, undefined, undefined, undefined, undefined]);
  });

  it("gives a port once, and refuses where nobody listens", () => {
    const { node, uv, place, TCP, TCPConnectWrap } = connect();
    const second = new TCP(1);
    second.bind("127.0.0.1", place.port);
    expect(second.listen(1)).toBe(uv.UV_EADDRINUSE);
    const request = Object.assign(new TCPConnectWrap(), { oncomplete: vi.fn() });
    new TCP(0).connect(request, "127.0.0.1", 1);
    node.settle();
    expect(request.oncomplete.mock.calls[0]![0]).toBe(uv.UV_ECONNREFUSED);
  });
});

describe("#9405 HTTP/1", () => {
  const { HTTPParser } = nodeBindings().internalBinding("http_parser");
  const { REQUEST, RESPONSE, kLenientAll } = HTTPParser;
  /** What Node's functions hear of `chunks`, with parts of a body joined, then what the parser says of them. */
  function parse(type: number, chunks: string[], leniency = 0, answer?: number) {
    const parser = new HTTPParser();
    parser.initialize(type, {}, 0, leniency);
    const heard: any[] = [];
    parser[HTTPParser.kOnHeaders] = (headers: string[], url: string) => heard.push(["headers", headers, url]);
    parser[HTTPParser.kOnHeadersComplete] = (...args: unknown[]) => {
      const [major, minor, headers, method, url, status, message, upgrade, isKept] = args;
      heard.push([`${major}.${minor}`, headers, method ?? status, url ?? message, upgrade, isKept]);
      return answer;
    };
    parser[HTTPParser.kOnBody] = (bytes: Uint8Array) => {
      const text = Buffer.from(bytes).toString("latin1");
      if (heard.at(-1)[0] === "body") heard.at(-1)[1] += text;
      else heard.push(["body", text]);
    };
    parser[HTTPParser.kOnMessageComplete] = () => heard.push(["end"]);
    let before = 0;
    for (const chunk of chunks) {
      const result = parser.execute(Buffer.from(chunk, "latin1"));
      if (typeof result !== "number") return [heard, result.code, result.reason, before + result.bytesParsed];
      before += result;
    }
    return [heard, before];
  }

  const GET = "GET / HTTP/1.1\r\n";
  const POST = "POST /a?b HTTP/1.1\r\n";
  const OK = "HTTP/1.1 200 OK\r\n";
  const CHUNKED = "Transfer-Encoding: chunked\r\n";
  // What the parser of Node 24.22.3 (llhttp 9.4) says.
  // prettier-ignore
  const messages: [name: string, type: number, text: string, expected: unknown[]][] = [
    ["a request", REQUEST, `${GET}Host: a\r\n\r\n`, [[["1.1", ["Host", "a"], 1, "/", false, true], ["end"]], 27]],
    ["a body with a length, and the next request", REQUEST, `${POST}Content-Length: 2\r\n\r\nhi${GET}\r\n`,
      [[["1.1", ["Content-Length", "2"], 3, "/a?b", false, true], ["body", "hi"], ["end"], ["1.1", [], 1, "/", false, true], ["end"]], 61]],
    ["a body in chunks, with extensions and trailers", REQUEST, `${POST}${CHUNKED}\r\n2;a="b;c"\r\nhi\r\n0\r\nx: y\r\n\r\n`,
      [[["1.1", ["Transfer-Encoding", "chunked"], 3, "/a?b", false, true], ["body", "hi"], ["headers", ["x", "y"], "/a?b"], ["end"]], 76]],
    ["another protocol", REQUEST, "CONNECT a:1 HTTP/1.1\r\n\r\nrest", [[["1.1", [], 5, "a:1", true, true], ["end"]], 24]],
    ["a response until the end", RESPONSE, `${OK}\r\nabc`, [[["1.1", [], 200, "OK", false, false], ["body", "abc"]], 22]],
    ["a response without a body", RESPONSE, "HTTP/1.1 304 No\r\n\r\n", [[["1.1", [], 304, "No", false, true], ["end"]], 19]],
    ["a response that has no body whatever it says", RESPONSE, "HTTP/1.1 204 No\r\nContent-Length: 2\r\n\r\n",
      [[["1.1", ["Content-Length", "2"], 204, "No", false, true], ["end"]], 38]],
    ["the start of HTTP/2", REQUEST, "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n", [[], "HPE_PAUSED_H2_UPGRADE", "Pause on PRI/Upgrade", 24]],
    ["a word that is no method", REQUEST, "FOO /\r\n", [[], "HPE_INVALID_METHOD", "Invalid method encountered", 1]],
    ["a method of RTSP", REQUEST, "PLAY / HTTP/1.1\r\n", [[], "HPE_INVALID_CONSTANT", "Invalid method for HTTP/x.x request", 11]],
    ["a version that is none", REQUEST, "GET / HTTP/3.1\r\n", [[], "HPE_INVALID_VERSION", "Invalid HTTP version", 14]],
    ["a line that a header continues on", REQUEST, `${GET}a: b\r\n c\r\n\r\n`, [[], "HPE_INVALID_HEADER_TOKEN", "Unexpected whitespace after header value", 22]],
    ["a line that ends without CR", REQUEST, `${GET}a: b\nc: d\r\n\r\n`, [[], "HPE_CR_EXPECTED", "Missing expected CR after header value", 20]],
    ["two lengths", REQUEST, `${GET}Content-Length: 1\r\nContent-Length: 1\r\n\r\n`, [[], "HPE_UNEXPECTED_CONTENT_LENGTH", "Duplicate Content-Length", 51]],
    ["a length beside chunks", REQUEST, `${POST}${CHUNKED}Content-Length: 1\r\n\r\n`, [[], "HPE_INVALID_CONTENT_LENGTH", "Content-Length can't be present with Transfer-Encoding", 63]],
    ["another coding after `chunked`", REQUEST, `${POST}${CHUNKED}Transfer-Encoding: x\r\n\r\n`, [[], "HPE_INVALID_TRANSFER_ENCODING", "Invalid `Transfer-Encoding` header value", 68]],
    ["a chunk that is longer than it says", REQUEST, `${POST}${CHUNKED}\r\n1\r\nab\r\n`,
      [[["1.1", ["Transfer-Encoding", "chunked"], 3, "/a?b", false, true], ["body", "a"]], "HPE_STRICT", "Expected LF after chunk data", 54]],
    ["something after the last message", REQUEST, `${GET}Connection: close\r\n\r\nx`,
      [[["1.1", ["Connection", "close"], 1, "/", false, false], ["end"]], "HPE_CLOSED_CONNECTION", "Data after `Connection: close`", 38]],
  ];

  it.each(messages)("hears of %s, in whatever parts it comes", (_, type, text, expected) => {
    expect(parse(type, [text])).toEqual(expected);
    for (const size of [1, 7]) {
      const parts = text.match(new RegExp(`[^]{1,${size}}`, "g"))!;
      // What follows a message that changes the protocol is no message any more.
      if (!text.startsWith("CONNECT")) expect(parse(type, parts)).toEqual(expected);
    }
  });

  it("takes what is wrong but clear where the program allows it", () => {
    const [heard] = parse(REQUEST, [`${GET}a: b\r\n c\r\n\r\n`], kLenientAll);
    expect(heard).toEqual([["1.1", ["a", "b c"], 1, "/", false, true], ["end"]]);
  });

  it("asks the program whether a response has a body", () => {
    const text = `${OK}Content-Length: 3\r\n\r\n${OK}\r\n`;
    expect(parse(RESPONSE, [text], 0, 1)[0]).toHaveLength(4);
  });

  it("hands over many headers in parts, and refuses more than the program or its limit take", () => {
    const lines = Array.from({ length: 70 }, (_, index) => `h${index}: v\r\n`).join("");
    const [heard] = parse(REQUEST, [`${GET}${lines}\r\n`]) as [any[]];
    expect(heard.filter(([kind]) => kind === "headers").map(([, { length }]) => length / 2)).toEqual([31, 31, 8]);
    const parser = new HTTPParser();
    parser.initialize(REQUEST, {}, 100);
    expect(parser.execute(Buffer.from(`${GET}${lines}\r\n`)).code).toBe("HPE_HEADER_OVERFLOW");
    parser.initialize(REQUEST, {});
    parser.maxHeaderPairs = 4;
    expect(parser.execute(Buffer.from(`${GET}${lines}\r\n`)).code).toBe("HPE_HEADER_OVERFLOW");
    // Of an answer, Node's own file for clients counts them.
    const answer = Buffer.from(`HTTP/1.1 200 OK\r\ncontent-length: 0\r\n${lines}\r\n`);
    parser.initialize(RESPONSE, {});
    parser.maxHeaderPairs = 4;
    expect(parser.execute(answer)).toBe(answer.length);
  });

  it("(#10683) calls the program with the stores of the request, whoever holds the connection", () => {
    const { internalBinding, library } = nodeBindings();
    let stores = "request";
    library.loadedBindings.async_context_frame = {
      exports: {
        getContinuationPreservedEmbedderData: () => stores,
        setContinuationPreservedEmbedderData: (next: string) => void (stores = next),
      },
    };
    const parser = new (internalBinding("http_parser").HTTPParser)();
    parser.initialize(REQUEST, {});
    const heard: string[] = [];
    for (const name of ["kOnMessageBegin", "kOnHeadersComplete", "kOnBody", "kOnMessageComplete"])
      parser[HTTPParser[name]] = () => void heard.push(`${name} ${stores}`);
    stores = "connection";
    parser.execute(Buffer.from(`${POST}Content-Length: 2\r\n\r\nhi`));
    expect(heard).toEqual([
      "kOnMessageBegin request",
      "kOnHeadersComplete request",
      "kOnBody request",
      "kOnMessageComplete request",
    ]);
    expect(stores).toBe("connection");
  });

  it("ends the connection within a message as an error", () => {
    const parser = new HTTPParser();
    parser.initialize(REQUEST, {});
    expect(parser.finish()).toBeUndefined();
    parser.execute(Buffer.from("GET / HT"));
    expect(parser.finish()).toMatchObject({ code: "HPE_INVALID_EOF_STATE" });
  });
});
