/* What C's own parts do: the preprocessor, structs, pointers, control flow, any number of arguments, the heap. */
#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SQUARE(x) ((x) * (x))
#define NAME(a, b) a##_##b
#define TEXT(x) #x
#define PRINT(form, ...) printf(form "\n", __VA_ARGS__)
#if defined(__wasm__) && 0
#error "not reached"
#elif SQUARE(3) == 9 && !defined(MISSING)
#define PATH 2
#else
#define PATH 3
#endif

struct node {
  int value;
  struct node *next;
};
typedef struct {
  float *weights;
  size_t count;
  struct { short rows, columns; } shape;
} matrix;

static int total(int count, ...) {
  va_list list;
  va_start(list, count);
  double sum = 0;
  for (int i = 0; i < count; i++) sum += i % 2 ? va_arg(list, double) : va_arg(list, int);
  va_end(list);
  return (int)sum;
}
static struct node *push(struct node *list, int value) {
  struct node *first = malloc(sizeof *first);
  first->value = value;
  first->next = list;
  return first;
}
static void multiply(float *restrict out, const matrix *a, const matrix *b) {
#pragma omp parallel for collapse(2)
  for (int i = 0; i < a->shape.rows; i++)
    for (int j = 0; j < b->shape.columns; j++) {
      float sum = 0.0f;
      for (int k = 0; k < a->shape.columns; k++)
        sum += a->weights[i * a->shape.columns + k] * b->weights[k * b->shape.columns + j];
      out[i * b->shape.columns + j] = sum;
    }
}
/* The division stands in a loop that runs, behind a test that fails. */
static int guarded(int n, int divisor) {
  int sum = 0;
  for (int i = 0; i < n; i++)
    if (divisor) sum += 100 / divisor + 100 % divisor;
  return sum;
}
int NAME(two, parts) = PATH;
static char buffer[] = "the \x41\102C";

int main(int count, char **arguments) {
  assert(count >= 1 && arguments[count] == NULL);
  PRINT("%s %d %s", TEXT(two_parts + "1"), two_parts, buffer);
  printf("%d %d\n", total(4, 1, 2.5, 3, 4.5), guarded(5, 0));
  struct node *list = NULL;
  for (int i = 0; i < 5; i++) list = push(list, SQUARE(i));
  for (struct node **at = &list; *at;) {
    struct node *here = *at;
    if (here->value % 2 == 0) {
      *at = here->next;
      free(here);
    } else {
      printf("%d ", here->value);
      at = &here->next;
    }
  }
  float left[6] = {1, 2, 3, 4, 5, 6}, right[6] = {1, 0, 0, 1, 1, 1}, out[4];
  matrix a = {left, 6, {2, 3}}, b = {.weights = right, .shape = {.rows = 3, .columns = 2}};
  multiply(out, &a, &b);
  printf("%g %g %g %g %zu\n", out[0], out[1], out[2], out[3], b.count);
  char text[32];
  int length = snprintf(text, sizeof text, "%s-%03d", "node", 7);
  char *dash = strchr(text, '-');
  *dash = 0;
  printf("%d %s %s %d\n", length, text, dash + 1, strcmp(text, "nodes") < 0);
  int grid[3][4];
  memset(grid, 0, sizeof grid);
  int (*rows)[4] = grid;
  rows[2][1] = 5;
  *(*(grid + 1) + 3) = 6;
  int sum = 0;
  for (int *cell = &grid[0][0], *end = cell + 12; cell != end; ++cell) sum = sum * 3 + *cell;
  printf("%d\n", sum);
  unsigned blocks = 0;
  char *kept[50];
  for (int round = 0; round < 10; round++) {
    for (int i = 0; i < 50; i++) memset(kept[i] = calloc(i * 7 + 1, 1), i, i * 7);
    for (int i = 0; i < 50; i += 2) free(kept[i]);
    for (int i = 0; i < 50; i += 2) memset(kept[i] = malloc(i + 3), i, i + 3);
    for (int i = 0; i < 50; i++) {
      kept[i] = realloc(kept[i], i * 9 + 5);
      blocks = blocks * 31 + (unsigned char)kept[i][0];
      free(kept[i]);
    }
  }
  printf("%u\n", blocks);
  fprintf(stderr, "not in the output\n");
  exit(3);
}
