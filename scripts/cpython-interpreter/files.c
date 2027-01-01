// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// WASI's functions for files, in the place of wasi-libc's calls to a host. A program reads the files that the compiler put
// into its memory. What it writes stays there too, so it can write temporary files only: others would be missed later.
#include "files.h"
#include "file-control.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <wasi/api.h>

#include "mappings.h"
#include "paths.h"
#include "pipes.h"
#include "rust-calls.h"
#include "datagrams.h"
#include "storage.h"
#include "streams.h"
#include "tree.h"

/** The second is for the compiler, which keeps the bytecode of packages (`instance.ts`). */
static const char temporary[] = "tmp/", bytecode[] = "bytecode/", discarding[] = "dev/null";
static struct file *null_device;

/** Packaged files have no host metadata. Use a reproducible date representable in ZIP (2000-01-01 UTC). */
static const uint64_t packaged_time = UINT64_C(946684800) * 1000000000;

static bool lies_in(const char *folder, const char *name, uint32_t length) {
  return length >= strlen(folder) && !memcmp(name, folder, strlen(folder));
}

bool js2_temporary_path(const char *name, uint32_t length) { return lies_in(temporary, name, length); }

static bool can_change(const char *name, uint32_t length) {
  return js2_temporary_path(name, length) || lies_in(bytecode, name, length);
}

void js2_add_folders(void) {
  js2_new_file(temporary, strlen(temporary));
  js2_new_file(bytecode, strlen(bytecode));
  null_device = js2_new_file(discarding, strlen(discarding));
}

__attribute__((export_name("js2_add_file")))
struct inode *js2_add_file(const char *name, uint32_t length, uint8_t *data, uint32_t size) {
  struct file *file = js2_find_file(name, length);
  if (!file) file = js2_new_file(name, length);
  file->inode->data = data;
  file->inode->size = file->inode->capacity = size;
  file->inode->accessed = file->inode->modified = file->inode->changed = packaged_time;
  return file->inode;
}

/** instance.ts copies these four words before asking for the next file. */
struct file_view {
  const char *name;
  uint32_t length;
  const uint8_t *data;
  uint32_t size;
};

__attribute__((export_name("js2_file_at"))) const struct file_view *js2_file_at(uint32_t place) {
  static struct file_view view;
  if (place >= js2_file_count) return NULL;
  const struct file *file = js2_files[place];
  // A sparse guest file has no contiguous bytecode image to return to the compiler.
  if (file->inode->size > file->inode->capacity) view = (struct file_view){0};
  else view = (struct file_view){file->name, file->length, file->inode->data, (uint32_t)file->inode->size};
  return &view;
}

// Names

static __wasi_errno_t find(__wasi_fd_t fd, const char *path, enum lookup lookup, struct path *found);

static enum lookup lookup_of(__wasi_lookupflags_t flags) {
  return flags & __WASI_LOOKUPFLAGS_SYMLINK_FOLLOW ? FOLLOW : NOFOLLOW;
}

/** With a slash behind it, as the names of all in the folder start. */
static uint32_t as_folder(struct path *path) {
  if (!path->length) return 0;
  path->name[path->length] = '/';
  return path->length + 1;
}

/** The file, or what stands for a folder that the program made. */
static struct file *entry_of(struct path *path) {
  return path->is_folder ? js2_find_file(path->name, as_folder(path)) : path->file;
}

/** Whether the program can change this directory entry, including creating a new one. */
static __wasi_errno_t may_change(const struct path *found) {
  if (!can_change(found->name, found->length)) return __WASI_ERRNO_ROFS;
  uint32_t parent = found->length;
  while (found->name[parent - 1] != '/') parent--;
  struct file *folder = js2_find_file(found->name, parent);
  if (folder) return folder->inode->mode & S_IWUSR ? 0 : __WASI_ERRNO_ACCES;
  return js2_find_file(found->name, parent - 1) ? __WASI_ERRNO_NOTDIR : __WASI_ERRNO_NOENT;
}

/** Python's import cleanup relies on ENOENT even in a read-only package. */
static __wasi_errno_t find_existing(__wasi_fd_t fd, const char *path, enum lookup lookup, struct path *found) {
  __wasi_errno_t error = find(fd, path, lookup, found);
  if (error) return error;
  return found->file || found->is_folder ? 0 : __WASI_ERRNO_NOENT;
}

static __wasi_errno_t find_to_change(__wasi_fd_t fd, const char *path, struct path *found) {
  __wasi_errno_t error = find_existing(fd, path, ENTRY, found);
  return error ? error : may_change(found);
}

/** wasi-libc tests only the preopened directory's rights. The guest has one user, the owner. */
int __wasilibc_nocwd_faccessat(int fd, const char *path, int mode, int flags) {
  JS2_DESCRIPTORS();
  struct path found;
  int error = flags || (mode & ~(R_OK | W_OK | X_OK)) ? EINVAL : find_existing(fd, path, FOLLOW, &found);
  if (!error) {
    struct file *file = entry_of(&found);
    if ((mode & W_OK) && file != null_device && (!file || !can_change(file->name, file->length))) error = EROFS;
    else if (file && ((file->inode->mode >> 6) & mode) != mode) error = EACCES;
  }
  if (!error) return 0;
  errno = error;
  return -1;
}

// Open files

enum { ROOT = 3 };

