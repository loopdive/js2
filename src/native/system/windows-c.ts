// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What `runtime-c.ts` and `wasi-c.ts` use of a system, for Windows: the functions of POSIX with those of Windows below
// them.

import { WINDOWS_DESCRIPTORS_C } from "./windows-descriptors-c.js";
import { WINDOWS_FILES_C } from "./windows-files-c.js";

const BASE = String.raw`#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <winioctl.h>
#include <bcrypt.h>
#include <shellapi.h>

COLD int64_t system_write_error(const char *text, size_t length) {
  DWORD count = 0;
  if (!WriteFile(GetStdHandle(STD_ERROR_HANDLE), text, (DWORD)length, &count, NULL)) return -1;
  return count;
}
/* At once: ExitProcess first tells every library, for which a full stack has no room. */
COLD __attribute__((noreturn)) void system_exit(int status) {
  TerminateProcess(GetCurrentProcess(), (UINT)status);
  __builtin_trap();
}

/* Errors */
static const struct { u16 windows; u8 posix; } error_numbers[] = {
  {ERROR_FILE_NOT_FOUND, ENOENT}, {ERROR_PATH_NOT_FOUND, ENOENT}, {ERROR_INVALID_DRIVE, ENOENT},
  {ERROR_INVALID_NAME, ENOENT}, {ERROR_BAD_PATHNAME, ENOENT}, {ERROR_BAD_NETPATH, ENOENT},
  {ERROR_BAD_NET_NAME, ENOENT}, {ERROR_NOT_READY, ENOENT}, {ERROR_MOD_NOT_FOUND, ENOENT},
  {ERROR_ACCESS_DENIED, EACCES}, {ERROR_SHARING_VIOLATION, EBUSY}, {ERROR_LOCK_VIOLATION, EBUSY},
  {ERROR_BUSY, EBUSY}, {ERROR_CURRENT_DIRECTORY, EBUSY}, {ERROR_PRIVILEGE_NOT_HELD, EPERM},
  {ERROR_FILE_EXISTS, EEXIST}, {ERROR_ALREADY_EXISTS, EEXIST}, {ERROR_DIR_NOT_EMPTY, ENOTEMPTY},
  {ERROR_DIRECTORY, ENOTDIR}, {ERROR_NOT_A_REPARSE_POINT, EINVAL}, {ERROR_INVALID_PARAMETER, EINVAL},
  {ERROR_NEGATIVE_SEEK, EINVAL}, {ERROR_SEEK_ON_DEVICE, ESPIPE}, {ERROR_NOT_SAME_DEVICE, EXDEV},
  {ERROR_DISK_FULL, ENOSPC}, {ERROR_HANDLE_DISK_FULL, ENOSPC}, {ERROR_FILE_TOO_LARGE, EFBIG},
  {ERROR_WRITE_PROTECT, EROFS}, {ERROR_TOO_MANY_LINKS, EMLINK}, {ERROR_TOO_MANY_OPEN_FILES, EMFILE},
  {ERROR_CANT_RESOLVE_FILENAME, ELOOP}, {ERROR_FILENAME_EXCED_RANGE, ENAMETOOLONG},
  {ERROR_BROKEN_PIPE, EPIPE}, {ERROR_NO_DATA, EPIPE}, {ERROR_PIPE_NOT_CONNECTED, EPIPE},
  {ERROR_NOT_ENOUGH_MEMORY, ENOMEM}, {ERROR_OUTOFMEMORY, ENOMEM}, {ERROR_INVALID_HANDLE, EBADF},
  {ERROR_NOT_SUPPORTED, ENOTSUP}, {ERROR_INVALID_FUNCTION, ENOTSUP},
};
COLD int fails(int number) { errno = number; return -1; }
/* The answer of a call that Windows refused, for the reason that it left. */
COLD int refused(void) {
  DWORD reason = GetLastError();
  for (u32 i = 0; i < sizeof error_numbers / sizeof *error_numbers; i++)
    if (error_numbers[i].windows == reason) return fails(error_numbers[i].posix);
  return fails(EIO);
}
INLINE int done(BOOL worked) { return worked ? 0 : refused(); }

/* A new text in UTF-8, where half a character becomes U+FFFD. NULL without memory. */
COLD char *narrow(const wchar_t *text) {
  int length = WideCharToMultiByte(CP_UTF8, 0, text, -1, 0, 0, 0, 0);
  char *to = length ? malloc((size_t)length) : NULL;
  if (to) WideCharToMultiByte(CP_UTF8, 0, text, -1, to, length, 0, 0);
  return to;
}

/* Memories */
COLD u8 *memory_range(u64 length) { return VirtualAlloc(0, length, MEM_RESERVE, PAGE_NOACCESS); }
COLD int memory_move(u8 *to, const u8 *from, u64 length) { return (void)to, (void)from, (void)length, -1; }
COLD int memory_open(u8 *at, u64 length) { return VirtualAlloc(at, length, MEM_COMMIT, PAGE_READWRITE) ? 0 : -1; }
/* Windows gives them only to users with a right of their own. */
COLD void memory_in_large_pages(u8 *at, u64 length) { (void)at, (void)length; }
`;

