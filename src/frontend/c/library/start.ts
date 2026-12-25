// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a program begins and ends. */
export const START = String.raw`
int main(int count, char **arguments);
int __wasi_args_sizes_get(size_t *count, size_t *size);
int __wasi_args_get(char **arguments, char *texts);

void exit(int status) {
  fflush(stdout);
  __wasi_proc_exit(status);
}
void abort(void) { exit(134); }
void __assert_failed(const char *condition, const char *file, int line) {
  fflush(stdout);
  fprintf(stderr, "%s:%d: Assertion failed: %s\n", file, line, condition);
  abort();
}
char *getenv(const char *name) { return NULL; }

void __start(void) {
  size_t count = 0, size = 0;
  __wasi_args_sizes_get(&count, &size);
  char **arguments = calloc(count + 1, sizeof(char *));
  __wasi_args_get(arguments, malloc(size));
  exit(main(count, arguments));
}
`;
