"""Build the animated hero banners (assets/banner-light.svg, assets/banner-dark.svg).

Usage:
    python scripts/build-banner.py --jost path/to/Jost-ExtraBold.woff2

Needs Python 3 with fontTools (and brotli for woff2). The name is converted to outline paths from
Jost ExtraBold so it renders the same everywhere; the rest of the text uses system font stacks.
The field-parcel mosaic is generated from a fixed seed, so the output is reproducible.
Animation is SMIL plus CSS inside the SVG: no JavaScript, no external resources. The resting state
of every animated element is its finished state, so a viewer that does not animate still shows it all.
"""
import argparse
import math
import random
from pathlib import Path

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
W, H = 1200, 320
NAME = "ADIL MUNAWAR"
ROLES = [("Head of AI", "at AOS Group"), ("Co-Founder", "of NovaScope"), ("Project Lead", "at Nexus Orbits")]
HEADLINE = "Head of AI at AOS Group | Co-Founder of NovaScope | Project Lead at Nexus Orbits"
LABEL = "Earth observation, production ML and platform architecture"
SANS = "Inter, 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif"
MONO = "'IBM Plex Mono', ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace"

THEMES = {
    "light": dict(bg="#FFFFFF", frame="#E2E7EF", ink="#0B1426", muted="#5B6678", faint="#8A93A3",
                  grid="#D3DBE8", track="#8A93A3", accent="#1F5EFF", edge="#1F5EFF",
                  classes=["#1F5EFF", "#0B2A7A", "#A9C1FF", "#EEF3FF"], class_op=[1, 1, 1, 1],
                  sat="#0B1426", scan="#1F5EFF"),
    "dark": dict(bg="#0B1426", frame="#1C2A44", ink="#FFFFFF", muted="#A9B4C6", faint="#7D889B",
                 grid="#2A3A57", track="#7D889B", accent="#5B8CFF", edge="#8FB0FF",
                 classes=["#1F5EFF", "#0B2A7A", "#3F6FE0", "#1A2B4D"], class_op=[1, 1, 1, 1],
                 sat="#FFFFFF", scan="#8FB0FF"),
}


def r1(v):
    s = f"{v:.1f}"
    return s[:-2] if s.endswith(".0") else s


# ---------------------------------------------------------------- name as outlines
def pair_kerning(font):
    """Return {(left, right): xAdvance} from GPOS PairPos lookups (formats 1 and 2)."""
    kern = {}
    if "GPOS" not in font:
        return kern
    gpos = font["GPOS"].table
    for lookup in gpos.LookupList.Lookup:
        subs = lookup.SubTable
        if lookup.LookupType == 9:
            subs = [s.ExtSubTable for s in subs]
        elif lookup.LookupType != 2:
            continue
        for st in subs:
            if getattr(st, "LookupType", 2) != 2:
                continue
            cov = st.Coverage.glyphs
            if st.Format == 1:
                for i, left in enumerate(cov):
                    for pvr in st.PairSet[i].PairValueRecord:
                        v = pvr.Value1
                        if v is not None and getattr(v, "XAdvance", 0):
                            kern.setdefault((left, pvr.SecondGlyph), v.XAdvance)
            elif st.Format == 2:
                c1 = st.ClassDef1.classDefs
                c2 = st.ClassDef2.classDefs
                for left in cov:
                    k1 = c1.get(left, 0)
                    rec = st.Class1Record[k1]
                    for right, k2 in list(c2.items()):
                        v = rec.Class2Record[k2].Value1
                        if v is not None and getattr(v, "XAdvance", 0):
                            kern.setdefault((left, right), v.XAdvance)
    return kern


