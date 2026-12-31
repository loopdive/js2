/* Files, in the directory that the program is started in. */
#include <stdio.h>
struct pair {
  int count;
  double half;
};
int main(void) {
  FILE *file = fopen("pairs.bin", "wb");
  if (!file) return 9;
  for (int i = 0; i < 1000; i++) {
    struct pair pair = {i, i * 0.5};
    fwrite(&pair, sizeof pair, 1, file);
  }
  fclose(file);
  file = fopen("pairs.bin", "rb");
  fseek(file, 0, SEEK_END);
  printf("%ld\n", ftell(file));
  struct pair pair;
  fseek(file, 500 * (long)sizeof pair, SEEK_SET);
  fread(&pair, sizeof pair, 1, file);
  printf("%d %f %ld\n", pair.count, pair.half, ftell(file));
  fseek(file, -(long)sizeof pair, SEEK_END);
  printf("%zu", fread(&pair, sizeof pair, 2, file));
  printf(" %d %d\n", pair.count, feof(file) != 0);
  rewind(file);
  fseek(file, 32, SEEK_CUR);
  fread(&pair, sizeof pair, 1, file);
  printf("%d\n", pair.count);
  fclose(file);
  printf("%d\n", fopen("missing/file", "r") == NULL);
  return 0;
}