/** Keep an open entry alive across renames and unlinks. Only implicit folders lack an entry. */
struct open {
  uint32_t numbers; // descriptors and active transfers sharing this description
  __wasi_fdflags_t flags;
  uint8_t lock; // shared by all numbers for this open description
  __wasi_rights_t rights; // fixed at open time, even if chmod changes the inode afterwards
  struct output *output;
  struct guest_pipe *pipe;
  struct guest_socket *socket;
  struct file *file;
  struct file *directory;
  char *implicit_folder;
  uint64_t offset;
  struct output entries; // of the folder, as they were when the program began to read them
};

struct output js2_outputs[2];
/** What is open from the start. With a number too many, so that it is never freed. */
static struct open first[] = {
    {.numbers = 2},
    {.numbers = 2, .output = &js2_outputs[0]},
    {.numbers = 2, .output = &js2_outputs[1]},
    {.numbers = 2, .implicit_folder = ""},
};
static struct open *opened[MOST_OPEN] = {&first[0], &first[1], &first[2], &first[ROOT]};

// The SDK's __wasi_fd_t is signed, including for direct calls from C extensions.
static bool valid_number(__wasi_fd_t fd) { return fd >= 0 && fd < MOST_OPEN; }

static struct open *open_at(__wasi_fd_t fd) { return valid_number(fd) ? opened[fd] : NULL; }

bool js2_is_stream(__wasi_fd_t fd) {
  const struct open *open = open_at(fd);
  return open && (open->pipe || open->socket);
}

struct guest_socket *js2_open_socket(int fd, __wasi_fdflags_t *flags) {
  const struct open *open = open_at(fd);
  if (!open || !open->socket) {
    errno = open ? ENOTSOCK : EBADF;
    return NULL;
  }
  if (flags) *flags = open->flags;
  return open->socket;
}

/** Poll the shared open description, including after dup or renumber. */
bool js2_stream_event(const __wasi_subscription_t *request, __wasi_event_t *event, uint64_t version) {
  bool write = request->u.tag == __WASI_EVENTTYPE_FD_WRITE;
  __wasi_fd_t fd = write ? request->u.u.fd_write.file_descriptor : request->u.u.fd_read.file_descriptor;
  *event = (__wasi_event_t){.userdata = request->userdata, .type = request->u.tag};
  const struct open *open = js2_replaced(fd, version) ? NULL : open_at(fd);
  if (open && open->socket) return js2_socket_event(open->socket, write, event);
  if (!open || !open->pipe) {
    event->error = open ? __WASI_ERRNO_NOTSUP : __WASI_ERRNO_BADF;
    return true;
  }
  if (!(open->rights & (write ? __WASI_RIGHTS_FD_WRITE : __WASI_RIGHTS_FD_READ))) {
    event->error = __WASI_ERRNO_BADF;
    return true;
  }
  return js2_pipe_event(open->pipe, write, event);
}

int js2_mapping_file(int fd, bool shared_write, struct file **entry) {
  const struct open *open = open_at(fd);
  if (!open) return EBADF;
  if (!open->file || open->file == null_device) return ENODEV;
  if (!(open->rights & __WASI_RIGHTS_FD_READ)) return EACCES;
  if (shared_write && (!(open->rights & __WASI_RIGHTS_FD_WRITE) || !can_change(open->file->name, open->file->length)))
    return EACCES;
  *entry = open->file;
  return 0;
}

static const char *folder_of(const struct open *open) {
  return open->directory ? open->directory->name : open->implicit_folder;
}

static __wasi_errno_t find(__wasi_fd_t fd, const char *path, enum lookup lookup, struct path *found) {
  const struct open *start = open_at(fd);
  if (!start || !folder_of(start)) return __WASI_ERRNO_BADF;
  if (start->directory && start->directory->removed) return __WASI_ERRNO_NOENT;
  return js2_resolve(folder_of(start), path, lookup, found);
}

/** Implicit folders lack a directory entry. Keep their numbers apart from regular files. */
static uint64_t folder_number(const char *name, uint32_t length) {
  uint64_t hash = 14695981039346656037u;
  for (uint32_t i = 0; i < length; i++) hash = (hash ^ (uint8_t)name[i]) * 1099511628211u;
  return hash | (UINT64_C(1) << 63);
}

static __wasi_filetype_t file_type(const struct file *file) {
  if (file->inode->fifo) return __WASI_FILETYPE_UNKNOWN;
  if (file->inode->symlink) return __WASI_FILETYPE_SYMBOLIC_LINK;
  return file == null_device ? __WASI_FILETYPE_CHARACTER_DEVICE : __WASI_FILETYPE_REGULAR_FILE;
}

/** `file` is NULL for a folder that the compiler made. */
static void describe(__wasi_filestat_t *stat, bool is_folder, const struct file *file, const char *name,
                     uint32_t length) {
  const struct inode *inode = file ? file->inode : NULL;
  *stat = (__wasi_filestat_t){
      .dev = 1,
      .ino = inode ? inode->number : folder_number(name, length),
      .filetype = is_folder ? __WASI_FILETYPE_DIRECTORY : file_type(file),
      .nlink = inode ? inode->links : 1,
      .size = inode ? inode->size : 0,
      .atim = inode ? inode->accessed : packaged_time,
      .mtim = inode ? inode->modified : packaged_time,
      .ctim = inode ? inode->changed : packaged_time,
  };
}

__wasi_errno_t __wasi_path_filestat_get(__wasi_fd_t fd, __wasi_lookupflags_t flags, const char *path,
                                        __wasi_filestat_t *stat) {
  JS2_DESCRIPTORS();
  struct path found;
  __wasi_errno_t error = find_existing(fd, path, lookup_of(flags), &found);
  if (error) return error;
  describe(stat, found.is_folder, entry_of(&found), found.name, found.length);
  return 0;
}

