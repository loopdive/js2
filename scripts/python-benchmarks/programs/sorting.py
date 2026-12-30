def run(size):
    seed = 42
    numbers = []
    for _count in range(size):
        seed = (seed * 16807) % 2147483647
        numbers.append(seed)
    numbers.sort()
    total = 0
    for i in range(0, len(numbers), 100):
        total += numbers[i] % 1000
    return total
