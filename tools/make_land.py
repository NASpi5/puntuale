"""Build app/data/land.json, the coastlines behind the live flight map.

Source: Natural Earth 1:50m land (public domain), as TopoJSON in the world-atlas package
(https://github.com/topojson/world-atlas, ISC). Usage:

    npm pack world-atlas && tar -xzf world-atlas-*.tgz
    python3 tools/make_land.py package/land-50m.json app/data/land.json
"""
import json
import sys


def decode_arcs(topo):
    sx, sy = topo["transform"]["scale"]
    tx, ty = topo["transform"]["translate"]
    out = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((x * sx + tx, y * sy + ty))
        out.append(pts)
    return out


def ring_points(ring, arcs):
    pts = []
    for i in ring:
        arc = arcs[i] if i >= 0 else list(reversed(arcs[~i]))
        pts.extend(arc[1:] if pts else arc)
    return pts


def simplify(pts, tol):
    """Douglas-Peucker, iterative."""
    if len(pts) < 4:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]
        dx, dy = x2 - x1, y2 - y1
        norm = (dx * dx + dy * dy) ** 0.5 or 1e-12
        best, idx = -1.0, None
        for i in range(a + 1, b):
            x, y = pts[i]
            d = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / norm
            if d > best:
                best, idx = d, i
        if idx is not None and best > tol:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [p for p, k in zip(pts, keep) if k]


def simplify_ring(pts, tol):
    """A closed ring starts and ends on the same point, so split it at its far side first."""
    x0, y0 = pts[0]
    k = max(range(len(pts)), key=lambda i: (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2)
    if k in (0, len(pts) - 1):
        return pts
    return simplify(pts[:k + 1], tol)[:-1] + simplify(pts[k:], tol)


def main(src, dst, tol=0.02):
    topo = json.load(open(src))
    arcs = decode_arcs(topo)
    rings = []
    for geom in topo["objects"]["land"]["geometries"]:
        polys = geom["arcs"] if geom["type"] == "MultiPolygon" else [geom["arcs"]]
        for poly in polys:
            for ring in poly:
                pts = simplify_ring(ring_points(ring, arcs), tol)
                if len(pts) >= 4:
                    rings.append([round(v, 2) for p in pts for v in p])  # flat [lon, lat, lon, lat, ...]
    json.dump({"source": "Natural Earth 1:50m land, public domain, via world-atlas (ISC)", "rings": rings},
              open(dst, "w"), separators=(",", ":"))
    print(f"{len(rings)} rings, {sum(len(r) for r in rings) // 2} points")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
