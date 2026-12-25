//! 3MF: the thumbnail the slicer or CAD program saved in the package, else its
//! mesh. The mesh reader mirrors `parse3mf` in `packages/core/src/mesh/parse2.ts`
//! (root part from `_rels`, components, `p:path` parts, build transforms,
//! non-model objects left out, `basematerials`/`colorgroup` colours) with one
//! colour per triangle and without textures, lattices or slices.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek};

use crate::image::{find_png, square, Preview, STAGE};
use crate::raster::{Mesh, Rgb, Tri, MAX_TRIANGLES, PART, UNCOLOURED};
use crate::zip::{normal, Zip};

const MAX_RELS: usize = 1024 * 1024;
const MAX_PICTURE: usize = 32 * 1024 * 1024;
const MAX_PICTURE_SIDE: u32 = 4096;
/// All `.model` parts together, inflated.
const MAX_XML: usize = 160 * 1024 * 1024;
const MAX_PARTS: usize = 256;
const MAX_DEPTH: usize = 16;
/// Component visits: nested components can multiply without a single triangle.
const MAX_VISITS: usize = 50_000;

/// The package's own thumbnail (PNG; a JPEG one is not decoded).
pub fn embedded<R: Read + Seek>(file: R) -> Option<Preview> {
    let mut zip = Zip::open(file)?;
    let mut names = targets(&mut zip, "/metadata/thumbnail");
    names.extend(["metadata/thumbnail.png".into(), "metadata/plate_1.png".into()]);
    names.iter().take(8).find_map(|name| {
        let bytes = zip.read(name, MAX_PICTURE)?;
        // Slicers save them with a transparent background, so they go on the 3D stage.
        let picture = find_png(&bytes, STAGE)?;
        let blank = picture.2.chunks_exact(4).all(|p| p == &picture.2[..4]);
        (!blank && picture.0.max(picture.1) <= MAX_PICTURE_SIDE).then(|| square(picture, STAGE))
    })
}

/// Package-level relationship targets whose type ends in `kind`.
fn targets<R: Read + Seek>(zip: &mut Zip<R>, kind: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(rels) = zip.read("_rels/.rels", MAX_RELS) {
        for tag in Tags(&rels) {
            if tag.name == b"Relationship" && tag.attr("Type").is_some_and(|t| t.to_ascii_lowercase().ends_with(kind)) {
                out.extend(tag.attr("Target").map(normal));
            }
        }
    }
    out
}

/* ---------------------------------- XML ---------------------------------- */

/// Start and end tags of a document, nothing else. Entities are never expanded.
struct Tags<'a>(&'a [u8]);

struct Tag<'a> {
    /// Without the namespace prefix.
    name: &'a [u8],
    attrs: &'a [u8],
    close: bool,
}

fn bare(name: &[u8]) -> &[u8] {
    &name[name.iter().rposition(|c| *c == b':').map_or(0, |i| i + 1)..]
}

impl<'a> Iterator for Tags<'a> {
    type Item = Tag<'a>;
    fn next(&mut self) -> Option<Tag<'a>> {
        loop {
            let open = self.0.iter().position(|c| *c == b'<')?;
            let s = &self.0[open + 1..];
            if s.starts_with(b"!--") {
                self.0 = &s[s.windows(3).position(|w| w == b"-->")? + 3..];
                continue;
            }
            let end = s.iter().position(|c| *c == b'>')?;
            self.0 = &s[end + 1..];
            let close = s[0] == b'/';
            let body = &s[close as usize..end];
            let name_end = body.iter().position(|c| c.is_ascii_whitespace() || *c == b'/').unwrap_or(body.len());
            return Some(Tag { name: bare(&body[..name_end]), attrs: &body[name_end..], close });
        }
    }
}

