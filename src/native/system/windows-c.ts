// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What `runtime-c.ts` and `wasi-c.ts` use of a system, for Windows: the functions of POSIX with those of Windows below
// them. A descriptor is a number in a table here, because the C library's own ones translate line ends and know no
// directories. Texts are UTF-8 on this side and UTF-16 on the other.

export const WINDOWS_C = String.raw`
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <winioctl.h>
#include <bcrypt.h>
#include <shellapi.h>

COLD int64_t system_write_error(const char *text, size_t length) {
  DWORD count = 0;
  return WriteFile(GetStdHandle(STD_ERROR_HANDLE), text, (DWORD)length, &count, NULL) ? count : -1;
}
static UINT console_encoding;
static void restore_console(void) { if (console_encoding) SetConsoleOutputCP(console_encoding); }
COLD __attribute__((noreturn)) void system_exit(int status) {
  restore_console();
  ExitProcess((UINT)status);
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

/* Texts: a new one in the other encoding, or NULL for one that is wrong in its own. */
COLD char *narrow(const wchar_t *text) {
  int length = WideCharToMultiByte(CP_UTF8, 0, text, -1, 0, 0, 0, 0);
  char *to = malloc(length ? (size_t)length : 1);
  if (to && length) WideCharToMultiByte(CP_UTF8, 0, text, -1, to, length, 0, 0);
  return to;
}

/* Memories */
COLD u8 *memory_range(u64 length) { return VirtualAlloc(0, length, MEM_RESERVE, PAGE_NOACCESS); }
COLD int memory_open(u8 *at, u64 length) { return VirtualAlloc(at, length, MEM_COMMIT, PAGE_READWRITE) ? 0 : -1; }

/* Descriptors */
enum { MOST_DESCRIPTORS = 8192 };
typedef enum { UNUSED, DISK, FOLDER, PIPE, CONSOLE, DEVICE } kind;
typedef struct { HANDLE handle; u8 kind, appends; } descriptor;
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
      descriptors[i] = (descriptor){handle, (u8)of, (u8)appends};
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
COLD int64_t read_console(HANDLE console, u8 *to, DWORD length) {
  static char typed[4 * 1024];
  static DWORD from, until;
  if (from == until) {
    wchar_t text[1024];
    DWORD count = 0;
    if (!ReadConsoleW(console, text, 1023, &count, 0)) return refused();
    /* Both halves of a character that takes two. */
    if (count && IS_HIGH_SURROGATE(text[count - 1])) {
      DWORD more = 0;
      ReadConsoleW(console, text + count, 1, &more, 0);
      count += more;
    }
    from = 0;
    until = (DWORD)WideCharToMultiByte(CP_UTF8, 0, text, (int)count, typed, sizeof typed, 0, 0);
    /* Control and Z ends the input, as in every program for the console. */
    if (until && typed[0] == 26) until = 0;
  }
  DWORD part = until - from < length ? until - from : length;
  memcpy(to, typed + from, part);
  from += part;
  return part;
}
static int64_t read_part(const descriptor *one, u8 *to, DWORD length, file_offset place) {
  if (one->kind == CONSOLE) return read_console(one->handle, to, length);
  DWORD count = 0;
  OVERLAPPED at = at_place(place);
  if (ReadFile(one->handle, to, length, &count, place == HERE ? NULL : &at)) return count;
  DWORD reason = GetLastError();
  return reason == ERROR_HANDLE_EOF || reason == ERROR_BROKEN_PIPE ? 0 : refused();
}
static int64_t write_part(const descriptor *one, u8 *from, DWORD length, file_offset place) {
  DWORD count = 0;
  OVERLAPPED at = at_place(place);
  if (place == AT_END) at.Offset = at.OffsetHigh = UINT32_MAX;
  return WriteFile(one->handle, from, length, &count, place == HERE ? NULL : &at) ? count : refused();
}
typedef int64_t transfer(const descriptor *one, u8 *at, DWORD length, file_offset place);
/* One part after the other, until one is not done whole. */
static int64_t transferred(const descriptor *one, const struct iovec *parts, int count, file_offset place, transfer *run) {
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

/* Paths */
enum { MOST_UNITS = 32768 };
#define AT_FDCWD (-100)
typedef struct { wchar_t text[MOST_UNITS + 8]; } wide_path;
/* The path that Windows gives an open folder, without the mark of a long one. */
COLD int folder_path(int number, wchar_t *to) {
  descriptor *one = known(number);
  if (!one) return -1;
  if (one->kind != FOLDER) return fails(ENOTDIR);
  DWORD length = GetFinalPathNameByHandleW(one->handle, to, MOST_UNITS, 0);
  if (!length || length >= MOST_UNITS) return refused();
  int is_share = !wcsncmp(to, L"\\\\?\\UNC\\", 8), mark = is_share ? 6 : wcsncmp(to, L"\\\\?\\", 4) ? 0 : 4;
  memmove(to, to + mark, (length + 1 - mark) * sizeof *to);
  if (is_share) to[0] = L'\\';
  return 0;
}
/* The whole path of text, which begins at the folder. It is marked where it is longer than old programs allow. */
COLD int whole_path(int folder, const char *text, wide_path *to) {
  wide_path own;
  size_t before = 0;
  int is_whole = text[0] == '/' || text[0] == '\\' || (text[0] && text[1] == ':');
  if (folder != AT_FDCWD && !is_whole) {
    if (folder_path(folder, own.text)) return -1;
    before = wcslen(own.text);
    own.text[before++] = L'\\';
  }
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text, -1, own.text + before, (int)(MOST_UNITS - before)))
    return fails(GetLastError() == ERROR_INSUFFICIENT_BUFFER ? ENAMETOOLONG : ENOENT);
  DWORD length = GetFullPathNameW(own.text, MOST_UNITS, to->text + 4, NULL);
  if (!length) return refused();
  if (length >= MOST_UNITS) return fails(ENAMETOOLONG);
  int is_long = length >= MAX_PATH - 12 && to->text[5] == L':';
  if (is_long) memcpy(to->text, L"\\\\?\\", 4 * sizeof *to->text);
  else memmove(to->text, to->text + 4, (length + 1) * sizeof *to->text);
  return 0;
}
COLD int is_folder(const wchar_t *path) {
  DWORD attributes = GetFileAttributesW(path);
  return attributes != INVALID_FILE_ATTRIBUTES && attributes & FILE_ATTRIBUTE_DIRECTORY;
}
COLD int is_link(HANDLE handle) {
  FILE_ATTRIBUTE_TAG_INFO info;
  return GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &info, sizeof info) &&
    info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT &&
    (info.ReparseTag == IO_REPARSE_TAG_SYMLINK || info.ReparseTag == IO_REPARSE_TAG_MOUNT_POINT);
}
enum { SHARED = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE };
/* Also a folder. A link itself, where it is not followed. */
COLD HANDLE opened_path(const wchar_t *path, DWORD access, DWORD how, DWORD flags, int follows) {
  return CreateFileW(path, access, SHARED, NULL, how,
    FILE_FLAG_BACKUP_SEMANTICS | flags | (follows ? 0 : FILE_FLAG_OPEN_REPARSE_POINT), NULL);
}
enum { O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2, O_CREAT = 4, O_DIRECTORY = 8, O_EXCL = 16, O_TRUNC = 32, O_APPEND = 64,
  O_SYNC = 128, O_NOFOLLOW = 256, O_CLOEXEC = 0, O_NONBLOCK = 0 };
COLD int sys_openat(int folder, const char *text, int mode, ...) {
  wide_path path;
  if (whole_path(folder, text, &path)) return -1;
  int writes = mode & (O_WRONLY | O_RDWR);
  DWORD access = (mode & O_WRONLY ? 0 : GENERIC_READ) | (writes ? GENERIC_WRITE : 0);
  DWORD how = !(mode & O_CREAT) ? OPEN_EXISTING : mode & O_EXCL ? CREATE_NEW : OPEN_ALWAYS;
  HANDLE handle = opened_path(path.text, access, how, mode & O_SYNC ? FILE_FLAG_WRITE_THROUGH : 0, !(mode & O_NOFOLLOW));
  if (handle == INVALID_HANDLE_VALUE) {
    if (GetLastError() == ERROR_ACCESS_DENIED && is_folder(path.text)) return fails(EISDIR);
    return refused();
  }
  BY_HANDLE_FILE_INFORMATION info;
  int error = 0;
  kind of = kind_of(handle);
  if (of == DISK && GetFileInformationByHandle(handle, &info) && info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) of = FOLDER;
  if (mode & O_NOFOLLOW && is_link(handle)) error = ELOOP;
  else if (mode & O_DIRECTORY && of != FOLDER) error = ENOTDIR;
  else if (writes && of == FOLDER) error = EISDIR;
  else if (mode & O_TRUNC && of == DISK && !SetEndOfFile(handle)) error = EIO;
  if (error) {
    CloseHandle(handle);
    return fails(error);
  }
  return numbered(handle, of, mode & O_APPEND, 3);
}

/* What a file is */
struct sys_stat { u64 st_dev, st_ino, st_nlink, st_size; u32 st_mode; struct timespec st_atim, st_mtim, st_ctim; };
enum { IS_BLOCK = 1, IS_CHARACTERS, IS_FOLDER, IS_FILE, IS_SOCKET, IS_LINK, IS_OTHER };
#define EPOCH 116444736000000000ll
#define TICKS 10000000
static struct timespec time_of(int64_t ticks) {
  ticks = ticks < EPOCH ? 0 : ticks - EPOCH;
  return (struct timespec){(time_t)(ticks / TICKS), (long)(ticks % TICKS * 100)};
}
COLD int status_of(HANDLE handle, kind of, struct sys_stat *to) {
  BY_HANDLE_FILE_INFORMATION info;
  FILE_BASIC_INFO times;
  memset(to, 0, sizeof *to);
  to->st_nlink = 1;
  to->st_mode = of == CONSOLE || of == DEVICE ? IS_CHARACTERS : IS_OTHER;
  if (of != DISK && of != FOLDER) return 0;
  if (!GetFileInformationByHandle(handle, &info)) return refused();
  if (!GetFileInformationByHandleEx(handle, FileBasicInfo, &times, sizeof times)) return refused();
  to->st_mode = is_link(handle) ? IS_LINK : info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY ? IS_FOLDER : IS_FILE;
  to->st_dev = info.dwVolumeSerialNumber;
  to->st_ino = (u64)info.nFileIndexHigh << 32 | info.nFileIndexLow;
  to->st_nlink = info.nNumberOfLinks;
  to->st_size = (u64)info.nFileSizeHigh << 32 | info.nFileSizeLow;
  to->st_atim = time_of(times.LastAccessTime.QuadPart);
  to->st_mtim = time_of(times.LastWriteTime.QuadPart);
  to->st_ctim = time_of(times.ChangeTime.QuadPart ? times.ChangeTime.QuadPart : times.LastWriteTime.QuadPart);
  return 0;
}
COLD int sys_fstat(int number, struct sys_stat *to) {
  descriptor *one = known(number);
  return one ? status_of(one->handle, one->kind, to) : -1;
}
enum { AT_SYMLINK_NOFOLLOW = 1, AT_SYMLINK_FOLLOW = 2, AT_REMOVEDIR = 4 };
COLD int sys_fstatat(int folder, const char *text, struct sys_stat *to, int flags) {
  wide_path path;
  if (whole_path(folder, text, &path)) return -1;
  HANDLE handle = opened_path(path.text, FILE_READ_ATTRIBUTES, OPEN_EXISTING, 0, !(flags & AT_SYMLINK_NOFOLLOW));
  if (handle == INVALID_HANDLE_VALUE) return refused();
  int answer = status_of(handle, kind_of(handle), to);
  CloseHandle(handle);
  return answer;
}

/* Changing files */
COLD int sys_ftruncate(int number, file_offset size) {
  descriptor *one = known(number);
  FILE_END_OF_FILE_INFO info;
  info.EndOfFile.QuadPart = size;
  if (!one) return -1;
  if (one->kind != DISK || size < 0) return fails(EINVAL);
  return done(SetFileInformationByHandle(one->handle, FileEndOfFileInfo, &info, sizeof info));
}
COLD int sys_fsync(int number) {
  descriptor *one = known(number);
  if (!one) return -1;
  /* Windows writes a folder by itself, and nothing else than a file waits to be written. */
  return one->kind != DISK || FlushFileBuffers(one->handle) || GetLastError() == ERROR_ACCESS_DENIED ? 0 : refused();
}
enum { UTIME_NOW = -1, UTIME_OMIT = -2 };
COLD int set_times(HANDLE handle, const struct timespec times[2]) {
  FILETIME set[2], *given[2];
  if (handle == INVALID_HANDLE_VALUE) return refused();
  for (int i = 0; i < 2; i++) {
    int64_t ticks = EPOCH + (int64_t)times[i].tv_sec * TICKS + times[i].tv_nsec / 100;
    set[i] = (FILETIME){(DWORD)ticks, (DWORD)(ticks >> 32)};
    if (times[i].tv_nsec == UTIME_NOW) GetSystemTimeAsFileTime(&set[i]);
    given[i] = times[i].tv_nsec == UTIME_OMIT ? NULL : &set[i];
  }
  int answer = done(SetFileTime(handle, NULL, given[0], given[1]));
  CloseHandle(handle);
  return answer;
}
COLD int sys_futimens(int number, const struct timespec times[2]) {
  descriptor *one = known(number);
  /* The descriptor may be for reading only. */
  return one ? set_times(ReOpenFile(one->handle, FILE_WRITE_ATTRIBUTES, SHARED, FILE_FLAG_BACKUP_SEMANTICS), times) : -1;
}
COLD int sys_utimensat(int folder, const char *text, const struct timespec times[2], int flags) {
  wide_path path;
  if (whole_path(folder, text, &path)) return -1;
  return set_times(opened_path(path.text, FILE_WRITE_ATTRIBUTES, OPEN_EXISTING, 0, !(flags & AT_SYMLINK_NOFOLLOW)), times);
}
COLD int sys_mkdirat(int folder, const char *text, int mode) {
  wide_path path;
  (void)mode;
  return whole_path(folder, text, &path) ? -1 : done(CreateDirectoryW(path.text, NULL));
}
COLD int sys_unlinkat(int folder, const char *text, int flags) {
  wide_path path;
  if (whole_path(folder, text, &path)) return -1;
  if (flags & AT_REMOVEDIR) return done(RemoveDirectoryW(path.text));
  if (DeleteFileW(path.text)) return 0;
  if (GetLastError() != ERROR_ACCESS_DENIED || !is_folder(path.text)) return refused();
  /* A link to a folder is one for Windows. */
  if (GetFileAttributesW(path.text) & FILE_ATTRIBUTE_REPARSE_POINT) return done(RemoveDirectoryW(path.text));
  return fails(EISDIR);
}
COLD int sys_renameat(int folder, const char *text, int to_folder, const char *to_text) {
  wide_path from, to;
  if (whole_path(folder, text, &from) || whole_path(to_folder, to_text, &to)) return -1;
  return done(MoveFileExW(from.text, to.text, MOVEFILE_REPLACE_EXISTING));
}
COLD int sys_linkat(int folder, const char *text, int to_folder, const char *to_text, int flags) {
  wide_path from, to;
  (void)flags;
  if (whole_path(folder, text, &from) || whole_path(to_folder, to_text, &to)) return -1;
  return done(CreateHardLinkW(to.text, from.text, NULL));
}
#ifndef SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE
#define SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE 2
#endif
/* Windows wants to know whether the link will name a folder, and which begins at the folder that the link is in. */
COLD int sys_symlinkat(const char *text, int folder, const char *at) {
  wide_path path, named, whole;
  if (whole_path(folder, at, &path)) return -1;
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text, -1, named.text, MOST_UNITS)) return fails(ENOENT);
  for (wchar_t *unit = named.text; *unit; unit++) if (*unit == L'/') *unit = L'\\';
  int is_whole = named.text[0] == L'\\' || (named.text[0] && named.text[1] == L':');
  wchar_t *last = wcsrchr(path.text, L'\\');
  size_t before = is_whole || !last ? 0 : (size_t)(last + 1 - path.text);
  if (before + wcslen(named.text) >= MOST_UNITS) return fails(ENAMETOOLONG);
  memcpy(whole.text, path.text, before * sizeof *whole.text);
  wcscpy(whole.text + before, named.text);
  DWORD flags = SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE | (is_folder(whole.text) ? SYMBOLIC_LINK_FLAG_DIRECTORY : 0);
  return done(CreateSymbolicLinkW(path.text, named.text, flags));
}
/* As the documentation of Windows describes the data of a link; its header is only for drivers. */
typedef struct {
  DWORD tag;
  WORD length, reserved, target_at, target_length, shown_at, shown_length;
  wchar_t after[];
} link_data;
COLD int64_t sys_readlinkat(int folder, const char *text, char *to, size_t length) {
  static _Alignas(8) u8 data[MAXIMUM_REPARSE_DATA_BUFFER_SIZE + 2];
  wide_path path;
  DWORD count;
  if (whole_path(folder, text, &path)) return -1;
  HANDLE handle = opened_path(path.text, FILE_READ_ATTRIBUTES, OPEN_EXISTING, 0, 0);
  if (handle == INVALID_HANDLE_VALUE) return refused();
  int64_t answer = -1;
  if (!is_link(handle)) errno = EINVAL;
  else if (!DeviceIoControl(handle, FSCTL_GET_REPARSE_POINT, NULL, 0, data, sizeof data - 2, &count, NULL)) refused();
  else {
    const link_data *found = (const link_data *)data;
    /* A link has a number between the head and the texts, a mounted folder has not. */
    const wchar_t *names = found->after + (found->tag == IO_REPARSE_TAG_SYMLINK ? 2 : 0);
    wchar_t *name = (wchar_t *)names + found->shown_at / 2;
    name[found->shown_length / 2] = 0;
    for (wchar_t *unit = name; *unit; unit++) if (*unit == L'\\') *unit = L'/';
    char *named = narrow(name);
    if (!named) errno = ENOMEM;
    else {
      size_t whole = strlen(named);
      answer = (int64_t)(whole < length ? whole : length);
      memcpy(to, named, (size_t)answer);
      free(named);
    }
  }
  CloseHandle(handle);
  return answer;
}

/* Folders */
struct dirent { u64 d_ino; char d_name[4 * MAX_PATH]; };
typedef struct { HANDLE search; WIN32_FIND_DATAW found; int has_found, number; struct dirent entry; } DIR;
COLD DIR *sys_fdopendir(int number) {
  wide_path path;
  if (folder_path(number, path.text)) return NULL;
  size_t length = wcslen(path.text);
  if (length + 2 >= MOST_UNITS) { errno = ENAMETOOLONG; return NULL; }
  wcscpy(path.text + length, path.text[length - 1] == L'\\' ? L"*" : L"\\*");
  DIR *all = malloc(sizeof *all);
  if (!all) return NULL;
  all->number = number;
  all->entry.d_ino = 0;
  all->search = FindFirstFileW(path.text, &all->found);
  all->has_found = all->search != INVALID_HANDLE_VALUE;
  /* The root of an empty drive has not even itself. */
  if (all->has_found || GetLastError() == ERROR_FILE_NOT_FOUND) return all;
  refused();
  free(all);
  return NULL;
}
COLD struct dirent *sys_readdir(DIR *all) {
  if (!all->has_found) return NULL;
  WideCharToMultiByte(CP_UTF8, 0, all->found.cFileName, -1, all->entry.d_name, sizeof all->entry.d_name, 0, 0);
  all->has_found = FindNextFileW(all->search, &all->found);
  return &all->entry;
}
COLD int sys_closedir(DIR *all) {
  if (all->search != INVALID_HANDLE_VALUE) FindClose(all->search);
  sys_close(all->number);
  free(all);
  return 0;
}

/* Time and chance */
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
static short readiness(const struct sys_pollfd *file) {
  descriptor *one = known(file->fd);
  DWORD waiting = 0;
  if (!one) return NOT_OPEN;
  if (file->events == READABLE && one->kind == PIPE) {
    if (!PeekNamedPipe(one->handle, NULL, 0, NULL, &waiting, NULL)) return READABLE | ENDED;
    return waiting ? READABLE : 0;
  }
  if (file->events == READABLE && one->kind == CONSOLE)
    return WaitForSingleObject(one->handle, 0) == WAIT_OBJECT_0 ? READABLE : 0;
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
COLD LONG WINAPI on_fault(EXCEPTION_POINTERS *fault) {
  const EXCEPTION_RECORD *record = fault->ExceptionRecord;
  switch (record->ExceptionCode) {
    case EXCEPTION_ACCESS_VIOLATION:
    case EXCEPTION_IN_PAGE_ERROR:
      if (is_in_memory((const u8 *)record->ExceptionInformation[1])) trap(OUT_OF_BOUNDS);
      return EXCEPTION_CONTINUE_SEARCH;
    case EXCEPTION_STACK_OVERFLOW: trap(STACK_EXHAUSTED);
    case EXCEPTION_ILLEGAL_INSTRUCTION: trap(MISSING_INSTRUCTION);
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
    if (handle && handle != INVALID_HANDLE_VALUE) descriptors[i] = (descriptor){handle, (u8)kind_of(handle), 0};
  }
  if (descriptors[1].kind == CONSOLE || descriptors[2].kind == CONSOLE) {
    console_encoding = GetConsoleOutputCP();
    SetConsoleOutputCP(CP_UTF8);
    atexit(restore_console);
  }
  read_arguments(count, list);
  read_environment();
}

#define SEEK_SET 0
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
