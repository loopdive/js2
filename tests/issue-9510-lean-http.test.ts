// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9510: js2's lean `http` answers what the `http` of Node 24.24 answers to the same bytes for the same programs. Node's
// answers are recorded, because other versions differ in chunks and limits. To record them again, with Node 24.24:
// RECORD_NODE=1 npm test -- tests/issue-9510-lean-http.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { connect, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hostLean, leanHttp, portOf } from "./helpers/lean-http.js";

type Program = (request: http.IncomingMessage, response: http.ServerResponse) => void;
const programsOn = createRequire(import.meta.url)("./fixtures/issue-9510/programs.cjs") as (
  module: typeof http,
) => Record<string, Program>;

const PROGRAMS = Object.keys(programsOn(http));
/** Those that say in `/seen` what happened after their answer, so nothing may run beside them. */
const SEEN = ["order", "write-after-end", "last-answer", "read-after-answer"];

/** A server of `module` that runs the program its URL names. */
function serve(module: typeof http): http.Server {
  const programs = programsOn(module);
  return module.createServer((request, response) => {
    const program = programs[request.url!.slice(1)];
    if (program) program(request, response);
    else response.writeHead(404).end(request.url);
  });
}

/** How long a connection that stays open must be silent, in milliseconds; the programs above pause for up to 30. */
const SILENCE = 150;
const END = Symbol("the client sends no more");
type Part = string | typeof END;

/** What comes back for `parts`, sent with a pause between them, and whether the server closed the connection. */
function answer(port: number, parts: readonly Part[]): Promise<Answer> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true, noDelay: true });
    let bytes = "";
    const finish = (isClosed: boolean) => {
      socket.destroy();
      resolve({ bytes: bytes.replace(/^Date: \w{3},.*$/gm, "Date: -"), isClosed });
    };
    socket.setTimeout(SILENCE, () => finish(false));
    socket.on("data", (part) => (bytes += part.toString("latin1")));
    socket.on("end", () => finish(true));
    socket.on("error", () => finish(true));
    parts.forEach((part, index) =>
      setTimeout(() => {
        if (part === END) socket.end();
        else if (!socket.destroyed) socket.write(part, "latin1");
      }, index * 8),
    );
  });
}

const HOST = "Host: a\r\n";
const get = (url: string, headers = "", version = "HTTP/1.1") => `GET ${url} ${version}\r\n${HOST}${headers}\r\n`;
const post = (headers: string, body: string, url = "/body") => `POST ${url} HTTP/1.1\r\n${HOST}${headers}\r\n${body}`;
const sized = (body: string, url?: string) => post(`Content-Length: ${body.length}\r\n`, body, url);
const chunked = (body: string) => post("Transfer-Encoding: chunked\r\n", body);
/** `text` in UTF-8, one character for each byte. */
const bytesOf = (text: string) => Buffer.from(text).toString("latin1");
const HTTP_BODY = sized(bytesOf('{"name":"Hütte ✓ 𝄞"}'));