impl<'a> Tag<'a> {
    /// An attribute's text by name, any namespace prefix.
    fn attr(&self, want: &str) -> Option<&'a str> {
        let mut s = self.attrs;
        loop {
            let eq = s.iter().position(|c| *c == b'=')?;
            let name = s[..eq].trim_ascii();
            let name = &name[name.iter().rposition(|c| c.is_ascii_whitespace()).map_or(0, |i| i + 1)..];
            let rest = s[eq + 1..].trim_ascii_start();
            let quote = *rest.first().filter(|q| matches!(q, b'"' | b'\''))?;
            let len = rest[1..].iter().position(|c| *c == quote)?;
            if bare(name) == want.as_bytes() {
                return std::str::from_utf8(&rest[1..1 + len]).ok();
            }
            s = &rest[len + 2..];
        }
    }
    fn num<T: std::str::FromStr>(&self, want: &str) -> Option<T> {
        self.attr(want)?.trim().parse().ok()
    }
}

/* ---------------------------------- mesh --------------------------------- */

/// Row-vector affine: three axes, then the origin, as 3MF writes it.
type Affine = [f64; 12];
const IDENTITY: Affine = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];

fn affine(s: Option<&str>) -> Affine {
    let v: Vec<f64> = s.unwrap_or("").split_whitespace().filter_map(|w| w.parse().ok()).collect();
    <Affine>::try_from(v).ok().filter(|m| m.iter().all(|v| v.is_finite())).unwrap_or(IDENTITY)
}

fn apply(m: &Affine, p: [f64; 3], w: f64) -> [f64; 3] {
    std::array::from_fn(|k| p[0] * m[k] + p[1] * m[3 + k] + p[2] * m[6 + k] + w * m[9 + k])
}

/// `inner` first, then `outer`.
fn compose(inner: &Affine, outer: &Affine) -> Affine {
    let mut out = [0.0; 12];
    for r in 0..4 {
        let row = apply(outer, [inner[r * 3], inner[r * 3 + 1], inner[r * 3 + 2]], (r == 3) as u8 as f64);
        out[r * 3..r * 3 + 3].copy_from_slice(&row);
    }
    out
}

/// `(part path, object or group id)`.
type Key = (String, String);

#[derive(Default)]
struct Object {
    vertices: Vec<[f32; 3]>,
    triangles: Vec<([u32; 3], Option<Rgb>)>,
    components: Vec<(Key, Affine)>,
    colour: Option<Rgb>,
    group: Option<String>,
    not_model: bool,
}

pub struct Package {
    objects: HashMap<Key, Object>,
    /// What the build places: every object with a mesh, and where.
    placed: Vec<(Key, Affine)>,
}

fn hex(s: &str) -> Option<Rgb> {
    let v = u32::from_str_radix(s.trim().trim_start_matches('#').get(..6)?, 16).ok()?;
    Some([(v >> 16) as u8, (v >> 8) as u8, v as u8])
}

