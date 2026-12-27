// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Files and folders by their paths on Windows, whose texts are UTF-8 on this side and UTF-16 on the other.

export const WINDOWS_FILES_C = String.raw`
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
  /* Below the root a path may begin with its drive. */
  if (text[0] == '/' && text[1] && text[2] == ':') text++;
  int is_whole = text[0] == '/' || text[0] == '\\' || (text[0] && text[1] == ':');
  if (folder != AT_FDCWD && !is_whole) {
    if (folder_path(folder, own.text)) return -1;
    before = wcslen(own.text);
    own.text[before++] = L'\\';
  }
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text, -1, own.text + before, (int)(MOST_UNITS - before)))
    return fails(GetLastError() == ERROR_INSUFFICIENT_BUFFER ? ENAMETOOLONG : ENOENT);
  wchar_t *found = to->text + 8;
  DWORD length = GetFullPathNameW(own.text, MOST_UNITS, found, NULL);
  if (!length) return refused();
  if (length >= MOST_UNITS) return fails(ENAMETOOLONG);
  int is_share = found[0] == L'\\' && found[1] == L'\\' && found[2] != L'?' && found[2] != L'.';
  const wchar_t *mark = length < MAX_PATH - 12 ? L"" : is_share ? L"\\\\?\\UNC" : found[1] == L':' ? L"\\\\?\\" : L"";
  size_t marked = wcslen(mark), left_out = marked && is_share;
  memmove(to->text + marked, found + left_out, (length + 1 - left_out) * sizeof *found);
  memcpy(to->text, mark, marked * sizeof *mark);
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
  if (GetLastError() != ERROR_ACCESS_DENIED) return refused();
  DWORD attributes = GetFileAttributesW(path.text);
  if (attributes == INVALID_FILE_ATTRIBUTES) return fails(EACCES);
  if (attributes & FILE_ATTRIBUTE_DIRECTORY)
    /* A link to a folder is one for Windows. */
    return attributes & FILE_ATTRIBUTE_REPARSE_POINT ? done(RemoveDirectoryW(path.text)) : fails(EISDIR);
  /* POSIX asks for no right to write the file itself. */
  if (!(attributes & FILE_ATTRIBUTE_READONLY)) return fails(EACCES);
  SetFileAttributesW(path.text, attributes & ~(DWORD)FILE_ATTRIBUTE_READONLY);
  if (DeleteFileW(path.text)) return 0;
  int answer = refused();
  SetFileAttributesW(path.text, attributes);
  return answer;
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
    int is_shown = found->shown_length > 0;
    wchar_t *name = (wchar_t *)names + (is_shown ? found->shown_at : found->target_at) / 2;
    name[(is_shown ? found->shown_length : found->target_length) / 2] = 0;
    /* The mark of a path for the kernel. */
    if (!is_shown && !wcsncmp(name, L"\\??\\", 4)) name += 4;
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
`;
