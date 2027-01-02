// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The main program of a package's tests as an executable. It does what `upstream-embedder.mjs` and
// `runStandaloneUpstreamTests` do for a module, except that timers take their real time. Each line of the file named first
// is JSON: the number of tests, a test that starts, or how it ended. The second argument is the test to begin with.
#include <math.h>
#include <stdio.h>
#include <time.h>

#define MAX_ROUNDS 10000
#define MAX_TEXT 4000
#define TEST_LIMIT_MS 60000
enum { NAME, ERROR, REJECTION };
enum { FAILED, PASSED, PENDING };

void js2___module_init(void), js2___js2b_resume(void);
double js2_takeWake(void);
double js2_upstreamStandaloneCount(void), js2_upstreamStandaloneStart(double), js2_upstreamStandaloneOutcome(void);
double js2_upstreamStandaloneSelectText(double, double), js2_upstreamStandaloneTextCharCode(double);

static FILE *out;
static double wake_at = INFINITY;

static double now_ms(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (double)now.tv_sec * 1e3 + (double)now.tv_nsec / 1e6;
}
/* What the program asked for since it was last entered. Negative: nothing. */
static void note_wake(void) {
  double ms = js2_takeWake();
  if (ms >= 0) wake_at = now_ms() + ms;
}
static void resume(void) {
  double ms = wake_at - now_ms();
  if (ms > 0) {
    struct timespec pause = {(time_t)(ms / 1e3), (long)(fmod(ms, 1e3) * 1e6)};
    nanosleep(&pause, 0);
  }
  wake_at = INFINITY;
  js2___js2b_resume();
  note_wake();
}
static void settle(void) {
  note_wake();
  for (int round = 0; round < MAX_ROUNDS && wake_at <= now_ms(); round++) resume();
}
static int write_text(const char *key, int kind, int index) {
  int length = (int)js2_upstreamStandaloneSelectText(kind, index);
  if (length == 0) return 0;
  fprintf(out, ",\"%s\":\"", key);
  for (int i = 0; i < length && i < MAX_TEXT; i++)
    fprintf(out, "\\u%04x", (unsigned)js2_upstreamStandaloneTextCharCode(i));
  fputc('"', out);
  return 1;
}
static void end_line(void) {
  fputs("}\n", out);
  fflush(out);
}
static void run_test(int index) {
  fprintf(out, "{\"start\":%d", index);
  write_text("name", NAME, index);
  end_line();
  double end = now_ms() + TEST_LIMIT_MS;
  int outcome = (int)js2_upstreamStandaloneStart(index);
  note_wake();
  for (int round = 0; outcome == PENDING && round < MAX_ROUNDS; round++) {
    outcome = (int)js2_upstreamStandaloneOutcome();
    if (outcome != PENDING || wake_at > end) break;
    resume();
  }
  settle();
  fprintf(out, "{\"end\":%d,\"passed\":%s", index, outcome == PASSED ? "true" : "false");
  if (outcome == PENDING)
    fputs(",\"error\":\"async test never settled\"", out);
  else if (outcome == FAILED && !write_text("error", ERROR, index))
    write_text("error", REJECTION, index);
  end_line();
}
int main(int argc, char **argv) {
  if (argc != 3 || !(out = fopen(argv[1], "w"))) return 2;
  js2_prepare(argc, argv);
  js2___module_init();
  settle();
  int count = (int)js2_upstreamStandaloneCount();
  fprintf(out, "{\"count\":%d", count);
  end_line();
  for (int index = atoi(argv[2]); index < count; index++) run_test(index);
  return 0;
}