/** The compiler installs cached bytecode directly with js2_add_file, without a clock.
 * Files the program writes, including py_compile's output, have its current time. */
static void touch(struct file *file) {
  file->inode->modified = file->inode->changed = js2_now();
}

static struct file *create(const char *name, uint32_t length) {
  struct file *file = js2_new_file(name, length);
  touch(file);
  file->inode->accessed = file->inode->modified;
  return file;
}

int js2_make_fifo(int fd, const char *path, uint16_t mode) {
  struct path found;
  int error = find(fd, path, ENTRY, &found);
  if (error) return error;
  if (found.file || found.is_folder) return EEXIST;
  if (found.trailing_slash) return ENOENT;
  error = may_change(&found);
  if (error) return error;
  struct inode *inode = create(found.name, found.length)->inode;
  inode->fifo = true;
  inode->mode = mode;
  return 0;
}

/** A file of `size` bytes, with zeros where there were none. */
static void resize(struct file *file, uint64_t size) {
  js2_truncate(file->inode, size);
  touch(file);
}

/** The file that a path means, made or emptied if it is opened so. */
static __wasi_errno_t file_to_open(struct path *found, __wasi_oflags_t how, bool reads, bool writes) {
  if ((found->file || found->is_folder) && (how & __WASI_OFLAGS_EXCL)) return __WASI_ERRNO_EXIST;
  if (found->file && found->file->inode->symlink) return __WASI_ERRNO_LOOP;
  if (found->is_folder && (writes || (how & __WASI_OFLAGS_CREAT))) return __WASI_ERRNO_ISDIR;
  struct file *file = entry_of(found);
  if (reads && file && !(file->inode->mode & S_IRUSR)) return __WASI_ERRNO_ACCES;
  if (found->is_folder) return 0;
  if (!found->file && (!(how & __WASI_OFLAGS_CREAT) || found->trailing_slash)) return __WASI_ERRNO_NOENT;
  if (how & __WASI_OFLAGS_DIRECTORY) return __WASI_ERRNO_NOTDIR;
  if (!file) {
    __wasi_errno_t error = may_change(found);
    if (error) return error;
    found->file = create(found->name, found->length);
  } else if (writes && file != null_device) {
    if (!can_change(file->name, file->length)) return __WASI_ERRNO_ROFS;
    if (!(file->inode->mode & S_IWUSR)) return __WASI_ERRNO_ACCES;
    if ((how & __WASI_OFLAGS_TRUNC) && !file->inode->fifo) resize(file, 0);
  }
  return 0;
}

static __wasi_fd_t free_number(__wasi_fd_t number) {
  while (number < MOST_OPEN && opened[number]) number++;
  return number;
}

static const __wasi_rights_t stream_rights = __WASI_RIGHTS_FD_FDSTAT_SET_FLAGS | __WASI_RIGHTS_FD_FILESTAT_GET |
                                             __WASI_RIGHTS_FD_FILESTAT_SET_TIMES | __WASI_RIGHTS_POLL_FD_READWRITE;

static __wasi_errno_t open_fifo(struct file *file, struct open *open, __wasi_fd_t *number) {
  open->rights &= stream_rights | __WASI_RIGHTS_FD_READ | __WASI_RIGHTS_FD_WRITE;
  __wasi_errno_t error = js2_connect_fifo(file, open->rights, open->flags, &open->pipe);
  if (error) return error;
  // A blocking open may have dropped the lock. Only publish an unused descriptor.
  *number = free_number(0);
  if (*number != MOST_OPEN) return 0;
  js2_disconnect_fifo(open->pipe, open->rights);
  return __WASI_ERRNO_MFILE;
}

__wasi_errno_t __wasi_path_open(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, __wasi_oflags_t how,
                                __wasi_rights_t rights, __wasi_rights_t inherited, __wasi_fdflags_t flags,
                                __wasi_fd_t *result) {
  JS2_DESCRIPTORS();
  struct path found;
  enum lookup mode = how & __WASI_OFLAGS_EXCL ? ENTRY : lookup_of(lookup);
  __wasi_errno_t error = find(fd, path, mode, &found);
  if (error) return error;
  bool writes = (how & __WASI_OFLAGS_TRUNC) || (rights & __WASI_RIGHTS_FD_WRITE);
  __wasi_fd_t number = free_number(0);
  if (number == MOST_OPEN) return __WASI_ERRNO_MFILE;
  error = file_to_open(&found, how, rights & __WASI_RIGHTS_FD_READ, writes);
  if (error) return error;
  struct open *open = calloc(1, sizeof(*open));
  if (!open) return __WASI_ERRNO_NOMEM;
  open->numbers = 1;
  open->flags = flags;
  open->rights = rights;
  struct file *entry = entry_of(&found);
  if (entry && entry->inode->fifo) {
    error = open_fifo(entry, open, &number);
    if (error) {
      free(open);
      return error;
    }
  } else if (entry) {
    entry->opened++;
    if (found.is_folder) open->directory = entry;
    else open->file = entry;
  } else open->implicit_folder = strndup(found.name, as_folder(&found));
  opened[number] = open;
  *result = number;
  return 0;
}

