// Shared, host-INDEPENDENT Native Messaging synchronous framing/streaming core
// (#2778). Both `nm_js2wasm_deno.ts` (Deno `readSync`/`writeSync`) and `nm_js2wasm_node_fs.ts`
// (`node:fs` `readSync`/`writeSync`) are thin adapters that inject their
// host's synchronous stdio into the `runNmHost` seam below and call into this one
// core. This file has ZERO host API surface — it touches `Uint8Array` only, so it
// compiles to the SAME pure-WASI-Preview-1 shape regardless of which host adapter
// pulls it in (unblocked by #2771's relative-import bundling for standalone WASI).
//
// THE INJECTION SEAM IS TWO FUNCTION REFERENCES, NOT AN OBJECT (#2778). Passing
// an interface/struct VALUE across the bundled-module boundary currently traps at
// runtime under `--target wasi` (the relative-import bundler does not unify the
// struct's type identity across files, so the cross-file `call_ref` / field read
// faults — a clean compile, but a runtime fault; see the issue file for the
// minimal repro). Passing standalone FUNCTION references across the boundary
// works. So the host adapter injects two named functions — `read` and `write` —
// rather than an `{ read, write }` object. (Follow-up: once the bundler unifies
// cross-file nominal struct types, this can become the originally-specified
// `NmHostIo` object seam.)
//
// Native Messaging protocol: each message is a 4-byte little-endian length prefix
// followed by a UTF-8 (JSON) body, exchanged over fd 0 (stdin) / fd 1 (stdout).
//   https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
//
// A message within the browser's cap comes back as it is. A larger one is split into
// valid JSON frames within the cap (`[run]` for an array, `"run"` for a string) whose
// interiors, concatenated by the receiver, reproduce the original body. What no comma
// divides (an element as large as a frame, or a large object) is cut anywhere, and so is
// a string, be it inside an escape: then a frame alone is not valid JSON.
//
// Everything goes through ONE buffer the size of a frame: the bytes are read to where
// they stand in the frame, and the comma a frame ends at makes room for its closing
// bracket. So resident memory stays flat, and the core copies only the carry.
//
// The `read` seam does ONE syscall per call; the read-until-N loop lives here in the
// core. EOF is signalled by `read` returning `null` or `<= 0`; a zero-length frame
// (declared length 0) is the protocol's clean-shutdown signal.

/**
 * Read up to `count` bytes into `buf` from `at` on, in ONE syscall. Returns the number of
 * bytes read, or `null` / `<= 0` at end-of-stream. (Deno's `readSync` returns
 * `null` at EOF; `node:fs` `readSync` returns `0`: the core treats both as EOF.)
 */
export type NmRead = (buf: Uint8Array, at: number, count: number) => number | null;

/** Write the first `count` bytes of `buf` to fd 1, draining any partial writes internally. */
export type NmWrite = (buf: Uint8Array, count: number) => void;

/**
 * Diagnostics hook (fd 2 telemetry), called once per INPUT message with its declared
 * body length. Kept a callback (not string work in this host-independent core) so the
 * adapter owns the message text and its fd-2 writer. A no-op is a valid implementation.
 */
export type NmLog = (declaredLen: number) => void;

const COMMA = 44; // ,
const OPEN_BRACKET = 91; // [
const CLOSE_BRACKET = 93; // ]
const DQUOTE = 34; // "

// Where a frame's body starts, behind the length, and its content, behind the opening `[` or `"`.
const BODY = 4;
const CONTENT = 5;

// The little-endian uint32 in front of a frame.
function lengthOf(frame: Uint8Array): number {
  return frame[0] + frame[1] * 256 + frame[2] * 65536 + frame[3] * 16777216;
}
function putLength(frame: Uint8Array, length: number): void {
  frame[0] = length & 0xff;
  frame[1] = (length >> 8) & 0xff;
  frame[2] = (length >> 16) & 0xff;
  frame[3] = (length >> 24) & 0xff;
}

// Read EXACTLY `count` bytes to `at`, looping over short reads, and never a byte of the
// next message. Returns false on EOF / error mid-fill.
function readExact(read: NmRead, buf: Uint8Array, at: number, count: number): boolean {
  let got = 0;
  while (got < count) {
    const r = read(buf, at + got, count - got);
    if (r === null || r <= 0) return false;
    got = got + r;
  }
  return true;
}

// Split one body of `length` bytes, more than a frame holds. Each frame leaves with ONE
// write: prefix and body in two would misalign a streaming receiver at the boundary of a
// pipe chunk (#2526, loopdive/js2wasm#389). Returns false on EOF mid-message.
function splitMessage(read: NmRead, write: NmWrite, frame: Uint8Array, length: number): boolean {
  if (!readExact(read, frame, BODY, 1)) return false; // the opening delimiter
  const isString = frame[BODY] === DQUOTE;
  if (!isString) frame[BODY] = OPEN_BRACKET;
  const limit = frame.length - 1; // the closing delimiter needs a place
  let left = length - 2; // content still to be read
  let end = CONTENT; // the content held is frame[CONTENT..end)
  while (left > 0 || end > CONTENT) {
    const count = left < limit - end ? left : limit - end;
    if (!readExact(read, frame, end, count)) return false;
    end = end + count;
    left = left - count;

    // An array is split at its last comma, which no frame gets.
    let next = end;
    let stop = end;
    if (!isString && left > 0) {
      let comma = end - 1;
      while (comma >= CONTENT && frame[comma] !== COMMA) comma = comma - 1;
      if (comma >= CONTENT) {
        stop = comma;
        next = comma + 1;
      }
    }

    putLength(frame, stop + 1 - BODY);
    frame[stop] = isString ? DQUOTE : CLOSE_BRACKET;
    write(frame, stop + 1);

    // The start of the next frame: what stood behind the comma.
    const carry = end - next;
    let i = 0;
    while (i < carry) {
      frame[CONTENT + i] = frame[next + i];
      i = i + 1;
    }
    end = CONTENT + carry;
  }
  return readExact(read, frame, BODY, 1); // the closing delimiter
}

/**
 * Echo framed messages over the injected host stdio seam until EOF or a zero-length frame.
 *
 * @param read         one host `readSync` (fd 0). MUST be a standalone function reference (see
 *                     the cross-module-funcref note at the top of this file).
 * @param write        one host `writeSync` (fd 1).
 * @param log          telemetry hook; pass a no-op when the host emits no diagnostics.
 * @param maxFrameSize the most bytes a frame's body may have (the browser per-message cap).
 */
export function runNmHost(read: NmRead, write: NmWrite, log: NmLog, maxFrameSize: number): void {
  const frame = new Uint8Array(BODY + maxFrameSize);
  while (readExact(read, frame, 0, BODY)) {
    const length = lengthOf(frame);
    if (length === 0) return;
    log(length);
    if (length <= maxFrameSize) {
      if (!readExact(read, frame, BODY, length)) return;
      write(frame, BODY + length);
    } else if (!splitMessage(read, write, frame, length)) return;
  }
}
