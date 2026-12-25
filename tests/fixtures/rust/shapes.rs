//! What rustc makes of it lies next to it, for the tests: `pnpm run rust shapes.rs --library --mir shapes.json`, then
//! `brotli shapes.json`.
#![no_std]

trait Shape {
    fn area(&self) -> f64;
    fn corners(&self) -> u32 {
        0
    }
}

struct Circle(f64);
struct Polygon<const N: usize>([(f64, f64); N]);

impl Shape for Circle {
    fn area(&self) -> f64 {
        core::f64::consts::PI * self.0 * self.0
    }
}

impl<const N: usize> Shape for Polygon<N> {
    fn area(&self) -> f64 {
        let Polygon(points) = self;
        let next = points.iter().cycle().skip(1);
        let twice: f64 = points.iter().zip(next).map(|(a, b)| a.0 * b.1 - b.0 * a.1).sum();
        twice.abs() / 2.0
    }
    fn corners(&self) -> u32 {
        N as u32
    }
}

/// Dynamic calls, an array, floating point numbers.
#[unsafe(no_mangle)]
pub extern "C" fn shapes(size: f64) -> f64 {
    let triangle = Polygon([(0.0, 0.0), (size, 0.0), (0.0, size)]);
    let square = Polygon([(0.0, 0.0), (size, 0.0), (size, size), (0.0, size)]);
    let all: [&dyn Shape; 3] = [&Circle(size), &triangle, &square];
    all.iter().map(|shape| shape.area() + f64::from(shape.corners())).sum()
}

/// Closures, iterators, recursion.
#[unsafe(no_mangle)]
pub extern "C" fn queens(size: u32) -> u32 {
    fn place(row: u32, size: u32, columns: u32, rising: u32, falling: u32) -> u32 {
        if row == size {
            return 1;
        }
        let free =
            |column: &u32| (columns >> column | rising >> (row + column) | falling >> (row + size - column)) & 1 == 0;
        (0..size)
            .filter(free)
            .map(|c| {
                place(
                    row + 1,
                    size,
                    columns | 1 << c,
                    rising | 1 << (row + c),
                    falling | 1 << (row + size - c),
                )
            })
            .sum()
    }
    place(0, size, 0, 0, 0)
}

#[derive(Clone, Copy)]
enum Step {
    Push(u64),
    Add,
    Multiply,
    Swap,
}

/// Enums, results, a slice that is cut into parts, 128 bits.
#[unsafe(no_mangle)]
pub extern "C" fn machine(seed: u64) -> u64 {
    fn run(steps: &[Step], stack: &mut [u128; 4], depth: usize) -> Result<u128, usize> {
        let Some((step, rest)) = steps.split_first() else {
            return if depth == 1 { Ok(stack[0]) } else { Err(depth) };
        };
        let depth = match (*step, depth) {
            (Step::Push(value), 0..4) => {
                stack[depth] = value.into();
                depth + 1
            }
            (Step::Swap, 2..) => {
                stack.swap(depth - 1, depth - 2);
                depth
            }
            (Step::Add, 2..) => {
                stack[depth - 2] = stack[depth - 2].wrapping_add(stack[depth - 1]);
                depth - 1
            }
            (Step::Multiply, 2..) => {
                stack[depth - 2] = stack[depth - 2].wrapping_mul(stack[depth - 1]);
                depth - 1
            }
            _ => return Err(depth),
        };
        run(rest, stack, depth)
    }
    use Step::*;
    let steps = [
        Push(seed),
        Push(seed | 1),
        Multiply,
        Push(u64::MAX),
        Swap,
        Add,
        Push(3),
        Multiply,
    ];
    match run(&steps, &mut [0; 4], 0) {
        Ok(result) => (result >> 64) as u64 ^ result as u64,
        Err(depth) => depth as u64,
    }
}

/// Stops the program where the index is outside of the list.
#[unsafe(no_mangle)]
pub extern "C" fn element(index: usize) -> i32 {
    [3, 1, 4, 1, 5][index]
}

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
