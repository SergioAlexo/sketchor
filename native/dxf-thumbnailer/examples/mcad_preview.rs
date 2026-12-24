//! `cargo run --release --example mcad_preview -- file.ipt out.png`
use dxf_thumbnailer::mcad;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: mcad_preview <file.ipt|.sldprt|...> <out.png>");
        std::process::exit(2);
    }
    let Some(p) = mcad::preview(&args[1]) else {
        println!("{}: no preview", args[1]);
        std::process::exit(1);
    };
    let file = std::fs::File::create(&args[2]).expect("create output");
    let mut e = png::Encoder::new(file, p.size, p.size);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.write_header().unwrap().write_image_data(&p.rgba).unwrap();
    println!("{}: {}px", args[1], p.size);
}
