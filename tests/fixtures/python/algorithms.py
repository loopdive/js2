"""Everyday programs: loops, lists, strings, recursion and variables of the module."""
import math

calls = 0


def primes(limit: int) -> list[int]:
    composite = [0] * (limit + 1)
    found: list[int] = []
    for n in range(2, limit + 1):
        if composite[n]:
            continue
        found.append(n)
        for multiple in range(n * n, limit + 1, n):
            composite[multiple] = 1
    return found


def gcd(a: int, b: int) -> int:
    while b:
        rest = a % b
        a = b
        b = rest
    return a


def fib(n: int) -> int:
    global calls
    calls += 1
    return n if n < 2 else fib(n - 1) + fib(n - 2)


def sort(items: list[float]) -> None:
    for end in range(len(items) - 1, 0, -1):
        swapped = False
        for i in range(end):
            if items[i] > items[i + 1]:
                kept = items[i]
                items[i] = items[i + 1]
                items[i + 1] = kept
                swapped = True
        if not swapped:
            break


def reverse(text: str) -> str:
    result = ""
    for char in text:
        result = char + result
    return result


def longest_collatz(limit: int) -> int:
    best = 0
    best_start = 0
    for start in range(1, limit):
        steps = 0
        n = start
        while n != 1:
            n = n // 2 if n % 2 == 0 else 3 * n + 1
            steps += 1
        if steps > best:
            best = steps
            best_start = start
    return best_start


def first_over(items: list[int], bound: int) -> int:
    i = 0
    while True:
        if i == len(items):
            return -1
        if items[i] > bound:
            break
        i += 1
    return i


def main() -> None:
    print("primes:", primes(60))
    print("gcd:", gcd(1071, 462), gcd(17, 5), gcd(0, 9))
    print("fib:", fib(15), "in", calls, "calls")
    data = [2.5, -1.0, 1e3, 0.125, -7.75]
    same = data
    sort(data)
    print("sorted:", same, "sum of ends:", data[0] + data[-1])
    print(reverse("Grüße, Welt"), reverse(""), sep="|", end="|\n")
    print("collatz:", longest_collatz(1000))
    print("over:", first_over([1, 5, 9], 4), first_over([1, 5, 9], 10))
    stack = [1, 2]
    for item in stack:
        if len(stack) < 6:
            stack.append(item * 10)
    print(stack, stack.pop(), len(stack))
    for i in range(1, 16):
        print("FizzBuzz" if i % 15 == 0 else "Fizz" if i % 3 == 0 else "Buzz" if i % 5 == 0 else str(i), end=" ")
    print()
    for step in [3, -4]:
        for i in range(3 * step, 0, -step):
            print(i, end=";")
    print()
    circle = math.sqrt(2) * 2.0
    print(f"{circle} {{braces}} {circle > 2}")


if __name__ == "__main__":
    main()
