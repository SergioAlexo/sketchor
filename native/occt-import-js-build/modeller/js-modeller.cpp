// Solid modelling for Sketchor: extrude closed profiles, join / cut / intersect solids, hand back triangles, STEP text
// and where every face came from. Copied into the occt-import-js sources by patch_importer.py.
//
// Shapes stay inside the module under a number; JavaScript never sees a shape. Every call returns a plain object with
// either its result or `error`, and never throws.
#ifdef EMSCRIPTEN

#include "importer-utils.hpp"

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GProp_GProps.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Interface_Static.hxx>
#include <STEPControl_Writer.hxx>
#include <ShapeFix_Face.hxx>
#include <Standard_Failure.hxx>
#include <StepData_Protocol.hxx>
#include <StepData_StepModel.hxx>
#include <StepData_StepWriter.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_DataMapOfShapeInteger.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopTools_MapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Vertex.hxx>
#include <XSControl_WorkSession.hxx>
#include <gp_Ax2.hxx>
#include <gp_Ax3.hxx>
#include <gp_Circ.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Pln.hxx>

#include <emscripten/bind.h>

#include <algorithm>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>

using emscripten::val;

namespace
{

// Where faces came from. One face can have several origins once coplanar neighbours are merged.
class FaceNames
{
public:
    void Add (const TopoDS_Shape& face, const std::string& name)
    {
        Slot (face).insert (name);
    }

    void Add (const TopoDS_Shape& face, const std::set<std::string>& more)
    {
        Slot (face).insert (more.begin (), more.end ());
    }

    std::set<std::string> Of (const TopoDS_Shape& face) const
    {
        return index.IsBound (face) ? names[index.Find (face)] : std::set<std::string> ();
    }

private:
    std::set<std::string>& Slot (const TopoDS_Shape& face)
    {
        if (!index.IsBound (face)) {
            index.Bind (face, (Standard_Integer) names.size ());
            names.push_back (std::set<std::string> ());
        }
        return names[index.Find (face)];
    }

    TopTools_DataMapOfShapeInteger index;
    std::vector<std::set<std::string>> names;
};

struct Body
{
    TopoDS_Shape shape;
    FaceNames names;
};

std::map<int, Body> bodies;
int nextBody = 1;

int Keep (const Body& body)
{
    bodies[nextBody] = body;
    return nextBody++;
}

const Body& Find (int id)
{
    std::map<int, Body>::const_iterator it = bodies.find (id);
    if (it == bodies.end ()) {
        throw std::runtime_error ("there is no such body");
    }
    return it->second;
}

val Guard (const std::function<val ()>& work)
{
    std::string message;
    try {
        return work ();
    } catch (const Standard_Failure& failure) {
        message = failure.GetMessageString ();
        if (message.empty ()) {
            message = failure.DynamicType ()->Name ();
        }
    } catch (const std::exception& failure) {
        message = failure.what ();
    } catch (...) {
        message = "unknown error";
    }
    val result = val::object ();
    result.set ("error", message);
    return result;
}

std::vector<double> Numbers (const val& array)
{
    return emscripten::vecFromJSArray<double> (array);
}

// The drawing plane: origin, x direction and normal in space (nine numbers).
gp_Ax3 FrameOf (const val& frame)
{
    std::vector<double> n = Numbers (frame);
    if (n.size () != 9) {
        throw std::runtime_error ("a plane needs nine numbers");
    }
    return gp_Ax3 (gp_Pnt (n[0], n[1], n[2]), gp_Dir (n[6], n[7], n[8]), gp_Dir (n[3], n[4], n[5]));
}

class Plane
{
public:
    explicit Plane (const gp_Ax3& axes) :
        axes (axes)
    {
    }

    gp_Pnt At (double x, double y) const
    {
        return gp_Pnt (axes.Location ().XYZ () + axes.XDirection ().XYZ () * x + axes.YDirection ().XYZ () * y);
    }

