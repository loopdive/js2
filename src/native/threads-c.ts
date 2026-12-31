// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10123) The host of a native program that starts others (`shared/contracts/thread-host.ts`). Each runs in a process of
// its own, a copy of the one that starts it: that has none of its memory but the shared bytes, and can be ended anywhere.
// Behind the parts of `runtime-c.ts`, `wasi-c.ts` and `shared-bytes-c.ts`.

import { readCustomSections } from "../emit/wasm-sections.js";
import { WORD } from "../runtime/platform/shared-bytes/shared-words.js";
import {
  MOST_THREADS,
  THREAD_PLACES,
  THREAD_PROGRAM_SECTION,
  THREAD_QUESTION,
} from "../shared/contracts/thread-host.js";
import { moduleToLlvm } from "./module-to-llvm.js";
import { SHARED_BYTES_PREFIX } from "./shared-bytes-c.js";

const HOST = String.raw`
/* Threads */
#include <sys/wait.h>
#ifdef __linux__
#include <sys/prctl.h>
#endif
enum { ${[
  ...Object.entries(THREAD_QUESTION).map(([name, number]) => `ASK_${name} = ${number}`),
  ...Object.entries(THREAD_PLACES).map(([name, offset]) => `AT_${name} = ${offset}`),
].join(", ")} };
typedef struct program {
  memory *const *memories;
  const u32 *memory_count;
  void (*initialize)(void);
  void (*start)(void);
  /* Those that it can start. */
  const struct program *const *programs;
} program;
extern const program *const js2_programs[];

u32 ${SHARED_BYTES_PREFIX}allocate(u32 size, u32 most);
void ${SHARED_BYTES_PREFIX}release(u32 block);
void ${SHARED_BYTES_PREFIX}begin(u32 record);
void ${SHARED_BYTES_PREFIX}stop(u32 record);
u32 ${SHARED_BYTES_PREFIX}notify(u32 address, double most);

/* What all processes know of each other. Only who holds the lock of the shared bytes reads or changes it. */
/* A row is free without a pid; a pid of -1 is that of a thread that was killed with its parent and may have waiters. */
typedef struct { pid_t pid, parent; u32 record; } thread;
typedef struct { u32 started, rows; thread threads[${MOST_THREADS}]; } cluster;
static cluster *all;
__attribute__((constructor)) static void threads_reserve(void) {
  all = mmap(0, sizeof *all, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANON, -1, 0);
  if (all == MAP_FAILED) trap("the system gives no shared memory");
}

static const program *const *own_programs = js2_programs;
static u32 own_record, own_number;
static struct { u8 *text; size_t length; } own_error;
#define EACH_THREAD(one) for (thread *one = all->threads; one < all->threads + all->rows; one++)

static u32 *shared_word(u32 address) { return (u32 *)(js2_shared_memories[0]->base + address); }
static void lock(void) {
  for (u32 free = 0; !__atomic_compare_exchange_n(shared_word(${WORD.lock}), &free, 1, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); free = 0);
}
static void unlock(void) { __atomic_store_n(shared_word(${WORD.lock}), 0, __ATOMIC_SEQ_CST); }

/* The text, which is UTF-8, in a new block as UTF-16. */
static u32 shared_text(const u8 *text, size_t length) {
  u32 size = 16;
  while (size - 8 < 2 * length) size *= 2;
  u32 block = ${SHARED_BYTES_PREFIX}allocate(size - 8, size - 8);
  if (!block) return 0;
  u8 *to = js2_shared_memories[0]->base + block;
  for (size_t i = 0; i < length;) {
    u32 first = text[i++], more = first < 0xc0 ? 0 : first < 0xe0 ? 1 : first < 0xf0 ? 2 : 3;
    u32 point = more ? first & (0x3f >> more) : first;
    for (; more && i < length; more--) point = point << 6 | (text[i++] & 0x3f);
    if (point > 0xffff) {
      store_u16(to, (u16)(0xd7c0 + (point >> 10)));
      to += 2;
      point = 0xdc00 | (point & 0x3ff);
    }
    store_u16(to, (u16)point);
    to += 2;
  }
  return block;
}

/* Tells who started the thread how it ended, unless it knows. No error is a null pointer. */
static void note_end(u32 record, u32 code, const u8 *error, size_t length) {
  ${SHARED_BYTES_PREFIX}stop(record);
  /* From here on it is the host that calls them, which nobody stops. */
  if (record == own_record) ${SHARED_BYTES_PREFIX}begin(0);
  u32 none = 0;
  if (!__atomic_load_n(shared_word(record + AT_ended), __ATOMIC_SEQ_CST)) {
    if (error) __atomic_store_n(shared_word(record + AT_error), shared_text(error, length), __ATOMIC_SEQ_CST);
    __atomic_compare_exchange_n(shared_word(record + AT_ended), &none, code + 1, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
  }
  /* It may have been killed before it could say so. */
  none = 0;
  __atomic_compare_exchange_n(shared_word(record + AT_fromThread), &none, 1, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
  ${SHARED_BYTES_PREFIX}notify(record + AT_fromThread, 1);
  __atomic_store_n(shared_word(record + AT_left), 1, __ATOMIC_SEQ_CST);
}

/* Who is killed holds no lock, because this process does. */
static int kill_started_by(pid_t parent) {
  int killed = 0;
  EACH_THREAD(one) {
    if (one->pid <= 0 || one->parent != parent) continue;
    pid_t pid = one->pid;
    kill(pid, SIGKILL);
    if (parent == getpid()) {
      waitpid(pid, 0, 0);
      children--;
    }
    one->pid = -1;
    kill_started_by(pid);
    killed = 1;
  }
  return killed;
}
/* Ends the threads that this one started, those that they started, and so on. */
static void end_started_by(pid_t parent) {
  lock();
  /* Only a parent can wait for the end of a process, and until then that could take the lock. */
  if (kill_started_by(parent)) usleep(1000);
  unlock();
  EACH_THREAD(one) {
    lock();
    u32 record = 0;
    if (one->pid == -1) {
      record = one->record;
      one->pid = 0;
    }
    unlock();
    if (record) ${SHARED_BYTES_PREFIX}stop(record);
  }
}
__attribute__((destructor)) static void end_others(void) {
  if (children) end_started_by(getpid());
}
static int program_ended(u32 code, const char *reason) {
  (void)code;
  (void)reason;
  end_others();
  return 0;
}

static thread *child_by_pid(pid_t pid) {
  EACH_THREAD(one) if (one->pid == pid) return one;
  return 0;
}
static thread *child_by_record(u32 record) {
  EACH_THREAD(one) if (one->pid > 0 && one->parent == getpid() && one->record == record) return one;
  return 0;
}
static void on_child(int number) { (void)number; child_ended = 1; }
static void look_after_children(void) {
  child_ended = 0;
  int status;
  for (pid_t pid; (pid = waitpid(-1, &status, WNOHANG)) > 0;) {
    lock();
    thread *ended = child_by_pid(pid);
    u32 record = ended ? ended->record : 0;
    if (ended) ended->pid = 0;
    unlock();
    end_started_by(pid);
    children--;
    if (record) note_end(record, WIFEXITED(status) ? (u32)WEXITSTATUS(status) : 1, 0, 0);
  }
}
static void terminate(u32 record, u32 code) {
  lock();
  thread *one = child_by_record(record);
  pid_t pid = one ? one->pid : 0;
  if (one) {
    kill(pid, SIGKILL);
    waitpid(pid, 0, 0);
    one->pid = 0;
    children--;
  }
  unlock();
  if (!one) return;
  end_started_by(pid);
  note_end(record, code, 0, 0);
}
/* The program is about to use the block for something else. */
static void release(u32 block) {
  if (children) {
    lock();
    thread *one = child_by_record(block);
    if (one) one->record = 0;
    unlock();
  }
  ${SHARED_BYTES_PREFIX}release(block);
}

static int thread_ended(u32 code, const char *reason) {
  when_ended = 0;
  end_others();
  if (reason) {
    js2_keep_error("RuntimeError: ", 14);
    js2_keep_error(reason, strlen(reason));
  } else if (own_error.length) own_error.length--; /* Its report is a line. */
  note_end(own_record, code, own_error.text, own_error.length);
  return 1;
}
void js2_keep_error(const void *text, size_t length) {
  u8 *longer = realloc(own_error.text, own_error.length + length);
  if (!longer) return;
  memcpy(longer + own_error.length, text, length);
  own_error.text = longer;
  own_error.length += length;
}

__attribute__((noreturn)) static void run_thread(pid_t parent, u32 record, const program *own) {
#ifdef __linux__
  prctl(PR_SET_PDEATHSIG, SIGKILL);
#endif
  if (getppid() != parent) _exit(1);
  children = 0;
  own_record = record;
  when_ended = thread_ended;
  ${SHARED_BYTES_PREFIX}begin(record);
  for (u32 i = 0; i < own_memory_count; i++) munmap(own_memories[i]->base, RESERVED);
  own_programs = own->programs;
  enter_module(own->memories, *own->memory_count, own->initialize);
  own->start();
  thread_ended(0, 0);
  exit(0);
}
static u32 start_thread(u32 record, u32 index) {
  signal(SIGCHLD, on_child);
  if (!when_ended) when_ended = program_ended;
  pid_t parent = getpid();
  lock();
  thread *one = all->threads;
  while (one < all->threads + ${MOST_THREADS} && one->pid) one++;
  u32 number = all->started + 1;
  pid_t pid = one < all->threads + ${MOST_THREADS} ? fork() : -1;
  if (!pid) {
    own_number = number;
    forget_files();
    run_thread(parent, record, own_programs[index]);
  }
  if (pid > 0) {
    *one = (thread){pid, parent, record};
    if (one == all->threads + all->rows) all->rows++;
    all->started = number;
    children++;
  }
  unlock();
  return pid > 0 ? number : 0;
}
double js2_ask_threads(double question, double number, double value) {
  u32 record = (u32)number;
  switch ((u32)question) {
    case ASK_self: return own_record;
    case ASK_number: return own_number;
    case ASK_start: return start_thread(record, (u32)value);
    case ASK_end: terminate(record, (u32)value); return 0;
    case ASK_release: release(record); return 0;
    default: return 0;
  }
}
`;