int js2_attach_socket(struct guest_socket *socket, __wasi_fdflags_t flags) {
  __wasi_fd_t fd = free_number(0);
  if (fd == MOST_OPEN) {
    errno = EMFILE;
    return -1;
  }
  struct open *open = calloc(1, sizeof(*open));
  if (!open) {
    errno = ENOMEM;
    return -1;
  }
  open->numbers = 1;
  open->socket = socket;
  open->flags = flags;
  open->rights = stream_rights | __WASI_RIGHTS_FD_READ | __WASI_RIGHTS_FD_WRITE |
                 __WASI_RIGHTS_SOCK_ACCEPT | __WASI_RIGHTS_SOCK_SHUTDOWN;
  opened[fd] = open;
  return fd;
}

/** Reserve both numbers and all the storage before publishing either end. */
__attribute__((export_name("pipe2"))) int pipe2(int fds[2], int flags) {
  // wasi-libc defines O_CLOEXEC as zero. Guest descriptors cannot be inherited.
  if (flags & ~(O_CLOEXEC | O_NONBLOCK)) {
    errno = EINVAL;
    return -1;
  }
  JS2_DESCRIPTORS();
  const __wasi_fd_t r = free_number(0), w = free_number(r + 1);
  if (w >= MOST_OPEN) {
    errno = EMFILE;
    return -1;
  }
  struct open *reader = calloc(1, sizeof(*reader)), *writer = calloc(1, sizeof(*writer));
  struct guest_pipe *channel = js2_new_pipe();
  if (!reader || !writer || !channel) {
    free(reader);
    free(writer);
    free(channel);
    errno = ENOMEM;
    return -1;
  }
  reader->pipe = writer->pipe = channel;
  reader->flags = writer->flags = flags & O_NONBLOCK;
  reader->numbers = writer->numbers = 1;
  reader->rights = stream_rights | __WASI_RIGHTS_FD_READ;
  writer->rights = stream_rights | __WASI_RIGHTS_FD_WRITE;
  opened[r] = reader;
  opened[w] = writer;
  fds[0] = r;
  fds[1] = w;
  return 0;
}

__attribute__((export_name("pipe"))) int pipe(int fds[2]) {
  return pipe2(fds, 0);
}

static void drop(struct open *open) {
  if (!open || --open->numbers) return;
  struct file *entry = open->file ? open->file : open->directory;
  if (entry) {
    if (open->lock) js2_change_lock(entry->inode, &open->lock, LOCK_UN);
    entry->opened--;
    js2_release_file(entry);
  }
  if (open->socket) js2_close_socket(open->socket);
  if (open->pipe && open->pipe->entry) js2_disconnect_fifo(open->pipe, open->rights);
  else if (open->pipe) js2_close_pipe(open->pipe, open->rights & __WASI_RIGHTS_FD_WRITE);
  free(open->implicit_folder);
  free(open->entries.data);
  free(open);
}

#ifdef __wasm_atomics__
struct open *js2_hold_open(int fd) {
  struct open *open = opened[fd];
  open->numbers++;
  return open;
}

void js2_drop_open(struct open **active) { drop(*active); }
#endif

static void let_go(__wasi_fd_t fd) {
  struct open *open = open_at(fd);
  if (open) js2_retire_fd(fd);
  opened[fd] = NULL;
  drop(open);
}

__wasi_errno_t __wasi_fd_close(__wasi_fd_t fd) {
  JS2_DESCRIPTORS();
  if (!open_at(fd)) return __WASI_ERRNO_BADF;
  // All paths start at the root.
  if (fd != ROOT) let_go(fd);
  return 0;
}

__wasi_errno_t __wasi_fd_renumber(__wasi_fd_t from, __wasi_fd_t to) {
  JS2_DESCRIPTORS();
  if (!open_at(from) || !valid_number(to) || to == ROOT || from == ROOT) return __WASI_ERRNO_BADF;
  if (from == to) return 0;
  let_go(to);
  opened[to] = opened[from];
  js2_retire_fd(from);
  opened[from] = NULL;
  return 0;
}

/** What WASI and its C library lack: a second number for the same open file, with one position for both. */
int dup2(int from, int to) {
  JS2_DESCRIPTORS();
  if (!open_at(from) || !valid_number(to) || to == ROOT) {
    errno = EBADF;
    return -1;
  }
  if (from == to) return to;
  let_go(to);
  opened[to] = opened[from];
  opened[to]->numbers++;
  return to;
}

static int duplicate_from(int from, int minimum) {
  JS2_DESCRIPTORS();
  if (!open_at(from)) return js2_control_error(EBADF);
  if (!valid_number(minimum)) return js2_control_error(EINVAL);
  __wasi_fd_t number = free_number(minimum);
  if (number < MOST_OPEN) return dup2(from, number);
  return js2_control_error(EMFILE);
}

int dup(int from) { return duplicate_from(from, 0); }

int flock(int fd, int operation) {
  JS2_DESCRIPTORS();
  struct open *open = open_at(fd);
  if (!open) return js2_control_error(EBADF);
  struct file *entry = open->file ? open->file : open->directory;
  if (!entry) return js2_control_error(ENOTSUP);
  JS2_HOLD_OPEN(fd);
  return js2_change_lock(entry->inode, &open->lock, operation);
}

