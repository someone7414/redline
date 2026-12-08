"""Generate the three sample files used by preview mode.

samples/gear.stl     spur gear, module 1.5, 24 teeth, 8 mm thick, 8 mm bore
samples/bracket.stl  L-shaped motor bracket with holes and a gusset
samples/shaft.pdf    A4 drawing of a stepped shaft

Needs: pip install reportlab mapbox_earcut numpy

Run: python3 _build/samples.py [outdir]
"""
import math
import os
import struct
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else "samples"


def write_stl(path, tris, name):
    with open(path, "wb") as f:
        f.write(name.encode().ljust(80, b" ")[:80])
        f.write(struct.pack("<I", len(tris)))
        for a, b, c in tris:
            u = [b[i] - a[i] for i in range(3)]
            v = [c[i] - a[i] for i in range(3)]
            n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
            ln = math.sqrt(sum(x * x for x in n)) or 1
            f.write(struct.pack("<12fH", *(x / ln for x in n), *a, *b, *c, 0))


def ring_prism(outer, inner, z0, z1, frame, walls_outer=None):
    """Extrude the area between two closed 2D outlines sampled at the same
    angles (both star-shaped about the origin). frame maps (u, v, w) to xyz.
    walls_outer[i] False skips the outer wall of segment i (for tiles that touch)."""
    tris = []
    n = len(outer)
    P = lambda p, w: frame(p[0], p[1], w)
    for i in range(n):
        j = (i + 1) % n
        o0, o1, i0, i1 = outer[i], outer[j], inner[i], inner[j]
        # top (w = z1) and bottom (w = z0)
        tris += [(P(o0, z1), P(o1, z1), P(i1, z1)), (P(o0, z1), P(i1, z1), P(i0, z1))]
        tris += [(P(o0, z0), P(i1, z0), P(o1, z0)), (P(o0, z0), P(i0, z0), P(i1, z0))]
        if walls_outer is None or walls_outer[i]:
            tris += [(P(o0, z0), P(o1, z0), P(o1, z1)), (P(o0, z0), P(o1, z1), P(o0, z1))]
        tris += [(P(i0, z0), P(i1, z1), P(i1, z0)), (P(i0, z0), P(i0, z1), P(i1, z1))]
    return tris


def gear():
    m, z, b = 1.5, 24, 8.0
    rp, ra, rf = m * z / 2, m * z / 2 + m, m * z / 2 - 1.25 * m
    bore = 4.0
    per = 24
    outer, inner = [], []
    for k in range(z * per):
        th = 2 * math.pi * k / (z * per)
        f = (k % per) / per  # position within one tooth pitch
        # trapezoid tooth: root 0-.15, flank .15-.35, tip .35-.55, flank .55-.75, root .75-1
        if f < 0.15 or f >= 0.75:
            r = rf
        elif f < 0.35:
            r = rf + (ra - rf) * (f - 0.15) / 0.2
        elif f < 0.55:
            r = ra
        else:
            r = ra - (ra - rf) * (f - 0.55) / 0.2
        outer.append((r * math.cos(th), r * math.sin(th)))
        inner.append((bore * math.cos(th), bore * math.sin(th)))
    return ring_prism(outer, inner, 0, b, lambda u, v, w: (u, v, w))


def plate(w, h, holes, z0, z1, frame, x0=0.0, y0=0.0):
    """Rectangular plate [x0, x0+w] x [y0, y0+h] with round holes [(cx, cy, r)],
    extruded from z0 to z1. Triangulated with earcut so there are no seams."""
    import numpy as np
    import mapbox_earcut as earcut

    outer = [(x0, y0), (x0 + w, y0), (x0 + w, y0 + h), (x0, y0 + h)]
    rings = [outer]
    for cx, cy, r in holes:
        n = max(24, int(r * 10))
        rings.append([(cx + r * math.cos(-2 * math.pi * k / n), cy + r * math.sin(-2 * math.pi * k / n)) for k in range(n)])
    pts = [p for ring in rings for p in ring]
    ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
    idx = earcut.triangulate_float64(np.array(pts, dtype=float), ends)
    tris = []
    P = lambda q, z: frame(q[0], q[1], z)
    for a, b, c in zip(idx[0::3], idx[1::3], idx[2::3]):
        A, B, C = pts[a], pts[b], pts[c]
        if (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) < 0:
            B, C = C, B
        tris += [(P(A, z1), P(B, z1), P(C, z1)), (P(A, z0), P(C, z0), P(B, z0))]
    for ring in rings:
        for i in range(len(ring)):
            a, b = ring[i], ring[(i + 1) % len(ring)]
            tris += [(P(a, z0), P(b, z0), P(b, z1)), (P(a, z0), P(b, z1), P(a, z1))]
    return tris


