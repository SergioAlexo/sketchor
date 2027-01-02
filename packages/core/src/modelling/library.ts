import { parseScript, type FeatureScript } from "./script";

/**
 * The features Sketchor comes with, written in the feature script. A saved feature names its type and its inputs, never the
 * script, so a script may be rewritten as long as the same inputs go on giving the same part: a new input needs a default that
 * means "as before", and a default is never changed.
 */

const EXTRUDE = `
feature "Extrude" (
  regions: regions,
  result: choice("add", "remove", "intersect", "new") = "add",
  end: choice("blind", "all", "next", "face", "part", "corner") = "blind",
  depth: length when end == "blind",
  face: face when end == "face" or end == "part",
  corner: corner when end == "corner",
  symmetric: yesno = no when end == "blind" or end == "all",
  flip: yesno = no when end != "corner",
) {
  way = 1
  if flip { way = -1 }
  tool = nothing
  for piece in sketches(regions) {
    if end == "blind" {
      if abs(depth) < 0.0001 mm or abs(depth) > 1000000 mm {
        fail "The depth must be a number other than zero."
      }
      if symmetric {
        body = extrude(piece, from: -depth / 2, to: depth / 2)
      } else {
        body = extrude(piece, from: 0 mm, to: depth * way)
      }
    } else if end == "all" {
      ahead = reach(piece, way)
      behind = 0 mm
      if symmetric { behind = reach(piece, -way) }
      if ahead + behind < 0.0001 mm {
        fail "There is no part in that direction from the sketch."
      }
      # A cut goes a little further than the part, so that no skin is left.
      if result == "remove" {
        if ahead > 0 { ahead = ahead + 1 mm }
        if behind > 0 { behind = behind + 1 mm }
      }
      body = extrude(piece, from: -behind * way, to: ahead * way)
    } else if end == "corner" {
      height = distance(piece, corner)
      if abs(height) < 0.0001 mm {
        fail "That corner lies in the plane of the sketch."
      }
      body = extrude(piece, from: 0 mm, to: height)
    } else {
      body = upto(piece, way: way, stop: end, face: face, inside: result == "remove" or result == "intersect")
    }
    tool = join(tool, body)
  }
  combine(tool, result)
}
`;

const SOURCES: Record<string, string> = { extrude: EXTRUDE };
const parsed = new Map<string, FeatureScript>();

/** The script of a feature type, or null for one this version does not know. */
export function featureScript(type: string): FeatureScript | null {
  if (!Object.hasOwn(SOURCES, type)) return null;
  let script = parsed.get(type);
  if (!script) parsed.set(type, (script = parseScript(SOURCES[type])));
  return script;
}