const REQUESTS: Record<string, readonly Part[]> = {
  "a text": [get("/")],
  HEAD: [`HEAD / HTTP/1.1\r\n${HOST}\r\n`],
  "another method": [`PROPFIND /x HTTP/1.1\r\n${HOST}\r\n`],
  "a URL with a query": [get("/?a=%20&b")],
  "a URL with a host": [get("http://a/")],
  "OPTIONS *": [`OPTIONS * HTTP/1.1\r\n${HOST}\r\n`],
  "a body": [HTTP_BODY],
  "a body in parts": [HTTP_BODY.slice(0, 20), HTTP_BODY.slice(20, -9), HTTP_BODY.slice(-9)],
  "a body of which the program reads only a part": [sized("abcdef", "/body-in-part").slice(0, -3), "def"],
  "an answer to a part of a body": [sized("abcdef", "/answer-to-a-part").slice(0, -3), `def${get("/")}`],
  "a head byte by byte": [...get("/")],
  "requests at once": [get("/") + get("/nowhere") + HTTP_BODY + get("/")],
  "a request during an answer": [get("/events") + get("/")],
  "a body that nobody reads": [sized("abc", "/x") + get("/")],
  "a body with GET": [`GET / HTTP/1.1\r\n${HOST}Content-Length: 3\r\n\r\nabc${get("/")}`],
  "blank lines first": [`\r\n\r\n${get("/")}`],
  "spaces around a value": [get("/request", "a:\t b \t\r\n")],
  "a header with the name of a member": [get("/request", "Constructor: a\r\n")],
  "an empty value": [get("/request", "a:\r\n")],
  "a value beyond ASCII": [get("/request", "a: \xe9\r\n")],
  "headers that come twice": [
    get("/request", "X: 1\r\nx: 2\r\nCookie: a\r\nCookie: b\r\nAge: 1\r\nAge: 2\r\nSet-Cookie: c\r\n"),
  ],

  "a last request": [get("/", "Connection: close\r\n") + get("/")],
  "a last request in a list": [get("/", "Connection: foo, close\r\n")],
  "HTTP/1.0": ["GET / HTTP/1.0\r\n\r\n"],
  "HTTP/1.0 that stays": [get("/", "Connection: keep-alive\r\n", "HTTP/1.0")],
  "HTTP/1.0 with an answer of unknown length": [get("/events", "", "HTTP/1.0")],
  "Expect: 100-continue": [post("Expect: 100-continue\r\nContent-Length: 2\r\n", "{}")],
  "Expect of something else": [post("Expect: tea\r\nContent-Length: 2\r\n", "{}")],
  "an upgrade that nobody takes": [get("/", "Connection: upgrade\r\nUpgrade: x\r\n")],

  chunks: [`${chunked('5\r\n{"nam\r\n9\r\ne":"Hat"}\r\n0\r\n\r\n')}`],
  "chunks in parts": [chunked('5\r\n{"n'), 'am\r\n9\r\ne":"Hat"}', "\r\n0\r\n", `\r\n${get("/")}`],
  "chunks with a trailer": [chunked(`2\r\n{}\r\n0\r\nA: b\r\n\r\n${get("/")}`)],
  "a chunk with an extension": [chunked("2;a=b\r\n{}\r\n0\r\n\r\n")],
  "chunks after another coding": [post("Transfer-Encoding: gzip, chunked\r\n", "2\r\n{}\r\n0\r\n\r\n")],
  "a wrong chunk": [chunked("zz\r\n")],
  "a chunk that is too large": [chunked("ffffffffffffffffff\r\n")],
  "chunks and a length": [post("Transfer-Encoding: chunked\r\nContent-Length: 3\r\n", "0\r\n\r\n")],
  "another coding alone": [post("Transfer-Encoding: gzip\r\n", "")],

  "a wrong length": [post("Content-Length: 1x\r\n", "ab")],
  "a negative length": [post("Content-Length: -1\r\n", "")],
  "a length with a sign": [post("Content-Length: +2\r\n", "{}")],
  "an empty length": [post("Content-Length: \r\n", "{}")],
  "two lengths": [post("Content-Length: 2\r\nContent-Length: 3\r\n", "abc")],
  "no host": ["GET / HTTP/1.1\r\n\r\n"],
  "two hosts": [get("/", HOST)],
  "a header without a colon": [get("/", "abc\r\n")],
  "a space before the colon": [get("/", "a : b\r\n")],
  "a header without a name": [get("/", ": b\r\n")],
  "a header that goes on": [get("/", "a: b\r\n c\r\n")],
  "a wrong name": [get("/", "a(b: c\r\n")],
  "a zero in a value": [get("/", "a: b\0c\r\n")],
  "a carriage return in a value": [get("/", "a: b\rc\r\n")],
  "lines without a carriage return": ["GET / HTTP/1.1\nHost: a\n\n"],
  "a head that is too large": [get("/", `a: ${"x".repeat(17_000)}\r\n`)],
  "too many headers": [get("/", Array.from({ length: 1500 }, (_, index) => `a${index}: b\r\n`).join(""))],
  "another version": [get("/", "", "HTTP/2.0")],
  "a version in lower case": [get("/", "", "http/1.1")],
  "no version": ["GET /\r\n\r\n"],
  "no URL": [`GET  HTTP/1.1\r\n${HOST}\r\n`],
  "a space in the URL": [get("/a b")],
  "a URL beyond ASCII": [get("/\xfc")],
  "an unknown method": [`FOO / HTTP/1.1\r\n${HOST}\r\n`],
  "no HTTP": ["hello\r\n\r\n"],
  CONNECT: [`CONNECT a:1 HTTP/1.1\r\n${HOST}\r\n`],

  "an end at once": [END],
  "an end in the head": ["GET / HT", END],
  "an end in the body": [HTTP_BODY.slice(0, -5), END],
  "an end after the request": [get("/"), END],
};

interface Answer {
  readonly bytes: string;
  readonly isClosed: boolean;
}
const ANSWERS = new URL("./fixtures/issue-9510/answers.json", import.meta.url);
const isRecording = process.env.RECORD_NODE === "1";
const answers: Record<string, Answer> = isRecording ? {} : JSON.parse(readFileSync(ANSWERS, "utf8"));

describe("#9510 js2's lean http answers as Node's", () => {
  let server: Server;
  beforeAll(async () => {
    const own = serve(isRecording ? http : leanHttp);
    if (isRecording) await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve));
    server = isRecording ? own : await hostLean(own.listen());
  });
  afterAll(() => {
    server.close();
    if (!isRecording) return;
    const sorted = Object.entries(answers).sort(([a], [b]) => (a < b ? -1 : 1));
    writeFileSync(ANSWERS, `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`);
  });

  async function expectSame(name: string, parts: readonly Part[]): Promise<void> {
    const given = await answer(portOf(server), parts);
    if (isRecording) answers[name] = given;
    expect(given).toEqual(answers[name]);
  }

  describe.concurrent("whatever the client sends", () => {
    it.each(Object.entries(REQUESTS))("%s", (name, parts) => expectSame(name, parts));
  });
  describe.concurrent("whatever the program does", () => {
    it.each(PROGRAMS.filter((name) => !SEEN.includes(name) && name !== "seen"))("/%s", (name) =>
      expectSame(`/${name}`, [sized(bytesOf("Hütte ✓ 𝄞"), `/${name}`)]),
    );
  });
  it.each(SEEN)("/%s, and what it sees after its answer", async (name) => {
    await expectSame(`/${name}`, [sized("abc", `/${name}`)]);
    await expectSame(`/${name}, seen`, [get("/seen")]);
  });
});
