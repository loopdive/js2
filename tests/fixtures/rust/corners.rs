//! What is rare: functions that the back end of a compiler has to know, alignment, and jumps into a loop.
use std::any::type_name;
use std::pin::{Pin, pin};
use std::sync::atomic::*;
use std::task::{Context, Poll, Waker};

#[derive(PartialEq, Debug, Clone, Copy)]
struct K {
    id: [u8; 7],
    w: [u32; 4],
}
fn arrays_and_atomics() {
    let v = std::hint::black_box(3u8);
    println!("{} {}", [v, 2, 3] == [3, 2, 3], [v, 2, 3] != [3, 2, 3]);
    let k = K {
        id: [v; 7],
        w: [v as u32; 4],
    };
    let mut l = k;
    println!("{}", k == l);
    l.w[3] = 9;
    println!("{} {:?}", k == l, l);
    for x in [1.1f64, -3.7, 0.0, 1e200] {
        for n in [0, 1, 3, -2, 17, i32::MIN] {
            print!(
                "{:?} {:?} ",
                std::hint::black_box(x).powi(n),
                (std::hint::black_box(x) as f32).powi(n)
            );
        }
        println!();
    }
    let a = AtomicU8::new(0b1010_1010);
    println!("{} {}", a.fetch_nand(0x0f, Ordering::SeqCst), a.load(Ordering::SeqCst));
    let a = AtomicI32::new(12);
    println!("{} {}", a.fetch_nand(5, Ordering::SeqCst), a.load(Ordering::SeqCst));
    let mut buf = [0u8; 70];
    for (i, b) in buf.iter_mut().enumerate() {
        *b = i as u8;
    }
    let (p, m, s) = unsafe { buf.align_to::<u64>() };
    println!("{}", p.len() + m.len() * 8 + s.len());
}

fn floats_and_names() {
    let x = std::hint::black_box(0.7f32);
    let y = std::hint::black_box(0.7f64);
    println!(
        "{:?} {:?} {:?} {:?} {:?} {:?} {:?}",
        x.sin(),
        x.cos(),
        x.exp(),
        x.exp2(),
        x.ln(),
        x.log10(),
        x.log2()
    );
    println!(
        "{:?} {:?} {:?} {:?} {:?} {:?} {:?}",
        y.sin(),
        y.cos(),
        y.exp(),
        y.exp2(),
        y.ln(),
        y.log10(),
        y.log2()
    );
    println!(
        "{:?} {:?} {:?} {:?}",
        (x * 5.0).round(),
        (y * -5.0).round(),
        x.mul_add(2.0, 3.0),
        y.mul_add(2.0, 3.0)
    );
    println!("{} {}", type_name::<Vec<Option<u8>>>(), type_name::<&str>());
    println!("{} {}", unsafe { (y * 100.0).to_int_unchecked::<i64>() }, unsafe {
        (x * 100.0).to_int_unchecked::<u8>()
    });
    println!("{:?} {:?}", x.max(f32::NAN), y.clamp(0.0, 0.5));
    println!("{:?}", y.powf(1.5));
    println!("{:?} {:?}", x.rem_euclid(0.3), y % 0.3);
    println!("{:?}", 5u8.cmp(&std::hint::black_box(7)));
}

struct Tail<T: ?Sized> {
    _align: [u64; 0],
    tail: T,
}
trait Named {
    fn name(&self) -> &str;
}
impl Named for u8 {
    fn name(&self) -> &str {
        "u8"
    }
}

struct Twice(bool);
impl Future for Twice {
    type Output = u32;
    fn poll(mut self: Pin<&mut Self>, _: &mut Context) -> Poll<u32> {
        if self.0 {
            return Poll::Ready(3);
        }
        self.0 = true;
        Poll::Pending
    }
}
async fn sum(count: u32) -> u32 {
    let mut sum = 0;
    for i in 0..count {
        sum += i * Twice(false).await;
        if sum % 2 == 0 {
            sum += Twice(false).await;
        }
    }
    sum
}

#[repr(u128)]
#[derive(Clone, Copy)]
enum Wide {
    Small = 1,
    Large = 1 << 100,
}
#[repr(i128)]
enum Signed {
    Below = -1,
    Above = 1 << 64,
}
fn wide_discriminants() {
    for option in [Some(Wide::Small), Some(Wide::Large), None] {
        match std::hint::black_box(option) {
            Some(wide) => print!("{} ", wide as u128),
            None => print!("none "),
        }
    }
    for signed in [Signed::Below, Signed::Above] {
        print!("{} ", std::hint::black_box(signed) as i128);
    }
    println!();
}

fn main() {
    wide_discriminants();
    arrays_and_atomics();
    floats_and_names();
    let boxed: Box<Tail<dyn Named>> = Box::new(Tail { _align: [], tail: 1u8 });
    println!(
        "{} {} {}",
        size_of_val(&*boxed),
        align_of_val(&*boxed),
        boxed.tail.name()
    );
    let mut task = pin!(sum(std::hint::black_box(6)));
    let mut context = Context::from_waker(Waker::noop());
    let mut polls = 0;
    loop {
        polls += 1;
        if let Poll::Ready(sum) = task.as_mut().poll(&mut context) {
            println!("{sum} {polls}");
            break;
        }
    }
}
