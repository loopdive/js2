"""What the module math gives, also at the borders where there is no value."""
import math
from math import pi, sin as sine


def near(x: float) -> str:
    """Without the last digits, which are those of JavaScript for some functions."""
    return f"{x:.13g}"


def area(radius: float) -> float:
    return pi * radius * radius


print(area(2.0), sine(pi), math.e, math.tau, math.inf, math.nan)
for x in [0.5, 1.0, 2.5, -0.3, 100.0]:
    print(near(math.sin(x)), near(math.cos(x)), near(math.tan(x)), near(math.exp(x)), near(math.atan(x)), math.sinh(x), math.cosh(x), math.tanh(x), math.asinh(x), math.expm1(x), math.exp2(x))
print(math.pi, math.e, math.tau, math.inf, math.nan, math.sin(1), math.sqrt(True))
print(math.gcd(12, 18, 27), math.gcd(), math.gcd(-7), math.lcm(4, 6, 10), math.lcm(), math.lcm(0, 3), math.hypot(3, 4), math.hypot(1.5, 2, 3.25), math.hypot(), math.hypot(-2.5))
print(math.factorial(18), math.comb(50, 25), math.perm(10, 3), math.perm(5), math.comb(5, 7), math.isqrt(99), math.isqrt(2**52 - 1))
print(math.floor(-2.5), math.ceil(-2.5), math.trunc(-2.5), math.ceil(3), math.floor(True), math.trunc(7))
print(math.fsum([0.1] * 10), math.fsum([1e16, 1.0, 1e-16]), math.fsum([1, 2.5]), math.fsum([]), math.prod([1, 2, 3]), math.prod([1.5, 2.0]), math.prod([2, 3], start=1.5), math.prod((1, 2)), math.sumprod([1, 2], [3, 4]), math.sumprod([0.1] * 10, [1.0] * 10), math.sumprod([1, 2], [0.5, 0.25]))
print(math.dist((1, 2), (4.0, 6.0)), math.dist([1.0, 2.0, 3.0], [4.0, 5.0, 6.5]))
for x in [0.5, 4.0, 3.7, -2.5, 150.3, -150.5, 1e-21, 30.0, 0.0001, 171.0]:
    print(math.gamma(x), math.lgamma(x), math.erf(x), math.erfc(x))
for x in [0.5, -4.0, 3.7, 1e308, 5e-324, 1e-310, 0.0, -0.0, math.inf, math.nan]:
    print(math.frexp(x), math.modf(x), math.ulp(x), math.nextafter(x, 2.0), math.nextafter(x, -math.inf, steps=3), math.isnan(x), math.isinf(x), math.isfinite(x))
print(math.ldexp(0.75, 5), math.ldexp(1.0, -1074), math.ldexp(3.3, -1070), math.ldexp(5e-324, 2000))
print(math.remainder(5.5, 2.0), math.remainder(-7, 2), math.fmod(-7, 3), math.fmod(5.5, math.inf), math.copysign(2, -0.0), math.fabs(-3), math.degrees(1), math.radians(180), math.isclose(1.0, 1.0 + 1e-10), math.isclose(1, 2, rel_tol=0.6), math.isclose(1, 1.1, abs_tol=0.2))
print(math.pow(2, 10), math.pow(2.5, -3.7), math.pow(-2, 3), math.pow(0, 0), math.atan2(1, -1), math.atan2(-0.0, -1), math.atan2(0, 1), math.atan2(3, 0), math.log2(8), math.log10(1000), math.log1p(0.5), math.atanh(0.3), math.acosh(1.5), math.asin(0.3), math.acos(0.3))


def attempt(f: str) -> None:
    try:
        if f == "a":
            print(math.sqrt(-1))
        if f == "b":
            print(math.log(0))
        if f == "c":
            print(math.exp(1000))
        if f == "d":
            print(math.acos(2))
        if f == "e":
            print(math.pow(0, -1))
        if f == "f":
            print(math.pow(-1, 0.5))
        if f == "g":
            print(math.pow(10, 400))
        if f == "h":
            print(math.factorial(-1))
        if f == "i":
            print(math.floor(math.inf))
        if f == "j":
            print(math.ceil(math.nan))
        if f == "k":
            print(math.gamma(0))
        if f == "l":
            print(math.gamma(172))
        if f == "m":
            print(math.lgamma(-1))
        if f == "n":
            print(math.atanh(1))
        if f == "o":
            print(math.acosh(0.5))
        if f == "p":
            print(math.fmod(1, 0))
        if f == "q":
            print(math.isqrt(-1))
        if f == "r":
            print(math.comb(-1, 2))
        if f == "s":
            print(math.perm(1, -2))
        if f == "t":
            print(math.dist([1], [1, 2]))
        if f == "u":
            print(math.sumprod([1], [1, 2]))
        if f == "v":
            print(math.sin(math.inf))
        if f == "w":
            print(math.cosh(1000))
        if f == "x":
            print(math.ldexp(1.0, 2000))
        if f == "y":
            print(math.isclose(1, 2, rel_tol=-1))
        if f == "z":
            print(math.log1p(-1))
    except (ValueError, OverflowError) as e:
        print(f, type(e).__name__, e)


for each in "abcdefghijklmnopqrstuvwxyz":
    attempt(each)
for step in range(1, 40):
    given = step * 0.36
    print(near(math.sin(given)), near(math.cos(given)), near(math.exp(given)), near(math.log(given)), near(math.atan(given)), near(math.pow(given, 1.7)))
number: int | float = 3
print(math.sin(number), math.floor(number), [math.sqrt(y) for y in (1, 4.0)])
print(math.sumprod(iter([1, 2, 3]), [4, 5, 6]), math.log(8.0, 2.0), math.nextafter(1.0, 2.0, steps=2), math.isclose(a=1.0, b=1.0))
same = iter([1, 2, 3, 4])
print(math.sumprod(same, same))
print([near(math.cbrt(x)) for x in (1.7976931348623157e308, 1.1e300, 8.0, 1e-300, 5e-324)])
for x in (0.0, -1.0, math.inf, math.nan):
    try:
        print(math.log2(x), math.log10(x), math.log(x))
    except ValueError as e:
        print(x, e)
