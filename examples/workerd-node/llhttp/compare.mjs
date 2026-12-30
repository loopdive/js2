// Compare every successful chunk's callback records plus parse and EOF errors.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { WASI } from "node:wasi";

const cases = [
  "GET / HTTP/1.0\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n",
  "GET /missing?q=%C3%A9 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
  "HEAD / HTTP/1.0\r\n\r\n",
  "POST /echo HTTP/1.0\r\nContent-Length: 0\r\n\r\n",
  "POST /echo HTTP/1.1\r\nContent-Length: 12\r\n\r\nGrüße 🌍",
  "POST /echo HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3\r\none\r\n3\r\ntwo\r\n0\r\n\r\n",
  "GET / HTTP/1.1\r\nHost: a\r\n\r\nGET /b HTTP/1.1\r\n\r\n",
  "BADMETHOD / HTTP/1.1\r\n\r\n",
  "GET / HTTP/1.1\r\nMissingColon\r\n\r\n",
  "POST / HTTP/1.1\r\nContent-Length: no\r\n\r\n",
  "POST / HTTP/1.1\r\nContent-Length: 10\r\n\r\nabc",
  "GET / HTTP/1.1\r\nHost: unfin",
  "GET / HTTP/1.1\r\nContent-Length: 2\r\nContent-Length: 1\r\n\r\n",
  "POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n",
  "GET / HTTP/1.1\r\nX-Test: abc\r\n\r\n",
  "POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\nZ\r\n",
];

function chunks(text) {
  const b = Buffer.from(text);
  return [
    [b],
    Array.from(b, (_, i) => b.subarray(i, i + 1)),
    ...Array.from({ length: b.length - 1 }, (_, i) => [b.subarray(0, i + 1), b.subarray(i + 1)]),
  ];
}
function word(n) {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(n);
  return bytes;
}
function reference(sources, requests) {
  const dir = mkdtempSync(join(tmpdir(), "js2-llhttp-"));
  try {
    for (const { name, text } of sources) writeFileSync(join(dir, basename(name)), text);
    const exe = join(dir, "reference");
    execFileSync(
      "clang",
      [
        "-std=c11",
        "-O2",
        "-I",
        dir,
        "compare.c",
        ...sources.slice(1).map((s) => join(dir, basename(s.name))),
        "-o",
        exe,
      ],
      { cwd: import.meta.dirname },
    );
    const input = Buffer.concat(
      requests.flatMap((parts) => [word(-1), ...parts.flatMap((b) => [word(b.length), b]), word(-2)]),
    );
    return execFileSync(exe, { input });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export function compare(module, sources) {
  const wasi = new WASI({ version: "preview1" });
  const instance = new WebAssembly.Instance(module, wasi.getImportObject());
  wasi.start(instance);
  const p = instance.exports;
  // Use an unaligned address in the command's reserved input area for the direct ABI.
  const at = p.reactor ? 4501 : p.buffer();
  const input = new Uint8Array(p.memory.buffer, at, 65536);
  const events = Buffer.from(p.memory.buffer, p.reactor ? p.reactor(0, 0, 0) : p.events(), 65536);
  const requests = cases.flatMap(chunks);
  const expected = reference(sources, requests);
  let offset = 0,
    invalid = 0;
  for (const [index, parts] of requests.entries()) {
    if (p.reactor) p.reactor(0, 0, 0);
    else p.reset();
    let failed = false;
    for (const part of parts) {
      input.set(part);
      const n = p.reactor ? p.reactor(1, at, part.length) : p.parse(part.length);
      assert.equal(n, expected.readInt32LE(offset), "parse " + index);
      offset += 4;
      if (n < 0) failed = true;
      if (n > 0) {
        assert.deepEqual(events.subarray(0, n), expected.subarray(offset, offset + n), "events " + index);
        offset += n;
      }
    }
    const eof = p.reactor ? p.reactor(2, 0, 0) : p.finish();
    assert.equal(-eof || 0, expected.readInt32LE(offset), "finish " + index);
    if (failed || eof) invalid++;
    offset += 4;
  }
  assert.equal(offset, expected.length);
  assert.equal(requests.length, 741);
  assert.equal(invalid, 344);
  console.log(`${requests.length} inputs match clang, including ${invalid} invalid or incomplete inputs`);
}