int js2_control_int(int fd, int code, int value) {
  JS2_DESCRIPTORS();
  const struct open *open = open_at(fd);
  if (!open) return js2_control_error(EBADF);
  switch (code) {
    case F_DUPFD:
    case F_DUPFD_CLOEXEC: return duplicate_from(fd, value);
    case F_GETPIPE_SZ:
    case F_SETPIPE_SZ:
      if (!open->pipe) return js2_control_error(EBADF);
      return code == F_GETPIPE_SZ ? (int)open->pipe->limit : js2_pipe_resize(open->pipe, value);
    case F_SETFD:
      // No descriptor can be inherited by another process in this guest.
      return value & FD_CLOEXEC ? 0 : js2_control_error(ENOTSUP);
    case F_GETFD:
    case F_GETFL:
    case F_SETFL: return fcntl(fd, code, value);
    default: return js2_control_error(EINVAL);
  }
}

int js2_ioctl(int fd, unsigned long code, void *data, size_t size) {
  JS2_DESCRIPTORS();
  struct open *open = open_at(fd);
  if (!open) return js2_control_error(EBADF);
  if (code != FIONBIO && code != FIONREAD) return js2_control_error(ENOTTY);
  int value;
  if (!data || size < sizeof(value)) return js2_control_error(EINVAL);
  if (code == FIONBIO) {
    memcpy(&value, data, sizeof(value));
    open->flags = (open->flags & ~O_NONBLOCK) | (value ? O_NONBLOCK : 0);
    return 0;
  }
  if (open->file) {
    uint64_t end = open->file->inode->size;
    uint64_t remaining = end > open->offset ? end - open->offset : 0;
    if (remaining > INT_MAX) return js2_control_error(EOVERFLOW);
    value = remaining;
  } else if (open->pipe) value = open->pipe->length;
  else if (open->socket && open->socket->type == SOCK_DGRAM) value = js2_next_packet_size(open->socket);
  else if (open->socket && open->socket->incoming) value = open->socket->incoming->length;
  else return js2_control_error(ENOTTY);
  memcpy(data, &value, sizeof(value));
  return 0;
}

__wasi_errno_t __wasi_fd_fdstat_get(__wasi_fd_t fd, __wasi_fdstat_t *stat) {
  JS2_DESCRIPTORS();
  const struct open *open = open_at(fd);
  if (!open) return __WASI_ERRNO_BADF;
  *stat = (__wasi_fdstat_t){
      // Not a terminal: that one would have a right to seek neither.
      .fs_filetype = open->socket    ? open->socket->type
                     : open->file    ? file_type(open->file)
                     : folder_of(open) ? __WASI_FILETYPE_DIRECTORY
                                       : __WASI_FILETYPE_UNKNOWN,
      .fs_flags = open->flags,
      .fs_rights_base = open->file || open->pipe || open->socket ? open->rights : ~(__wasi_rights_t)0,
      .fs_rights_inheriting = open->pipe || open->socket ? 0 : ~(__wasi_rights_t)0,
  };
  return 0;
}

__wasi_errno_t __wasi_fd_fdstat_set_flags(__wasi_fd_t fd, __wasi_fdflags_t flags) {
  JS2_DESCRIPTORS();
  struct open *open = open_at(fd);
  if (!open) return __WASI_ERRNO_BADF;
  open->flags = flags;
  return 0;
}

__wasi_errno_t __wasi_fd_filestat_get(__wasi_fd_t fd, __wasi_filestat_t *stat) {
  JS2_DESCRIPTORS();
  const struct open *open = open_at(fd);
  if (!open) return __WASI_ERRNO_BADF;
  if (open->implicit_folder) return __wasi_path_filestat_get(fd, 0, ".", stat);
  const struct file *entry = open->file ? open->file : open->directory;
  if (open->pipe) entry = open->pipe->entry;
  if (entry) describe(stat, open->directory != NULL, entry, entry->name, entry->length);
  else if (open->pipe || open->socket) {
    const struct inode *inode = open->pipe ? &open->pipe->inode : &open->socket->inode;
    *stat = (__wasi_filestat_t){.dev = open->pipe ? JS2_PIPE_DEVICE : JS2_SOCKET_DEVICE, .ino = inode->number,
                                .filetype = open->pipe ? __WASI_FILETYPE_UNKNOWN : open->socket->type,
                                .nlink = 1, .atim = inode->accessed, .mtim = inode->modified, .ctim = inode->changed};
  } else *stat = (__wasi_filestat_t){.dev = 2, .ino = fd, .filetype = __WASI_FILETYPE_UNKNOWN, .nlink = 1};
  return 0;
}

/** The open file, or why there is none. */
static __wasi_errno_t file_at(__wasi_fd_t fd, struct open **open) {
  *open = open_at(fd);
  return !*open ? __WASI_ERRNO_BADF : (*open)->file ? 0 : folder_of(*open) ? __WASI_ERRNO_ISDIR : __WASI_ERRNO_SPIPE;
}

static int transfer_file(int fd, bool writing, struct open **open) {
  int error = file_at(fd, open);
  if (error) return error;
  __wasi_rights_t right = writing ? __WASI_RIGHTS_FD_WRITE : __WASI_RIGHTS_FD_READ;
  return ((*open)->rights & right) ? 0 : EBADF;
}

int js2_range_for(int fd, bool writing, struct js2_range *result) {
  struct open *open;
  int error = transfer_file(fd, writing, &open);
  if (error) return error == ESPIPE ? EINVAL : error;
  if (open->file == null_device) return EINVAL;
  if (writing && (open->flags & __WASI_FDFLAGS_APPEND)) return EBADF;
  *result = (struct js2_range){open->file->inode, &open->offset};
  return 0;
}

