// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's module `math`, written in Python without types (`generic.ts`): CPython's is in C. The special cases, the messages
 * and the algorithms are those of CPython 3.13 (`Modules/mathmodule.c`): what it calculates itself is the same to the last
 * digit. What it asks the C library for is in `precise-code.ts`, or is JavaScript's: for `sinh`, `tanh`, `expm1` and `log1p`
 * that is as exact, and for `sin`, `cos`, `tan`, `acos`, `atan`, `atan2`, `exp`, `log`, `log2` and `pow`, which programs
 * call most, three to nine times as fast.
 */
import { PRECISE } from "./precise-code.js";

/** The functions `names`, each of one number: Python's name and the function that calculates it. */
const ofOne = (names: Readonly<Record<string, string>>, check: "_in_domain" | "_in_range"): string =>
  Object.entries(names)
    .map(
      ([name, core]) =>
        `\ndef ${name}(x, /) -> float:\n    value = _real(x)\n    return ${check}(value, ${core}(value))\n`,
    )
    .join("");

/** The polynomial in `x`, whose even powers `x2`, `x4`, … are calculated, added up two terms at a time. */
function inPairs(x: string, coefficients: readonly number[]): string {
  const float = (value: number): string => (Number.isInteger(value) ? `${value}.0` : `${value}`);
  const pairs: string[] = [];
  for (let power = 0; power < coefficients.length; power += 2) {
    const [even, odd] = coefficients.slice(power, power + 2);
    const pair = odd === undefined ? float(even!) : `(${float(even!)} + ${x} * ${float(odd)})`;
    pairs.push(power ? `${x}${power} * ${pair}` : pair);
  }
  return pairs.join(" + ");
}

/** The functions that are infinite only where they have no value. */
const functions = {
  sin: "_quick_sin",
  cos: "_quick_cos",
  tan: "_quick_tan",
  asin: "_asin",
  acos: "_quick_acos",
  atan: "_quick_atan",
  tanh: "_quick_tanh",
  asinh: "_asinh",
  acosh: "_acosh",
  atanh: "_atanh",
  log1p: "_quick_log1p",
  cbrt: "_cube_root",
  gamma: "_gamma",
  lgamma: "_lgamma",
  sqrt: "_root",
};
/** The functions that get too large for a float. */
const growing = { exp: "_quick_exp", exp2: "_exp2", expm1: "_quick_expm1", sinh: "_quick_sinh", cosh: "_cosh" };