def box(x0, y0, z0, x1, y1, z1):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    q = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    out = []
    for a, b, c, d in q:
        out += [(v[a], v[b], v[c]), (v[a], v[c], v[d])]
    return out


def bracket():
    t = 5.0
    tris = []
    flat = lambda u, v, w: (u, v, w)            # base plate in XY, thickness along Z
    upright = lambda u, v, w: (u, w, v)         # upright plate in XZ, thickness along Y
    # base plate 60 x 40 including the corner, two M5 clearance holes
    tris += plate(60, 40, [(15, 22.5, 2.75), (45, 22.5, 2.75)], 0, t, flat)
    # upright plate 60 wide, z from t to 45: 22 mm boss bore and four M3 holes
    up = plate(60, 40, [(30, 25, 11), (14.5, 9.5, 1.7), (45.5, 9.5, 1.7), (14.5, 40.5, 1.7), (45.5, 40.5, 1.7)],
               0, t, upright, y0=5)
    tris += [(a, c, b) for a, b, c in up]  # the axis swap mirrors, so flip winding
    # triangular gussets at both ends
    for x0, x1 in ((0, 3), (57, 60)):
        A, B, C = (t, t), (t + 25, t), (t, t + 25)  # (y, z)
        P = lambda x, p: (x, p[0], p[1])
        tris += [(P(x0, A), P(x0, C), P(x0, B)), (P(x1, A), P(x1, B), P(x1, C))]
        for p, q in ((A, B), (B, C), (C, A)):
            tris += [(P(x0, p), P(x0, q), P(x1, q)), (P(x0, p), P(x1, q), P(x1, p))]
    return tris