def text_path(font_path, text, size, x, y, tracking=0.0):
    font = TTFont(font_path)
    upm = font["head"].unitsPerEm
    cmap = font.getBestCmap()
    gs = font.getGlyphSet()
    hmtx = font["hmtx"]
    kern = pair_kerning(font)
    s = size / upm
    pen = SVGPathPen(gs, ntos=r1)
    cx = 0.0
    names = [cmap[ord(c)] for c in text]
    for i, g in enumerate(names):
        tp = TransformPen(pen, (s, 0, 0, -s, x + cx * s, y))
        gs[g].draw(tp)
        adv = hmtx[g][0] + tracking * upm
        if i + 1 < len(names):
            adv += kern.get((g, names[i + 1]), 0)
        cx += adv
    return pen.getCommands(), cx * s


# ---------------------------------------------------------------- parcel mosaic
def rot(p, a, c):
    ca, sa = math.cos(a), math.sin(a)
    x, y = p[0] - c[0], p[1] - c[1]
    return (c[0] + x * ca - y * sa, c[1] + x * sa + y * ca)


def parcels(seed=7):
    rnd = random.Random(seed)
    a = math.radians(-7)
    c = (900, 160)
    cells = []
    y = -90
    while y < H + 90:
        h = rnd.uniform(30, 56)
        y2 = y + h
        sl_top = rnd.uniform(-0.03, 0.03)
        x = 470
        while x < W + 120:
            w = rnd.choice([rnd.uniform(34, 60), rnd.uniform(56, 104)])
            x2 = x + w
            cells.append((x, y, x2, y2, sl_top, rnd))
            x = x2
        y = y2
    polys = []
    # shared cut jitter so neighbouring parcels meet cleanly
    for (x, y, x2, y2, sl, _) in cells:
        q = [(x, y + sl * (x - 470)), (x2, y + sl * (x2 - 470)), (x2, y2 + sl * (x2 - 470)), (x, y2 + sl * (x - 470))]
        q = [rot(p, a, c) for p in q]
        polys.append(q)
    # split some parcels into strips (long, narrow fields)
    out = []
    for q in polys:
        k = rnd.random()
        if k < 0.22:
            n = rnd.choice([2, 3])
            for i in range(n):
                t0, t1 = i / n, (i + 1) / n
                p0 = lerp(q[0], q[1], t0); p1 = lerp(q[0], q[1], t1)
                p2 = lerp(q[3], q[2], t1); p3 = lerp(q[3], q[2], t0)
                out.append([p0, p1, p2, p3])
        elif k < 0.34:
            n = 2
            for i in range(n):
                t0, t1 = i / n, (i + 1) / n
                p0 = lerp(q[0], q[3], t0); p1 = lerp(q[1], q[2], t0)
                p2 = lerp(q[1], q[2], t1); p3 = lerp(q[0], q[3], t1)
                out.append([p0, p1, p2, p3])
        else:
            out.append(q)
    # inset each parcel slightly so boundaries read as field edges, not a ruled grid
    res = []
    for q in out:
        cxp = sum(p[0] for p in q) / 4; cyp = sum(p[1] for p in q) / 4
        if cxp < 440 or cxp > W + 60 or cyp < -50 or cyp > H + 50:
            continue
        ins = [(cxp + (p[0] - cxp) * 0.93 + rnd.uniform(-0.8, 0.8), cyp + (p[1] - cyp) * 0.9 + rnd.uniform(-0.8, 0.8)) for p in q]
        res.append((ins, (cxp, cyp), rnd.random()))
    return res


def lerp(p, q, t):
    return (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)


def qpath(q):
    return "M" + "L".join(f"{r1(x)} {r1(y)}" for x, y in q) + "Z"


# ---------------------------------------------------------------- build
TRACK_C = (960, 150)
TRACK_A = 17  # degrees, descending pass
HALF_SWATH = 74
TRACK_LEN = 470  # half length in local units
DUR = 10


def to_local(p):
    a = math.radians(-TRACK_A)
    x, y = p[0] - TRACK_C[0], p[1] - TRACK_C[1]
    return (x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a))


