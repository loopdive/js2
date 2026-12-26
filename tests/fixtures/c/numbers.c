#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <math.h>
#include <float.h>
#include <limits.h>
enum colour { RED, GREEN = 5, BLUE };
typedef struct { int a; struct { char c; double d; } in; float *p; short s[3]; } thing;
union both { float f; unsigned u; };
static int counter(void) { static int n = 10; return n++; }
static void fill(thing t, thing *out) { t.a = 7; t.in.d *= 2; *out = t; }
static int sum(const int *x, int n) { int s = 0; while (n--) s += *x++; return s; }
static unsigned fact(unsigned n) { return n < 2 ? 1 : n * fact(n - 1); }
int table[3][4] = {{1, 2, 3, 4}, {5, 6}, [2] = {[3] = 9}};
const char *names[] = {"zero", "one", "two"};
int main() {
  int i = 7, j = -3; unsigned u = 7; long long ll = -5; unsigned long long ull = 1ull << 63; unsigned char c = 250; signed char sc = -100; short s = 30000; unsigned short us = 65535;
  printf("%d %d %d %d\n", i / j, i % j, j / 2, j >> 1);
  printf("%u %u %d\n", u - 8, u / 2, (int)(u > j));
  printf("%lld %lld %llu %llu %llu\n", ll / 2, ll % 3, ull >> 60, ull / 3, ull % 7);
  c += 10; sc -= 100; s += 10000; us++; printf("%d %d %d %d\n", c, sc, s, us);
  printf("%d %d %d %d\n", ~i, !i, -i, +j); printf("%d %d %d\n", i & 3, i | 8, i ^ 5);
  printf("%d %d\n", RED, BLUE);
  float f = 0.1f; double d = f; printf("%.20f %.20f %d %d %u\n", f, d, (int)-2.9, (int)3.9f, (unsigned)3e9);
  printf("%f %f %f\n", (float)16777217, (double)ull, (float)ll);
  thing t = {1, {'x', 2.5}, &f, {1, 2}}, o; fill(t, &o);
  printf("%d %c %f %f %d %d %d %zu\n", o.a, o.in.c, o.in.d, *o.p, o.s[1], o.s[2], t.a, sizeof(short[3]));
  union both b; b.f = 1.0f; printf("%x\n", b.u);
  printf("%d\n", counter()); printf("%d\n", counter());
  int x[5] = {1, 2, 3, [4] = 10}; printf("%d %ld\n", sum(x, 5), (long)(&x[4] - x));
  printf("%u %d %d %s\n", fact(10), table[2][3], table[1][1], names[2]);
  int k = 0; do { k++; if (k == 3) continue; if (k > 6) break; } while (k < 100); printf("%d\n", k);
  for (int a = 0, z = 10; a < z; a++, z--) { switch (a) { case 0: printf("zero "); case 1: printf("one "); break; case 3: { int q = 4; printf("three%d ", q); break; } default: printf("other "); } }
  printf("\n"); int m = 5; m <<= 2; m |= 1; m %= 8; m ^= 2; printf("%d %d %d\n", m * 2, 3 + -m, (1, 2));
  printf("%d %d %d\n", INT_MAX, INT_MIN, (int)sizeof(o) > 8);
  int *h = malloc(10 * sizeof *h); for (int a = 0; a < 10; a++) h[a] = a * a; h = realloc(h, 1000 * sizeof(int)); printf("%d\n", h[9]); free(h);
  printf("%s\n", 0.1 + 0.2 == 0.3 ? "equal" : "different"); printf("%d %d\n", NAN == NAN, 1 && 0 || 2);
  float w = 1; for (int a = 0; a < 30; a++) w *= 1.1f; printf("%.9g\n", w); double big = 1e300; printf("%g %g\n", big * big, (double)(float)1e-50);
  printf("%g %g %g %g %g\n", round(2.5), floorf(-1.5f), pow(2, 0.5), fmod(-7, 3), fmaxf(1, 2));
  printf("%d %d %ld\n", atoi("-42x"), abs(-3), strtol("0x1f", NULL, 0)); printf("%.17g %.17g\n", atof("3.25e-3"), strtod("1e5", NULL));
  if (!(i > 3 && j)) printf("no\n"); else if (i) printf("yes\n");
  uint64_t r = 1337; for (int a = 0; a < 5; a++) { r ^= r >> 12; r ^= r << 25; r ^= r >> 27; printf("%u ", (unsigned)((r * 0x2545F4914F6CDD1Dull) >> 32)); } printf("\n");
  return i == 7 ? 4 : 0;
}
