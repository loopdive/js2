# Python on its own: it needs types for parameters and results.
import math


class Table:
    def __init__(self, title: str, width: int) -> None:
        self.title = title
        self.width = width
        self.rows: list[str] = []

    def add(self, name: str, value: str) -> None:
        line = f"{name} "
        while len(line) < self.width:
            line += "."
        self.rows.append(f"{line} {value}")

    def __str__(self) -> str:
        text = self.title
        for row in self.rows:
            text += "\n  " + row
        return text


def primes(limit: int) -> list[int]:
    found: list[int] = []
    for number in range(2, limit):
        is_prime = True
        for prime in found:
            if prime * prime > number:
                break
            if number % prime == 0:
                is_prime = False
                break
        if is_prime:
            found.append(number)
    return found


def mean(values: list[int]) -> float:
    total = 0
    for value in values:
        total += value
    return total / len(values)


if __name__ == "__main__":
    found = primes(50)
    print("Primes below 50:", found)

    table = Table("Primes below 10,000", 14)
    many = primes(10_000)
    table.add("count", str(len(many)))
    table.add("largest", str(many[-1]))
    table.add("mean", str(mean(many)))
    table.add("root", str(math.sqrt(many[-1])))
    print(table)