def build(theme, name_d, name_w):
    t = THEMES[theme]
    ps = parcels()
    base, fills, edges = [], [], []
    bands = 6
    for q, cen, rv in ps:
        lx, ly = to_local(cen)
        band = min(bands - 1, max(0, int((cen[0] - 470) / ((W - 470) / bands))))
        base.append((band, qpath(q)))
        if abs(ly) < HALF_SWATH - 8:
            k = 0 if rv < 0.34 else 1 if rv < 0.52 else 2 if rv < 0.8 else 3
            fills.append((k, qpath(q)))
            edges.append(qpath(q))

    out = []
    a = out.append
    a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="Adil Munawar. {HEADLINE}">')
    a(f"<title>Adil Munawar. {HEADLINE}</title>")
    a("<style>")
    a(".p{fill:none;stroke:%s;stroke-width:1;animation:draw 1.6s cubic-bezier(.3,.7,.2,1) both}" % t["grid"])
    for b in range(bands):
        a(".b%d{animation-delay:%.2fs}" % (b, 0.15 + b * 0.18))
    a("@keyframes draw{from{stroke-dasharray:1;stroke-dashoffset:1}to{stroke-dasharray:1;stroke-dashoffset:0}}")
    a("</style>")
    a("<defs>")
    a('<linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0.56" stop-color="#fff" stop-opacity="0"/><stop offset="0.75" stop-color="#fff" stop-opacity="1"/></linearGradient>')
    a(f'<mask id="m"><rect width="{W}" height="{H}" fill="url(#fade)"/></mask>')
    a(f'<clipPath id="frame"><rect x="0.5" y="0.5" width="{W-1}" height="{H-1}" rx="16"/></clipPath>')
    # imaged strip: grows along the ground track; resting state is the full strip
    L2 = TRACK_LEN * 2
    a(f'<clipPath id="strip"><rect x="{-TRACK_LEN}" y="-200" width="{L2}" height="400">'
      f'<animate attributeName="width" values="0;{L2};{L2}" keyTimes="0;0.7;1" dur="{DUR}s" begin="0s" repeatCount="indefinite" calcMode="spline" keySplines=".45 0 .55 1;0 0 1 1"/>'
      f"</rect></clipPath>")
    a(f'<linearGradient id="trail" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="{t["scan"]}" stop-opacity="0"/><stop offset="1" stop-color="{t["scan"]}" stop-opacity="0.14"/></linearGradient>')
    a("</defs>")
    a('<g clip-path="url(#frame)">')
    a(f'<rect width="{W}" height="{H}" fill="{t["bg"]}"/>')
    # ---- motif
    a('<g mask="url(#m)">')
    a('<g>')
    for b, d in base:
        a(f'<path class="p b{b}" pathLength="1" d="{d}"/>')
    a("</g>")
    # track-local group
    a(f'<g transform="translate({TRACK_C[0]} {TRACK_C[1]}) rotate({TRACK_A})">')
    a(f'<line x1="{-TRACK_LEN-200}" y1="0" x2="{TRACK_LEN+200}" y2="0" stroke="{t["track"]}" stroke-width="1" stroke-dasharray="2 6" opacity="0.7"/>')
    a(f'<line x1="{-TRACK_LEN-200}" y1="{-HALF_SWATH}" x2="{TRACK_LEN+200}" y2="{-HALF_SWATH}" stroke="{t["track"]}" stroke-width="0.75" opacity="0.35"/>')
    a(f'<line x1="{-TRACK_LEN-200}" y1="{HALF_SWATH}" x2="{TRACK_LEN+200}" y2="{HALF_SWATH}" stroke="{t["track"]}" stroke-width="0.75" opacity="0.35"/>')
    a("</g>")
    # classified strip, revealed behind the scan line, fades before each new pass
    a(f'<g transform="translate({TRACK_C[0]} {TRACK_C[1]}) rotate({TRACK_A})"><g clip-path="url(#strip)">')
    a(f'<g transform="rotate({-TRACK_A}) translate({-TRACK_C[0]} {-TRACK_C[1]})">')
    a("<g>")
    a(f'<animate attributeName="opacity" values="1;1;0;0" keyTimes="0;0.84;0.95;1" dur="{DUR}s" begin="0s" repeatCount="indefinite"/>')
    for k in range(4):
        ds = "".join(d for kk, d in fills if kk == k)
        if ds:
            a(f'<path d="{ds}" fill="{t["classes"][k]}" fill-opacity="{t["class_op"][k]}"/>')
    a(f'<path d="{"".join(edges)}" fill="none" stroke="{t["edge"]}" stroke-width="1.25" stroke-linejoin="round"/>')
    a("</g></g></g></g>")
    # scan line and satellite
    a(f'<g transform="translate({TRACK_C[0]} {TRACK_C[1]}) rotate({TRACK_A})">')
    a(f'<g transform="translate({TRACK_LEN} 0)">')
    a(f'<animateTransform attributeName="transform" type="translate" values="{-TRACK_LEN} 0;{TRACK_LEN} 0;{TRACK_LEN} 0" keyTimes="0;0.7;1" dur="{DUR}s" begin="0s" repeatCount="indefinite" calcMode="spline" keySplines=".45 0 .55 1;0 0 1 1"/>')
    a(f'<rect x="-70" y="{-HALF_SWATH}" width="70" height="{HALF_SWATH*2}" fill="url(#trail)"/>')
    a(f'<line x1="0" y1="{-HALF_SWATH}" x2="0" y2="{HALF_SWATH}" stroke="{t["scan"]}" stroke-width="1.5"/>')
    # satellite: body plus two panels, panels across the track
    a(f'<g fill="{t["sat"]}"><rect x="-5" y="-5" width="10" height="10" rx="1.5"/></g>')
    a(f'<g fill="{t["accent"]}"><rect x="-3.5" y="-21" width="7" height="13" rx="1"/><rect x="-3.5" y="8" width="7" height="13" rx="1"/></g>')
    a("</g></g>")
    a("</g>")  # mask
    # ---- text block
    x0 = 64
    a(f'<g><rect x="{x0}" y="57" width="8" height="8" fill="{t["accent"]}"/>'
      f'<text x="{x0+18}" y="65" font-family="{MONO}" font-size="14" fill="{t["muted"]}">{LABEL}</text></g>')
    a(f'<path fill="{t["ink"]}" d="{name_d}"/>')
    ys = [196, 232, 268]
    for i, (role, org) in enumerate(ROLES):
        a(f'<g><rect x="{x0}" y="{ys[i]-16}" width="2" height="20" fill="{t["accent"]}"/>'
          f'<text x="{x0+16}" y="{ys[i]}" font-family="{SANS}" font-size="23" fill="{t["ink"]}">'
          f'<tspan font-weight="600">{role}</tspan><tspan fill="{t["muted"]}" font-weight="400"> {org}</tspan></text></g>')
    a("</g>")
    a(f'<rect x="0.5" y="0.5" width="{W-1}" height="{H-1}" rx="16" fill="none" stroke="{t["frame"]}"/>')
    a("</svg>")
    return "\n".join(out) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jost", required=True, help="Jost ExtraBold font file (ttf, otf or woff2)")
    args = ap.parse_args()
    name_d, name_w = text_path(args.jost, NAME, 70, 62, 140, tracking=0.01)
    for theme in THEMES:
        svg = build(theme, name_d, name_w)
        p = ROOT / "assets" / f"banner-{theme}.svg"
        p.write_text(svg, encoding="utf-8", newline="\n")
        print(f"{p.name}: {len(svg.encode('utf-8'))} bytes, name width {name_w:.0f}px")


if __name__ == "__main__":
    main()
