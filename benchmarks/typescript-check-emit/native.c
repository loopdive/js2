// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <stdio.h>
#include <sys/resource.h>
#include <time.h>

double js2___npmCompatStandaloneBenchmark(double, double);

static double now_ms(void) {
  struct timespec stamp;
  if (clock_gettime(CLOCK_MONOTONIC, &stamp)) trap("clock failed");
  return (double)stamp.tv_sec * 1000.0 + stamp.tv_nsec / 1000000.0;
}

int main(int argc, char **argv) {
  double times[12], size = 0;
  double t = now_ms();
  js2_prepare(argc, argv);
  const double init = now_ms() - t;
  for (int i = 0; i < 12; ++i) {
    t = now_ms();
    double n = js2___npmCompatStandaloneBenchmark(1.0, 0.0);
    times[i] = now_ms() - t;
    if (!(n > 0 && n < 1000000 && (double)(unsigned)n == n) || (i && n != size)) trap("incorrect result length");
    size = n;
  }
  struct rusage usage;
  if (getrusage(RUSAGE_SELF, &usage)) trap("resource usage failed");
  long peak = usage.ru_maxrss;
#ifdef __APPLE__
  peak /= 1024;
#endif
  printf("{\"init\":%.6f,\"chars\":%u,\"peakKiB\":%ld,\"times\":[", init, (unsigned)size, peak);
  for (int i = 0; i < 12; i++) printf("%s%.6f", i ? "," : "", times[i]);
  puts("]}");
  // The training process exercises only the benchmark. Timed runs return
  // the final answer as raw UTF-16 after their timing record.
  if (argc == 1) {
    for (unsigned j = 0; j < (unsigned)size; ++j) {
      double ch = js2___npmCompatStandaloneBenchmark(0.0, (double)j);
      if (!(ch >= 0 && ch <= 65535 && (double)(unsigned)ch == ch)) trap("incorrect unit");
      putchar(((unsigned)ch) & 255);
      putchar(((unsigned)ch) >> 8);
    }
  }
  return ferror(stdout) ? 1 : 0;
}
