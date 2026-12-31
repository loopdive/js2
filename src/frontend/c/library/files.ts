// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Files, the clock and the end of the program, which the host provides (`wasi_snapshot_preview1`). */
export const FILES = String.raw`
typedef struct { void *address; size_t size; } __area;
int __wasi_fd_write(int descriptor, const __area *areas, int count, size_t *done);
int __wasi_fd_read(int descriptor, const __area *areas, int count, size_t *done);
int __wasi_fd_close(int descriptor);
int __wasi_fd_seek(int descriptor, long long offset, int from, long long *position);
int __wasi_fd_prestat_get(int descriptor, unsigned int *kind_and_size);
int __wasi_fd_prestat_dir_name(int descriptor, char *name, size_t size);
int __wasi_path_open(int directory, int follow, const char *path, size_t size, int create, long long rights,
                     long long inherited, int flags, int *descriptor);
int __wasi_path_filestat_get(int directory, int follow, const char *path, size_t size, void *found);
int __wasi_clock_time_get(int clock, long long precision, unsigned long long *time);
void __wasi_proc_exit(int status);

#define __BUFFER 4096
/* The buffer holds what was read ahead, or what is not written yet. */
struct __file { int descriptor; int failed; int ended; int writes; size_t at; size_t end; unsigned char *buffer; };
static unsigned char __output_buffer[__BUFFER];
static FILE __standard_files[3] = {
  {.descriptor = 0}, {.descriptor = 1, .writes = 1, .buffer = __output_buffer}, {.descriptor = 2, .writes = 1}
};
FILE *stdin = __standard_files;
FILE *stdout = __standard_files + 1;
FILE *stderr = __standard_files + 2;

/* The granted directory that a path lies in, and where the rest of the path starts. */
static int __directory_of(const char **path) {
  int absolute = **path == '/';
  int best = -1;
  size_t longest = 0;
  for (int descriptor = 3;; descriptor++) {
    unsigned int granted[2];
    if (__wasi_fd_prestat_get(descriptor, granted) != 0) break;
    char name[1024];
    size_t size = granted[1];
    if (size >= sizeof(name) || __wasi_fd_prestat_dir_name(descriptor, name, size) != 0) continue;
    name[size] = 0;
    while (size > 0 && (name[size - 1] == '/' || name[size - 1] == 0)) name[--size] = 0;
    if (!absolute && (strcmp(name, ".") == 0 || (size == 0 && best < 0))) best = descriptor;
    int inside = strncmp(*path, name, size) == 0 && (*path)[size] == '/';
    if (absolute && inside && (best < 0 || size > longest)) { best = descriptor; longest = size; }
  }
  if (absolute) *path += longest + 1;
  while (**path == '.' && (*path)[1] == '/') *path += 2;
  return best;
}

FILE *fopen(const char *path, const char *mode) {
  int update = strchr(mode, '+') != NULL;
  int writes = *mode != 'r';
  long long rights = (!writes || update ? 2 : 0) | (writes || update ? 64 : 0) | 4 | 32 | (1ll << 21);
  int descriptor;
  int directory = __directory_of(&path);
  int create = *mode == 'w' ? 1 | 8 : *mode == 'a' ? 1 : 0;
  if (directory < 0 || __wasi_path_open(directory, 1, path, strlen(path), create, rights, 0, *mode == 'a', &descriptor)) {
    errno = ENOENT;
    return NULL;
  }
  FILE *file = calloc(1, sizeof(FILE) + __BUFFER);
  if (file == NULL) return NULL;
  file->descriptor = descriptor;
  file->buffer = (unsigned char *)(file + 1);
  return file;
}

static size_t __transfer(FILE *file, void *address, size_t size, int writes) {
  size_t all = 0;
  while (all < size) {
    __area area = {(char *)address + all, size - all};
    size_t done = 0;
    int error = writes ? __wasi_fd_write(file->descriptor, &area, 1, &done) : __wasi_fd_read(file->descriptor, &area, 1, &done);
    if (error) { file->failed = 1; break; }
    if (done == 0) { file->ended |= !writes; break; }
    all += done;
  }
  return all;
}

int fflush(FILE *file) {
  if (file == NULL) file = stdout;
  if (file->writes && file->end > 0) {
    __transfer(file, file->buffer, file->end, 1);
    file->end = 0;
  }
  return file->failed ? EOF : 0;
}

size_t fread(void *to, size_t size, size_t count, FILE *file) {
  size_t wanted = size * count, done = 0;
  if (wanted == 0) return 0;
  while (done < wanted) {
    size_t ready = file->end - file->at;
    if (ready == 0) {
      size_t missing = wanted - done;
      if (missing >= __BUFFER || !file->buffer) { done += __transfer(file, (char *)to + done, missing, 0); break; }
      __area area = {file->buffer, __BUFFER};
      file->at = file->end = 0;
      if (__wasi_fd_read(file->descriptor, &area, 1, &file->end)) { file->failed = 1; break; }
      if (file->end == 0) { file->ended = 1; break; }
      continue;
    }
    if (ready > wanted - done) ready = wanted - done;
    memcpy((char *)to + done, file->buffer + file->at, ready);
    file->at += ready;
    done += ready;
  }
  return done / size;
}

size_t fwrite(const void *from, size_t size, size_t count, FILE *file) {
  size_t length = size * count;
  if (length == 0) return 0;
  if (!file->writes) { fseek(file, 0, SEEK_CUR); file->writes = 1; }
  if (!file->buffer || length > __BUFFER) {
    fflush(file);
    return __transfer(file, (void *)from, length, 1) / size;
  }
  if (file->end + length > __BUFFER) fflush(file);
  memcpy(file->buffer + file->end, from, length);
  file->end += length;
  /* What goes to a terminal is seen at the end of its line. */
  if (file == stdout && memchr(from, 10, length)) fflush(file);
  return file->failed ? 0 : count;
}

int fseek(FILE *file, long offset, int from) {
  long long position;
  if (file->writes) fflush(file);
  else if (from == SEEK_CUR) offset -= file->end - file->at;
  file->at = file->end = 0;
  file->ended = file->writes = 0;
  return __wasi_fd_seek(file->descriptor, offset, from, &position) ? -1 : 0;
}
long ftell(FILE *file) {
  long long position;
  if (__wasi_fd_seek(file->descriptor, 0, SEEK_CUR, &position)) return -1;
  return file->writes ? position + file->end : position - (file->end - file->at);
}
void rewind(FILE *file) { fseek(file, 0, SEEK_SET); file->failed = 0; }
int feof(FILE *file) { return file->ended; }
int ferror(FILE *file) { return file->failed; }
int fclose(FILE *file) {
  int result = fflush(file);
  if (__wasi_fd_close(file->descriptor)) result = EOF;
  if (file->descriptor > 2) free(file);
  return result;
}
int fgetc(FILE *file) { unsigned char c; return fread(&c, 1, 1, file) == 1 ? c : EOF; }
char *fgets(char *to, int size, FILE *file) {
  int length = 0;
  while (length < size - 1) {
    int c = fgetc(file);
    if (c == EOF) break;
    to[length++] = c;
    if (c == '\n') break;
  }
  to[length] = 0;
  return length > 0 ? to : NULL;
}
int fputc(int c, FILE *file) { unsigned char byte = c; return fwrite(&byte, 1, 1, file) == 1 ? byte : EOF; }
int putchar(int c) { return fputc(c, stdout); }
int fputs(const char *text, FILE *file) { size_t length = strlen(text); return fwrite(text, 1, length, file) == length ? 0 : EOF; }
int puts(const char *text) { fputs(text, stdout); return putchar('\n'); }
void perror(const char *text) { fprintf(stderr, "%s: %s\n", text, strerror(errno)); }

int access(const char *path, int mode) {
  char found[64];
  int directory = __directory_of(&path);
  if (directory >= 0 && __wasi_path_filestat_get(directory, 1, path, strlen(path), found) == 0) return 0;
  errno = ENOENT;
  return -1;
}
/* A pattern without a wildcard names one file. The host's list of a directory is not read yet. */
int glob(const char *pattern, int flags, int (*error)(const char *path, int number), glob_t *result) {
  result->gl_pathc = 0;
  result->gl_pathv = NULL;
  if (strchr(pattern, '*') || strchr(pattern, '?') || strchr(pattern, '[')) {
    fprintf(stderr, "glob: patterns with wildcards are not supported yet: %s\n", pattern);
    return GLOB_ABORTED;
  }
  if (access(pattern, F_OK) != 0) return GLOB_NOMATCH;
  char **paths = calloc(2, sizeof(char *));
  if (paths == NULL || (paths[0] = strdup(pattern)) == NULL) return GLOB_NOSPACE;
  result->gl_pathc = 1;
  result->gl_pathv = paths;
  return 0;
}
void globfree(glob_t *result) {
  for (size_t i = 0; i < result->gl_pathc; i++) free(result->gl_pathv[i]);
  free(result->gl_pathv);
}

int clock_gettime(int clock, struct timespec *to) {
  unsigned long long time;
  if (__wasi_clock_time_get(clock, 1, &time)) return -1;
  to->tv_sec = time / 1000000000;
  to->tv_nsec = time % 1000000000;
  return 0;
}
time_t time(time_t *to) {
  struct timespec now;
  clock_gettime(CLOCK_REALTIME, &now);
  if (to) *to = now.tv_sec;
  return now.tv_sec;
}
clock_t clock(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return now.tv_sec * CLOCKS_PER_SEC + now.tv_nsec / 1000;
}
`;
