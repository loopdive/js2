import json
from typing import Iterator


class AppError(Exception):
    """All of them."""


class ParseError(AppError):
    pass


class Missing(KeyError): ...


class Bad(ValueError):
    pass


def f(n: int) -> int:
    if n == 0:
        raise AppError("zero")
    if n == 1:
        raise ParseError("one")
    if n == 2:
        raise Missing("two")
    if n == 3:
        raise Bad
    if n == 4:
        raise ValueError("four")
    if n == 5:
        raise ParseError(f"n is {n}")
    return n


for n in range(7):
    try:
        print(f(n))
    except ParseError as error:
        print("parse", error, type(error).__name__)
    except AppError as error:
        print("app", error)
    except LookupError as error:
        print("lookup", error, type(error).__name__)
    except (Bad, KeyError):
        print("bad")
    except Exception as error:
        print("other", error, type(error).__name__)

kept = ParseError("kept")
print(str(kept), kept is kept)
try:
    try:
        raise kept
    except Bad:
        print("no")
    finally:
        print("finally")
except AppError as error:
    print(error)


class Late(TimeoutError):
    pass


def numbers() -> Iterator[int]:
    yield 1
    raise Late("end")


try:
    for number in numbers():
        print(number)
except OSError as error:
    print("got", error, type(error).__name__)

try:
    json.loads("[1,]")
except ParseError:
    print("no")
except json.JSONDecodeError as error:
    print(type(error).__name__, error)
