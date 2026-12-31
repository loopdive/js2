// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10683 — Node's own `http2` in a WASI command, on js2's HTTP/2; and that protocol against Node's nghttp2.

import http2 from "node:http2";
import { type AddressInfo, type Socket, connect, createServer } from "node:net";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { Http2Session } from "../src/stdlib/http2-protocol/session.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const IMPORTS = `
import events from "node:events";
import { writeFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import { duplexPair } from "node:stream";
`;

const ANSWERS = `
writeFileSync("f.txt", "0123456789".repeat(5000));
const server = http2.createServer({ settings: { enableConnectProtocol: true } });
server.on("session", (session) => session.on("goaway", (code, last) => console.log("server goaway " + code + " " + last)));
const answers = {
  "/file": (stream) => stream.respondWithFile("f.txt", { "content-type": "text/plain" }, {
    offset: 5, length: 40000, statCheck(stat, headers) { headers["x-size"] = stat.size; },
  }),
  "/nofile": (stream) => stream.respondWithFile("none", {}, {
    onError(error) { console.log("onError " + error.code); stream.respond({ ":status": 404 }); stream.end(); },
  }),
  "/push": (stream) => {
    stream.pushStream({ ":path": "/pushed" }, (error, pushed, headers) => {
      console.log("push " + error + " " + headers[":path"]);
      pushed.respond({ ":status": 200 });
      pushed.end("pushed body");
    });
    stream.respond();
    stream.end("main");
  },
  "/trailers": (stream) => {
    stream.respond({ ":status": 200 }, { waitForTrailers: true });
    stream.once("wantTrailers", () => stream.sendTrailers({ "x-end": "yes" }));
    stream.end("t");
  },
  "/info": (stream) => {
    stream.additionalHeaders({ ":status": 103, link: "a" });
    stream.respond({ ":status": 204 }, { endStream: true });
  },
  "/reset": (stream) => {
    stream.on("error", (error) => console.log("server " + error.code));
    stream.close(http2.constants.NGHTTP2_REFUSED_STREAM);
  },
  "/echo": (stream) => { stream.respond({ ":status": 200 }); stream.pipe(stream); },
};
server.on("stream", (stream, headers) => answers[headers[":path"]](stream));
await new Promise((ended) => server.listen(0, async () => {
  const session = http2.connect("http://localhost:" + server.address().port);
  session.on("stream", (stream) => {
    stream.on("push", (headers) => console.log("pushed " + headers[":status"]));
    stream.setEncoding("utf8");
    stream.on("data", (data) => console.log("pushed " + data));
  });
  session.on("remoteSettings", (settings) => console.log("remote " + settings.enableConnectProtocol));
  const get = (path, body) => new Promise((done) => {
    const request = session.request({ ":path": path, ":method": body ? "POST" : "GET" });
    const say = (...what) => console.log([path, ...what].join(" "));
    let text = "";
    request.setEncoding("utf8");
    request.on("headers", (headers) => say("info", headers[":status"], headers.link));
    request.on("response", ({ date, ...headers }) => say(JSON.stringify(headers)));
    request.on("trailers", (headers) => say("trailers", JSON.stringify(headers)));
    request.on("data", (data) => { text += data; });
    request.on("end", () => say("end", text.length, text.slice(0, 12)));
    request.on("error", (error) => say(error.code, error.message));
    request.on("close", () => { say("close", request.rstCode); done(); });
    request.end(body);
  });
  for (const path of ["/file", "/nofile", "/push", "/trailers", "/info", "/reset"]) await get(path);
  await get("/echo", "abc".repeat(50000));
  await new Promise((done) => session.ping(Buffer.from("12345678"), (error, _time, bytes) => {
    console.log("ping " + error + " " + bytes);
    done();
  }));
  await new Promise((done) => session.settings({ initialWindowSize: 100000 }, (error, settings) => {
    console.log("settings " + error + " " + settings.initialWindowSize);
    done();
  }));
  session.goaway(0, 0, Buffer.from("bye"));
  session.close(() => { console.log("closed " + session.destroyed); server.close(() => { console.log("server closed"); ended(); }); });
}));
console.log(http2.getPackedSettings({ enablePush: false }).toString("hex"));
try { http2.getUnpackedSettings(Buffer.from([1])); } catch (error) { console.log(error.code); }
`;

const SURPRISES = `
process.on("uncaughtException", (error) => console.log("uncaught " + error.message));
const overPair = (server) => {
  const [near, far] = duplexPair();
  server.emit("connection", far);
  return http2.connect("http://localhost", { createConnection: () => near });
};
const ask = (session, headers = {}) => new Promise((done) => {
  const request = session.request(headers);
  let text = "";
  request.setEncoding("utf8");
  request.on("response", (headers) => console.log("status " + headers[":status"]));
  request.on("data", (data) => { text += data; });
  request.on("error", (error) => console.log("client " + error.code));
  request.on("close", () => { console.log("close " + request.rstCode + " " + text); done(); });
});

const destroying = http2.createServer().on("stream", (stream) => {
  stream.respond({ ":status": 200 }, { waitForTrailers: true });
  stream.on("wantTrailers", () => stream.destroy());
  stream.end("hello");
});
const pair = overPair(destroying);
await ask(pair);
await ask(pair);
pair.close();

// What the program queues waits until its function ends, though a stream of the program is what brings the bytes.
const [left, right] = duplexPair();
const passing = http2.createServer().on("stream", (stream) => {
  stream.respond();
  stream.on("data", (data) => {
    process.nextTick(() => console.log("tick"));
    Promise.resolve().then(() => console.log("reaction"));
    stream.write(data);
    console.log("listener ends");
  });
  stream.on("end", () => stream.end());
});
passing.emit("connection", right);
const over = http2.connect("http://localhost", { createConnection: () => left });
await new Promise((done) => {
  const request = over.request({ ":method": "POST" });
  request.on("data", (data) => console.log("back " + data));
  request.on("close", done);
  request.end("ping");
});
over.close();

const failing = http2.createServer().on("stream", (stream) => {
  stream.respond();
  stream.on("data", () => { throw new Error("in http2"); });
  stream.on("end", () => stream.end("still there"));
});
const hurt = overPair(failing);
await new Promise((done) => {
  const request = hurt.request({ ":method": "POST" });
  request.on("data", (data) => console.log("" + data));
  request.on("close", done);
  request.end("x");
});
hurt.close();

const exchange = (server, text) => new Promise((done) => server.listen(0, () => {
  const socket = net.connect(server.address().port, () => socket.write(text));
  let answer = "";
  socket.on("data", (data) => { answer += data; });
  socket.on("close", () => { console.log(JSON.stringify(answer)); server.close(done); });
}));
const upgrading = http.createServer().on("upgrade", (request, socket, head) => {
  console.log(request.url + " " + Buffer.isBuffer(head) + " " + head);
  socket.end("switched");
});
await exchange(upgrading, "GET /up HTTP/1.1\\r\\nHost: a\\r\\nConnection: Upgrade\\r\\nUpgrade: x\\r\\n\\r\\nHEAD");
const throwing = http.createServer((request, response) => {
  console.log("request " + request.url);
  request.on("data", () => { setTimeout(() => request.socket.destroy(), 20); throw new Error("in http"); });
  request.on("end", () => console.log("end " + request.url));
});
const post = "POST /a HTTP/1.1\\r\\nHost: a\\r\\nContent-Length: 1\\r\\n\\r\\nx";
await exchange(throwing, post + "GET /b HTTP/1.1\\r\\nHost: a\\r\\n\\r\\n");
const wrong = http.createServer().on("clientError", (error, socket) => {
  console.log(error.code + " " + Buffer.isBuffer(error.rawPacket) + " " + error.rawPacket.length);
  socket.end("wrong");
});
await exchange(wrong, "NONSENSE\\r\\n\\r\\n");
console.log("done");
`;

/** The last part, as `captureRejections` holds from then on. */
const COMPATIBLE_AND_FAILING = `
events.captureRejections = true;
const exchange = (name, server, path) => new Promise((done) => {
  server.listen(0, () => {
    const session = http2.connect("http://localhost:" + server.address().port);
    const request = session.request({ ":path": path });
    let text = "";
    request.setEncoding("utf8");
    request.on("response", (headers) => console.log(name + " status " + headers[":status"] + " " + headers["x-c"]));
    request.on("trailers", (headers) => console.log(name + " trailers " + headers["x-t"]));
    request.on("error", (error) => console.log(name + " client " + error.code));
    request.on("data", (data) => { text += data; });
    request.on("close", () => {
      console.log(name + " close " + request.rstCode + " " + text);
      session.close();
      server.close(done);
    });
  });
});
const failing = (name, answer) => exchange(name, http2.createServer().on("stream", answer), "/");
await exchange("compatible", http2.createServer((request, response) => {
  response.setHeader("x-c", request.url);
  response.writeHead(201, { "content-type": "a/b" });
  response.write("part");
  response.addTrailers({ "x-t": request.httpVersion });
  response.end("end");
}), "/a?b");
await failing("after headers", async (stream) => {
  stream.respond({ ":status": 200 });
  stream.on("error", (error) => console.log("server " + error.message));
  throw new Error("kaboom");
});
await failing("before headers", async (stream) => {
  stream.on("error", () => {});
  throw new Error("kaboom");
});
await failing("destroyed", (stream) => {
  stream.respond({ ":status": 200 });
  stream.on("error", (error) => console.log("server " + error.message));
  stream.destroy(new Error("gone"));
});
`;

// One program, as each of them takes minutes to compile.
it("#10683 a WASI command has Node's http2", { timeout: 1_800_000 }, async () => {
  const parts = [ANSWERS, SURPRISES, COMPATIBLE_AND_FAILING];
  const { wasi, node } = await runOnWasiAndNode(IMPORTS + parts.map((part) => `{${part}}\n`).join(""));
  expect(node.lines.length).toBeGreaterThan(60);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

/** What came on a stream. */
interface Message {
  readonly headers: Record<string, string>;
  readonly parts: Uint8Array[];
}

const REQUESTS = 100;
const DATA = 0;
const HEADERS = 1;
const END_STREAM = 1;

/** Different for each request; some are larger than a window. */
const bodyOf = (request: number) =>
  Buffer.from(Array.from({ length: (request * 7919) % 90_000 }, (_, at) => at * request));

/** Up to 39 fields, together more than a frame holds; the names come back, so that the tables of HPACK are used. */
const fieldsOf = (request: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: request % 40 }, (_, at) => [`x-${at}-${request % 5}`, "v".repeat((request * at) % 700)]),
  );

const listOf = (headers: Record<string, string | number>) =>
  Object.entries(headers).map(([name, value]) => ({ name, value: String(value), isSensitive: name === "x-1-1" }));

/** js2's end of a connection over `socket`. `ended` hears of each message that is complete and may give the body of the answer. */
function ownEnd(socket: Socket, isServer: boolean, ended: (id: number, message: Message) => void) {
  const messages = new Map<number, Message>();
  const bodies = new Map<number, Buffer>();
  const messageOf = (id: number) => {
    const message = messages.get(id) ?? { headers: {}, parts: [] };
    messages.set(id, message);
    return message;
  };
  const reader = {
    isGone: () => false,
    beginHeaders: () => true,
    header(id: number, name: string, value: string) {
      messageOf(id).headers[name] = value;
      return true;
    },
    data(id: number, bytes: Uint8Array) {
      messageOf(id).parts.push(bytes.slice());
      session.consume(bytes.length);
      session.consumeOf(id, bytes.length);
    },
    frame({ type, flags, streamId }: { type: number; flags: number; streamId: number }) {
      if ((type === DATA || type === HEADERS) && flags & END_STREAM) ended(streamId, messageOf(streamId));
      return true;
    },
    invalidFrame(error: number) {
      throw new Error(`invalid frame: ${error}`);
    },
    streamClosed: (_id: number, code: number) => expect(code).toBe(0),
    settingsMissing() {},
  };
  const writer = {
    send: (bytes: Uint8Array) => socket.write(bytes.slice()),
    body(id: number, room: number) {
      const size = Math.min(room, bodies.get(id)!.length);
      return { size, isLast: size === bodies.get(id)!.length, hasTrailers: false };
    },
    sendBody(id: number, size: number) {
      const body = bodies.get(id)!;
      socket.write(body.subarray(0, size));
      bodies.set(id, body.subarray(size));
    },
    pad: (size: number, most: number) => Math.min(most, size + (size % 7)),
    frameSent() {},
    frameNotSent(...what: unknown[]) {
      throw new Error(`not sent: ${what.join()}`);
    },
  };
  const session = new Http2Session(reader, writer, { isServer });
  session.settings([[http2.constants.NGHTTP2_SETTINGS_INITIAL_WINDOW_SIZE, 200_000]]);
  session.send();
  socket.on("data", (bytes) => {
    expect(session.receive(bytes)).toBe(0);
    session.send();
  });
  return { session, bodies };
}

const listening = async (server: { listen(port: number, done: () => void): void; address(): unknown }) => {
  await new Promise<void>((done) => server.listen(0, done));
  return (server.address() as AddressInfo).port;
};

const eachRequest = <T>(run: (request: number) => Promise<T>) =>
  Promise.all(Array.from({ length: REQUESTS }, (_, at) => run(at)));

function check(request: number, headers: Record<string, unknown>, body: Buffer): void {
  expect(headers).toMatchObject(fieldsOf(request));
  expect(body.equals(bodyOf(request))).toBe(true);
}

it("#10683 the client of Node understands js2's server", async () => {
  const server = createServer((socket) => {
    const { session, bodies } = ownEnd(socket, true, (id, { headers, parts }) => {
      const request = Number(headers[":path"]!.slice(1));
      check(request, headers, Buffer.concat(parts));
      bodies.set(id, bodyOf(request + 1));
      session.headers(id, listOf({ ":status": 200, ...fieldsOf(request + 1) }), false, true);
    });
  });
  const client = http2.connect(`http://localhost:${await listening(server)}`);
  await eachRequest(async (request) => {
    const stream = client.request({ ":method": "POST", ":path": `/${request}`, ...fieldsOf(request) });
    const headers = new Promise<http2.IncomingHttpHeaders>((done) => stream.once("response", done));
    stream.end(bodyOf(request));
    check(request + 1, await headers, await buffer(stream));
  });
  client.close();
  server.close();
});

it("#10683 the server of Node understands js2's client", async () => {
  const server = http2.createServer({ paddingStrategy: http2.constants.PADDING_STRATEGY_MAX });
  server.on("stream", async (stream, headers) => {
    const request = Number(headers[":path"]!.slice(1));
    check(request, headers, await buffer(stream));
    stream.respond(fieldsOf(request + 1));
    stream.end(bodyOf(request + 1));
  });
  const socket = connect(await listening(server));
  const waiting = new Map<number, (message: Message) => void>();
  const { session, bodies } = ownEnd(socket, false, (id, message) => waiting.get(id)!(message));
  await eachRequest(async (request) => {
    const head = {
      ":method": "POST",
      ":scheme": "http",
      ":authority": "a",
      ":path": `/${request}`,
      ...fieldsOf(request),
    };
    const id = session.request(listOf(head), true);
    bodies.set(id, bodyOf(request));
    const answer = new Promise<Message>((done) => waiting.set(id, done));
    session.send();
    const { headers, parts } = await answer;
    check(request + 1, headers, Buffer.concat(parts));
  });
  socket.destroy();
  server.close();
});