export const MATH = `${PRECISE}
def _real(x) -> float:
    if x is None:
        raise TypeError("must be real number, not NoneType")
    elif isinstance(x, (int, float)):
        return float(x)
    else:
        raise TypeError("must be real number, not " + _type_name(x))

def _index(x) -> int:
    if isinstance(x, int):
        return int(x)
    raise TypeError("'" + _type_name(x) + "' object cannot be interpreted as an integer")

def _in_domain(x: float, result: float) -> float:
    if result != result and x == x or _is_infinite(_size(result)) and _size(x) < 1e999:
        raise ValueError("math domain error")
    return result

def _in_range(x: float, result: float) -> float:
    if _is_infinite(_size(result)) and _size(x) < 1e999:
        raise OverflowError("math range error")
    return result
${ofOne(functions, "_in_domain")}${ofOne(growing, "_in_range")}
def _exp2(x: float) -> float:
    if not _size(x) < 1100.0:
        return x if x != x else 1e999 if x > 0.0 else 0.0
    p = x * 0.6931471805599453
    return _exp_of(p, _product_rest(x, 0.6931471805599453, p) + x * 2.3190468138462996e-17, 0.0)

def _cosh(x: float) -> float:
    size = _size(x)
    if size < 0.34657359027997264:
        t = _quick_expm1(size)
        return 1.0 + t * t / (2.0 * (1.0 + t))
    if size < 22.0:
        t = _exp(size)
        return 0.5 * t + 0.5 / t
    if size < 709.0:
        return 0.5 * _exp(size)
    t = _exp(0.5 * size)
    return 0.5 * t * t

def _asinh(x: float) -> float:
    size = _size(x)
    if not size < 1e999 or size < 3.725290298461914e-09:
        return x
    if size >= 268435712.0:
        result = _log(size) + 0.6931471805599453
    elif size > 2.0:
        result = _log(2.0 * size + 1.0 / (_root(size * size + 1.0) + size))
    else:
        square = size * size
        result = _quick_log1p(size + square / (1.0 + _root(1.0 + square)))
    return _with_sign(result, x)

def _acosh(x: float) -> float:
    if x < 1.0:
        return _root(-1.0)
    if not x < 1e999:
        return x
    if x >= 268435456.0:
        return _log(x) + 0.6931471805599453
    if x > 2.0:
        return _log(2.0 * x - 1.0 / (x + _root(x * x - 1.0)))
    more = x - 1.0
    return _quick_log1p(more + _root(2.0 * more + more * more))

def _atanh(x: float) -> float:
    size = _size(x)
    if size < 3.725290298461914e-09:
        return x
    if size >= 1.0:
        return 1e999 if size == 1.0 or size < 1e999 else _root(-1.0)
    double = size + size
    if size < 0.5:
        return _with_sign(0.5 * _quick_log1p(double + double * size / (1.0 - size)), x)
    return _with_sign(0.5 * _quick_log1p(double / (1.0 - size)), x)

def log(x, base=..., /) -> float:
    top = _quick_log(_positive(_real(x)))
    return top if base is ... else top / _quick_log(_positive(_real(base)))

def log2(x, /) -> float:
    return _quick_log2(_positive(_real(x)))

def log10(x, /) -> float:
    return _log10(_positive(_real(x)))

def _positive(x: float) -> float:
    if x <= 0.0:
        raise ValueError("math domain error")
    return x

def _is_odd(y: float) -> bool:
    return _remainder(_size(y), 2.0) == 1.0

def pow(x, y, /) -> float:
    return _finite_power(_real(x), _real(y), "math range error")

def _finite_power(x: float, y: float, message: str) -> float:
    result = _pow(x, y)
    if _is_infinite(_size(result)) and _size(x) < 1e999 and _size(y) < 1e999:
        raise OverflowError(message)
    return result

# x ** y
def _power_of(x: float, y: float) -> float:
    if y == 2.0 and _size(x) < 1e154:
        return x * x
    if x > 0.0:
        result = _quick_pow(x, y)
        if result < 1e999:
            return result
    if _size(x) < 1e999 and _size(y) < 1e999:
        if x == 0.0 and y < 0.0:
            raise ZeroDivisionError("0.0 cannot be raised to a negative power")
        if x < 0.0 and _floor(y) != y:
            raise NotImplementedError("a complex number is not supported")
    return _finite_power(x, y, "(34, 'Numerical result out of range')")

def _pow(x: float, y: float) -> float:
    if y == 0.0 or x == 1.0:
        return 1.0
    if x != x or y != y:
        return x + y
    size = _size(x)
    if _is_infinite(_size(y)):
        if size == 1.0:
            return 1.0
        return 1e999 if (y > 0.0) == (size > 1.0) else 0.0
    sign = x if _is_odd(y) else 1.0
    if _is_infinite(size):
        return _with_sign(1e999 if y > 0.0 else 0.0, sign)
    if size == 0.0:
        if y < 0.0:
            raise ValueError("math domain error")
        return _with_sign(0.0, sign)
    if x < 0.0 and _floor(y) != y:
        raise ValueError("math domain error")
    return _with_sign(_quick_pow(size, y), sign)

def atan2(y, x, /) -> float:
    return _quick_atan2(_real(y), _real(x))

def degrees(x, /) -> float:
    return _real(x) * 57.29577951308232

def radians(x, /) -> float:
    return _real(x) * 0.017453292519943295

def fabs(x, /) -> float:
    return _size(_real(x))

def copysign(x, y, /) -> float:
    return _with_sign(_real(x), _real(y))

def isnan(x, /) -> bool:
    value = _real(x)
    return value != value

def isinf(x, /) -> bool:
    return _is_infinite(_size(_real(x)))

def isfinite(x, /) -> bool:
    return _size(_real(x)) < 1e999

def isclose(a, b, *, rel_tol=1e-09, abs_tol=0.0) -> bool:
    return _is_close(_real(a), _real(b), _real(rel_tol), _real(abs_tol))

def _is_close(a: float, b: float, rel_tol: float, abs_tol: float) -> bool:
    if rel_tol < 0.0 or abs_tol < 0.0:
        raise ValueError("tolerances must be non-negative")
    if a == b:
        return True
    if _is_infinite(_size(a)) or _is_infinite(_size(b)):
        return False
    rest = _size(b - a)
    return rest <= _size(rel_tol * b) or rest <= _size(rel_tol * a) or rest <= abs_tol

def floor(x, /) -> int:
    return int(x) if isinstance(x, int) else _floor_of_float(_real(x))

def ceil(x, /) -> int:
    return int(x) if isinstance(x, int) else -_floor_of_float(-_real(x))

def trunc(x, /) -> int:
    if isinstance(x, (int, float)):
        return int(x)
    raise TypeError("type " + _type_name(x) + " doesn't define __trunc__ method")

def fmod(x, y, /) -> float:
    left = _real(x)
    right = _real(y)
    if left != left or right != right:
        return left + right
    if right == 0.0 or _is_infinite(_size(left)):
        raise ValueError("math domain error")
    return left if _is_infinite(_size(right)) else _remainder(left, right)

def remainder(x, y, /) -> float:
    return _nearest_remainder(_real(x), _real(y))

def _nearest_remainder(x: float, y: float) -> float:
    if x != x or y != y:
        return x + y
    if y == 0.0 or _is_infinite(_size(x)):
        raise ValueError("math domain error")
    if _is_infinite(_size(y)):
        return x
    size = _size(x)
    step = _size(y)
    rest = _remainder(size, step)
    other = step - rest
    if rest > other:
        rest = -other
    elif rest == other:
        rest -= 2.0 * _remainder(0.5 * (size - rest), step)
    return _with_sign(1.0, x) * rest

def modf(x, /):
    value = _real(x)
    whole = _with_sign(_floor(_size(value)), value)
    rest = 0.0 if _is_infinite(_size(value)) else value - whole
    return _with_sign(rest, value), whole

def frexp(x, /):
    value = _real(x)
    if value == 0.0 or not _size(value) < 1e999:
        return value, 0
    exponent = _exponent_of(value) + 1
    return _scaled(value, -exponent), exponent

def ldexp(x, i, /) -> float:
    if not isinstance(i, int):
        raise TypeError("Expected an int as second argument to ldexp.")
    value = _real(x)
    if value == 0.0 or not _size(value) < 1e999:
        return value
    return _in_range(value, _scaled(value, int(i)))

def ulp(x, /) -> float:
    size = _size(_real(x))
    return _digit(size) if size < 1e999 else size

def _digit(size: float) -> float:
    return _scaled(1.0, max(_exponent(size), -1022) - 52)

def nextafter(x, y, /, *, steps=None) -> float:
    count = 1 if steps is None else _index(steps)
    if count < 0:
        raise ValueError("steps must be a non-negative integer")
    value = _real(x)
    end = _real(y)
    if count > 0 and (value != value or end != end):
        return value + end
    while count > 0 and value != end:
        value = _above(value) if value < end else -_above(-value)
        count -= 1
    return end if count > 0 else value

def _above(x: float) -> float:
    if x == 0.0:
        return 5e-324
    if x > 0.0:
        return x + _digit(x)
    size = -x
    if _is_infinite(size):
        return -1.7976931348623157e+308
    # The numbers below a power of two are twice as close.
    return -(size - _digit(size) if _size(frexp(size)[0]) != 0.5 else size - max(0.5 * _digit(size), 5e-324))

def _sin_of_turns(x: float) -> float:
    y = _remainder(_size(x), 2.0)
    n = _whole(_floor(2.0 * y + 0.5))
    if n == 0:
        result = _sin(3.141592653589793 * y)
    elif n == 1:
        result = _cos(3.141592653589793 * (y - 0.5))
    elif n == 2:
        result = _sin(3.141592653589793 * (1.0 - y))
    elif n == 3:
        result = -_cos(3.141592653589793 * (y - 1.5))
    else:
        result = _sin(3.141592653589793 * (y - 2.0))
    return _with_sign(1.0, x) * result

def _lanczos_sum(x: float) -> float:
    top = [23531376880.41076, 42919803642.6491, 35711959237.35567, 17921034426.03721, 6039542586.352028, 1439720407.3117216, 248874557.86205417, 31426415.585400194, 2876370.6289353725, 186056.26539522348, 8071.672002365816, 210.82427775157935, 2.5066282746310002]
    bottom = [0.0, 39916800.0, 120543840.0, 150917976.0, 105258076.0, 45995730.0, 13339535.0, 2637558.0, 357423.0, 32670.0, 1925.0, 66.0, 1.0]
    above = 0.0
    below = 0.0
    if x < 5.0:
        for index in range(12, -1, -1):
            above = above * x + top[index]
            below = below * x + bottom[index]
    else:
        for index in range(13):
            above = above / x + top[index]
            below = below / x + bottom[index]
    return above / below

def _gamma(x: float) -> float:
    if not _size(x) < 1e999:
        return x if x > 0.0 or x != x else _root(-1.0)
    if x == _floor(x):
        if x <= 0.0:
            return 1e999
        if x <= 23.0:
            result = 1.0
            factor = 2.0
            while factor < x:
                result *= factor
                factor += 1.0
            return result
    size = _size(x)
    if size < 1e-20:
        return _in_range(x, 1.0 / x)
    if size > 200.0:
        if x < 0.0:
            return 0.0 / _sin_of_turns(x)
        raise OverflowError("math range error")
    y = size + 5.52468004077673
    rest = y - size - 5.52468004077673 if size > 5.52468004077673 else y - 5.52468004077673 - size
    rest = rest * 6.02468004077673 / y
    if x < 0.0:
        result = -3.141592653589793 / _sin_of_turns(size) / size * _exp(y) / _lanczos_sum(size)
        result -= rest * result
        if size < 140.0:
            result /= _power(y, size - 0.5)
        else:
            half = _power(y, size / 2.0 - 0.25)
            result = result / half / half
    else:
        result = _lanczos_sum(size) / _exp(y)
        result += rest * result
        if size < 140.0:
            result *= _power(y, size - 0.5)
        else:
            half = _power(y, size / 2.0 - 0.25)
            result = result * half * half
    return _in_range(x, result)

def _lgamma(x: float) -> float:
    size = _size(x)
    if not size < 1e999:
        return size
    if x == _floor(x) and x <= 2.0:
        return 1e999 if x <= 0.0 else 0.0
    if size < 1e-20:
        return -_log(size)
    result = _log(_lanczos_sum(size)) - 6.02468004077673
    result += (size - 0.5) * (_log(size + 6.02468004077673 - 0.5) - 1.0)
    if x < 0.0:
        result = 1.1447298858494002 - _log(_size(_sin_of_turns(size))) - _log(size) - result
    return _in_range(x, result)

# After the C library's s_erf.c. Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunPro, a
# Sun Microsystems, Inc. business. Permission to use, copy, modify, and distribute this software is freely granted,
# provided that this notice is preserved.
def erf(x, /) -> float:
    value = _real(x)
    size = _size(value)
    if size < 0.84375:
        return value + value * _erf_near_zero(value)
    if size < 1.25:
        return _with_sign(0.8450629115104675 + _erf_near_one(size), value)
    if size >= 6.0:
        return _with_sign(1.0, value)
    return _with_sign(1.0 - _erf_tail(size) / size, value) if value == value else value

def erfc(x, /) -> float:
    value = _real(x)
    size = _size(value)
    if value < 0.25 and size < 0.84375:
        return 1.0 - (value + value * _erf_near_zero(value))
    if size < 0.84375:
        return 0.5 - (value * _erf_near_zero(value) + (value - 0.5))
    if size < 1.25:
        if value > 0.0:
            return 0.15493708848953247 - _erf_near_one(size)
        return 1.0 + (0.8450629115104675 + _erf_near_one(size))
    if size < 28.0:
        if value < 0.0:
            return 2.0 - _erf_tail(size) / size if size < 6.0 else 2.0
        return _erf_tail(size) / size
    return value if value != value else 0.0 if value > 0.0 else 2.0

def _erf_near_zero(x: float) -> float:
    z = x * x
    z2 = z * z
    z4 = z2 * z2
    above = ${inPairs("z", [0.12837916709551256, -0.3250421072470015, -0.02848174957559851, -0.005770270296489442, -2.3763016656650163e-5])}
    return above / (${inPairs("z", [1, 0.39791722395915535, 0.0650222499887673, 0.005081306281875766, 0.00013249473800432164, -3.960228278775368e-6])})

def _erf_near_one(size: float) -> float:
    s = size - 1.0
    s2 = s * s
    s4 = s2 * s2
    s6 = s4 * s2
    above = ${inPairs("s", [-0.0023621185607526594, 0.41485611868374833, -0.3722078760357013, 0.31834661990116175, -0.11089469428239668, 0.035478304325618236, -0.002166375594868791])}
    return above / (${inPairs("s", [1, 0.10642088040084423, 0.540397917702171, 0.07182865441419627, 0.12617121980876164, 0.01363708391202905, 0.011984499846799107])})

def _erf_tail(size: float) -> float:
    s = 1.0 / (size * size)
    s2 = s * s
    s4 = s2 * s2
    s6 = s4 * s2
    s8 = s4 * s4
    if size < 2.857142857142857:
        above = ${inPairs("s", [-0.009864944034847148, -0.6938585727071818, -10.558626225323291, -62.375332450326006, -162.39666946257347, -184.60509290671104, -81.2874355063066, -9.814329344169145])}
        below = ${inPairs("s", [1, 19.651271667439257, 137.65775414351904, 434.56587747522923, 645.3872717332679, 429.00814002756783, 108.63500554177944, 6.570249770319282, -0.0604244152148581])}
    else:
        above = ${inPairs("s", [-0.0098649429247001, -0.799283237680523, -17.757954917754752, -160.63638485582192, -637.5664433683896, -1025.0951316110772, -483.5191916086514])}
        below = ${inPairs("s", [1, 30.33806074348246, 325.7925129965739, 1536.729586084437, 3199.8582195085955, 2553.0504064331644, 474.52854120695537, -22.44095244658582])}
    # The first 20 bits behind the leading one, whose square is exact.
    digit = _scaled(1.0, _exponent(size) - 20)
    z = _floor(size / digit) * digit
    return _exp(-z * z - 0.5625) * _exp((z - size) * (z + size) + above / below)

def factorial(n, /) -> int:
    count = _index(n)
    if count < 0:
        raise ValueError("factorial() not defined for negative values")
    result = 1
    for factor in range(2, count + 1):
        result *= factor
    return result

def perm(n, k=None, /) -> int:
    if k is None:
        return factorial(n)
    return _arrangements(_index(n), _index(k), False)

def comb(n, k, /) -> int:
    return _arrangements(_index(n), _index(k), True)

def _arrangements(n: int, k: int, is_unordered: bool) -> int:
    if n < 0:
        raise ValueError("n must be a non-negative integer")
    if k < 0:
        raise ValueError("k must be a non-negative integer")
    if k > n:
        return 0
    if is_unordered:
        k = min(k, n - k)
    result = 1
    for index in range(1, k + 1):
        factor = n - k + index
        if is_unordered:
            # Nothing on the way is larger than the result.
            common = _common(result, index)
            result = result // common * (factor // (index // common))
        else:
            result *= factor
    return result

def _common(a: int, b: int) -> int:
    while b != 0:
        a, b = b, a % b
    return a

def gcd(*integers) -> int:
    result = 0
    if integers is not None:
        for each in integers:
            result = _common(result, abs(_index(each)))
    return result

def lcm(*integers) -> int:
    result = 1
    if integers is not None:
        for each in integers:
            size = abs(_index(each))
            result = 0 if result == 0 or size == 0 else result // _common(result, size) * size
    return result

def isqrt(n, /) -> int:
    value = _index(n)
    if value < 0:
        raise ValueError("isqrt() argument must be nonnegative")
    result = _whole(_root(value))
    return result - 1 if result * result > value else result

def hypot(*coordinates) -> float:
    if coordinates is None:
        return 0.0
    return _norm([_size(_real(each)) for each in coordinates])

def dist(p, q, /) -> float:
    left = [_real(each) for each in p]
    right = [_real(each) for each in q]
    if len(left) != len(right):
        raise ValueError("both points must have the same number of dimensions")
    return _norm([_size(left[place] - right[place]) for place in range(len(left))])

def _norm(sizes) -> float:
    largest = 0.0
    has_nan = False
    for each in sizes:
        has_nan = has_nan or each != each
        if each > largest:
            largest = each
    if _is_infinite(largest):
        return largest
    if has_nan:
        return _root(-1.0)
    if largest == 0.0 or len(sizes) <= 1:
        return largest
    exponent = _exponent_of(largest) + 1
    if exponent < -1023:
        return 2.2250738585072014e-308 * _norm([each / 2.2250738585072014e-308 for each in sizes])
    scale = _scaled(1.0, -exponent)
    total = 1.0
    rest = 0.0
    more = 0.0
    for each in sizes:
        x = each * scale
        square = x * x
        rest += _product_rest(x, x, square)
        before = total
        total = before + square
        more += (before - total) + square
    root = _root(total - 1.0 + (rest + more))
    square = -root * root
    rest += _product_rest(-root, root, square)
    before = total
    total = before + square
    more += (before - total) + square
    root += (total - 1.0 + (rest + more)) / (2.0 * root)
    return root / scale

def fsum(seq, /) -> float:
    parts = [0.0]
    parts.pop()
    special = 0.0
    infinite = 0.0
    for each in seq:
        given = _real(each)
        x = given
        kept = 0
        for y in parts:
            if _size(x) < _size(y):
                x, y = y, x
            high = x + y
            low = y - (high - x)
            if low != 0.0:
                parts[kept] = low
                kept += 1
            x = high
        while len(parts) > kept:
            parts.pop()
        if x != 0.0:
            if _size(x) < 1e999:
                parts.append(x)
            else:
                if _size(given) < 1e999:
                    raise OverflowError("intermediate overflow in fsum")
                if given == given:
                    infinite += given
                special += given
                parts.clear()
    if special != 0.0:
        if infinite != infinite:
            raise ValueError("-inf + inf in fsum")
        return special
    if len(parts) == 0:
        return 0.0
    high = parts.pop()
    low = 0.0
    while len(parts) > 0 and low == 0.0:
        x = high
        y = parts.pop()
        high = x + y
        low = y - (high - x)
    # What is left decides where the result is in the middle between two floats.
    if len(parts) > 0 and (low < 0.0 and parts[-1] < 0.0 or low > 0.0 and parts[-1] > 0.0):
        y = low * 2.0
        x = high + y
        if y == x - high:
            high = x
    return high

def prod(iterable, /, *, start=1):
    if _gives_float(iterable):
        result = float(start)
    else:
        result = start * 1
    for each in iterable:
        result = result * each
    return result

def sumprod(p, q, /):
    left = _empty(p)
    right = _empty(q)
    _take_pairs(iter(p), iter(q), left, right)
    if _gives_float(p) or _gives_float(q):
        return _float_products(left, right)
    total = 0
    for place in range(len(left)):
        total += left[place] * right[place]
    return total

def _take_pairs(p, q, left, right) -> None:
    while True:
        has_left = _advance(p)
        if has_left:
            left.append(_current(p))
        has_right = _advance(q)
        if has_right:
            right.append(_current(q))
        if has_left != has_right:
            raise ValueError("Inputs are not the same length")
        if not has_left:
            break

def _float_products(left, right) -> float:
    high = 0.0
    low = 0.0
    tiny = 0.0
    total = 0.0
    is_exact = True
    for place in range(len(left)):
        x = float(left[place])
        y = float(right[place])
        p = x * y
        if is_exact:
            sum = high + p
            if _size(sum) < 1e999:
                sum_low = _sum_rest(high, p, sum)
                p_low = _product_rest(x, y, p)
                first = low + p_low
                first_low = _sum_rest(low, p_low, first)
                second = first + sum_low
                tiny += first_low + _sum_rest(first, sum_low, second)
                high = sum
                low = second
                continue
            is_exact = False
            total += _three(high, low, tiny)
        total += p
    return total + _three(high, low, tiny) if is_exact else total

def _three(high: float, low: float, tiny: float) -> float:
    last = low + high
    return tiny + _sum_rest(low, high, last) + last
`;
