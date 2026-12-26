#include <stdio.h>
#include <stdlib.h>
#include <string.h>
/* Rules of C that are easy to get wrong. */
#define NAME(a, b) int a##b
#define ALL(form, ...) printf(form, ##__VA_ARGS__)
#if 2147483647 + 1 > 0 && defined(__STDC__)
NAME(, wide) = 1;
#else
NAME(, wide) = 0;
#endif
struct point { int x, y; };
struct line { struct point ends[2]; int width; };
enum colour { RED, GREEN };
enum change { DOWN = -1, UP = 1 };
union both { float f[2]; int i[2]; };
struct stack { int n; int d[4]; };
static int n = 2, r = 5, g;
static double half = (1 ? 1 : 2.0) / 2;
static int adds(void) { g += 10; return 2; }
static int next(struct stack *s) { return ++s->n; }
static int members(union both *u, int count) {
  int s = 0;
  for (int k = 0; k < count; k++) { u->i[0] = k; s += u->f[0] != 0; *u->i = 0; s += u->f[0] == 0; }
  return s;
}
static int keeps(void) {
  int r[3];
  for (int k = 0; k < 3; k++) { static int c = 0; c++; r[k] = c; }
  return r[0] * 100 + r[1] * 10 + r[2];
}
static int hides(void) {
  int r[3];
  for (int k = 0; k < 3; k++) r[k] = k + 1;
  int s = r[n];
  { int n = 1; s = s * 10 + r[n]; }
  return s;
}
static int hides_array(void) {
  int s = r;
  { int r[2]; for (int k = 0; k < 2; k++) r[k] = k; s += r[1]; }
  return s + r;
}
int main() {
  union both u;
  printf("%d %d %d %d\n", (int)sizeof("hello"), (int)sizeof "ab" "c", members(&u, 3), wide);
  printf("%d %d %d %g\n", keeps(), hides(), hides_array(), half);
  int twice[2] = {1, [0] = 2};
  struct point p[3] = {0};
  struct line l = {0};
  printf("%d %d %d %d\n", twice[0], twice[1], p[2].y, l.ends[1].x);
  g += adds();
  struct stack s = {0};
  s.d[s.n] = next(&s);
  printf("%d %d %d\n", g, s.d[0], s.d[1]);
  printf("%d %d\n", (enum colour)-1 > GREEN, (enum change)-1 < UP);
  ALL("none\n");
  ALL("%d\n", 1);
  printf("%g %g %.17g\n", 1e-300, 4.9e-324, 1.7976931348623157e308);
  printf("%#.0f %#g %#.0e %#.3o %#o %#08o\n", 3.0, 1.0, 5.0, 8, 0, 8);
  const char *numbers[] = {"1.7976931348623157e308", "0e400", "2.2250738585072014e-308", "4e-324", "1e-400", "1e400", "-.5e1x",
    "0.1", "9007199254740993", "9007199254740993.00000000000000000000000000000001", "123456789012345678901234567890", "8.5e-5"};
  for (int i = 0; i < 12; i++) { char *end; double d = strtod(numbers[i], &end); printf("%.17g [%s]\n", d, end); }
  return 0;
}
