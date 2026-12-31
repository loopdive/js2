// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions of `math` that raise what CPython raises, around those of the runtime, and `**` of floats. */
export const MATH = `
def log(x) -> float:
    if x <= 0.0:
        raise ValueError("math domain error")
    return _log(x)

def _log_to(x, base) -> float:
    return log(x) / log(base)

def log2(x) -> float:
    if x <= 0.0:
        raise ValueError("math domain error")
    return _log2(x)

def exp(x) -> float:
    return _in_range(_exp(x), abs(x), "math range error")

def acos(x) -> float:
    if abs(x) > 1.0:
        raise ValueError("math domain error")
    return _acos(x)

def ceil(x) -> int:
    whole = int(x)
    return whole + 1 if whole < x else whole

def fabs(x) -> float:
    return abs(x) + 0.0

def isnan(x) -> bool:
    return x != x

def isinf(x) -> bool:
    return _is_infinite(_size(x))

def copysign(x, y) -> float:
    return _with_sign(x, y)

def isfinite(x) -> bool:
    return x - x == 0.0

def _power_of(x, y) -> float:
    if y == 0.0 or x == 1.0:
        return 1.0
    if y == 2.0:
        return _in_range(x * x, abs(x), "(34, 'Numerical result out of range')")
    if x == 0.0 and y < 0.0:
        raise ZeroDivisionError("0.0 cannot be raised to a negative power")
    if x == -1.0 and not isfinite(y):
        return 1.0
    if x < 0.0 and isfinite(x) and isfinite(y) and y % 1.0 != 0.0:
        raise NotImplementedError("a complex number is not supported")
    size = abs(x) if isfinite(y) else abs(y)
    return _in_range(_pow(x, y), size, "(34, 'Numerical result out of range')")

def _in_range(result, size, message) -> float:
    if isfinite(size) and not isfinite(result):
        raise OverflowError(message)
    return result
`;
