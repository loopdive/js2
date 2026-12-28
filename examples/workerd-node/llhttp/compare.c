// Feed clang's build the same length-prefixed chunks as the Wasm reactor.
#include <stdio.h>
#include "callbacks.c"

int main(void) {
  int n;
  while (fread(&n, sizeof(n), 1, stdin) == 1) {
    if (n == -1) {
      reset();
      continue;
    }
    int result;
    if (n == -2) {
      result = -finish();
    } else {
      if (n <= 0 || n > sizeof(bytes) || fread(bytes, 1, n, stdin) != (size_t)n) return 1;
      result = parse(n);
    }
    fwrite(&result, sizeof(result), 1, stdout);
    if (result > 0) fwrite(output, 1, result, stdout);
  }
  return ferror(stdin) || ferror(stdout);
}