    const gp_Ax3 axes;
};

TopoDS_Edge EdgeOf (const val& curve, const Plane& plane)
{
    std::string kind = curve["kind"].as<std::string> ();
    std::vector<double> p = Numbers (curve["p"]);
    if (kind == "line" && p.size () == 4) {
        return BRepBuilderAPI_MakeEdge (plane.At (p[0], p[1]), plane.At (p[2], p[3]));
    }
    if (kind == "arc" && p.size () == 6) {
        GC_MakeArcOfCircle arc (plane.At (p[0], p[1]), plane.At (p[2], p[3]), plane.At (p[4], p[5]));
        if (!arc.IsDone ()) {
            throw std::runtime_error ("an arc's three points lie on a line");
        }
        return BRepBuilderAPI_MakeEdge (arc.Value ());
    }
    if (kind == "circle" && p.size () == 3) {
        return BRepBuilderAPI_MakeEdge (gp_Circ (gp_Ax2 (plane.At (p[0], p[1]), plane.axes.Direction (), plane.axes.XDirection ()), p[2]));
    }
    if (kind == "spline" && p.size () >= 4) {
        int degree = curve["degree"].as<int> ();
        std::vector<double> knots = Numbers (curve["knots"]);
        std::vector<double> mults = Numbers (curve["mults"]);
        std::vector<double> weights = Numbers (curve["weights"]);
        int count = (int) p.size () / 2;
        if ((int) weights.size () != count || knots.size () != mults.size () || knots.size () < 2) {
            throw std::runtime_error ("a spline's numbers do not fit together");
        }
        TColgp_Array1OfPnt poles (1, count);
        TColStd_Array1OfReal w (1, count);
        for (int i = 0; i < count; i++) {
            poles.SetValue (i + 1, plane.At (p[2 * i], p[2 * i + 1]));
            w.SetValue (i + 1, weights[i]);
        }
        TColStd_Array1OfReal k (1, (int) knots.size ());
        TColStd_Array1OfInteger m (1, (int) knots.size ());
        for (size_t i = 0; i < knots.size (); i++) {
            k.SetValue ((int) i + 1, knots[i]);
            m.SetValue ((int) i + 1, (int) mults[i]);
        }
        return BRepBuilderAPI_MakeEdge (Handle (Geom_BSplineCurve) (new Geom_BSplineCurve (poles, w, k, m, degree)));
    }
    throw std::runtime_error ("unknown curve: " + kind);
}

// A solid from closed loops. `regions`: [[outer, hole, hole...]...], a loop being curves in order, end to end.
val Extrude (const val& spec)
{
    return Guard ([&] () -> val {
        Plane plane (FrameOf (spec["frame"]));
        std::string name = spec["name"].as<std::string> ();
        double from = spec["from"].as<double> ();
        double to = spec["to"].as<double> ();
        if (!(to - from > Precision::Confusion ())) {
            throw std::runtime_error ("the extrude has no height");
        }
        gp_Vec up (plane.axes.Direction ());
        gp_Trsf lift;
        lift.SetTranslation (up * from);
        // One location for everything: two made from the same numbers do not count as equal when faces are looked up.
        const TopLoc_Location start (lift);

        Body body;
        BRep_Builder builder;
        TopoDS_Compound all;
        builder.MakeCompound (all);
        int solids = 0;

        val regions = spec["regions"];
        int regionCount = regions["length"].as<int> ();
        for (int r = 0; r < regionCount; r++) {
            val loops = regions[r];
            int loopCount = loops["length"].as<int> ();
            std::vector<std::pair<TopoDS_Shape, std::string>> sides;
            std::vector<TopoDS_Wire> wires;
            for (int l = 0; l < loopCount; l++) {
                val curves = loops[l];
                int curveCount = curves["length"].as<int> ();
                BRepBuilderAPI_MakeWire wire;
                for (int c = 0; c < curveCount; c++) {
                    val curve = curves[c];
                    wire.Add (EdgeOf (curve, plane));
                    if (!wire.IsDone ()) {
                        throw std::runtime_error ("a loop is not connected");
                    }
                    sides.push_back (std::make_pair (wire.Edge (), name + "/side/" + curve["name"].as<std::string> ()));
                }
                if (!wire.Wire ().Closed ()) {
                    throw std::runtime_error ("a loop is not closed");
                }
                wires.push_back (wire.Wire ());
            }
            if (wires.empty ()) {
                continue;
            }
            BRepBuilderAPI_MakeFace face (gp_Pln (plane.axes), wires[0], Standard_True);
            for (size_t w = 1; w < wires.size (); w++) {
                face.Add (wires[w]);
            }
            if (!face.IsDone ()) {
                throw std::runtime_error ("a region does not make a face");
            }
            // Turns holes the right way round whichever way they were drawn; edges stay the same objects.
            ShapeFix_Face fix (face.Face ());
            fix.FixOrientation ();
            TopoDS_Face region = fix.Face ();

            BRepPrimAPI_MakePrism prism (region.Moved (start), up * (to - from));
            for (const std::pair<TopoDS_Shape, std::string>& side : sides) {
                const TopTools_ListOfShape& made = prism.Generated (side.first.Moved (start));
                for (TopTools_ListIteratorOfListOfShape it (made); it.More (); it.Next ()) {
                    body.names.Add (it.Value (), side.second);
                }
            }
            for (TopExp_Explorer ex (prism.FirstShape (), TopAbs_FACE); ex.More (); ex.Next ()) {
                body.names.Add (ex.Current (), name + "/start");
            }
            for (TopExp_Explorer ex (prism.LastShape (), TopAbs_FACE); ex.More (); ex.Next ()) {
                body.names.Add (ex.Current (), name + "/end");
            }
            for (TopExp_Explorer ex (prism.Shape (), TopAbs_SOLID); ex.More (); ex.Next ()) {
                builder.Add (all, ex.Current ());
                solids++;
            }
        }
        if (solids == 0) {
            throw std::runtime_error ("there is nothing to extrude");
        }
        body.shape = all;
        val result = val::object ();
        result.set ("id", Keep (body));
        return result;
    });
}

typedef std::vector<TopoDS_Shape> Solids;

Solids SolidsOf (const TopoDS_Shape& shape)
{
    Solids solids;
    for (TopExp_Explorer ex (shape, TopAbs_SOLID); ex.More (); ex.Next ()) {
        solids.push_back (ex.Current ());
    }
    return solids;
}

TopTools_ListOfShape ListOf (const Solids& solids)
{
    TopTools_ListOfShape list;
    for (const TopoDS_Shape& solid : solids) {
        list.Append (solid);
    }
    return list;
}

// Collects solids into one body, and the names of their faces from the operations that made them.
class Assembly
{
public:
    Assembly ()
    {
        builder.MakeCompound (all);
    }

