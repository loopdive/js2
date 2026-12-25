// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! What Rust's standard library takes from the C library on WASI, in Rust, so that the whole program has MIR.
#![no_std]
#![allow(clippy::missing_safety_doc)]

use core::ffi::{c_char, c_int, c_void};
use dlmalloc::Dlmalloc;

const EINVAL: c_int = 28;
const ENOMEM: c_int = 48;

/// The program has one thread.
static mut ALLOCATOR: Dlmalloc = Dlmalloc::new();

#[unsafe(no_mangle)]
static mut errno: c_int = 0;

#[link(wasm_import_module = "wasi_snapshot_preview1")]
unsafe extern "C" {
    fn fd_write(file: c_int, texts: *const Text, count: usize, written: *mut usize) -> u16;
    fn fd_read(file: c_int, texts: *const Text, count: usize, read: *mut usize) -> u16;
    fn clock_time_get(clock: u32, precision: u64, nanoseconds: *mut u64) -> u16;
    fn environ_sizes_get(count: *mut usize, size: *mut usize) -> u16;
    fn environ_get(entries: *mut *const c_char, texts: *mut u8) -> u16;
    fn proc_exit(code: c_int) -> !;
}

#[repr(C)]
pub struct Text {
    start: *const u8,
    length: usize,
}

/// The size of a block stands in front of it, because `free` does not get it.
const HEADER: usize = 8;