__wasi_errno_t __wasi_fd_pread(__wasi_fd_t fd, const __wasi_iovec_t *parts, size_t count, __wasi_filesize_t offset,
                               __wasi_size_t *read) {
  JS2_DESCRIPTORS();
  struct open *open;
  __wasi_errno_t error = transfer_file(fd, false, &open);
  if (error) return error;
  if (count > IOV_MAX) return __WASI_ERRNO_INVAL;
  struct inode *inode = open->file->inode;
  *read = 0;
  for (size_t i = 0; i < count && offset < inode->size && *read < UINT32_MAX; i++) {
    uint32_t size = parts[i].buf_len < inode->size - offset ? parts[i].buf_len : inode->size - offset;
    // The total returned to WASI is 32-bit even when the file is larger and the buffers overlap.
    if (size > UINT32_MAX - *read) size = UINT32_MAX - *read;
    js2_read_bytes(inode, offset, parts[i].buf, size);
    offset += size;
    *read += size;
  }
  if (*read && can_change(open->file->name, open->file->length)) inode->accessed = js2_now();
  return 0;
}

__wasi_errno_t __wasi_fd_read(__wasi_fd_t fd, const __wasi_iovec_t *parts, size_t count, __wasi_size_t *read) {
  JS2_DESCRIPTORS();
  struct open *open = open_at(fd);
  *read = 0;
  if (count > IOV_MAX) return __WASI_ERRNO_INVAL;
  if (open && open->socket) {
    __wasi_roflags_t flags;
    return __wasi_sock_recv(fd, parts, count, 0, read, &flags);
  }
  if (open && open->pipe) {
    if (!(open->rights & __WASI_RIGHTS_FD_READ)) return __WASI_ERRNO_BADF;
    return js2_pipe_read(fd, &open->pipe, open->flags, parts, count, read, 0);
  }
  if (open && !open->file && !folder_of(open)) return open->output ? __WASI_ERRNO_BADF : 0;
  __wasi_errno_t error = __wasi_fd_pread(fd, parts, count, open ? open->offset : 0, read);
  if (!error) open->offset += *read;
  return error;
}

__wasi_errno_t __wasi_fd_seek(__wasi_fd_t fd, __wasi_filedelta_t delta, __wasi_whence_t whence,
                              __wasi_filesize_t *result) {
  JS2_DESCRIPTORS();
  struct open *open;
  __wasi_errno_t error = file_at(fd, &open);
  if (error) return error;
  int64_t start = whence == __WASI_WHENCE_CUR ? open->offset : whence == __WASI_WHENCE_END ? open->file->inode->size : 0;
  if (delta < -start) return __WASI_ERRNO_INVAL;
  if (delta > INT64_MAX - start) return __WASI_ERRNO_OVERFLOW;
  *result = open->offset = start + delta;
  return 0;
}

__wasi_errno_t __wasi_fd_tell(__wasi_fd_t fd, __wasi_filesize_t *offset) {
  return __wasi_fd_seek(fd, 0, __WASI_WHENCE_CUR, offset);
}

__wasi_errno_t __wasi_fd_pwrite(__wasi_fd_t fd, const __wasi_ciovec_t *parts, size_t count, __wasi_filesize_t offset,
                                __wasi_size_t *written) {
  JS2_DESCRIPTORS();
  struct open *open;
  __wasi_errno_t error = transfer_file(fd, true, &open);
  if (error) return error;
  if (count > IOV_MAX) return __WASI_ERRNO_INVAL;
  struct file *file = open->file;
  bool discards = file == null_device;
  // The program opened it to read it, and it stays as it is.
  if (!discards && !can_change(file->name, file->length)) return __WASI_ERRNO_BADF;
  *written = 0;
  for (size_t i = 0; i < count; i++) {
    if (parts[i].buf_len > SSIZE_MAX - *written) return __WASI_ERRNO_INVAL;
    *written += parts[i].buf_len;
  }
  if (discards || !*written) return 0;
  if (offset > INT64_MAX - *written) return __WASI_ERRNO_FBIG;
  error = js2_write_buffers(file, offset, parts, count, *written);
  if (!error) touch(file);
  return error;
}

