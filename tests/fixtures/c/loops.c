#include <math.h>
#include <stdio.h>
/* Small arrays whose elements can be variables, and some whose cannot. */
static int rows(int n) {
  const int U = 4;
  int r[U];
  for (int k = 0; k < U; k++) r[k] = k;
  for (int i = 0; i < n; i++)
    for (int k = 0; k < U; k += 2) { int t = i + k; r[k] += t; r[k + 1] -= t; }
  int s = 0;
  for (int k = U - 1; k >= 0; k--) s = s * 7 + r[k];
  return s;
}
static int unknown_index(int n) { int r[3]; for (int k = 0; k < 3; k++) r[k] = k * n; return r[n % 3]; }
static int leaves(int n) {
  float r[2];
  r[0] = n, r[1] = 2;
  int s = sizeof(r);
  for (int k = 0; k < 2; k++) { if (k == n) break; s += r[k]; }
  return s;
}
static int narrow(int n) {
  char c[3];
  for (int k = 0; k < 3; k++) c[k] = 100 * (k + n);
  for (unsigned char k = 0; k < 3; k++) n += c[k];
  return n;
}
static int pointed(int n) { int r[2]; int *p = r; for (int k = 0; k < 2; k++) r[k] = n; p[1] = 9; return r[0] + r[1]; }
static int hidden(int n) {
  int a[2], b = 3;
  for (int k = 0; k < 2; k++) a[k] = b + n;
  { int k = 1; b = a[1] + k; }
  return a[0] * b;
}
/* What a loop reads, and what may or may not change it. */
union both { float f; unsigned u; };
static unsigned shared(union both *x, int n) {
  unsigned s = 0;
  for (int i = 0; i < n; i++) { x->f = i; s = s * 3 + x->u; }
  return s;
}
static int bytes(int *x, unsigned char *c) { int s = 0; for (int i = 0; i < 4; i++) { s += *x; c[i] = i; } return s; }
static int bound(int *n, int *x) { int i = 0; for (; i < *n; i++) x[i] = 3; return i; }
static float floats(float **x, int n) { float s = 0; for (int i = 0; i < n; i++) { (*x)[i] = i; s += (*x)[0]; } return s; }
static int never(int *x, int n) { int s = 0; for (int i = 0; i < n; i++) s += *x; return s; }
static float powers(float b, float e, int n) { float s = 0; for (int i = 0; i < n; i++) s += i * powf(b, e); return s; }
int main() {
  for (int i = 0; i < 5; i++)
    printf("%d %d %d %d %d %d\n", rows(i), unknown_index(i), leaves(i), narrow(i), pointed(i), hidden(i));
  union both x;
  int one = 1, many[8] = {8};
  float room[4], *rooms = room;
  printf("%u %d %d %g\n", shared(&x, 5), bytes(&one, (unsigned char *)&one), bound(many, many), floats(&rooms, 4));
  printf("%d %g\n", never((int *)0xfffffff0u, one = 0), powers(0.5f, 3, 4));
  printf("%g %g %g\n", powers(1, NAN, 2), powers(-1, INFINITY, 2), powers(-1, 3, 2));
  printf("%g %g %g %g %g\n", expf(0), expf(1), expf(-INFINITY), expf(INFINITY), expf(100));
  printf("%d %g %g\n", isnan(expf(NAN)), expf(-100), expf(88.5f));
  return 0;
}
