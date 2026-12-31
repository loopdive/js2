// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10735) A server beside many quiet connections: `files_ready` of native programs answers like `poll`, and a command
 * asks its host for the sockets it waits for. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findClang } from "../src/native/clang.js";
import { runClang } from "../src/native/build-executable.js";
import { RUNTIME_C } from "../src/native/runtime-c.js";
import { WASI_RUNTIME_C } from "../src/native/wasi-c.js";

/** Pairs of sockets, of which each round waits for some, writes to some, and closes some, whose numbers come again. */
const MAIN_C = String.raw`
#include <sys/wait.h>
memory *const js2_memories[] = {0};
const u32 js2_memory_count = 0;
static u32 state = 12345;
static u32 any(u32 below) { state = state * 1103515245u + 12345u; return (state >> 8) % below; }
static int pairs[200][2];
static void open_pair(int i) { if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK, 0, pairs[i])) exit(2); }
static void close_pair(int i, int how) {
  if (how) { js2_fd_close(NULL, (u32)pairs[i][0]); close(pairs[i][1]); }
  else { close(pairs[i][1]); js2_fd_close(NULL, (u32)pairs[i][0]); }
}
static u32 entries(struct pollfd *list) {
  u32 count = 0;
  for (int i = 0; i < 200; i++) {
    u32 kind = any(8);
    if (kind < 6) list[count++] = (struct pollfd){pairs[i][0], POLLIN, 0};
    if (kind == 5 || kind == 6) list[count++] = (struct pollfd){pairs[i][0], POLLOUT, 0};
    if (kind == 4) list[count++] = (struct pollfd){-1, 0, 0};
  }
  /* The same files at other places, and one twice. */
  for (u32 i = 0; i < 5; i++) { u32 a = any(count), b = any(count); struct pollfd kept = list[a]; list[a] = list[b]; list[b] = kept; }
  list[count] = list[any(count)];
  return count + 1;
}
static int rounds(int count) {
  struct pollfd one[1024], other[1024];
  u32 length = entries(one);
  for (int round = 0; round < count; round++) {
    if (any(3) == 0) length = entries(one);
    char byte = 0;
    for (int k = 0; k < 4; k++) (void)!write(pairs[any(200)][1], &byte, 1);
    for (int k = 0; k < 3; k++) (void)!read(pairs[any(200)][0], &byte, 1);
    if (any(4) == 0) {
      int i = any(200), before = pairs[i][0];
      close_pair(i, (int)any(2));
      open_pair(i);
      for (u32 k = 0; k < length; k++) if (one[k].fd == before) one[k].fd = pairs[i][0];
    }
    if (any(10) == 0) shutdown(pairs[any(200)][1], any(2) ? SHUT_WR : SHUT_RDWR);
    for (u32 k = 0; k < length; k++) one[k].revents = 0, other[k] = one[k];
    int found = files_ready(one, length, 0) > 0, wanted = poll(other, length, 0) > 0;
    if (found != wanted) { printf("round %d: %d, poll %d\n", round, found, wanted); return 5; }
    for (u32 k = 0; k < length; k++)
      if (one[k].revents != other[k].revents) {
        printf("round %d, entry %u of %u (file %d): %d, poll %d\n", round, k, length, one[k].fd, one[k].revents, other[k].revents);
        return 6;
      }
  }
  return 0;
}
int main(int count, char **list) {
  (void)count;
  signal(SIGPIPE, SIG_IGN);
  for (int i = 0; i < 200; i++) open_pair(i);
  if (!strcmp(list[1], "rounds")) return rounds(20000);
  if (!strcmp(list[1], "refused")) {
    /* The kernel keeps no ordinary file, and none that is closed. */
    struct pollfd some[202];
    for (int i = 0; i < 200; i++) some[i] = (struct pollfd){pairs[i][0], POLLIN, 0};
    some[200] = (struct pollfd){open("/etc/passwd", O_RDONLY), POLLIN, 0};
    some[201] = (struct pollfd){9999, POLLIN, 0};
    for (int i = 0; i < 2; i++) if (files_ready(some, 202, -1) != 2) return 7;
    if (some[200].revents != POLLIN || some[201].revents != POLLNVAL) return 8;
    return rounds(200);
  }
  if (!strcmp(list[1], "small waits")) {
    /* A wait for one file in between leaves what is kept as it is. */
    struct pollfd all[200], one = {pairs[0][0], POLLIN, 0};
    for (int i = 0; i < 200; i++) all[i] = (struct pollfd){pairs[i][0], POLLIN, 0};
    files_ready(all, 200, 0);
    int set = kept.set;
    if (files_ready(&one, 1, 0) || kept.count != 200) return 9;
    (void)!write(pairs[7][1], "x", 1);
    return files_ready(all, 200, -1) != 1 || !all[7].revents || kept.set != set ? 10 : 0;
  }
  if (!strcmp(list[1], "more than the limit")) {
    /* More entries than the program may have files, and then with some that the kernel does not keep. */
    static struct pollfd all[600];
    for (int i = 0; i < 600; i++) all[i] = (struct pollfd){pairs[i % 200][0], POLLIN, 0};
    for (int i = 0; i < 200; i++) (void)!write(pairs[i][1], "x", 1);
    struct rlimit limit = {500, 500};
    if (setrlimit(RLIMIT_NOFILE, &limit) || poll(all, 600, 0) != -1) return 11;
    if (files_ready(all, 600, -1) != 200) return 12;
    all[599].fd = open("/etc/passwd", O_RDONLY);
    all[0].fd = INT32_MAX;
    return files_ready(all, 600, -1) != 600 || all[0].revents != POLLNVAL ? 13 : 0;
  }
  if (!strcmp(list[1], "many ready")) {
    /* The kernel names 256 at a time, and others in the next call. */
    static struct pollfd all[600];
    static u8 seen[600];
    int found = 0;
    struct rlimit limit = {2000, 2000};
    setrlimit(RLIMIT_NOFILE, &limit);
    for (int i = 0; i < 600; i++) all[i] = (struct pollfd){dup(pairs[0][0]), POLLOUT, 0};
    for (int round = 0; round < 3; round++) {
      if (files_ready(all, 600, 0) <= 0) return 15;
      for (int i = 0; i < 600; i++) if (all[i].revents && !seen[i]) seen[i] = 1, found++;
    }
    return found == 600 ? 0 : 16;
  }
  /* A child process with files of its own does not change what its parent waits for. */
  int result = rounds(200), status;
  pid_t child = fork();
  if (!child) { forget_files(); for (int i = 0; i < 100; i++) close_pair(i, 1), open_pair(i); exit(rounds(200)); }
  waitpid(child, &status, 0);
  if (!result) result = WEXITSTATUS(status);
  return result ? result : rounds(2000);
}
void js2_initialize(void) {}
`;

