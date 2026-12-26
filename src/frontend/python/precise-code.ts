// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Functions whose result is the float next to the true value in all but about one of a thousand cases, as with the
 * library that CPython asks. JavaScript's (`_quick_…`) are up to one digit off, which shows in every printed float: they
 * give the first value here, and what is missing is calculated with sums and products of two floats each. After Dekker,
 * "A floating-point technique for extending the available precision", and Knuth's sum of two numbers.
 */
export const PRECISE = `
def _product_rest(a: float, b: float, product: float) -> float:
    wide = a * 134217729.0
    a_high = wide - (wide - a)
    a_low = a - a_high
    wide = b * 134217729.0
    b_high = wide - (wide - b)
    b_low = b - b_high
    return a_low * b_low - (((product - a_high * b_high) - a_low * b_high) - a_high * b_low)

def _sum_rest(a: float, b: float, total: float) -> float:
    part = total - a
    return (a - (total - part)) + (b - part)

# x * 2.0**k, rounded once.
def _scaled(x: float, k: int) -> float:
    if k > 1023:
        x *= _power_of_two(1023)
        k = min(k - 1023, 2046)
        if k > 1023:
            x *= _power_of_two(1023)
            k -= 1023
    elif k < -1022:
        x *= _power_of_two(-969)
        k = max(k + 969, -1991)
        if k < -1022:
            x *= _power_of_two(-969)
            k += 969
    return x * _power_of_two(k)

# exp(x + rest), or times * exp(x + rest) - 1 if times is not 0. abs(x) is at most 746.
def _exp_of(x: float, rest: float, times: float) -> float:
    k = _floor(x * 1.4426950408889634 + 0.5)
    start = x - k * 0.6931471803691238
    p = k * 1.9082149292705877e-10
    r = start - p
    low = _sum_rest(start, -p, r) - _product_rest(k, 1.9082149292705877e-10, p) - k * 1.1612227229362532e-26 + rest
    # The series for an eighth of it, and three squares.
    r *= 0.125
    low *= 0.125
    h = r + low
    low -= h - r
    square = h * h
    tail = square * square * (0.041666666666666664 + h * (0.008333333333333333 + h * (0.001388888888888889 + h * (0.0001984126984126984 + h * (2.48015873015873e-05 + h * (2.7557319223985893e-06 + h * 2.755731922398589e-07))))))
    sixth = h * 0.16666666666666666
    s = 0.5 + sixth
    s_low = (0.5 - s) + sixth + _product_rest(h, 0.16666666666666666, sixth) + h * 9.25185853854297e-18
    p = square * s
    p_low = _product_rest(square, s, p) + square * s_low + _product_rest(h, h, square) * s
    total = h + p
    s_low = (h - total) + p + p_low + tail + low * (1.0 + h + 0.5 * square)
    s = total + s_low
    s_low -= s - total
    for _ in range(3):
        p = s * s
        p_low = _product_rest(s, s, p) + 2.0 * s * s_low
        double = 2.0 * s
        total = double + p
        s_low = (double - total) + p + p_low + 2.0 * s_low
        s = total + s_low
        s_low -= s - total
    exponent = _whole(k)
    if times != 0.0:
        factor = _scaled(times, exponent)
        p = factor * s
        rest = factor - 1.0
        total = rest + p
        return total + (_sum_rest(rest, p, total) + _product_rest(factor, s, p) + factor * s_low)
    if exponent < -1021:
        # Rounded where the few digits of so small a result end.
        large = _scaled(1.0, -1022 - exponent)
        one = large + 1.0
        total = one + s
        return _scaled((total + ((1.0 - (one - large)) + _sum_rest(one, s, total) + s_low)) - large, exponent)
    total = 1.0 + s
    return _scaled(total + (((1.0 - total) + s) + s_low), exponent)

def _exp(x: float) -> float:
    if x != x:
        return x
    if x > 710.0:
        return 1e999
    return _exp_of(x, 0.0, 0.0) if x > -746.0 else 0.0

# For x above 0, as the two that follow.
def _log(x: float) -> float:
    if _is_infinite(x):
        return x
    near = _quick_log(x)
    return near + _exp_of(-near, 0.0, x)

def _log2(x: float) -> float:
    near = _quick_log(x)
    rest = _exp_of(-near, 0.0, x)
    p = near * 1.4426950408889634
    return p + (_product_rest(near, 1.4426950408889634, p) + near * 2.0355273740931033e-17 + rest * 1.4426950408889634)

def _log10(x: float) -> float:
    exponent = _exponent_of(x)
    k = exponent + 1 if exponent < 0 else exponent
    return (k * 3.694239077158931e-13 + 0.4342944819032518 * _log(_scaled(x, -k))) + k * 0.30102999566361177

def _power(x: float, y: float) -> float:
    if x == 1.0:
        return 1.0
    log = _quick_log(x)
    rest = _exp_of(-log, 0.0, x)
    p = log * y
    if p > 710.0:
        return 1e999
    if p < -746.0:
        return 0.0
    if _size(p) < 1e-20:
        return 1.0
    return _exp_of(p, _product_rest(log, y, p) + (rest - 0.5 * rest * rest) * y, 0.0)

# coefficient + square * inner as the two floats it returns.
def _next_high(square: float, inner: float, coefficient: float) -> float:
    return coefficient + square * inner

def _next_low(square: float, square_low: float, inner: float, inner_low: float, coefficient: float, high: float) -> float:
    p = square * inner
    return (coefficient - high) + p + _product_rest(square, inner, p) + square * inner_low + square_low * inner

# a * sin(x) + b * cos(x) + c. abs(x) is at most a million.
def _turned(x: float, a: float, b: float, c: float) -> float:
    n = _floor(x * 0.6366197723675814 + 0.5)
    start = x - n * 1.5707963267341256
    p = n * 6.077100506303966e-11
    r = start - p
    low = _sum_rest(start, -p, r)
    p = n * 2.0222662487111665e-21
    start = r - p
    low += _sum_rest(r, -p, start) - n * 8.4784276603689e-32
    r = start + low
    low -= r - start
    quarter = _whole(n) % 4
    if quarter == 1:
        a, b = -b, a
    elif quarter == 2:
        a, b = -a, -b
    elif quarter == 3:
        a, b = b, -a
    u = r * r
    v = _product_rest(r, r, u) + 2.0 * r * low
    s = c
    s_low = 0.0
    if b != 0.0:
        tail = 2.48015873015873e-05 + u * (-2.755731922398589e-07 + u * (2.08767569878681e-09 + u * (-1.1470745597729725e-11 + u * 4.779477332387385e-14)))
        h = _next_high(u, tail, -0.001388888888888889)
        h_low = _next_low(u, v, tail, 0.0, -0.001388888888888889, h) + 5.300543954373577e-20
        high = _next_high(u, h, 0.041666666666666664)
        h_low = _next_low(u, v, h, h_low, 0.041666666666666664, high) + 2.3129646346357427e-18
        h = _next_high(u, high, -0.5)
        h_low = _next_low(u, v, high, h_low, -0.5, h)
        high = _next_high(u, h, 1.0)
        h_low = _next_low(u, v, h, h_low, 1.0, high)
        p = b * high
        s = c + p
        s_low = _sum_rest(c, p, s) + _product_rest(b, high, p) + b * h_low
    if a != 0.0:
        tail = 2.7557319223985893e-06 + u * (-2.505210838544172e-08 + u * (1.6059043836821613e-10 + u * (-7.647163731819816e-13 + u * 2.8114572543455206e-15)))
        h = _next_high(u, tail, -0.0001984126984126984)
        h_low = _next_low(u, v, tail, 0.0, -0.0001984126984126984, h) - 1.7209558293420705e-22
        high = _next_high(u, h, 0.008333333333333333)
        h_low = _next_low(u, v, h, h_low, 0.008333333333333333, high) + 1.1564823173178714e-19
        h = _next_high(u, high, -0.16666666666666666)
        h_low = _next_low(u, v, high, h_low, -0.16666666666666666, h) - 9.25185853854297e-18
        p = u * h
        p_low = _product_rest(u, h, p) + u * h_low + v * h
        h = r * p
        h_low = _product_rest(r, p, h) + r * p_low + low * (1.0 + p)
        high = r + h
        h_low += (r - high) + h
        p = a * high
        total = s + p
        s_low += _sum_rest(s, p, total) + _product_rest(a, high, p) + a * h_low
        s = total
    return s + s_low

def _sin(x: float) -> float:
    if not _size(x) <= 1e6:
        return _quick_sin(x)
    return x if _size(x) < 1e-9 else _turned(x, 1.0, 0.0, 0.0)

def _cos(x: float) -> float:
    return _turned(x, 0.0, 1.0, 0.0) if _size(x) <= 1e6 else _quick_cos(x)

def _tan(x: float) -> float:
    if not _size(x) <= 1e6:
        return _quick_tan(x)
    if _size(x) < 1e-9:
        return x
    cos = _cos(x)
    near = _sin(x) / cos
    return near + _turned(x, 1.0, -near, 0.0) / cos

def _asin(x: float) -> float:
    near = _quick_asin(x)
    if _size(x) < 1e-9 or not _size(x) < 1.0:
        return near
    return near - _turned(near, 1.0, 0.0, -x) / _quick_cos(near)

def _acos(x: float) -> float:
    near = _quick_acos(x)
    return near + _turned(near, 0.0, 1.0, -x) / _quick_sin(near) if _size(x) < 1.0 else near

def _atan(x: float) -> float:
    near = _quick_atan(x)
    if _size(x) < 1e-9 or not _size(x) < 1e18:
        return near
    return near - _turned(near, 1.0, -x, 0.0) * _quick_cos(near)

# For finite numbers other than 0.
def _atan2(y: float, x: float) -> float:
    k = -_exponent_of(max(_size(x), _size(y)))
    a = _scaled(x, k)
    b = _scaled(y, k)
    if x > 0.0 and _size(b) < 1e-9 * a:
        return y / x
    near = _quick_atan2(b, a)
    return near - _turned(near, a, -b, 0.0) / (a * _quick_cos(near) + b * _quick_sin(near))

def _cube_root(x: float) -> float:
    near = _quick_cbrt(x)
    if x == 0.0 or not _size(x) < 1e999:
        return near
    square = near * near
    cube = square * near
    rest = _product_rest(square, near, cube) + _product_rest(near, near, square) * near
    return near - ((cube - x) + rest) / (3.0 * square)

# The exponent of the highest bit of x, which is neither 0 nor infinite nor NaN.
def _exponent_of(x: float) -> int:
    found = _exponent(x)
    return found if found > -1023 else _exponent(x * 18014398509481984.0) - 54
`;
