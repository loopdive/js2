// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The 128 bit operations C has no operator for, one lane at a time; the C compiler makes vector instructions of them.

export const VECTOR_RUNTIME_C = String.raw`
/* Vectors */
typedef u8 v128 __attribute__((vector_size(16)));
#define LANES(T, N) typedef T T##x##N __attribute__((vector_size(16)));
LANES(u8, 16) LANES(s8, 16) LANES(u16, 8) LANES(s16, 8) LANES(u32, 4) LANES(s32, 4)
LANES(u64, 2) LANES(s64, 2) LANES(f32, 4) LANES(f64, 2)
ACCESS(v128)
#define EACH(N) for (int i = 0; i < N; i++)
#define UNARY(NAME, FROM, TO, N, EXPR) \
  INLINE v128 NAME(v128 a_) { FROM a = (FROM)a_; TO r; EACH(N) r[i] = EXPR; return (v128)r; }
#define BINARY(NAME, FROM, TO, N, EXPR) \
  INLINE v128 NAME(v128 a_, v128 b_) { FROM a = (FROM)a_, b = (FROM)b_; TO r; EACH(N) r[i] = EXPR; return (v128)r; }
#define SHAPE(NAME, T, C, N)                                                                       \
  INLINE v128 NAME##_splat(C value) { T##x##N r; EACH(N) r[i] = (T)value; return (v128)r; }        \
  INLINE v128 NAME##_replace_lane(v128 a, int lane, C value) {                                     \
    T##x##N r = (T##x##N)a; r[lane] = (T)value; return (v128)r;                                    \
  }
SHAPE(i8x16, u8, u32, 16) SHAPE(i16x8, u16, u32, 8) SHAPE(i32x4, u32, u32, 4) SHAPE(i64x2, u64, u64, 2)
SHAPE(f32x4, f32, f32, 4) SHAPE(f64x2, f64, f64, 2)
#define INTEGER_SHAPE(NAME, U, S, N, BITS)                                                         \
  UNARY(NAME##_abs, S##x##N, U##x##N, N, (U)(a[i] < 0 ? (U)0 - (U)a[i] : (U)a[i]))                 \
  INLINE u32 NAME##_all_true(v128 a) { u32 r = 1; EACH(N) r &= ((U##x##N)a)[i] != 0; return r; }   \
  INLINE u32 NAME##_bitmask(v128 a) { u32 r = 0; EACH(N) r |= (u32)(((S##x##N)a)[i] < 0) << i; return r; } \
  INLINE v128 NAME##_shl(v128 a, u32 by) { U##x##N r = (U##x##N)a; EACH(N) r[i] = (U)(r[i] << (by & (BITS - 1))); return (v128)r; } \
  INLINE v128 NAME##_shr_s(v128 a, u32 by) { S##x##N r = (S##x##N)a; EACH(N) r[i] = (S)(r[i] >> (by & (BITS - 1))); return (v128)r; } \
  INLINE v128 NAME##_shr_u(v128 a, u32 by) { U##x##N r = (U##x##N)a; EACH(N) r[i] = (U)(r[i] >> (by & (BITS - 1))); return (v128)r; }
INTEGER_SHAPE(i8x16, u8, s8, 16, 8) INTEGER_SHAPE(i16x8, u16, s16, 8, 16)
INTEGER_SHAPE(i32x4, u32, s32, 4, 32) INTEGER_SHAPE(i64x2, u64, s64, 2, 64)
#define ORDERED(NAME, U, S, N)                                   \
  BINARY(NAME##_min_s, S##x##N, S##x##N, N, a[i] < b[i] ? a[i] : b[i]) \
  BINARY(NAME##_min_u, U##x##N, U##x##N, N, a[i] < b[i] ? a[i] : b[i]) \
  BINARY(NAME##_max_s, S##x##N, S##x##N, N, a[i] > b[i] ? a[i] : b[i]) \
  BINARY(NAME##_max_u, U##x##N, U##x##N, N, a[i] > b[i] ? a[i] : b[i])
ORDERED(i8x16, u8, s8, 16) ORDERED(i16x8, u16, s16, 8) ORDERED(i32x4, u32, s32, 4)
INLINE s32 clamp(s32 x, s32 least, s32 most) { return x < least ? least : x > most ? most : x; }
#define SATURATING(NAME, U, S, N, LEAST, MOST, UMOST)                                      \
  BINARY(NAME##_add_sat_s, S##x##N, S##x##N, N, (S)clamp(a[i] + b[i], LEAST, MOST))        \
  BINARY(NAME##_add_sat_u, U##x##N, U##x##N, N, (U)clamp(a[i] + b[i], 0, UMOST))           \
  BINARY(NAME##_sub_sat_s, S##x##N, S##x##N, N, (S)clamp(a[i] - b[i], LEAST, MOST))        \
  BINARY(NAME##_sub_sat_u, U##x##N, U##x##N, N, (U)clamp(a[i] - b[i], 0, UMOST))
SATURATING(i8x16, u8, s8, 16, INT8_MIN, INT8_MAX, UINT8_MAX)
SATURATING(i16x8, u16, s16, 8, INT16_MIN, INT16_MAX, UINT16_MAX)
UNARY(i8x16_popcnt, u8x16, u8x16, 16, (u8)__builtin_popcount(a[i]))
#define NARROW(NAME, FROM, HALF, S, U, N, LEAST, MOST, UMOST)                                          \
  BINARY(NAME##_s, FROM, S##x##N, N, (S)clamp(i < HALF ? a[i % HALF] : b[i % HALF], LEAST, MOST))      \
  BINARY(NAME##_u, FROM, U##x##N, N, (U)clamp(i < HALF ? a[i % HALF] : b[i % HALF], 0, UMOST))
NARROW(i8x16_narrow_i16x8, s16x8, 8, s8, u8, 16, INT8_MIN, INT8_MAX, UINT8_MAX)
NARROW(i16x8_narrow_i32x4, s32x4, 4, s16, u16, 8, INT16_MIN, INT16_MAX, UINT16_MAX)
#define EXTEND(NAME, S, U, FROM, TS, TU, N)                      \
  UNARY(NAME##_extend_low_s, S##x##FROM, TS##x##N, N, a[i])      \
  UNARY(NAME##_extend_high_s, S##x##FROM, TS##x##N, N, a[i + N]) \
  UNARY(NAME##_extend_low_u, U##x##FROM, TU##x##N, N, a[i])      \
  UNARY(NAME##_extend_high_u, U##x##FROM, TU##x##N, N, a[i + N])
EXTEND(i16x8, s8, u8, 16, s16, u16, 8) EXTEND(i32x4, s16, u16, 8, s32, u32, 4) EXTEND(i64x2, s32, u32, 4, s64, u64, 2)
#define FLOAT_SHAPE(NAME, T, N, SUFFIX)                                  \
  UNARY(NAME##_abs, T##x##N, T##x##N, N, __builtin_fabs##SUFFIX(a[i]))   \
  UNARY(NAME##_sqrt, T##x##N, T##x##N, N, __builtin_sqrt##SUFFIX(a[i]))  \
  BINARY(NAME##_min, T##x##N, T##x##N, N, T##_min(a[i], b[i]))           \
  BINARY(NAME##_max, T##x##N, T##x##N, N, T##_max(a[i], b[i]))           \
  BINARY(NAME##_pmin, T##x##N, T##x##N, N, b[i] < a[i] ? b[i] : a[i])    \
  BINARY(NAME##_pmax, T##x##N, T##x##N, N, a[i] < b[i] ? b[i] : a[i])
FLOAT_SHAPE(f32x4, f32, 4, f) FLOAT_SHAPE(f64x2, f64, 2, )
UNARY(f64x2_convert_low_s, s32x4, f64x2, 2, (f64)a[i])
UNARY(f64x2_convert_low_u, u32x4, f64x2, 2, (f64)a[i])
INLINE v128 v128_bitselect(v128 a, v128 b, v128 mask) { return (a & mask) | (b & ~mask); }
INLINE u32 v128_any_true(v128 a) { u64x2 w = (u64x2)a; return (w[0] | w[1]) != 0; }
INLINE v128 i8x16_swizzle(v128 a, v128 at) { v128 r; EACH(16) r[i] = at[i] < 16 ? a[at[i] & 15] : 0; return r; }
INLINE v128 i8x16_shuffle(v128 a, v128 b, v128 at) { v128 r; EACH(16) r[i] = at[i] < 16 ? a[at[i] & 15] : b[at[i] & 15]; return r; }
#define LOAD_EXTEND(NAME, S, U, TS, TU, N)                                                                 \
  INLINE v128 NAME##_s(const u8 *at) { TS##x##N r; EACH(N) r[i] = load_##S(at + i * sizeof(S)); return (v128)r; } \
  INLINE v128 NAME##_u(const u8 *at) { TU##x##N r; EACH(N) r[i] = load_##U(at + i * sizeof(U)); return (v128)r; }
LOAD_EXTEND(load8x8, s8, u8, s16, u16, 8) LOAD_EXTEND(load16x4, s16, u16, s32, u32, 4)
LOAD_EXTEND(load32x2, s32, u32, s64, u64, 2)
INLINE v128 load8_splat(const u8 *at) { return i8x16_splat(load_u8(at)); }
INLINE v128 load16_splat(const u8 *at) { return i16x8_splat(load_u16(at)); }
INLINE v128 load32_splat(const u8 *at) { return i32x4_splat(load_u32(at)); }
INLINE v128 load64_splat(const u8 *at) { return i64x2_splat(load_u64(at)); }
INLINE v128 load32_zero(const u8 *at) { return (v128)(u32x4){load_u32(at)}; }
INLINE v128 load64_zero(const u8 *at) { return (v128)(u64x2){load_u64(at)}; }
`;