/** Switches on what the other parts in C have for threads. */
export const HAS_THREADS_C = "#define JS2_THREADS\n";

export interface NativeThreads {
  /** The LLVM text of each program that a thread can run, by the name of its file. */
  readonly modules: Readonly<Record<string, string>>;
  /** The host in C, which knows these programs. */
  readonly host: string;
}

/** The programs in the module `binary`, with those that they start, for the system that clang names. */
export function nativeThreads(binary: Uint8Array, system: string): NativeThreads {
  const modules: Record<string, string> = {};
  const tables: string[] = [];
  /** Defines the table `name` of the programs in `module`. */
  const collect = (module: Uint8Array, name: string, linkage: string): void => {
    const programs = readCustomSections(module, "a program with threads").filter(
      (section) => section.name === THREAD_PROGRAM_SECTION,
    );
    const rows = programs.map(({ payload }, index) => {
      const own = `${name}_${index}`;
      const prefix = `${own}_`;
      modules[`${own}.ll`] = moduleToLlvm(payload, { names: ["_start"], prefix }, system);
      collect(payload, `${own}_programs`, "static ");
      tables.push(
        `extern memory *const ${prefix}memories[]; extern const u32 ${prefix}memory_count;`,
        `void ${prefix}initialize(void); void ${prefix}_start(void);`,
        `static const program ${own} = {${prefix}memories, &${prefix}memory_count, ${prefix}initialize, ${prefix}_start, ${own}_programs};`,
      );
      return `&${own}`;
    });
    tables.push(`${linkage}const program *const ${name}[] = {${[...rows, "0"].join(", ")}};`);
  };
  collect(binary, "js2_programs", "");
  return { modules, host: `${HOST}\n${tables.join("\n")}\n` };
}
