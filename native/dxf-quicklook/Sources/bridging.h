// C ABI exposed by native/dxf-quicklook/ffi (libdxf_quicklook_ffi.a).
// Imported into Swift via `swiftc -import-objc-header`. Must mirror the
// #[repr(C)] structs in ffi/src/lib.rs exactly.
#pragma once
#include <stddef.h>
#include <stdint.h>

typedef struct {
    double x1, y1, x2, y2;
} DxfLine;

typedef struct {
    double cx, cy, r;
} DxfCircle;

typedef struct {
    DxfLine *lines;
    size_t n_lines;
    DxfCircle *circles;
    size_t n_circles;
} DxfProjection;

// Parse UTF-8 DXF text and project into a size x size box with `pad` margin.
// Returns NULL on null/invalid input; free the result with dxf_projection_free.
DxfProjection *dxf_project(const uint8_t *text, size_t len, double size, double pad);

// Free a projection returned by dxf_project. NULL is a no-op.
void dxf_projection_free(DxfProjection *p);

// More formats (SV-07); not called from Swift yet, see README "More formats".

// A square opaque picture: size * size * 4 bytes of RGBA, top row first.
typedef struct {
    uint8_t *rgba;
    uint32_t size;
} SketchorPicture;

// Preview of the EPS/AI/STL/3MF/3DM/Inventor/SolidWorks file at `path`, or NULL.
SketchorPicture *sketchor_picture(const char *path, uint32_t size);

// Free a picture returned by sketchor_picture. NULL is a no-op.
void sketchor_picture_free(SketchorPicture *p);

// dxf_project for STEP text: an isometric wireframe, or NULL without edges.
DxfProjection *step_project(const uint8_t *text, size_t len, double size, double pad);
