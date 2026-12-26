#include <stdio.h>
#include <math.h>
#include <string.h>
#include <stdint.h>
int main(void) {
  double v[] = {0, -0.0, 1, 0.1, 0.5, 1.5, 2.5, 1e10, 123456789.987654321, 1e-5, 5e-324, 1.7976931348623157e308, 3.14159265358979, 0.000123456, 1e21, 1e22, 1e23, 99.9999999, 0.045, INFINITY, -INFINITY};
  for (int i = 0; i < (int)(sizeof(v) / sizeof(v[0])); i++) {
    printf("%f|%.0f|%.3f|%12.4f|%-12.2f|%+.1f|%e|%.0e|%.10e|%g|%.3g|%#g|%G|%012.3f\n", v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i], v[i]);
  }
  printf("%d %5d %-5d| %05d %+d % d %.3d %x %X %#x %o %u %lld %llu %hd %hhu\n", 1, -42, 42, -42, 42, 42, 7, 255, 255, 255, 8, 4000000000u, -9000000000000000000ll, 18446744073709551615ull, (short)70000, (unsigned char)300);
  printf("%s|%10s|%-10s|%.2s|%c|%%|%*d|%.*f\n", "abc", "abc", "abc", "abc", 'x', 6, 42, 2, 3.14159);
  printf("%d\n", INT32_MIN); printf("%.0d|%d\n", 0, 0);
  char b[20]; int n = snprintf(b, 10, "%s", "0123456789abc"); printf("%s %d\n", b, n);
  sprintf(b, "%05.1f", 2.25); puts(b);
  return 0;
}