#[expect(static_mut_refs, reason = "one thread, and no call of the allocator inside of another")]
unsafe fn allocate(size: usize, align: usize, zeroed: bool) -> *mut c_void {
    let front = align.max(HEADER);
    let Some(whole) = size.checked_add(front) else { return core::ptr::null_mut() };
    unsafe {
        let block = if zeroed { ALLOCATOR.calloc(whole, front) } else { ALLOCATOR.malloc(whole, front) };
        if block.is_null() {
            return block.cast();
        }
        let start = block.add(front);
        start.cast::<usize>().sub(1).write(size);
        start.cast::<usize>().sub(2).write(front);
        start.cast()
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn malloc(size: usize) -> *mut c_void {
    unsafe { allocate(size, HEADER, false) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn calloc(count: usize, size: usize) -> *mut c_void {
    match count.checked_mul(size) {
        Some(whole) => unsafe { allocate(whole, HEADER, true) },
        None => core::ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn posix_memalign(to: *mut *mut c_void, align: usize, size: usize) -> c_int {
    unsafe { *to = allocate(size, align, false) };
    if unsafe { *to }.is_null() { ENOMEM } else { 0 }
}

#[unsafe(no_mangle)]
#[expect(static_mut_refs, reason = "one thread, and no call of the allocator inside of another")]
pub unsafe extern "C" fn free(start: *mut c_void) {
    if start.is_null() {
        return;
    }
    unsafe {
        let size = start.cast::<usize>().sub(1).read();
        let front = start.cast::<usize>().sub(2).read();
        ALLOCATOR.free(start.cast::<u8>().sub(front), size + front, front);
    }
}

#[unsafe(no_mangle)]
#[expect(static_mut_refs, reason = "one thread, and no call of the allocator inside of another")]
pub unsafe extern "C" fn realloc(start: *mut c_void, size: usize) -> *mut c_void {
    if start.is_null() {
        return unsafe { malloc(size) };
    }
    unsafe {
        let old = start.cast::<usize>().sub(1).read();
        let front = start.cast::<usize>().sub(2).read();
        let Some(whole) = size.checked_add(front) else { return core::ptr::null_mut() };
        let block = ALLOCATOR.realloc(start.cast::<u8>().sub(front), old + front, front, whole);
        if block.is_null() {
            return block.cast();
        }
        let moved = block.add(front);
        moved.cast::<usize>().sub(1).write(size);
        moved.cast()
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn strlen(text: *const c_char) -> usize {
    let mut length = 0;
    while unsafe { *text.add(length) } != 0 {
        length += 1;
    }
    length
}

/// As the C library answers: `result`, or -1 with the error in `errno`.
fn answer(error: u16, result: usize) -> isize {
    if error == 0 {
        return result as isize;
    }
    unsafe { errno = error.into() };
    -1
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn writev(file: c_int, texts: *const Text, count: c_int) -> isize {
    let mut written = 0;
    answer(unsafe { fd_write(file, texts, count as usize, &mut written) }, written)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn readv(file: c_int, texts: *const Text, count: c_int) -> isize {
    let mut taken = 0;
    answer(unsafe { fd_read(file, texts, count as usize, &mut taken) }, taken)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn read(file: c_int, start: *mut u8, length: usize) -> isize {
    unsafe { readv(file, &Text { start, length }, 1) }
}

/// The C library names a clock by the address of its number.
#[unsafe(no_mangle)]
static _CLOCK_REALTIME: u32 = 0;
#[unsafe(no_mangle)]
static _CLOCK_MONOTONIC: u32 = 1;

#[repr(C)]
pub struct Time {
    seconds: i64,
    nanoseconds: i32,
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn clock_gettime(clock: *const u32, time: *mut Time) -> c_int {
    let mut now = 0;
    let error = unsafe { clock_time_get(*clock, 1, &mut now) };
    unsafe { *time = Time { seconds: (now / 1_000_000_000) as i64, nanoseconds: (now % 1_000_000_000) as i32 } };
    answer(error, 0) as c_int
}

/// The list of texts `NAME=value`, with a null at its end, which the first call asks the host for.
unsafe fn environment() -> *const *const c_char {
    static mut KNOWN: *const *const c_char = core::ptr::null();
    unsafe {
        if KNOWN.is_null() {
            let (mut count, mut size) = (0, 0);
            environ_sizes_get(&mut count, &mut size);
            let entries: *mut *const c_char = calloc(count + 1, size_of::<usize>()).cast();
            environ_get(entries, malloc(size).cast());
            KNOWN = entries;
        }
        KNOWN
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn getenv(name: *const c_char) -> *const c_char {
    unsafe {
        let length = strlen(name);
        let mut entry = environment();
        while !(*entry).is_null() {
            let text = *entry;
            if memcmp(text.cast(), name.cast(), length) == 0 && *text.add(length) == b'=' as c_char {
                return text.add(length + 1);
            }
            entry = entry.add(1);
        }
    }
    core::ptr::null()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn write(file: c_int, start: *const u8, length: usize) -> isize {
    unsafe { writev(file, &Text { start, length }, 1) }
}

/// As `abort` of the C library on WASI does it: a trap.
#[unsafe(no_mangle)]
pub extern "C" fn abort() -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn exit(code: c_int) -> ! {
    unsafe { proc_exit(code) }
}

/// For the text of a failed backtrace: the program has no current directory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn getcwd(_: *mut c_char, _: usize) -> *mut c_char {
    unsafe { errno = EINVAL };
    core::ptr::null_mut()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn strerror_r(_: c_int, text: *mut c_char, length: usize) -> c_int {
    if length > 0 {
        unsafe { *text = 0 };
    }
    0
}

/// The destructors of thread-local values run when a thread ends, which the only one of a program does not.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pthread_key_create(key: *mut u32, _: Option<unsafe extern "C" fn(*mut c_void)>) -> c_int {
    unsafe { *key = 1 };
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn pthread_key_delete(_: u32) -> c_int {
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn pthread_setspecific(_: u32, _: *const c_void) -> c_int {
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn memcmp(left: *const u8, right: *const u8, length: usize) -> c_int {
    let mut at = 0;
    unsafe {
        while at + 8 <= length && left.add(at).cast::<u64>().read_unaligned() == right.add(at).cast::<u64>().read_unaligned() {
            at += 8;
        }
        while at < length {
            let (a, b) = (*left.add(at), *right.add(at));
            if a != b {
                return a as c_int - b as c_int;
            }
            at += 1;
        }
    }
    0
}

macro_rules! mathematics {
    ($type:ty: $($name:ident($($argument:ident),+))+) => {
        $(
            #[unsafe(no_mangle)]
            pub extern "C" fn $name($($argument: $type),+) -> $type {
                libm::$name($($argument),+)
            }
        )+
    };
}
mathematics! { f64:
    sin(x) cos(x) tan(x) asin(x) acos(x) atan(x) atan2(y, x) sinh(x) cosh(x) tanh(x) asinh(x) acosh(x) atanh(x)
    exp(x) exp2(x) expm1(x) log(x) log2(x) log10(x) log1p(x) pow(x, y) cbrt(x) hypot(x, y) fma(x, y, z)
    tgamma(x) erf(x) erfc(x)
}
mathematics! { f32:
    sinf(x) cosf(x) tanf(x) asinf(x) acosf(x) atanf(x) atan2f(y, x) sinhf(x) coshf(x) tanhf(x) asinhf(x) acoshf(x)
    atanhf(x) expf(x) exp2f(x) expm1f(x) logf(x) log2f(x) log10f(x) log1pf(x) powf(x, y) cbrtf(x) hypotf(x, y)
    fmaf(x, y, z) tgammaf(x) erff(x) erfcf(x)
}

/// The product and whether it needs more than 128 bits. rustc's code for it is an instruction of LLVM.
#[unsafe(no_mangle)]
pub fn js2_multiply_u128(left: u128, right: u128) -> (u128, bool) {
    let (left_low, left_high) = (left as u64 as u128, left >> 64);
    let (right_low, right_high) = (right as u64 as u128, right >> 64);
    let crossed = (left_high * right_low).wrapping_add(left_low * right_high);
    let (product, carries) = (left_low * right_low).overflowing_add(crossed << 64);
    let overflows = (left_high != 0 && right_high != 0) || crossed >> 64 != 0 || carries;
    (product, overflows)
}

#[unsafe(no_mangle)]
pub fn js2_multiply_i128(left: i128, right: i128) -> (i128, bool) {
    let (size, overflows) = js2_multiply_u128(left.unsigned_abs(), right.unsigned_abs());
    let is_negative = (left < 0) != (right < 0);
    let largest = i128::MAX as u128 + is_negative as u128;
    let product = if is_negative { size.wrapping_neg() } else { size };
    (product as i128, overflows || size > largest)
}

#[unsafe(no_mangle)]
pub unsafe fn js2_same_bytes(left: *const u8, right: *const u8, size: usize) -> bool {
    unsafe { memcmp(left.cast(), right.cast(), size) == 0 }
}

/// As compiler-rt calculates it: its order of the products decides about the last bit.
macro_rules! power {
    ($name:ident, $float:ty) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name(mut base: $float, exponent: i32) -> $float {
            let mut left = exponent.unsigned_abs();
            let mut result = 1.0;
            loop {
                if left & 1 != 0 {
                    result *= base;
                }
                left /= 2;
                if left == 0 {
                    return if exponent < 0 { 1.0 / result } else { result };
                }
                base *= base;
            }
        }
    };
}
power!(powi, f64);
power!(powif, f32);
