// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

double js2___npmCompatStandaloneBenchmark(double, double);

enum { ROUNDS = 12 };

static unsigned checked_size(double n, unsigned previous) {
  if (!(n > 0 && n < 1000000 && (double)(unsigned)n == n) || (previous && n != previous)) trap("incorrect result length");
  return (unsigned)n;
}

static void write_answer(unsigned size) {
  for (unsigned j = 0; j < size; ++j) {
    double ch = js2___npmCompatStandaloneBenchmark(0.0, (double)j);
    if (!(ch >= 0 && ch <= 65535 && (double)(unsigned)ch == ch)) trap("incorrect unit");
    putchar(((unsigned)ch) & 255);
    putchar(((unsigned)ch) >> 8);
  }
}

static double now_ms(void) {
  struct timespec stamp;
  if (clock_gettime(CLOCK_MONOTONIC, &stamp)) trap("clock failed");
  return (double)stamp.tv_sec * 1000.0 + stamp.tv_nsec / 1000000.0;
}

int main(int argc, char **argv) {
  unsigned size = 0;
  // Reading the result between timed calls could move GC into the reader.
  if (argc == 2 && strcmp(argv[1], "verify") == 0) {
    js2_prepare(argc, argv);
    for (int i = 0; i < ROUNDS; ++i) {
      size = checked_size(js2___npmCompatStandaloneBenchmark(1.0, 0.0), size);
      write_answer(size);
    }
    write_answer(checked_size(js2___npmCompatStandaloneBenchmark(1.0, -1.0), 0));
    return ferror(stdout) ? 1 : 0;
  }
  double times[ROUNDS];
  double t = now_ms();
  js2_prepare(argc, argv);
  const double init = now_ms() - t;
  for (int i = 0; i < ROUNDS; ++i) {
    t = now_ms();
    double n = js2___npmCompatStandaloneBenchmark(1.0, 0.0);
    times[i] = now_ms() - t;
    size = checked_size(n, size);
  }
  struct rusage usage;
  if (getrusage(RUSAGE_SELF, &usage)) trap("resource usage failed");
  long peak = usage.ru_maxrss;
#ifdef __APPLE__
  peak /= 1024;
#endif
  printf("{\"init\":%.6f,\"chars\":%u,\"peakKiB\":%ld,\"times\":[", init, size, peak);
  for (int i = 0; i < ROUNDS; i++) printf("%s%.6f", i ? "," : "", times[i]);
  puts("]}");
  // The training process exercises only the benchmark. Timed runs return
  // the final answer as raw UTF-16 after their timing record.
  if (argc == 1) write_answer(size);
  return ferror(stdout) ? 1 : 0;
}