    void Add (const TopoDS_Shape& solid)
    {
        builder.Add (all, solid);
        for (TopExp_Explorer ex (solid, TopAbs_FACE); ex.More (); ex.Next ()) {
            present.Add (ex.Current ());
        }
    }

    // Names faces of `input` and what the operation made of them, as far as they are in the body.
    void Carry (const FaceNames& from, const TopoDS_Shape& input, BRepBuilderAPI_MakeShape* api)
    {
        for (TopExp_Explorer ex (input, TopAbs_FACE); ex.More (); ex.Next ()) {
            Name (ex.Current (), from.Of (ex.Current ()), api);
        }
    }

    void Name (const TopoDS_Shape& face, const std::set<std::string>& names, BRepBuilderAPI_MakeShape* api)
    {
        if (present.Contains (face)) {
            body.names.Add (face, names);
        }
        if (api == nullptr) {
            return;
        }
        const TopTools_ListOfShape& now = api->Modified (face);
        for (TopTools_ListIteratorOfListOfShape it (now); it.More (); it.Next ()) {
            if (present.Contains (it.Value ())) {
                body.names.Add (it.Value (), names);
            }
        }
    }

    bool IsEmpty () const
    {
        return present.IsEmpty ();
    }

    val Result ()
    {
        if (IsEmpty ()) {
            throw std::runtime_error ("nothing is left");
        }
        body.shape = all;
        val result = val::object ();
        result.set ("id", Keep (body));
        return result;
    }

private:
    Body body;
    BRep_Builder builder;
    TopoDS_Compound all;
    TopTools_MapOfShape present;
};

bool Touch (const TopoDS_Shape& a, const TopoDS_Shape& b)
{
    Bnd_Box first, second;
    BRepBndLib::Add (a, first, Standard_False);
    BRepBndLib::Add (b, second, Standard_False);
    if (first.IsOut (second)) {
        return false;
    }
    BRepExtrema_DistShapeShape distance (a, b);
    return distance.IsDone () && distance.Value () < 1e-6;
}

void Run (BRepAlgoAPI_BooleanOperation& api, const Solids& arguments, const Solids& tools)
{
    api.SetArguments (ListOf (arguments));
    api.SetTools (ListOf (tools));
    api.SetNonDestructive (Standard_True);
    api.Build ();
    if (api.HasErrors ()) {
        throw std::runtime_error ("the solids could not be combined");
    }
}

// Joins `b` to the solids of `a` it touches. Solids of `a` that merely lie against each other are separate parts and stay so.
void Join (const Body& a, const Body& b, Assembly& out)
{
    Solids first = SolidsOf (a.shape);
    Solids second = SolidsOf (b.shape);
    std::vector<int> group (first.size () + second.size ());
    for (size_t i = 0; i < group.size (); i++) {
        group[i] = first.size () < 2 ? 0 : (int) i;
    }
    if (first.size () > 1) {
        for (size_t i = 0; i < first.size (); i++) {
            for (size_t j = 0; j < second.size (); j++) {
                int from = group[first.size () + j], to = group[i];
                if (from != to && Touch (first[i], second[j])) {
                    std::replace (group.begin (), group.end (), from, to);
                }
            }
        }
    }
    for (int g : std::set<int> (group.begin (), group.end ())) {
        Solids arguments, tools;
        for (size_t i = 0; i < group.size (); i++) {
            if (group[i] == g) {
                (i < first.size () ? arguments : tools).push_back (i < first.size () ? first[i] : second[i - first.size ()]);
            }
        }
        if (arguments.empty () || tools.empty ()) {
            for (const TopoDS_Shape& solid : arguments.empty () ? tools : arguments) {
                out.Add (solid);
                out.Carry (arguments.empty () ? b.names : a.names, solid, nullptr);
            }
            continue;
        }
        BRepAlgoAPI_Fuse api;
        Run (api, arguments, tools);
        api.SimplifyResult ();
        for (const TopoDS_Shape& solid : SolidsOf (api.Shape ())) {
            out.Add (solid);
        }
        for (const TopoDS_Shape& solid : arguments) {
            out.Carry (a.names, solid, &api);
        }
        for (const TopoDS_Shape& solid : tools) {
            out.Carry (b.names, solid, &api);
        }
    }
}

// Each solid of `a` on its own, so that two parts lying against each other are not welded.
template <class Operation>
void Each (const Body& a, const Body& b, Assembly& out)
{
    Solids tools = SolidsOf (b.shape);
    for (const TopoDS_Shape& solid : SolidsOf (a.shape)) {
        Operation api;
        Run (api, Solids (1, solid), tools);
        api.SimplifyResult ();
        for (const TopoDS_Shape& piece : SolidsOf (api.Shape ())) {
            out.Add (piece);
        }
        out.Carry (a.names, solid, &api);
        for (const TopoDS_Shape& tool : tools) {
            out.Carry (b.names, tool, &api);
        }
    }
}

// "join", "cut" or "intersect" of two bodies, or "new": the solids of the second beside those of the first, touching or not.
// Names of the faces that went in are carried to what became of them.
val Combine (const std::string& operation, int first, int second)
{
    return Guard ([&] () -> val {
        const Body a = Find (first);
        const Body b = Find (second);
        Assembly out;
        if (operation == "join") {
            Join (a, b, out);
        } else if (operation == "cut") {
            Each<BRepAlgoAPI_Cut> (a, b, out);
        } else if (operation == "intersect") {
            Each<BRepAlgoAPI_Common> (a, b, out);
        } else if (operation == "new") {
            for (const Body* body : { &a, &b }) {
                for (const TopoDS_Shape& solid : SolidsOf (body->shape)) {
                    out.Add (solid);
                    out.Carry (body->names, solid, nullptr);
                }
            }
        } else {
            throw std::runtime_error ("unknown operation: " + operation);
        }
        return out.Result ();
    });
}

// How far a shape reaches along the normal of a plane, measured from the plane.
std::pair<double, double> Heights (const TopoDS_Shape& shape, const gp_Ax3& axes)
{
    gp_Trsf flat;
    flat.SetTransformation (axes);
    Bnd_Box box;
    BRepBndLib::AddOptimal (shape.Moved (TopLoc_Location (flat)), box, Standard_False, Standard_False);
    double x0, y0, z0, x1, y1, z1;
    box.Get (x0, y0, z0, x1, y1, z1);
    return std::make_pair (z0, z1);
}

val Reach (int id, const val& frame)
{
    return Guard ([&] () -> val {
        std::pair<double, double> heights = Heights (Find (id).shape, FrameOf (frame));
        val result = val::object ();
        result.set ("from", heights.first);
        result.set ("to", heights.second);
        return result;
    });
}

// The surface of a face, made large enough to stop anything of size `reach` around it: a plane or a cylinder goes on past the
// face's own edges. Other surfaces end where the face does.
TopoDS_Face Extended (const TopoDS_Face& face, const gp_Pnt& near, double reach)
{
    BRepAdaptor_Surface surface (face);
    if (surface.GetType () == GeomAbs_Plane) {
        gp_Pln plane = surface.Plane ();
        gp_Vec away (plane.Location (), near);
        gp_Dir normal = plane.Axis ().Direction ();
        plane.SetLocation (near.Translated (gp_Vec (normal) * -away.Dot (gp_Vec (normal))));
        // An oblique plane is met far from the sketch.
        double size = reach * 20;
        return BRepBuilderAPI_MakeFace (plane, -size, size, -size, size);
    }
    if (surface.GetType () == GeomAbs_Cylinder) {
        gp_Cylinder cylinder = surface.Cylinder ();
        double middle = gp_Vec (cylinder.Location (), near).Dot (gp_Vec (cylinder.Axis ().Direction ()));
        return BRepBuilderAPI_MakeFace (cylinder, 0, 2 * M_PI, middle - reach * 2, middle + reach * 2);
    }
    return face;
}

// Shortens an extrude that goes right through (`tool`) so that it stops at something in `target`:
//   "next"  the first thing in its way (with `inside`: to the end of the first thing it goes through)
//   "part"  the solid that has face number `face`
//   "face"  the surface of face number `face`
// `frame` is the sketch plane with its normal pointing the way the extrude goes, `cap` the name of the faces it ends in.
val UpTo (int tool, int target, const val& spec)
{
    return Guard ([&] () -> val {
        const Body a = Find (tool);
        const Body b = Find (target);
        gp_Ax3 axes = FrameOf (spec["frame"]);
        std::string mode = spec["mode"].as<std::string> ();
        std::set<std::string> cap;
        cap.insert (spec["cap"].as<std::string> ());
        bool inside = mode == "next" && spec["inside"].as<bool> ();
        double end = Heights (a.shape, axes).second;

        Solids stops;
        if (mode == "next") {
            stops = SolidsOf (b.shape);
        } else {
            TopTools_IndexedMapOfShape faces;
            TopExp::MapShapes (b.shape, TopAbs_FACE, faces);
            int face = spec["face"].as<int> () + 1;
            if (face < 1 || face > faces.Extent ()) {
                throw std::runtime_error ("there is no such face");
            }
            if (mode == "face") {
                Bnd_Box box;
                BRepBndLib::Add (a.shape, box, Standard_False);
                BRepBndLib::Add (b.shape, box, Standard_False);
                gp_Pnt middle ((box.CornerMin ().XYZ () + box.CornerMax ().XYZ ()) / 2);
                stops.push_back (Extended (TopoDS::Face (faces (face)), middle, box.CornerMin ().Distance (box.CornerMax ())));
            } else {
                for (const TopoDS_Shape& solid : SolidsOf (b.shape)) {
                    TopTools_IndexedMapOfShape own;
                    TopExp::MapShapes (solid, TopAbs_FACE, own);
                    if (own.Contains (faces (face))) {
                        stops.push_back (solid);
                    }
                }
            }
        }

        std::shared_ptr<BRepBuilderAPI_MakeShape> api;
        Solids pieces;
        if (mode == "face") {
            std::shared_ptr<BRepAlgoAPI_Splitter> splitter = std::make_shared<BRepAlgoAPI_Splitter> ();
            splitter->SetArguments (ListOf (SolidsOf (a.shape)));
            splitter->SetTools (ListOf (stops));
            splitter->SetNonDestructive (Standard_True);
            splitter->Build ();
            if (splitter->HasErrors ()) {
                throw std::runtime_error ("the face could not be used as an end");
            }
            pieces = SolidsOf (splitter->Shape ());
            api = splitter;
        } else {
            std::shared_ptr<BRepAlgoAPI_BooleanOperation> operation;
            if (inside) {
                operation = std::make_shared<BRepAlgoAPI_Common> ();
            } else {
                operation = std::make_shared<BRepAlgoAPI_Cut> ();
            }
            Run (*operation, SolidsOf (a.shape), stops);
            pieces = SolidsOf (operation->Shape ());
            api = operation;
        }

        const double close = 1e-4;
        double first = inside ? RealLast () : 0;
        std::vector<std::pair<double, double>> heights;
        for (const TopoDS_Shape& piece : pieces) {
            heights.push_back (Heights (piece, axes));
            if (inside) {
                first = std::min (first, heights.back ().first);
            }
        }
        Assembly out;
        for (size_t i = 0; i < pieces.size (); i++) {
            if (std::abs (heights[i].first - first) > close) {
                continue;
            }
            if (!inside && heights[i].second > end - close) {
                throw std::runtime_error ("part of the shape meets nothing that stops it");
            }
            out.Add (pieces[i]);
        }
        if (out.IsEmpty ()) {
            throw std::runtime_error ("there is nothing that stops it");
        }
        out.Carry (a.names, a.shape, api.get ());
        for (const TopoDS_Shape& stop : stops) {
            for (TopExp_Explorer ex (stop, TopAbs_FACE); ex.More (); ex.Next ()) {
                out.Name (ex.Current (), cap, api.get ());
            }
        }
        return out.Result ();
    });
}

// What references are looked up in: each face with its names and, when flat, a point on it and the normal pointing out; each
// corner with the faces that meet there, by number.
val Topology (int id)
{
    return Guard ([&] () -> val {
        const Body& body = Find (id);
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes (body.shape, TopAbs_FACE, faces);
        val outFaces = val::array ();
        for (int i = 1; i <= faces.Extent (); i++) {
            const TopoDS_Face& face = TopoDS::Face (faces (i));
            val names = val::array ();
            int count = 0;
            for (const std::string& name : body.names.Of (face)) {
                names.set (count++, name);
            }
            val item = val::object ();
            item.set ("names", names);
            BRepAdaptor_Surface surface (face, Standard_False);
            if (surface.GetType () == GeomAbs_Plane) {
                gp_Pln plane = surface.Plane ();
                gp_Dir normal = plane.Position ().XDirection ().Crossed (plane.Position ().YDirection ());
                if (face.Orientation () == TopAbs_REVERSED) {
                    normal.Reverse ();
                }
                const gp_Pnt& at = plane.Location ();
                double numbers[6] = { at.X (), at.Y (), at.Z (), normal.X (), normal.Y (), normal.Z () };
                val six = val::array ();
                for (int k = 0; k < 6; k++) {
                    six.set (k, numbers[k]);
                }
                item.set ("plane", six);
            } else {
                item.set ("plane", val::null ());
            }
            outFaces.set (i - 1, item);
        }
        TopTools_IndexedDataMapOfShapeListOfShape corners;
        TopExp::MapShapesAndAncestors (body.shape, TopAbs_VERTEX, TopAbs_FACE, corners);
        val outCorners = val::array ();
        for (int i = 1; i <= corners.Extent (); i++) {
            gp_Pnt p = BRep_Tool::Pnt (TopoDS::Vertex (corners.FindKey (i)));
            val at = val::array ();
            at.set (0, p.X ());
            at.set (1, p.Y ());
            at.set (2, p.Z ());
            std::set<int> around;
            for (TopTools_ListIteratorOfListOfShape it (corners (i)); it.More (); it.Next ()) {
                around.insert (faces.FindIndex (it.Value ()) - 1);
            }
            val list = val::array ();
            int count = 0;
            for (int face : around) {
                list.set (count++, face);
            }
            val item = val::object ();
            item.set ("at", at);
            item.set ("faces", list);
            outCorners.set (i - 1, item);
        }
        val result = val::object ();
        result.set ("faces", outFaces);
        result.set ("vertices", outCorners);
        return result;
    });
}

val FaceDistance (int id, int face, double x, double y, double z)
{
    return Guard ([&] () -> val {
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes (Find (id).shape, TopAbs_FACE, faces);
        if (face < 0 || face >= faces.Extent ()) {
            throw std::runtime_error ("there is no such face");
        }
        TopoDS_Vertex point;
        BRep_Builder ().MakeVertex (point, gp_Pnt (x, y, z), Precision::Confusion ());
        BRepExtrema_DistShapeShape distance (point, faces (face + 1));
        if (!distance.IsDone ()) {
            throw std::runtime_error ("the distance could not be measured");
        }
        val result = val::object ();
        result.set ("distance", distance.Value ());
        return result;
    });
}

val Describe (int id)
{
    return Guard ([&] () -> val {
        const Body& body = Find (id);
        GProp_GProps volume;
        // Good for checks, not for showing: beside an ellipse the integral is some 0.3% off, and the variant that takes an
        // accuracy is worse (5% off on half an ellipse). The viewer measures the triangles instead.
        BRepGProp::VolumeProperties (body.shape, volume);
        GProp_GProps area;
        BRepGProp::SurfaceProperties (body.shape, area);
        Bnd_Box box;
        BRepBndLib::AddOptimal (body.shape, box, Standard_False, Standard_False);
        double b[6];
        box.Get (b[0], b[1], b[2], b[3], b[4], b[5]);
        int solids = 0;
        for (TopExp_Explorer ex (body.shape, TopAbs_SOLID); ex.More (); ex.Next ()) {
            solids++;
        }
        val corners = val::array ();
        for (int i = 0; i < 6; i++) {
            corners.set (i, b[i]);
        }
        val result = val::object ();
        result.set ("volume", volume.Mass ());
        result.set ("area", area.Mass ());
        result.set ("box", corners);
        result.set ("solids", solids);
        result.set ("valid", (bool) BRepCheck_Analyzer (body.shape).IsValid ());
        return result;
    });
}

// Same layout as the importers: one mesh for each solid, its faces as triangle ranges. `names` is extra.
val MeshOf (int id, double linear, double angular)
{
    return Guard ([&] () -> val {
        const Body& body = Find (id);
        ImportParams params;
        params.linearDeflectionType = ImportParams::LinearDeflectionType::AbsoluteValue;
        params.linearDeflection = linear;
        params.angularDeflection = angular;
        TopoDS_Shape shape = body.shape;
        TriangulateShape (shape, params);

        val meshes = val::array ();
        int meshCount = 0;
        for (TopExp_Explorer solid (shape, TopAbs_SOLID); solid.More (); solid.Next ()) {
            std::vector<double> positions;
            std::vector<double> normals;
            std::vector<unsigned> indices;
            val faces = val::array ();
            int faceCount = 0;
            for (TopExp_Explorer ex (solid.Current (), TopAbs_FACE); ex.More (); ex.Next ()) {
                const TopoDS_Face& face = TopoDS::Face (ex.Current ());
                OcctFace output (face);
                unsigned base = (unsigned) (positions.size () / 3);
                int first = (int) (indices.size () / 3);
                output.EnumerateVertices ([&] (double x, double y, double z) {
                    positions.push_back (x);
                    positions.push_back (y);
                    positions.push_back (z);
                });
                output.EnumerateNormals ([&] (double x, double y, double z) {
                    normals.push_back (x);
                    normals.push_back (y);
                    normals.push_back (z);
                });
                output.EnumerateTriangles ([&] (int a, int b, int c) {
                    indices.push_back (base + a);
                    indices.push_back (base + b);
                    indices.push_back (base + c);
                });
                val names = val::array ();
                int nameCount = 0;
                for (const std::string& name : body.names.Of (face)) {
                    names.set (nameCount++, name);
                }
                val range = val::object ();
                range.set ("first", first);
                range.set ("last", (int) (indices.size () / 3) - 1);
                range.set ("color", val::null ());
                range.set ("names", names);
                faces.set (faceCount++, range);
            }
            val position = val::object ();
            position.set ("array", val (emscripten::typed_memory_view (positions.size (), positions.data ())).call<val> ("slice"));
            val attributes = val::object ();
            attributes.set ("position", position);
            if (normals.size () == positions.size ()) {
                val normal = val::object ();
                normal.set ("array", val (emscripten::typed_memory_view (normals.size (), normals.data ())).call<val> ("slice"));
                attributes.set ("normal", normal);
            }
            val index = val::object ();
            index.set ("array", val (emscripten::typed_memory_view (indices.size (), indices.data ())).call<val> ("slice"));
            val mesh = val::object ();
            mesh.set ("name", std::string ());
            mesh.set ("attributes", attributes);
            mesh.set ("index", index);
            mesh.set ("brep_faces", faces);
            meshes.set (meshCount++, mesh);
        }
        val result = val::object ();
        result.set ("meshes", meshes);
        return result;
    });
}

// The body as the text of a STEP AP214 file in millimetres.
val WriteStep (int id)
{
    return Guard ([&] () -> val {
        STEPControl_Writer writer;
        Interface_Static::SetCVal ("write.step.unit", "MM");
        if (writer.Transfer (Find (id).shape, STEPControl_AsIs) != IFSelect_RetDone) {
            throw std::runtime_error ("the solid could not be written as STEP");
        }
        StepData_StepWriter text (writer.Model ());
        text.SendModel (Handle (StepData_Protocol)::DownCast (writer.WS ()->Protocol ()));
        std::ostringstream stream;
        text.Print (stream);
        val result = val::object ();
        result.set ("step", stream.str ());
        return result;
    });
}

void Release (int id)
{
    bodies.erase (id);
}

int BodyCount ()
{
    return (int) bodies.size ();
}

}

EMSCRIPTEN_BINDINGS (sketchormodeller)
{
    emscripten::function ("ModelExtrude", &Extrude);
    emscripten::function ("ModelCombine", &Combine);
    emscripten::function ("ModelUpTo", &UpTo);
    emscripten::function ("ModelReach", &Reach);
    emscripten::function ("ModelTopology", &Topology);
    emscripten::function ("ModelFaceDistance", &FaceDistance);
    emscripten::function ("ModelDescribe", &Describe);
    emscripten::function ("ModelMesh", &MeshOf);
    emscripten::function ("ModelStep", &WriteStep);
    emscripten::function ("ModelRelease", &Release);
    emscripten::function ("ModelCount", &BodyCount);
}

#endif