const PROCESS = String.raw`/* Time and chance */
#ifndef CLOCK_REALTIME
#define CLOCK_REALTIME 0
#endif
#ifndef CLOCK_MONOTONIC
#define CLOCK_MONOTONIC 1
#endif
static int sys_clock_gettime(int which, struct timespec *to) {
  if (which == CLOCK_REALTIME) {
    FILETIME now;
    GetSystemTimePreciseAsFileTime(&now);
    *to = time_of((int64_t)now.dwHighDateTime << 32 | now.dwLowDateTime);
  } else {
    LARGE_INTEGER count, second;
    QueryPerformanceCounter(&count);
    QueryPerformanceFrequency(&second);
    int64_t rest = count.QuadPart % second.QuadPart;
    *to = (struct timespec){(time_t)(count.QuadPart / second.QuadPart), (long)(rest * 1000000000 / second.QuadPart)};
  }
  return 0;
}
static int sys_sched_yield(void) { SwitchToThread(); return 0; }
COLD int sys_getentropy(void *to, size_t length) {
  return BCryptGenRandom(NULL, to, (ULONG)length, BCRYPT_USE_SYSTEM_PREFERRED_RNG) ? fails(EIO) : 0;
}

/* Waiting. Windows has no common way for a console, a pipe and the time, so whatever is not a file is asked again. */
struct sys_pollfd { int fd; short events, revents; };
enum { READABLE = 1, WRITABLE = 2, ENDED = 4, NOT_OPEN = 8 };
/* Whether somebody typed. Other events, such as a key that is let go, would keep a reader waiting. */
COLD int has_input(HANDLE console) {
  INPUT_RECORD event;
  DWORD count;
  if (typed.from < typed.until) return 1;
  while (PeekConsoleInputW(console, &event, 1, &count) && count) {
    if (event.EventType == KEY_EVENT && event.Event.KeyEvent.bKeyDown && event.Event.KeyEvent.uChar.UnicodeChar) return 1;
    ReadConsoleInputW(console, &event, 1, &count);
  }
  return 0;
}
static short readiness(const struct sys_pollfd *file) {
  descriptor *one = known(file->fd);
  DWORD waiting = 0;
  if (!one) return NOT_OPEN;
  if (file->events == READABLE && one->kind == PIPE) {
    if (!PeekNamedPipe(one->handle, NULL, 0, NULL, &waiting, NULL)) return READABLE | ENDED;
    return waiting ? READABLE : 0;
  }
  if (file->events == READABLE && one->kind == CONSOLE)
    return has_input(one->handle) ? READABLE : 0;
  return file->events;
}
static int sys_poll(struct sys_pollfd *files, u32 count, int ms) {
  ULONGLONG end = GetTickCount64() + (ULONGLONG)ms;
  for (;;) {
    int ready = 0, asked = 0;
    for (u32 i = 0; i < count; i++) {
      files[i].revents = 0;
      if (files[i].fd < 0) continue;
      asked = 1;
      if ((files[i].revents = readiness(&files[i]))) ready++;
    }
    ULONGLONG now = GetTickCount64();
    if (ready || now >= end) return ready;
    Sleep(asked && end - now > 2 ? 2 : (DWORD)(end - now));
  }
}

/* A program gets no sockets here: Windows does not hand on open ones by their number. */
COLD int sys_accept(int number, void *address, void *length) {
  (void)address, (void)length;
  return known(number) ? fails(ENOTSUP) : -1;
}
COLD int sys_shutdown(int number, int how) { (void)how; return known(number) ? fails(ENOTSUP) : -1; }

/* Faults */
COLD int is_own_code(void *at) {
  HMODULE holder;
  DWORD how = GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT;
  return GetModuleHandleExW(how, at, &holder) && holder == GetModuleHandleW(NULL);
}
COLD LONG WINAPI on_fault(EXCEPTION_POINTERS *fault) {
  const EXCEPTION_RECORD *record = fault->ExceptionRecord;
  switch (record->ExceptionCode) {
    case EXCEPTION_ACCESS_VIOLATION:
    case EXCEPTION_IN_PAGE_ERROR:
      if (is_in_memory((const u8 *)record->ExceptionInformation[1])) trap(OUT_OF_BOUNDS);
      return EXCEPTION_CONTINUE_SEARCH;
    case EXCEPTION_STACK_OVERFLOW: trap(STACK_EXHAUSTED);
    case EXCEPTION_ILLEGAL_INSTRUCTION:
      if (is_own_code(record->ExceptionAddress)) trap(MISSING_INSTRUCTION);
      return EXCEPTION_CONTINUE_SEARCH;
    default: return EXCEPTION_CONTINUE_SEARCH;
  }
}

static char **windows_environment;
COLD void read_environment(void) {
  wchar_t *all = GetEnvironmentStringsW();
  u32 count = 0;
  /* Those with an equals sign in front are the current folders of the drives. */
  for (wchar_t *one = all; *one; one += wcslen(one) + 1) count += *one != L'=';
  windows_environment = calloc(count + 1, sizeof *windows_environment);
  if (!windows_environment) trap("out of memory");
  u32 at = 0;
  for (wchar_t *one = all; *one; one += wcslen(one) + 1)
    if (*one != L'=' && !(windows_environment[at++] = narrow(one))) trap("out of memory");
  FreeEnvironmentStringsW(all);
}
/* The C library gives the arguments in the encoding of old programs. */
COLD void read_arguments(int *count, char ***list) {
  wchar_t **wide = CommandLineToArgvW(GetCommandLineW(), count);
  *list = wide ? calloc((size_t)*count + 1, sizeof **list) : NULL;
  if (!*list) trap("out of memory");
  for (int i = 0; i < *count; i++) if (!((*list)[i] = narrow(wide[i]))) trap("out of memory");
  LocalFree(wide);
}
COLD void system_start(int *count, char ***list) {
  ULONG kept = 65536;
  static const DWORD standard[] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
  SetThreadStackGuarantee(&kept);
  AddVectoredExceptionHandler(1, on_fault);
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
  for (int i = 0; i < 3; i++) {
    HANDLE handle = GetStdHandle(standard[i]);
    if (handle && handle != INVALID_HANDLE_VALUE) descriptors[i] = (descriptor){.handle = handle, .kind = (u8)kind_of(handle)};
  }
  read_arguments(count, list);
  read_environment();
}
`;

