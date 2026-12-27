// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The outside world of the interpreter: the functions of WASI, in the place of wasi-libc's calls to a host. A program can
// read the files that the compiler put into its memory, print, and ask for the time and for random bits. All else
// answers as a system that does not allow it.
#include "files.h"

#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wasi/api.h>

__attribute__((import_module("env"), import_name("__date_now"))) double date_now(void);
__attribute__((import_module("env"), import_name("__monotonic_now"))) double monotonic_now(void);
__attribute__((import_module("env"), import_name("__random_bits"))) double random_bits(void);

struct file {
  const char *name; // without the first slash
  uint32_t length;
  const uint8_t *data;
  uint32_t size;
};

static struct file *files; // by name, so the files of a folder lie together
static uint32_t file_count, file_capacity;

static int compare(const char *a, uint32_t a_length, const char *b, uint32_t b_length) {
  int order = memcmp(a, b, a_length < b_length ? a_length : b_length);
  return order ? order : a_length < b_length ? -1 : a_length > b_length;
}

/** The place of the first file whose name is not before this one. */
static uint32_t place_of(const char *name, uint32_t length) {
  uint32_t low = 0, high = file_count;
  while (low < high) {
    uint32_t middle = (low + high) / 2;
    if (compare(files[middle].name, files[middle].length, name, length) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

static int is_file(uint32_t place, const char *name, uint32_t length) {
  return place < file_count && !compare(files[place].name, files[place].length, name, length);
}

__attribute__((export_name("js2_add_file")))
void js2_add_file(const char *name, uint32_t length, const uint8_t *data, uint32_t size) {
  uint32_t place = place_of(name, length);
  if (!is_file(place, name, length)) {
    if (file_count == file_capacity) {
      file_capacity = file_capacity ? file_capacity * 2 : 1024;
      files = realloc(files, file_capacity * sizeof(*files));
    }
    memmove(files + place + 1, files + place, (file_count++ - place) * sizeof(*files));
  }
  files[place] = (struct file){name, length, data, size};
}

/** The only file without data, which `js2_start` adds: `/dev/null`. It can be written to. */
static int discards(uint32_t place) { return !files[place].data; }

// Open files

enum { STDIN, STDOUT, STDERR, ROOT, FIRST_FREE, MOST_OPEN = 256 };

struct open {
  int used, is_folder;
  const char *name;
  uint32_t length, place;
  uint64_t offset;
};

static struct open opened[MOST_OPEN] = {[ROOT] = {.used = 1, .is_folder = 1, .name = ""}};
struct output js2_outputs[2];

static struct open *open_at(__wasi_fd_t fd) { return fd < MOST_OPEN && opened[fd].used ? &opened[fd] : NULL; }

struct place {
  int found, is_folder;
  uint32_t place, length;
  const char *name;
};

/** What a path means that starts at an open folder. The name of a folder has a slash at its end, except the root. */
static struct place find(__wasi_fd_t fd, const char *path) {
  char name[4096];
  uint32_t length = 0;
  struct place none = {0};
  const struct open *folder = open_at(fd);
  if (!folder || folder->length + strlen(path) + 2 > sizeof(name)) return none;
  memcpy(name, folder->name, length = folder->length);
  while (*path) {
    uint32_t part = strcspn(path, "/");
    if (part == 2 && !memcmp(path, "..", 2)) {
      if (!length) return none;
      for (length--; length && name[length - 1] != '/'; length--);
    } else if (part && !(part == 1 && *path == '.')) {
      memcpy(name + length, path, part);
      name[length + part] = '/';
      length += part + 1;
    }
    path += part;
    path += *path == '/';
  }
  if (!length) return (struct place){1, 1, 0, 0, ""};
  uint32_t place = place_of(name, length - 1);
  if (is_file(place, name, length - 1)) return (struct place){1, 0, place, length - 1, files[place].name};
  place = place_of(name, length);
  if (place == file_count || files[place].length < length || memcmp(files[place].name, name, length)) return none;
  return (struct place){1, 1, place, length, files[place].name};
}

static uint64_t number_of(const char *name, uint32_t length) {
  uint64_t hash = 14695981039346656037u;
  for (uint32_t i = 0; i < length; i++) hash = (hash ^ (uint8_t)name[i]) * 1099511628211u;
  return hash;
}

static void describe(__wasi_filestat_t *stat, int is_folder, const char *name, uint32_t length, uint32_t size) {
  *stat = (__wasi_filestat_t){
      .dev = 1,
      .ino = number_of(name, length),
      .filetype = is_folder ? __WASI_FILETYPE_DIRECTORY : __WASI_FILETYPE_REGULAR_FILE,
      .nlink = 1,
      .size = size,
  };
}

__wasi_errno_t __wasi_path_filestat_get(__wasi_fd_t fd, __wasi_lookupflags_t flags, const char *path,
                                        __wasi_filestat_t *stat) {
  struct place found = find(fd, path);
  if (!found.found) return __WASI_ERRNO_NOENT;
  describe(stat, found.is_folder, found.name, found.length, found.is_folder ? 0 : files[found.place].size);
  return 0;
}

__wasi_errno_t __wasi_path_open(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, __wasi_oflags_t how,
                                __wasi_rights_t rights, __wasi_rights_t inherited, __wasi_fdflags_t flags,
                                __wasi_fd_t *result) {
  struct place found = find(fd, path);
  int writes = (how & (__WASI_OFLAGS_CREAT | __WASI_OFLAGS_TRUNC)) || (!found.is_folder && (rights & __WASI_RIGHTS_FD_WRITE));
  if (found.found ? writes && (found.is_folder || !discards(found.place)) : how & __WASI_OFLAGS_CREAT) return __WASI_ERRNO_ROFS;
  if (!found.found) return __WASI_ERRNO_NOENT;
  if ((how & __WASI_OFLAGS_DIRECTORY) && !found.is_folder) return __WASI_ERRNO_NOTDIR;
  for (__wasi_fd_t each = FIRST_FREE; each < MOST_OPEN; each++) {
    if (opened[each].used) continue;
    opened[each] = (struct open){1, found.is_folder, found.name, found.length, found.place, 0};
    *result = each;
    return 0;
  }
  return __WASI_ERRNO_MFILE;
}

__wasi_errno_t __wasi_fd_close(__wasi_fd_t fd) {
  struct open *open = open_at(fd);
  if (!open) return fd < ROOT ? 0 : __WASI_ERRNO_BADF;
  open->used = 0;
  return 0;
}

__wasi_errno_t __wasi_fd_fdstat_get(__wasi_fd_t fd, __wasi_fdstat_t *stat) {
  const struct open *open = open_at(fd);
  if (!open && fd >= ROOT) return __WASI_ERRNO_BADF;
  *stat = (__wasi_fdstat_t){
      // Not a terminal: that one would have a right to seek neither.
      .fs_filetype = !open             ? __WASI_FILETYPE_UNKNOWN
                     : open->is_folder ? __WASI_FILETYPE_DIRECTORY
                                       : __WASI_FILETYPE_REGULAR_FILE,
      .fs_rights_base = ~(__wasi_rights_t)0,
      .fs_rights_inheriting = ~(__wasi_rights_t)0,
  };
  return 0;
}

__wasi_errno_t __wasi_fd_filestat_get(__wasi_fd_t fd, __wasi_filestat_t *stat) {
  const struct open *open = open_at(fd);
  if (open) {
    describe(stat, open->is_folder, open->name, open->length, open->is_folder ? 0 : files[open->place].size);
    return 0;
  }
  if (fd >= ROOT) return __WASI_ERRNO_BADF;
  *stat = (__wasi_filestat_t){.dev = 2, .ino = fd, .filetype = __WASI_FILETYPE_UNKNOWN, .nlink = 1};
  return 0;
}

static __wasi_errno_t read_from(const struct open *open, const __wasi_iovec_t *parts, size_t count, uint64_t offset,
                                __wasi_size_t *read) {
  const struct file *file = &files[open->place];
  *read = 0;
  for (size_t i = 0; i < count && offset < file->size; i++) {
    uint32_t size = parts[i].buf_len < file->size - offset ? parts[i].buf_len : file->size - offset;
    memcpy(parts[i].buf, file->data + offset, size);
    offset += size;
    *read += size;
  }
  return 0;
}

__wasi_errno_t __wasi_fd_pread(__wasi_fd_t fd, const __wasi_iovec_t *parts, size_t count, __wasi_filesize_t offset,
                               __wasi_size_t *read) {
  const struct open *open = open_at(fd);
  if (!open) return __WASI_ERRNO_BADF;
  return open->is_folder ? __WASI_ERRNO_ISDIR : read_from(open, parts, count, offset, read);
}

__wasi_errno_t __wasi_fd_read(__wasi_fd_t fd, const __wasi_iovec_t *parts, size_t count, __wasi_size_t *read) {
  *read = 0;
  if (fd == STDIN) return 0;
  struct open *open = open_at(fd);
  __wasi_errno_t error = __wasi_fd_pread(fd, parts, count, open ? open->offset : 0, read);
  if (!error) open->offset += *read;
  return error;
}

__wasi_errno_t __wasi_fd_seek(__wasi_fd_t fd, __wasi_filedelta_t delta, __wasi_whence_t whence,
                              __wasi_filesize_t *result) {
  struct open *open = open_at(fd);
  if (!open) return fd < ROOT ? __WASI_ERRNO_SPIPE : __WASI_ERRNO_BADF;
  int64_t start = whence == __WASI_WHENCE_SET ? 0 : whence == __WASI_WHENCE_CUR ? open->offset
                  : open->is_folder           ? 0
                                              : files[open->place].size;
  if (start + delta < 0) return __WASI_ERRNO_INVAL;
  *result = open->offset = start + delta;
  return 0;
}

__wasi_errno_t __wasi_fd_tell(__wasi_fd_t fd, __wasi_filesize_t *offset) {
  return __wasi_fd_seek(fd, 0, __WASI_WHENCE_CUR, offset);
}

__wasi_errno_t __wasi_fd_write(__wasi_fd_t fd, const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written) {
  const struct open *open = open_at(fd);
  if (fd != STDOUT && fd != STDERR && !(open && !open->is_folder && discards(open->place))) return __WASI_ERRNO_BADF;
  *written = 0;
  for (size_t i = 0; i < count; i++) {
    if (!open) js2_append(&js2_outputs[fd - STDOUT], parts[i].buf, parts[i].buf_len);
    *written += parts[i].buf_len;
  }
  return 0;
}

void js2_append(struct output *output, const void *data, uint32_t size) {
  if (output->size + size > output->capacity) {
    output->capacity = (output->size + size) * 2;
    output->data = realloc(output->data, output->capacity);
  }
  memcpy(output->data + output->size, data, size);
  output->size += size;
}

/** The cookie is the place of the file that follows the last entry. */
__wasi_errno_t __wasi_fd_readdir(__wasi_fd_t fd, uint8_t *buffer, __wasi_size_t size, __wasi_dircookie_t cookie,
                                 __wasi_size_t *used) {
  const struct open *folder = open_at(fd);
  if (!folder || !folder->is_folder) return __WASI_ERRNO_NOTDIR;
  uint32_t place = cookie ? cookie : folder->place, length = folder->length;
  *used = 0;
  while (*used < size && place < file_count && files[place].length > length &&
         !memcmp(files[place].name, folder->name, length)) {
    const char *name = files[place].name;
    uint32_t end = length;
    while (end < files[place].length && name[end] != '/') end++;
    int is_folder = end < files[place].length;
    do place++;
    while (is_folder && place < file_count && files[place].length > end && !memcmp(files[place].name, name, end + 1));
    __wasi_dirent_t entry = {place, number_of(name, end + is_folder), end - length,
                             is_folder ? __WASI_FILETYPE_DIRECTORY : __WASI_FILETYPE_REGULAR_FILE};
    const void *parts[] = {&entry, name + length};
    uint32_t sizes[] = {sizeof(entry), end - length};
    for (int i = 0; i < 2; i++) {
      uint32_t part = sizes[i] < size - *used ? sizes[i] : size - *used;
      memcpy(buffer + *used, parts[i], part);
      *used += part;
    }
  }
  return 0;
}

__wasi_errno_t __wasi_fd_prestat_get(__wasi_fd_t fd, __wasi_prestat_t *stat) {
  if (fd != ROOT) return __WASI_ERRNO_BADF;
  *stat = (__wasi_prestat_t){.tag = __WASI_PREOPENTYPE_DIR, .u.dir.pr_name_len = 1};
  return 0;
}

__wasi_errno_t __wasi_fd_prestat_dir_name(__wasi_fd_t fd, uint8_t *path, __wasi_size_t length) {
  *path = '/';
  return 0;
}

// Time and random bits

static __wasi_timestamp_t now(__wasi_clockid_t clock) {
  return (__wasi_timestamp_t)((clock == __WASI_CLOCKID_REALTIME ? date_now() : monotonic_now()) * 1e6);
}

__wasi_errno_t __wasi_clock_time_get(__wasi_clockid_t clock, __wasi_timestamp_t precision, __wasi_timestamp_t *time) {
  *time = now(clock);
  return 0;
}

__wasi_errno_t __wasi_clock_res_get(__wasi_clockid_t clock, __wasi_timestamp_t *resolution) {
  *resolution = 1000000;
  return 0;
}

__wasi_errno_t __wasi_random_get(uint8_t *buffer, __wasi_size_t size) {
  for (__wasi_size_t i = 0; i < size; i += 4) {
    uint32_t bits = (uint32_t)random_bits();
    memcpy(buffer + i, &bits, size - i < 4 ? size - i : 4);
  }
  return 0;
}

/** Waits for a time only, by asking for it: no host function here can wait. */
__wasi_errno_t __wasi_poll_oneoff(const __wasi_subscription_t *in, __wasi_event_t *out, __wasi_size_t count,
                                  __wasi_size_t *events) {
  const __wasi_subscription_clock_t *clock = NULL;
  for (__wasi_size_t i = 0; i < count && !clock; i++)
    if (in[i].u.tag == __WASI_EVENTTYPE_CLOCK) clock = &in[i].u.u.clock;
  if (!clock) return __WASI_ERRNO_NOTSUP;
  int absolute = clock->flags & __WASI_SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME;
  __wasi_timestamp_t end = clock->timeout + (absolute ? 0 : now(clock->id));
  while (now(clock->id) < end);
  *out = (__wasi_event_t){.userdata = in[0].userdata, .type = __WASI_EVENTTYPE_CLOCK};
  *events = 1;
  return 0;
}

// What does not exist here

_Noreturn void __wasi_proc_exit(__wasi_exitcode_t code) { __builtin_trap(); }
__wasi_errno_t __wasi_sched_yield(void) { return 0; }
__wasi_errno_t __wasi_args_sizes_get(__wasi_size_t *count, __wasi_size_t *size) { return *count = *size = 0; }
__wasi_errno_t __wasi_args_get(uint8_t **values, uint8_t *buffer) { return 0; }
__wasi_errno_t __wasi_environ_sizes_get(__wasi_size_t *count, __wasi_size_t *size) { return *count = *size = 0; }
__wasi_errno_t __wasi_environ_get(uint8_t **values, uint8_t *buffer) { return 0; }
__wasi_errno_t __wasi_fd_advise(__wasi_fd_t fd, __wasi_filesize_t offset, __wasi_filesize_t size, __wasi_advice_t a) {
  return 0;
}
__wasi_errno_t __wasi_fd_fdstat_set_flags(__wasi_fd_t fd, __wasi_fdflags_t flags) { return 0; }
__wasi_errno_t __wasi_fd_datasync(__wasi_fd_t fd) { return 0; }
__wasi_errno_t __wasi_fd_sync(__wasi_fd_t fd) { return 0; }
__wasi_errno_t __wasi_path_readlink(__wasi_fd_t fd, const char *path, uint8_t *b, __wasi_size_t s, __wasi_size_t *u) {
  return find(fd, path).found ? __WASI_ERRNO_INVAL : __WASI_ERRNO_NOENT;
}

#define REFUSED(name, error, ...) \
  __wasi_errno_t name(__VA_ARGS__) { return error; }
REFUSED(__wasi_fd_allocate, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_filesize_t o, __wasi_filesize_t s)
REFUSED(__wasi_fd_fdstat_set_rights, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_rights_t b, __wasi_rights_t i)
REFUSED(__wasi_fd_filestat_set_size, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_filesize_t s)
REFUSED(__wasi_fd_filestat_set_times, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_timestamp_t a, __wasi_timestamp_t m,
        __wasi_fstflags_t g)
REFUSED(__wasi_fd_pwrite, __WASI_ERRNO_ROFS, __wasi_fd_t f, const __wasi_ciovec_t *i, size_t n, __wasi_filesize_t o,
        __wasi_size_t *w)
REFUSED(__wasi_fd_renumber, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_fd_t t)
REFUSED(__wasi_path_create_directory, __WASI_ERRNO_ROFS, __wasi_fd_t f, const char *p)
REFUSED(__wasi_path_filestat_set_times, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_lookupflags_t l, const char *p,
        __wasi_timestamp_t a, __wasi_timestamp_t m, __wasi_fstflags_t g)
REFUSED(__wasi_path_link, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_lookupflags_t l, const char *p, __wasi_fd_t n,
        const char *q)
REFUSED(__wasi_path_remove_directory, __WASI_ERRNO_ROFS, __wasi_fd_t f, const char *p)
REFUSED(__wasi_path_rename, __WASI_ERRNO_ROFS, __wasi_fd_t f, const char *p, __wasi_fd_t n, const char *q)
REFUSED(__wasi_path_symlink, __WASI_ERRNO_ROFS, const char *p, __wasi_fd_t f, const char *q)
REFUSED(__wasi_path_unlink_file, __WASI_ERRNO_ROFS, __wasi_fd_t f, const char *p)
REFUSED(__wasi_sock_accept, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_fdflags_t g, __wasi_fd_t *r)
REFUSED(__wasi_sock_recv, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, const __wasi_iovec_t *i, size_t n, __wasi_riflags_t g,
        __wasi_size_t *s, __wasi_roflags_t *r)
REFUSED(__wasi_sock_send, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, const __wasi_ciovec_t *i, size_t n, __wasi_siflags_t g,
        __wasi_size_t *s)
REFUSED(__wasi_sock_shutdown, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_sdflags_t h)

// The same for libraries that call WASI without the C library, as Rust's do. Their names have a length and no zero at the end.

#define NAMED(name) __asm__("wasi_snapshot_preview1." #name)
#define DIRECT(name) extern __typeof__(__wasi_##name) direct_##name NAMED(name) __attribute__((alias("__wasi_" #name)));
DIRECT(args_get) DIRECT(args_sizes_get) DIRECT(clock_res_get) DIRECT(clock_time_get) DIRECT(environ_get)
DIRECT(environ_sizes_get) DIRECT(fd_advise) DIRECT(fd_allocate) DIRECT(fd_close) DIRECT(fd_datasync)
DIRECT(fd_fdstat_get) DIRECT(fd_fdstat_set_flags) DIRECT(fd_fdstat_set_rights) DIRECT(fd_filestat_get)
DIRECT(fd_filestat_set_size) DIRECT(fd_filestat_set_times) DIRECT(fd_pread) DIRECT(fd_prestat_dir_name)
DIRECT(fd_prestat_get) DIRECT(fd_pwrite) DIRECT(fd_read) DIRECT(fd_readdir) DIRECT(fd_renumber) DIRECT(fd_seek)
DIRECT(fd_sync) DIRECT(fd_tell) DIRECT(fd_write) DIRECT(poll_oneoff) DIRECT(proc_exit) DIRECT(random_get)
DIRECT(sched_yield) DIRECT(sock_accept) DIRECT(sock_recv) DIRECT(sock_send) DIRECT(sock_shutdown)

/** `path` with a zero at its end. What is too long is no file. */
static const char *ended(char buffer[4096], const char *path, size_t length) {
  if (length >= 4096) length = 0;
  memcpy(buffer, path, length);
  buffer[length] = 0;
  return buffer;
}
#define ENDED(path) ended((char[4096]){0}, path, path##_length)

__wasi_errno_t direct_path_open(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                __wasi_oflags_t how, __wasi_rights_t rights, __wasi_rights_t inherited,
                                __wasi_fdflags_t flags, __wasi_fd_t *result) NAMED(path_open);
__wasi_errno_t direct_path_open(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                __wasi_oflags_t how, __wasi_rights_t rights, __wasi_rights_t inherited,
                                __wasi_fdflags_t flags, __wasi_fd_t *result) {
  return __wasi_path_open(fd, lookup, ENDED(path), how, rights, inherited, flags, result);
}
__wasi_errno_t direct_path_filestat_get(__wasi_fd_t fd, __wasi_lookupflags_t flags, const char *path,
                                        size_t path_length, __wasi_filestat_t *stat) NAMED(path_filestat_get);
__wasi_errno_t direct_path_filestat_get(__wasi_fd_t fd, __wasi_lookupflags_t flags, const char *path,
                                        size_t path_length, __wasi_filestat_t *stat) {
  return __wasi_path_filestat_get(fd, flags, ENDED(path), stat);
}
__wasi_errno_t direct_path_readlink(__wasi_fd_t fd, const char *path, size_t path_length, uint8_t *buffer,
                                    __wasi_size_t size, __wasi_size_t *used) NAMED(path_readlink);
__wasi_errno_t direct_path_readlink(__wasi_fd_t fd, const char *path, size_t path_length, uint8_t *buffer,
                                    __wasi_size_t size, __wasi_size_t *used) {
  return __wasi_path_readlink(fd, ENDED(path), buffer, size, used);
}

#define DIRECT_REFUSED(name, ...) \
  __wasi_errno_t direct_##name(__VA_ARGS__) NAMED(name); \
  __wasi_errno_t direct_##name(__VA_ARGS__) { return __WASI_ERRNO_ROFS; }
DIRECT_REFUSED(path_create_directory, __wasi_fd_t f, const char *p, size_t n)
DIRECT_REFUSED(path_filestat_set_times, __wasi_fd_t f, __wasi_lookupflags_t l, const char *p, size_t n,
               __wasi_timestamp_t a, __wasi_timestamp_t m, __wasi_fstflags_t g)
DIRECT_REFUSED(path_link, __wasi_fd_t f, __wasi_lookupflags_t l, const char *p, size_t n, __wasi_fd_t g, const char *q,
               size_t m)
DIRECT_REFUSED(path_remove_directory, __wasi_fd_t f, const char *p, size_t n)
DIRECT_REFUSED(path_rename, __wasi_fd_t f, const char *p, size_t n, __wasi_fd_t g, const char *q, size_t m)
DIRECT_REFUSED(path_symlink, const char *p, size_t n, __wasi_fd_t f, const char *q, size_t m)
DIRECT_REFUSED(path_unlink_file, __wasi_fd_t f, const char *p, size_t n)

/** No longer in the C library's headers. */
__wasi_errno_t direct_proc_raise(int signal) NAMED(proc_raise);
__wasi_errno_t direct_proc_raise(int signal) { return __WASI_ERRNO_NOTSUP; }

/** The C library's says EAGAIN, as if there were threads at another time. Libraries work without them where there are none. */
int pthread_create(pthread_t *thread, const pthread_attr_t *settings, void *(*start)(void *), void *argument) {
  return ENOSYS;
}