__wasi_errno_t __wasi_fd_write(__wasi_fd_t fd, const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written) {
  JS2_DESCRIPTORS();
  struct open *open = open_at(fd);
  if (!open) return __WASI_ERRNO_BADF;
  if (count > IOV_MAX) return __WASI_ERRNO_INVAL;
  if (open->socket) return __wasi_sock_send(fd, parts, count, 0, written);
  if (open->pipe) {
    if (!(open->rights & __WASI_RIGHTS_FD_WRITE)) return __WASI_ERRNO_BADF;
    return js2_pipe_write(fd, &open->pipe, open->flags, parts, count, written, true);
  }
  if (!open->output) {
    bool append = open->file && (open->flags & __WASI_FDFLAGS_APPEND);
    uint64_t offset = append ? open->file->inode->size : open->offset;
    __wasi_errno_t error = __wasi_fd_pwrite(fd, parts, count, offset, written);
    if (!error && *written && open->file != null_device) open->offset = offset + *written;
    return error;
  }
  *written = 0;
  for (size_t i = 0; i < count; i++) {
    js2_append(open->output, parts[i].buf, parts[i].buf_len);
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

__wasi_errno_t __wasi_fd_filestat_set_size(__wasi_fd_t fd, __wasi_filesize_t size) {
  JS2_DESCRIPTORS();
  if (js2_is_stream(fd)) return __WASI_ERRNO_INVAL;
  struct open *open;
  __wasi_errno_t error = file_at(fd, &open);
  if (error) return error;
  if (!(open->rights & __WASI_RIGHTS_FD_WRITE) || open->file == null_device) return __WASI_ERRNO_INVAL;
  if (size > INT64_MAX) return __WASI_ERRNO_FBIG;
  resize(open->file, size);
  return 0;
}

/** Changing metadata does not require write permission on the parent. /tmp can be touched but never renamed. */
static int metadata(struct file *file, struct inode **inode) {
  if (!file || !can_change(file->name, file->length)) return __WASI_ERRNO_ROFS;
  *inode = file->inode;
  return 0;
}

int js2_path_metadata(int fd, const char *path, bool follow, struct inode **inode) {
  struct path found;
  __wasi_errno_t error = find_existing(fd, path, follow ? FOLLOW : NOFOLLOW, &found);
  return error ? error : metadata(entry_of(&found), inode);
}

int js2_fd_metadata(int fd, struct inode **inode) {
  struct open *open = open_at(fd);
  if (!open) return __WASI_ERRNO_BADF;
  if (open->pipe || open->socket) {
    *inode = open->pipe ? js2_pipe_node(open->pipe) : &open->socket->inode;
    return 0;
  }
  if (folder_of(open)) return metadata(open->directory, inode);
  return open->file ? metadata(open->file, inode) : __WASI_ERRNO_SPIPE;
}

static __wasi_errno_t set_times(struct inode *inode, __wasi_timestamp_t read, __wasi_timestamp_t modified,
                                __wasi_fstflags_t flags) {
  if (!flags) return 0;
  inode->changed = js2_now();
  if (flags & __WASI_FSTFLAGS_ATIM) inode->accessed = read;
  if (flags & __WASI_FSTFLAGS_ATIM_NOW) inode->accessed = inode->changed;
  if (flags & __WASI_FSTFLAGS_MTIM) inode->modified = modified;
  if (flags & __WASI_FSTFLAGS_MTIM_NOW) inode->modified = inode->changed;
  return 0;
}

__wasi_errno_t __wasi_fd_filestat_set_times(__wasi_fd_t fd, __wasi_timestamp_t read, __wasi_timestamp_t changed,
                                            __wasi_fstflags_t flags) {
  JS2_DESCRIPTORS();
  struct inode *inode;
  int error = js2_fd_metadata(fd, &inode);
  return error ? error : set_times(inode, read, changed, flags);
}

__wasi_errno_t __wasi_path_filestat_set_times(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path,
                                              __wasi_timestamp_t read, __wasi_timestamp_t changed,
                                              __wasi_fstflags_t flags) {
  JS2_DESCRIPTORS();
  struct inode *inode;
  int error = js2_path_metadata(fd, path, lookup_of(lookup) == FOLLOW, &inode);
  return error ? error : set_times(inode, read, changed, flags);
}

// Folders

/** The entries are read once: the program may remove each file as it gets its name. */
static void list(struct open *open) {
  const char *folder = folder_of(open);
  uint32_t length = strlen(folder);
  open->entries.size = 0;
  if (open->directory && open->directory->removed) return;
  for (uint32_t place = js2_place_of(folder, length); js2_starts_with(place, folder, length);) {
    const struct file *file = js2_files[place];
    const char *name = file->name;
    uint32_t end = length + strcspn(name + length, "/");
    bool is_folder = name[end];
    if (end == length) {
      place++;
      continue;
    }
    do place++;
    while (is_folder && js2_starts_with(place, name, end + 1));
    __wasi_dirent_t entry = {
        .d_next = open->entries.size + sizeof(entry) + end - length,
        .d_ino = is_folder && file->length > end + 1 ? folder_number(name, end) : file->inode->number,
        .d_namlen = end - length,
        .d_type = is_folder ? __WASI_FILETYPE_DIRECTORY : file_type(file),
    };
    js2_append(&open->entries, &entry, sizeof(entry));
    js2_append(&open->entries, name + length, end - length);
  }
}

/** The cookie is where the next entry starts. */
__wasi_errno_t __wasi_fd_readdir(__wasi_fd_t fd, uint8_t *buffer, __wasi_size_t size, __wasi_dircookie_t cookie,
                                 __wasi_size_t *used) {
  JS2_DESCRIPTORS();
  struct open *open = open_at(fd);
  if (!open || !folder_of(open)) return __WASI_ERRNO_NOTDIR;
  if (!cookie) list(open);
  uint32_t rest = cookie < open->entries.size ? open->entries.size - cookie : 0;
  *used = rest < size ? rest : size;
  memcpy(buffer, open->entries.data + cookie, *used);
  return 0;
}

__wasi_errno_t __wasi_path_create_directory(__wasi_fd_t fd, const char *path) {
  JS2_DESCRIPTORS();
  struct path found;
  __wasi_errno_t error = find(fd, path, ENTRY, &found);
  if (error) return error;
  if (found.file || found.is_folder) return __WASI_ERRNO_EXIST;
  error = may_change(&found);
  if (error) return error;
  create(found.name, as_folder(&found));
  return 0;
}

static bool is_empty(struct path *folder) {
  uint32_t length = as_folder(folder);
  return !js2_starts_with(js2_place_of(folder->name, length) + 1, folder->name, length);
}

/** A final "." or ".." refers to a directory, never to an entry the caller may replace.
 * In particular, rmdir("link/.") must not remove the link's target. */
static bool dot_name(const char *path) {
  const char *end = path + strlen(path);
  while (end > path && end[-1] == '/') end--;
  if (end == path || end[-1] != '.') return false;
  end--;
  if (end > path && end[-1] == '.') end--;
  return end == path || end[-1] == '/';
}

__wasi_errno_t __wasi_path_remove_directory(__wasi_fd_t fd, const char *path) {
  JS2_DESCRIPTORS();
  if (dot_name(path)) return __WASI_ERRNO_INVAL;
  struct path found;
  __wasi_errno_t error = find_to_change(fd, path, &found);
  if (error) return error;
  if (!found.is_folder) return __WASI_ERRNO_NOTDIR;
  if (!is_empty(&found)) return __WASI_ERRNO_NOTEMPTY;
  js2_remove_file(entry_of(&found));
  return 0;
}

__wasi_errno_t __wasi_path_unlink_file(__wasi_fd_t fd, const char *path) {
  JS2_DESCRIPTORS();
  struct path found;
  __wasi_errno_t error = find_to_change(fd, path, &found);
  if (error) return error;
  if (!found.file) return __WASI_ERRNO_ISDIR;
  found.file->inode->changed = js2_now();
  js2_remove_file(found.file);
  return 0;
}

__wasi_errno_t __wasi_path_link(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path,
                                __wasi_fd_t new_fd, const char *new_path) {
  JS2_DESCRIPTORS();
  struct path from, to;
  // A writable alias must never expose the compiler's read-only data.
  __wasi_errno_t error = find_existing(fd, path, lookup_of(lookup), &from);
  if (error) return error;
  if (!can_change(from.name, from.length)) return __WASI_ERRNO_ROFS;
  if (from.is_folder) return __WASI_ERRNO_PERM;
  error = find(new_fd, new_path, ENTRY, &to);
  if (!error) error = may_change(&to);
  if (error) return error;
  if (to.file || to.is_folder) return __WASI_ERRNO_EXIST;
  if (to.trailing_slash) return __WASI_ERRNO_NOENT;
  js2_link_file(to.name, to.length, from.file->inode);
  from.file->inode->changed = js2_now();
  return 0;
}

__wasi_errno_t __wasi_path_rename(__wasi_fd_t fd, const char *path, __wasi_fd_t new_fd, const char *new_path) {
  JS2_DESCRIPTORS();
  if (dot_name(path) || dot_name(new_path)) return __WASI_ERRNO_BUSY;
  struct path from, to;
  __wasi_errno_t error = find_to_change(fd, path, &from);
  if (!error) error = find(new_fd, new_path, ENTRY, &to);
  if (!error) error = may_change(&to);
  if (error) return error;
  if (from.length == to.length && !memcmp(from.name, to.name, to.length)) return 0;
  if (from.file) {
    if (to.is_folder) return __WASI_ERRNO_ISDIR;
    if (to.trailing_slash) return __WASI_ERRNO_NOTDIR;
    if (to.file && from.file->inode == to.file->inode) return 0;
    from.file->inode->changed = js2_now();
    if (to.file) {
      to.file->inode->changed = from.file->inode->changed;
      js2_remove_file(to.file);
    }
    js2_rename(from.name, from.length, to.name, to.length);
    return 0;
  }
  if (to.file) return __WASI_ERRNO_NOTDIR;
  uint32_t from_length = as_folder(&from), to_length = as_folder(&to);
  if (to_length > from_length && !memcmp(from.name, to.name, from_length)) return __WASI_ERRNO_INVAL;
  if (to.is_folder) {
    if (!is_empty(&to)) return __WASI_ERRNO_NOTEMPTY;
    js2_remove_file(entry_of(&to));
  }
  js2_rename(from.name, from_length, to.name, to_length);
  return 0;
}

__wasi_errno_t __wasi_path_symlink(const char *target, __wasi_fd_t fd, const char *path) {
  JS2_DESCRIPTORS();
  __wasi_errno_t error = js2_check_path(target);
  struct path found;
  if (!error) error = find(fd, path, ENTRY, &found);
  if (!error) error = may_change(&found);
  if (error) return error;
  if (found.file || found.is_folder) return __WASI_ERRNO_EXIST;
  if (found.trailing_slash) return __WASI_ERRNO_NOENT;
  struct inode *link = create(found.name, found.length)->inode;
  link->symlink = true;
  link->mode = 0777;
  link->size = link->capacity = strlen(target);
  link->data = (uint8_t *)strdup(target);
  return 0;
}

__wasi_errno_t __wasi_path_readlink(__wasi_fd_t fd, const char *path, uint8_t *buffer, __wasi_size_t size,
                                    __wasi_size_t *used) {
  JS2_DESCRIPTORS();
  struct path found;
  __wasi_errno_t error = find_existing(fd, path, NOFOLLOW, &found);
  if (error) return error;
  if (!found.file || !found.file->inode->symlink) return __WASI_ERRNO_INVAL;
  struct inode *link = found.file->inode;
  *used = size < link->size ? size : link->size;
  memcpy(buffer, link->data, *used);
  link->accessed = js2_now();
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

DIRECT(fd_close) DIRECT(fd_fdstat_get) DIRECT(fd_fdstat_set_flags) DIRECT(fd_filestat_get)
DIRECT(fd_filestat_set_size) DIRECT(fd_filestat_set_times) DIRECT(fd_pread) DIRECT(fd_prestat_dir_name)
DIRECT(fd_prestat_get) DIRECT(fd_pwrite) DIRECT(fd_read) DIRECT(fd_readdir) DIRECT(fd_renumber) DIRECT(fd_seek) DIRECT(fd_tell)
DIRECT(fd_write)