def shaft_pdf(path):
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.pdfgen import canvas

    W, H = landscape(A4)
    c = canvas.Canvas(path, pagesize=(W, H))
    c.setTitle("Stepped shaft SH-02 rev A")
    mm = 72 / 25.4
    c.setLineWidth(1.2)
    c.rect(10 * mm, 10 * mm, W - 20 * mm, H - 20 * mm)
    # title block
    tb_x, tb_y, tb_w, tb_h = W - 190 * mm, 10 * mm, 180 * mm, 32 * mm
    c.rect(tb_x, tb_y, tb_w, tb_h)
    c.setLineWidth(0.5)
    for yy in (8, 16, 24):
        c.line(tb_x, tb_y + yy * mm, tb_x + tb_w, tb_y + yy * mm)
    c.line(tb_x + 110 * mm, tb_y, tb_x + 110 * mm, tb_y + tb_h)
    c.setFont("Helvetica-Bold", 11)
    c.drawString(tb_x + 3 * mm, tb_y + 26.5 * mm, "STEPPED SHAFT  SH-02  REV A")
    c.setFont("Helvetica", 8)
    c.drawString(tb_x + 3 * mm, tb_y + 18.5 * mm, "MATERIAL: S45C, QUENCHED AND TEMPERED 28-32 HRC")
    c.drawString(tb_x + 3 * mm, tb_y + 10.5 * mm, "GENERAL TOLERANCES: ISO 2768-m   SURFACE: Ra 3.2 UNLESS NOTED")
    c.drawString(tb_x + 3 * mm, tb_y + 2.5 * mm, "ALL DIMENSIONS IN MM   BREAK SHARP EDGES 0.5 x 45")
    c.drawString(tb_x + 113 * mm, tb_y + 26.5 * mm, "SCALE 2:1    SHEET 1/1")
    c.drawString(tb_x + 113 * mm, tb_y + 18.5 * mm, "DRAWN: J. LIN   2026-11-30")
    c.drawString(tb_x + 113 * mm, tb_y + 10.5 * mm, "FIRST ANGLE PROJECTION")
    c.drawString(tb_x + 113 * mm, tb_y + 2.5 * mm, "REDLINE SAMPLE DRAWING")

    # front view at 2:1. Steps: (length, diameter)
    steps = [(18, 16), (22, 20), (34, 25), (22, 20), (20, 16)]
    s = 2 * mm
    x0, yc = 40 * mm, H / 2 + 20 * mm
    c.setLineWidth(1.0)
    x = x0
    for L, D in steps:
        c.rect(x, yc - D / 2 * s, L * s, D * s)
        x += L * s
    total = sum(L for L, _ in steps)
    # centre line
    c.setDash([8, 3, 2, 3], 0)
    c.setLineWidth(0.4)
    c.line(x0 - 8 * mm, yc, x0 + total * s + 8 * mm, yc)
    c.setDash()
    # keyway on the 25 mm step (top view hint)
    kx = x0 + (18 + 22 + 7) * s
    c.setLineWidth(0.8)
    c.roundRect(kx, yc + 25 / 2 * s - 3 * s, 20 * s, 3 * s, 1.5 * s)

    def dim_h(xa, xb, y, text):
        c.setLineWidth(0.4)
        c.line(xa, y, xb, y)
        for xx, d in ((xa, 1), (xb, -1)):
            p = c.beginPath(); p.moveTo(xx, y); p.lineTo(xx + d * 2.5 * mm, y + 0.9 * mm); p.lineTo(xx + d * 2.5 * mm, y - 0.9 * mm); p.close()
            c.drawPath(p, fill=1, stroke=0)
        c.setFont("Helvetica", 8)
        c.drawCentredString((xa + xb) / 2, y + 1.5 * mm, text)

    def dim_v(x, d, text):
        c.setLineWidth(0.4)
        ya, yb = yc - d / 2 * s, yc + d / 2 * s
        c.line(x, ya, x, yb)
        c.saveState(); c.translate(x - 1.5 * mm, yc); c.rotate(90)
        c.setFont("Helvetica", 8); c.drawCentredString(0, 0, text); c.restoreState()

    # length chain (deliberately over-dimensioned: total plus every step)
    xs = [x0]
    for L, _ in steps:
        xs.append(xs[-1] + L * s)
    ybase = yc - 25 / 2 * s - 14 * mm
    c.setLineWidth(0.3)
    for xx in xs:
        c.line(xx, yc - 8 * s, xx, ybase - 2 * mm)
    for i, (L, _) in enumerate(steps):
        dim_h(xs[i], xs[i + 1], ybase, f"{L}")
    c.line(xs[0], ybase - 2 * mm, xs[0], ybase - 12 * mm)
    c.line(xs[-1], ybase - 2 * mm, xs[-1], ybase - 12 * mm)
    dim_h(xs[0], xs[-1], ybase - 10 * mm, f"{total}")

    # diameters
    labels = ["Ø16 h7", "Ø20 k6", "Ø25", "Ø20 k6", "Ø16"]
    for i, ((L, D), lab) in enumerate(zip(steps, labels)):
        dim_v(xs[i] + L * s / 2, D, lab)
    # keyway width callout
    c.setFont("Helvetica", 8)
    c.drawString(kx, yc + 25 / 2 * s + 10 * mm, "KEYWAY 8 x 20  (DEPTH ?)")
    c.line(kx + 10 * s, yc + 25 / 2 * s, kx + 14 * mm, yc + 25 / 2 * s + 9 * mm)
    # surface finish on bearing seats
    for i in (1, 3):
        xx = xs[i] + steps[i][0] * s / 2
        yy = yc + steps[i][1] / 2 * s
        p = c.beginPath(); p.moveTo(xx - 2 * mm, yy + 3.5 * mm); p.lineTo(xx, yy); p.lineTo(xx + 4 * mm, yy + 7 * mm); c.drawPath(p)
        c.drawString(xx + 1 * mm, yy + 7.5 * mm, "Ra 0.8")
    c.setFont("Helvetica-Bold", 9)
    c.drawString(40 * mm, H - 22 * mm, "FRONT VIEW  2:1")
    c.setFont("Helvetica", 8)
    c.drawString(40 * mm, 48 * mm, "NOTES: 1. BEARING SEATS COAXIAL WITHIN 0.02.  2. CENTRE HOLES PERMITTED.")
    c.showPage()
    c.save()


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    write_stl(os.path.join(OUT, "gear.stl"), gear(), "Redline sample spur gear m1.5 z24")
    write_stl(os.path.join(OUT, "bracket.stl"), bracket(), "Redline sample motor bracket")
    shaft_pdf(os.path.join(OUT, "shaft.pdf"))
    print("samples written to", OUT)