describe.skipIf(process.platform !== "linux")("waiting for many files (#10735)", () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "js2-files-"));
    writeFileSync(join(folder, "main.c"), RUNTIME_C + WASI_RUNTIME_C + MAIN_C);
    runClang(findClang(process.env.CC?.trim()), ["-O1", "-w", join(folder, "main.c"), "-o", join(folder, "main")]);
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it.each(["rounds", "refused", "small waits", "many ready", "more than the limit", "child"])(
    "answers like poll: %s",
    (what) => {
      expect(execFileSync(join(folder, "main"), [what], { encoding: "utf8" })).toBe("");
    },
  );
});

const [WAITS, MOST_WAITS, WORDS] = [64, 5, 0];

/** `net/readiness.js` with a host in which the descriptors of `ready` are ready. */
function readiness() {
  const memory = new DataView(new ArrayBuffer(1024));
  const ready = new Set<number>();
  const asked: number[][] = [];
  let turn: (() => void) | undefined;
  const wasi = {
    WORDS,
    WAITS,
    MOST_WAITS,
    loadWord: (at: number) => memory.getUint32(at, true),
    storeNumber: (at: number, value: number, size = 4) =>
      size === 8 ? memory.setBigUint64(at, BigInt(value), true) : memory.setUint32(at, value, true),
    poll_oneoff(subscriptions: number, events: number, count: number, size: number) {
      const at = Array.from({ length: count }, (_, index) => subscriptions + 48 * index);
      expect(at.map((one) => memory.getUint8(one + 8) === 0)).toEqual(at.map((_, index) => index === count - 1));
      const sockets = at.slice(0, -1).map((one) => ({ one, descriptor: memory.getUint32(one + 16, true) }));
      asked.push(sockets.map(({ descriptor }) => descriptor));
      const found = sockets.filter(({ descriptor }) => ready.has(descriptor));
      found.forEach(({ one }, index) => memory.setBigUint64(events + 32 * index, memory.getBigUint64(one, true), true));
      memory.setUint32(size, found.length, true);
      return 0;
    },
  };
  const timers = {
    watchHandles() {},
    setInterval() {},
    setImmediate(poll: () => void) {
      turn = poll;
      return { unref: () => poll };
    },
  };
  const file = new URL("../scripts/node-lib/runtime/wasi/bindings/net/readiness.js", import.meta.url);
  const module = { exports: {} as { watch(descriptor: number, onRead: () => void, onWrite: () => void): Watch } };
  const library = { internalBinding: (name: string) => ({ timers, wasi })[name] };
  new Function("requireBuiltin", "module", "__js2wasm_agent_next_timeout", readFileSync(file, "utf8"))(
    { library },
    module,
    () => 1000,
  );
  return { ready, asked, watch: module.exports.watch, next: () => turn!() };
}
interface Watch {
  wait(reads: boolean, writes: boolean): void;
  end(): void;
}

describe("waiting for sockets of a command (#10735)", () => {
  it("asks for what is wanted now, also where one that is called ends others", () => {
    const { ready, asked, watch, next } = readiness();
    const called: number[] = [];
    const watches = [10, 11, 12].map((descriptor, index) =>
      watch(
        descriptor,
        () => {
          called.push(descriptor);
          watches[(index + 1) % 3]!.end();
        },
        () => {},
      ),
    );
    for (const one of watches) one.wait(true, false);
    for (const descriptor of [10, 11, 12]) ready.add(descriptor);
    next();
    // 10 ends 11, and 12 ends 10.
    expect(called).toEqual([10, 12]);
    // The end is for good.
    watches[1]!.wait(true, true);
    next();
    expect(asked).toEqual([[10, 11, 12], [12]]);
  });

  it("gives each its turn where the host takes fewer", () => {
    const { ready, asked, watch, next } = readiness();
    const called: number[] = [];
    for (let descriptor = 10; descriptor < 20; descriptor++)
      watch(
        descriptor,
        () => called.push(descriptor),
        () => {},
      ).wait(true, false);
    ready.add(17);
    for (let round = 0; round < 3; round++) next();
    expect(new Set(asked.flat()).size).toBe(10);
    expect(called).toEqual([17]);
  });
});
