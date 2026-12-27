// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Open files on Windows, and reading and writing them. A descriptor is a number in a table here, because the C library's
// own ones translate line ends and know no directories.

export const WINDOWS_DESCRIPTORS_C = String.raw`
/* Descriptors */
enum { MOST_DESCRIPTORS = 8192 };
typedef enum { UNUSED, DISK, FOLDER, PIPE, CONSOLE, DEVICE } kind;
/* A console takes characters: the bytes of one that is not whole yet wait in cut. */
typedef struct { HANDLE handle; u8 kind, appends, cuts, cut[3]; } descriptor;
static descriptor descriptors[MOST_DESCRIPTORS];
static descriptor *known(int number) {
  if (number >= 0 && number < MOST_DESCRIPTORS && descriptors[number].kind != UNUSED) return &descriptors[number];
  errno = EBADF;
  return NULL;
}
COLD kind kind_of(HANDLE handle) {
  DWORD mode;
  switch (GetFileType(handle)) {
    case FILE_TYPE_DISK: return DISK;
    case FILE_TYPE_PIPE: return PIPE;
    case FILE_TYPE_CHAR: return GetConsoleMode(handle, &mode) ? CONSOLE : DEVICE;
    default: return DEVICE;
  }
}
/* The first free number from least, as POSIX gives them. */
COLD int numbered(HANDLE handle, kind of, int appends, int least) {
  for (int i = least; i < MOST_DESCRIPTORS; i++)
    if (descriptors[i].kind == UNUSED) {
      descriptors[i] = (descriptor){.handle = handle, .kind = (u8)of, .appends = (u8)appends};
      return i;
    }
  CloseHandle(handle);
  return fails(EMFILE);
}
static int sys_close(int number) {
  descriptor *one = known(number);
  if (!one) return -1;
  one->kind = UNUSED;
  return done(CloseHandle(one->handle));
}
/* The runtime only moves a descriptor to a higher number, and closes the old one next. */
#define F_DUPFD_CLOEXEC 1
COLD int sys_fcntl(int number, int what, int least) {
  descriptor *one = known(number);
  HANDLE copy;
  (void)what;
  if (!one) return -1;
  if (!DuplicateHandle(GetCurrentProcess(), one->handle, GetCurrentProcess(), &copy, 0, FALSE, DUPLICATE_SAME_ACCESS))
    return refused();
  return numbered(copy, one->kind, one->appends, least);
}

/* Reading and writing */
struct iovec { void *iov_base; size_t iov_len; };
typedef int64_t file_offset;
enum { HERE = -1, AT_END = -2 };
static OVERLAPPED at_place(file_offset place) {
  OVERLAPPED at = {0};
  at.Offset = (DWORD)place;
  at.OffsetHigh = (DWORD)(place >> 32);
  return at;
}
/* What was typed, in UTF-8. The rest of a line waits here for the next call. */
static struct { char text[4 * 1024]; DWORD from, until; } typed;
COLD int64_t read_console(HANDLE console, u8 *to, DWORD length) {
  if (typed.from == typed.until) {
    wchar_t text[1024];
    DWORD count = 0;
    if (!ReadConsoleW(console, text, 1023, &count, 0)) return refused();
    /* Both halves of a character that takes two. */
    if (count && IS_HIGH_SURROGATE(text[count - 1])) {
      DWORD more = 0;
      ReadConsoleW(console, text + count, 1, &more, 0);
      count += more;
    }
    typed.from = 0;
    typed.until = (DWORD)WideCharToMultiByte(CP_UTF8, 0, text, (int)count, typed.text, sizeof typed.text, 0, 0);
    /* Control and Z ends the input, as in every program for the console. */
    if (typed.until && typed.text[0] == 26) typed.until = 0;
  }
  DWORD part = typed.until - typed.from < length ? typed.until - typed.from : length;
  memcpy(to, typed.text + typed.from, part);
  typed.from += part;
  return part;
}
/* How many bytes at the end begin a character that is not whole. */
COLD DWORD cut_bytes(const u8 *text, DWORD length) {
  for (DWORD back = 1; back <= 3 && back <= length; back++) {
    u8 byte = text[length - back];
    if (byte >= 0xc0) return back < (byte >= 0xf0 ? 4u : byte >= 0xe0 ? 3u : 2u) ? back : 0;
    if (byte < 0x80) return 0;
  }
  return 0;
}
/* As characters, because the encoding for bytes belongs to the console, which other programs use too. */
COLD int64_t write_console(descriptor *one, const u8 *from, DWORD length) {
  u8 text[sizeof one->cut + 4096];
  wchar_t wide[sizeof text];
  for (DWORD done = 0; done < length;) {
    DWORD part = length - done < 4096 ? length - done : 4096, count = one->cuts + part, written;
    memcpy(text, one->cut, one->cuts);
    memcpy(text + one->cuts, from + done, part);
    one->cuts = (u8)cut_bytes(text, count);
    count -= one->cuts;
    memcpy(one->cut, text + count, one->cuts);
    DWORD units = count ? (DWORD)MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)count, wide, sizeof text) : 0;
    for (DWORD at = 0; at < units; at += written)
      if (!WriteConsoleW(one->handle, wide + at, units - at, &written, NULL) || !written) return refused();
    done += part;
  }
  return length;
}
/* Windows refuses the access where the descriptor is for the other direction. */
COLD int refused_transfer(void) { return GetLastError() == ERROR_ACCESS_DENIED ? fails(EBADF) : refused(); }
static int64_t read_part(descriptor *one, u8 *to, DWORD length, file_offset place) {
  if (one->kind == CONSOLE) return read_console(one->handle, to, length);
  DWORD count = 0;
  OVERLAPPED at = at_place(place);
  if (ReadFile(one->handle, to, length, &count, place == HERE ? NULL : &at)) return count;
  DWORD reason = GetLastError();
  return reason == ERROR_HANDLE_EOF || reason == ERROR_BROKEN_PIPE ? 0 : refused_transfer();
}
static int64_t write_part(descriptor *one, u8 *from, DWORD length, file_offset place) {
  if (one->kind == CONSOLE) return write_console(one, from, length);
  DWORD count = 0;
  OVERLAPPED at = at_place(place);
  if (place == AT_END) at.Offset = at.OffsetHigh = UINT32_MAX;
  if (!WriteFile(one->handle, from, length, &count, place == HERE ? NULL : &at)) return refused_transfer();
  return count;
}
typedef int64_t transfer(descriptor *one, u8 *at, DWORD length, file_offset place);
/* One part after the other, until one is not done whole. */
static int64_t transferred(descriptor *one, const struct iovec *parts, int count, file_offset place, transfer *run) {
  int64_t whole = 0;
  if (one->kind == FOLDER) return fails(EISDIR);
  for (int i = 0; i < count; i++) {
    u8 *at = parts[i].iov_base;
    size_t left = parts[i].iov_len;
    while (left) {
      DWORD length = left > (1u << 30) ? 1u << 30 : (DWORD)left;
      int64_t part = run(one, at, length, place < 0 ? place : place + whole);
      if (part < 0) return whole ? whole : part;
      whole += part;
      if (part < length) return whole;
      at += part;
      left -= (size_t)part;
      /* More might not be there yet. */
      if (run == read_part && one->kind != DISK) return whole;
    }
  }
  return whole;
}
static int64_t sys_readv(int number, const struct iovec *parts, int count) {
  descriptor *one = known(number);
  return one ? transferred(one, parts, count, HERE, read_part) : -1;
}
static int64_t sys_writev(int number, const struct iovec *parts, int count) {
  descriptor *one = known(number);
  return one ? transferred(one, parts, count, one->appends ? AT_END : HERE, write_part) : -1;
}
/* Windows moves the place in the file, which has to stay. */
COLD int64_t transferred_at(int number, const struct iovec *parts, int count, file_offset place, transfer *run) {
  descriptor *one = known(number);
  LARGE_INTEGER none = {0}, before;
  if (!one) return -1;
  if (one->kind != DISK) return fails(one->kind == FOLDER ? EISDIR : ESPIPE);
  if (place < 0) return fails(EINVAL);
  if (!SetFilePointerEx(one->handle, none, &before, FILE_CURRENT)) return refused();
  int64_t answer = transferred(one, parts, count, place, run);
  SetFilePointerEx(one->handle, before, NULL, FILE_BEGIN);
  return answer;
}
static int64_t sys_preadv(int number, const struct iovec *parts, int count, file_offset place) {
  return transferred_at(number, parts, count, place, read_part);
}
static int64_t sys_pwritev(int number, const struct iovec *parts, int count, file_offset place) {
  return transferred_at(number, parts, count, place, write_part);
}
static file_offset sys_lseek(int number, file_offset offset, int from) {
  descriptor *one = known(number);
  LARGE_INTEGER to, reached;
  if (!one) return -1;
  if (one->kind != DISK) return fails(ESPIPE);
  to.QuadPart = offset;
  return SetFilePointerEx(one->handle, to, &reached, (DWORD)from) ? reached.QuadPart : refused();
}
`;
