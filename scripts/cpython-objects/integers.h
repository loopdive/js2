/* What the C code of js2 for objects and that for integers share. */
#define JS2_API(name) __attribute__((export_name(#name))) name

/* A number of the program is exact up to there. */
#define MAX_INT 9007199254740991

#define UNSUPPORTED(what) what " is not supported in a compiled program"