/// The package's build as triangles; None when it has none or is past a limit.
pub fn mesh<R: Read + Seek>(file: R) -> Option<Package> {
    let mut zip = Zip::open(file)?;
    let mut roots = targets(&mut zip, "/3dmodel");
    roots.push("3d/3dmodel.model".into());
    roots.extend(zip.names().find(|n| n.ends_with(".model")).map(String::from));
    let root = roots.into_iter().find(|r| zip.names().any(|n| n == r))?;

    let mut objects: HashMap<Key, Object> = HashMap::new();
    let mut items: Vec<(Key, Affine)> = Vec::new();
    let mut budget = MAX_XML;
    let mut elements = 0usize;
    let mut seen: HashSet<String> = HashSet::from([root.clone()]);
    let mut queue = vec![root.clone()];
    while let Some(path) = queue.pop() {
        let Some(xml) = zip.read(&path, budget) else {
            if path == root {
                return None;
            }
            continue;
        };
        budget -= xml.len();
        let mut groups: HashMap<String, Vec<Option<Rgb>>> = HashMap::new();
        let mut group: Option<String> = None;
        let mut current: Option<(Key, Object)> = None;
        for tag in Tags(&xml) {
            let done = tag.attrs.ends_with(b"/");
            match tag.name {
                b"basematerials" | b"colorgroup" => {
                    group = if tag.close { None } else { tag.attr("id").map(String::from) };
                    if let Some(id) = &group {
                        groups.insert(id.clone(), Vec::new());
                    }
                }
                b"base" | b"color" if !tag.close => {
                    let colour = tag.attr(if tag.name == b"base" { "displaycolor" } else { "color" }).and_then(hex);
                    if let Some(g) = group.as_ref().and_then(|id| groups.get_mut(id)) {
                        g.push(colour);
                    }
                }
                b"object" => {
                    if let Some((key, o)) = current.take() {
                        objects.insert(key, o);
                    }
                    if !tag.close {
                        let group = tag.attr("pid").map(String::from);
                        let colour = group.as_ref().and_then(|g| *groups.get(g)?.get(tag.num::<usize>("pindex")?)?);
                        let not_model = tag.attr("type").is_some_and(|t| !t.eq_ignore_ascii_case("model"));
                        let o = Object { colour, group, not_model, ..Default::default() };
                        let key = (path.clone(), tag.attr("id").unwrap_or("").to_string());
                        if done {
                            objects.insert(key, o);
                        } else {
                            current = Some((key, o));
                        }
                    }
                }
                b"vertex" => {
                    if let Some((_, o)) = &mut current {
                        let c = |n| tag.num::<f32>(n).unwrap_or(f32::NAN);
                        o.vertices.push([c("x"), c("y"), c("z")]);
                    }
                }
                b"triangle" => {
                    if let Some((_, o)) = &mut current {
                        elements += 1;
                        if elements > MAX_TRIANGLES {
                            return None;
                        }
                        if let (Some(a), Some(b), Some(c)) = (tag.num("v1"), tag.num("v2"), tag.num("v3")) {
                            let colour = tag.num::<usize>("p1").and_then(|i| {
                                let g = tag.attr("pid").or(o.group.as_deref())?;
                                *groups.get(g)?.get(i)?
                            });
                            o.triangles.push(([a, b, c], colour));
                        }
                    }
                }
                b"component" | b"item" if !tag.close => {
                    let part = tag.attr("path").map_or_else(|| path.clone(), normal);
                    if seen.len() < MAX_PARTS && seen.insert(part.clone()) {
                        queue.push(part.clone());
                    }
                    let use_of = ((part, tag.attr("objectid").unwrap_or("").to_string()), affine(tag.attr("transform")));
                    if tag.name == b"item" {
                        if path == root {
                            items.push(use_of);
                        }
                    } else if let Some((_, o)) = &mut current {
                        o.components.push(use_of);
                    }
                }
                _ => {}
            }
        }
    }

    if items.is_empty() {
        let mut keys: Vec<Key> = objects.keys().filter(|k| k.0 == root).cloned().collect();
        keys.sort();
        items = keys.into_iter().map(|k| (k, IDENTITY)).collect();
    }
    let mut placed = Vec::new();
    let mut todo: Vec<(Key, Affine, usize)> = items.into_iter().map(|(k, m)| (k, m, 0)).collect();
    let (mut visits, mut total) = (0usize, 0usize);
    while let Some((key, m, depth)) = todo.pop() {
        visits += 1;
        let Some(o) = objects.get(&key).filter(|o| !o.not_model) else { continue };
        if depth < MAX_DEPTH {
            todo.extend(o.components.iter().map(|(k, inner)| (k.clone(), compose(inner, &m), depth + 1)));
        }
        total += o.triangles.len();
        if visits + todo.len() > MAX_VISITS || total > MAX_TRIANGLES {
            return None;
        }
        if !o.triangles.is_empty() {
            placed.push((key, m));
        }
    }
    (!placed.is_empty()).then_some(Package { objects, placed })
}