/** The names under which the runtime calls them. */
const NAMES = String.raw`#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2
#define SHUT_RD 0
#define SHUT_WR 1
#define SHUT_RDWR 2
#define F_SETFL 2
#define S_ISBLK(MODE) ((MODE) == IS_BLOCK)
#define S_ISCHR(MODE) ((MODE) == IS_CHARACTERS)
#define S_ISDIR(MODE) ((MODE) == IS_FOLDER)
#define S_ISREG(MODE) ((MODE) == IS_FILE)
#define S_ISSOCK(MODE) ((MODE) == IS_SOCKET)
#define S_ISLNK(MODE) ((MODE) == IS_LINK)
#define S_IFDIR IS_FOLDER
#define POLLIN READABLE
#define POLLOUT WRITABLE
#define POLLHUP ENDED
#define POLLNVAL NOT_OPEN
#define mode_t u32
#define ssize_t int64_t
#define off_t file_offset
#define stat sys_stat
#define pollfd sys_pollfd
#undef environ
#define environ windows_environment
#define close sys_close
#define fcntl sys_fcntl
#define readv sys_readv
#define writev sys_writev
#define preadv sys_preadv
#define pwritev sys_pwritev
#define lseek sys_lseek
#define openat sys_openat
#define fstat sys_fstat
#define fstatat sys_fstatat
#define ftruncate sys_ftruncate
#define fsync sys_fsync
#define futimens sys_futimens
#define utimensat sys_utimensat
#define mkdirat sys_mkdirat
#define unlinkat sys_unlinkat
#define renameat sys_renameat
#define linkat sys_linkat
#define symlinkat sys_symlinkat
#define readlinkat sys_readlinkat
#define fdopendir sys_fdopendir
#define readdir sys_readdir
#define closedir sys_closedir
#define clock_gettime sys_clock_gettime
#define sched_yield sys_sched_yield
#define getentropy sys_getentropy
#define poll sys_poll
#define accept sys_accept
#define shutdown sys_shutdown
`;

export const WINDOWS_C = [BASE, WINDOWS_DESCRIPTORS_C, WINDOWS_FILES_C, PROCESS, NAMES].join("\n");
