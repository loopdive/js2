// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Characters, strings and the numbers in them. */
export const TEXTS = String.raw`
int errno;
int isdigit(int c) { return c >= '0' && c <= '9'; }
int islower(int c) { return c >= 'a' && c <= 'z'; }
int isupper(int c) { return c >= 'A' && c <= 'Z'; }
int isalpha(int c) { return islower(c) || isupper(c); }
int isalnum(int c) { return isalpha(c) || isdigit(c); }
int isprint(int c) { return c >= ' ' && c <= '~'; }
int ispunct(int c) { return c > ' ' && c <= '~' && !isalnum(c); }
int isspace(int c) { return c == ' ' || (c >= 9 && c <= 13); }
int isxdigit(int c) { return isdigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }
int tolower(int c) { return isupper(c) ? c + 32 : c; }
int toupper(int c) { return islower(c) ? c - 32 : c; }

size_t strlen(const char *text) {
  size_t length = 0;
  while (text[length]) length++;
  return length;
}
int strncmp(const char *a, const char *b, size_t size) {
  for (size_t i = 0; i < size; i++) {
    if (a[i] != b[i]) return (unsigned char)a[i] - (unsigned char)b[i];
    if (!a[i]) return 0;
  }
  return 0;
}
int strcmp(const char *a, const char *b) { return strncmp(a, b, SIZE_MAX); }
char *strcpy(char *to, const char *from) { return memcpy(to, from, strlen(from) + 1); }
char *strncpy(char *to, const char *from, size_t size) {
  size_t i = 0;
  for (; i < size && from[i]; i++) to[i] = from[i];
  for (; i < size; i++) to[i] = 0;
  return to;
}
char *strcat(char *to, const char *from) { strcpy(to + strlen(to), from); return to; }
char *strchr(const char *text, int c) {
  for (;; text++) {
    if (*text == (char)c) return (char *)text;
    if (!*text) return NULL;
  }
}
char *strrchr(const char *text, int c) {
  for (size_t i = strlen(text) + 1; i > 0; i--) if (text[i - 1] == (char)c) return (char *)text + i - 1;
  return NULL;
}
char *strstr(const char *text, const char *part) {
  size_t length = strlen(part);
  for (;; text++) {
    if (strncmp(text, part, length) == 0) return (char *)text;
    if (!*text) return NULL;
  }
}
char *strdup(const char *text) {
  char *copy = malloc(strlen(text) + 1);
  return copy ? strcpy(copy, text) : NULL;
}
char *strerror(int number) {
  switch (number) {
    case ENOENT: return "No such file or directory";
    case ENOMEM: return "Cannot allocate memory";
    case EINVAL: return "Invalid argument";
    case ERANGE: return "Numerical result out of range";
    default: return "Input/output error";
  }
}

long strtol(const char *text, char **end, int base) {
  const char *at = text;
  while (isspace(*at)) at++;
  int negative = *at == '-';
  if (*at == '-' || *at == '+') at++;
  if ((base == 0 || base == 16) && at[0] == '0' && (at[1] | 32) == 'x' && isxdigit(at[2])) { at += 2; base = 16; }
  if (base == 0) base = *at == '0' ? 8 : 10;
  long long value = 0;
  int found = 0;
  for (;; at++) {
    int digit = isdigit(*at) ? *at - '0' : isalpha(*at) ? tolower(*at) - 'a' + 10 : base;
    if (digit >= base) break;
    found = 1;
    if (value <= LONG_MAX) value = value * base + digit;
  }
  if (end) *end = (char *)(found ? at : text);
  if (negative) value = -value;
  if (value > LONG_MAX || value < LONG_MIN) { errno = ERANGE; return negative ? LONG_MIN : LONG_MAX; }
  return value;
}
long atol(const char *text) { return strtol(text, NULL, 10); }
int atoi(const char *text) { return strtol(text, NULL, 10); }
int abs(int number) { return number < 0 ? -number : number; }
long labs(long number) { return number < 0 ? -number : number; }

static unsigned long long __random_state = 1;
void srand(unsigned int seed) { __random_state = seed; }
int rand(void) {
  __random_state = __random_state * 6364136223846793005ull + 1;
  return (__random_state >> 33) & RAND_MAX;
}
`;