impl Mesh for Package {
    fn each(&self, f: &mut dyn FnMut(Tri, Rgb)) {
        for (key, m) in &self.placed {
            let o = &self.objects[key];
            let plain = o.colour.unwrap_or(if o.triangles.iter().any(|t| t.1.is_some()) { UNCOLOURED } else { PART });
            for (corners, colour) in &o.triangles {
                let at = |i: u32| o.vertices.get(i as usize).map(|v| apply(m, v.map(f64::from), 1.0).map(|c| c as f32));
                if let [Some(a), Some(b), Some(c)] = corners.map(at) {
                    f([a, b, c], colour.unwrap_or(plain));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::{render, tests::cube, tests::Soup};
    use crate::zip::tests::pack;
    use std::io::Cursor;

    const RELS: &str = r#"<Relationships><Relationship Target="/3D/main.model" Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
        <Relationship Target='/Metadata/cover.png' Id='t' Type='http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail'/></Relationships>"#;

    fn object(id: &str, attrs: &str, tri: &str, size: f32) -> String {
        let mut s = format!("<object id=\"{id}\" {attrs}><mesh><vertices>");
        let tris = cube(size, size, size);
        tris.iter().flatten().for_each(|v| s += &format!("<vertex x=\"{}\" y='{}' z=\"{}\" />", v[0], v[1], v[2]));
        s += "</vertices><triangles>";
        (0..tris.len()).for_each(|i| s += &format!("<triangle v1=\"{}\" v2=\"{}\" v3=\"{}\" {tri}/>", i * 3, i * 3 + 1, i * 3 + 2));
        s + "</triangles></mesh></object>"
    }

    fn model(resources: &str, build: &str) -> String {
        format!("<?xml version=\"1.0\"?><model unit=\"millimeter\"><!-- <object id=\"9\"> --><resources>{resources}</resources><build>{build}</build></model>")
    }

    fn all(files: &[(&str, &[u8])]) -> Option<Vec<(Tri, Rgb)>> {
        let mut out = Vec::new();
        mesh(Cursor::new(pack(files, false)))?.each(&mut |t, c| out.push((t, c)));
        Some(out)
    }

    fn png(px: [u8; 4], w: u32, h: u32) -> Vec<u8> {
        let mut out = Vec::new();
        let mut e = png::Encoder::new(&mut out, w, h);
        e.set_color(png::ColorType::Rgba);
        e.set_depth(png::BitDepth::Eight);
        let mut data = px.repeat((w * h) as usize);
        data[..4].copy_from_slice(&[0; 4]);
        e.write_header().unwrap().write_image_data(&data).unwrap();
        out
    }

    #[test]
    fn the_saved_thumbnail_is_used_on_the_stage_colour() {
        let picture = png([255, 0, 0, 255], 4, 2);
        let p = embedded(Cursor::new(pack(&[("_rels/.rels", RELS.as_bytes()), ("Metadata/cover.png", &picture)], false))).unwrap();
        assert_eq!(p.size, 4);
        // Padding, the transparent pixel, then the picture.
        assert_eq!(&p.rgba[..3], &STAGE);
        assert_eq!(&p.rgba[16..19], &STAGE);
        assert_eq!(&p.rgba[20..24], &[255, 0, 0, 255]);
        // Bambu Studio's name, without a relationship.
        assert!(embedded(Cursor::new(pack(&[("Metadata/plate_1.png", &picture)], false))).is_some());
        // An empty picture falls through to the mesh.
        assert!(embedded(Cursor::new(pack(&[("Metadata/thumbnail.png", &png([0; 4], 2, 2))], false))).is_none());
        assert!(embedded(Cursor::new(pack(&[("Metadata/thumbnail.png", b"\xff\xd8\xff jpeg")], false))).is_none());
    }

    #[test]
    fn a_mesh_draws_like_the_same_stl() {
        let xml = model(&object("1", "", "", 10.0), "<item objectid=\"1\"/>");
        let p = render(&mesh(Cursor::new(pack(&[("_rels/.rels", RELS.as_bytes()), ("3D/main.model", xml.as_bytes())], true))).unwrap(), 64).unwrap();
        assert_eq!(p.rgba, render(&Soup(cube(10.0, 10.0, 10.0)), 64).unwrap().rgba);
    }

    #[test]
    fn components_in_other_parts_are_placed_and_support_is_left_out() {
        let other = model(&object("5", "", "", 1.0), "<item objectid=\"5\"/>");
        let root = model(
            &format!("{}<object id=\"2\"><components><component p:path=\"/3D/other.model\" objectid=\"5\" transform=\"2 0 0 0 2 0 0 0 2 10 0 0\"/></components></object>", object("3", "type=\"support\"", "", 99.0)),
            "<item objectid=\"2\" transform=\"0 1 0 -1 0 0 0 0 1 0 0 5\"/><item objectid=\"3\"/>",
        );
        let t = all(&[("3D/3dmodel.model", root.as_bytes()), ("3D/other.model", other.as_bytes())]).unwrap();
        assert_eq!(t.len(), 12);
        // Scaled and moved along X by the component, then turned and lifted by the item.
        let corner = t.iter().flat_map(|t| t.0).fold([f32::MIN; 3], |m, v| std::array::from_fn(|k| m[k].max(v[k])));
        assert_eq!(corner, [0.0, 12.0, 7.0]);
    }

    #[test]
    fn colours_come_from_the_triangle_then_the_object() {
        let groups = "<basematerials id=\"7\"><base name=\"r\" displaycolor=\"#FF0000FF\"/></basematerials><m:colorgroup id=\"8\"><m:color color=\"#00ff00\"/></m:colorgroup>";
        let file = |attrs: &str, tri: &str| {
            let xml = model(&(groups.to_string() + &object("1", attrs, tri, 1.0)), "<item objectid=\"1\"/>");
            all(&[("3D/3dmodel.model", xml.as_bytes())]).unwrap()[0].1
        };
        assert_eq!(file("", ""), PART);
        assert_eq!(file("pid=\"7\" pindex=\"0\"", ""), [255, 0, 0]);
        assert_eq!(file("pid=\"7\" pindex=\"0\"", "pid=\"8\" p1=\"0\""), [0, 255, 0]);
        assert_eq!(file("pid=\"7\" pindex=\"99\"", "p1=\"99\""), PART);
    }

    #[test]
    fn recursion_and_multiplication_end() {
        // Itself as a component, and a tower that would be 10^16 cubes.
        let own = "<object id=\"1\"><components><component objectid=\"1\"/><component objectid=\"1\"/></components></object>";
        assert!(all(&[("a.model", model(own, "<item objectid=\"1\"/>").as_bytes())]).is_none());
        let mut tower = object("0", "", "", 1.0);
        for i in 1..=16 {
            tower += &format!("<object id=\"{i}\"><components>{}</components></object>", format!("<component objectid=\"{}\"/>", i - 1).repeat(10));
        }
        assert!(all(&[("a.model", model(&tower, "<item objectid=\"16\"/>").as_bytes())]).is_none());
    }

    #[test]
    fn malformed_packages_never_panic() {
        let xml = model(&object("1", "pid=\"1\"", "p1=\"-1\"", 1.0), "<item objectid=\"1\" transform=\"1 2 nan\"/>");
        for cut in 0..xml.len() {
            let _ = all(&[("a.model", &xml.as_bytes()[..cut])]);
        }
        for bad in ["<", "</", "<>", "< =", "<a b", "<object", "<object id=\"", "<!--", "<triangle v1=\"1\"/>", "<vertex x=/>", "<object><vertex/><triangle v1=\"4294967295\" v2=\"0\" v3=\"0\"/>"] {
            let _ = all(&[("a.model", bad.as_bytes())]).map(|t| t.len());
        }
        assert!(mesh(Cursor::new(b"PK junk")).is_none() && embedded(Cursor::new(b"")).is_none());
    }
}
