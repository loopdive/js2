def run(size):
    prime = [True] * size
    count = 0
    for number in range(2, size):
        if prime[number]:
            count += 1
            for multiple in range(number * number, size, number):
                prime[multiple] = False
    return count
