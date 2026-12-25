//! Writes the picture a thumbnailer would get for a file:
//! `cargo run --release --example preview -- file.stl|.3mf|.3dm|.eps|.ipt|... out.png [size]`
fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: preview <file> <out.png> [size]");
        std::process::exit(2);
    }
    let size = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(256);
    let start = std::time::Instant::now();
    let (from, p) = match file_preview::embedded(&args[1]) {
        Some(p) => ("saved picture", Some(p)),
        None => ("rendered", file_preview::rendered(&args[1], size)),
    };
    let Some(p) = p else {
        println!("{}: no preview", args[1]);
        std::process::exit(1);
    };
    println!("{}: {from}, {}px, {:?}", args[1], p.size, start.elapsed());
    let mut e = png::Encoder::new(std::fs::File::create(&args[2]).expect("create output"), p.size, p.size);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.write_header().unwrap().write_image_data(&p.rgba).unwrap();
}
