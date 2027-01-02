// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The main program of a package's tests as an executable. It does what `upstream-embedder.mjs` and
// `runStandaloneUpstreamTests` do for a module without a page: the clock jumps to the next timer, and an exception that
// nothing catches belongs to the test that runs. Each line of the file named first is JSON: the names of the tests, a test
// that starts, or how it ended. The second argument is the test to begin with.
#include <math.h>
#include <setjmp.h>
#include <stdio.h>

#define MAX_ROUNDS 10000
#define MAX_TEXT 4000
#define MAX_UNCAUGHT 100
#define TEST_LIMIT_MS 60000
/* Real time. The system then ends the program, and the next one begins behind this test. */
#define HANG_LIMIT_S 120
enum { NAME, ERROR, REJECTION };
enum { FAILED, PASSED, PENDING };

void js2___module_init(void), js2___js2b_resume(void);
double js2___monotonic_now(void), js2_takeWake(void);
void js2_skipTime(double);
double js2_upstreamStandaloneCount(void), js2_upstreamStandaloneStart(double), js2_upstreamStandaloneOutcome(void);
double js2_upstreamStandaloneSelectText(double, double), js2_upstreamStandaloneTextCharCode(double);

static FILE *out;
static double wake_at = INFINITY, skipped;
static int running, outcome, uncaught;
static jmp_buf entered;

static double now_ms(void) { return js2___monotonic_now() + skipped; }
static void leave(void) { longjmp(entered, 1); }
/* The timer that the program asked for while it ran. Negative: none. */
static void note_wake(void) {
  double ms = js2_takeWake();
  if (ms >= 0) wake_at = now_ms() + ms;
}
/* Enters the program, which may end with an exception that it does not catch. */
static void enter(void (*function)(void)) {
  if (setjmp(entered))
    uncaught++;
  else
    function();
  note_wake();
}
static void resume(void) {
  double ms = wake_at - now_ms();
  if (ms > 0) {
    skipped += ms;
    js2_skipTime(ms);
  }
  wake_at = INFINITY;
  enter(js2___js2b_resume);
}
static void settle(void) {
  for (int round = 0; round < MAX_ROUNDS && wake_at <= now_ms(); round++) resume();
}
/* A text that cannot be made is empty. */
static int write_text(int kind, int index) {
  if (setjmp(entered)) return 0;
  int length = (int)js2_upstreamStandaloneSelectText(kind, index);
  for (int i = 0; i < length && i < MAX_TEXT; i++)
    fprintf(out, "\\u%04x", (unsigned)js2_upstreamStandaloneTextCharCode(i));
  return length;
}
static void end_line(void) {
  fputs("}\n", out);
  fflush(out);
}
static void start(void) { outcome = (int)js2_upstreamStandaloneStart(running); }
static void run_test(void) {
  alarm(HANG_LIMIT_S);
  fprintf(out, "{\"start\":%d", running);
  end_line();
  double end = now_ms() + TEST_LIMIT_MS;
  outcome = FAILED;
  uncaught = 0;
  enter(start);
  for (int round = 0; outcome == PENDING && round < MAX_ROUNDS && uncaught < MAX_UNCAUGHT; round++) {
    outcome = (int)js2_upstreamStandaloneOutcome();
    if (outcome != PENDING || wake_at > end) break;
    resume();
  }
  settle();
  fprintf(out, "{\"end\":%d,\"passed\":%s,\"error\":\"", running, outcome == PASSED && !uncaught ? "true" : "false");
  if (outcome == PENDING) fputs("async test never settled", out);
  if (outcome == FAILED && !write_text(ERROR, running)) write_text(REJECTION, running);
  if (uncaught) fprintf(out, " (uncaught exceptions: %d)", uncaught);
  fputc('"', out);
  end_line();
}
int main(int argc, char **argv) {
  if (argc != 3 || !(out = fopen(argv[1], "w"))) return 2;
  js2_prepare(argc, argv);
  alarm(HANG_LIMIT_S);
  js2___module_init();
  on_uncaught = leave;
  note_wake();
  settle();
  int count = (int)js2_upstreamStandaloneCount();
  fputs("{\"names\":[", out);
  for (int index = 0; index < count; index++) {
    fputs(index ? ",\"" : "\"", out);
    write_text(NAME, index);
    fputc('"', out);
  }
  fputc(']', out);
  end_line();
  for (running = atoi(argv[2]); running < count; running++) run_test();
  return 0;
}
