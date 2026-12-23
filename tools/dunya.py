"""Ülkeleri skora göre boyanan dünya haritasının verisini üretir.

Kullanım: python3 tools/dunya.py
  -> web/dunya.json       {"x", "w", "h", "ulkeler": {ISO2: svg yolu}, "diger": svg yolu, "merkez": {ISO2: [x, y]}, "kucuk": [ISO2, ...]}
  -> data/konumlar.json   {ISO2: [boylam, enlem]}  (skordaki yakınlık ölçüsü için)

Kaynak: Natural Earth 1:50m ülke sınırları (kamu malı). Çizim için world-atlas paketindeki ortak kenarlı
biçimi kullanılır: komşu ülkeler aynı kenarı paylaştığı için sadeleştirmede aralarında boşluk oluşmaz.
Harita Equal Earth izdüşümüyledir, yani ülkelerin alanı birbirine göre doğrudur.
"""

import json
import math
import urllib.request
from pathlib import Path

LOCATIONS_SOURCE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson"
SHAPES_SOURCE = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json"
CODES_SOURCE = "https://cdn.jsdelivr.net/npm/i18n-iso-countries@7.14.0/codes.json"
ROOT = Path(__file__).resolve().parent.parent
OUT_FILE = ROOT / "web" / "dunya.json"
LOCATIONS_FILE = ROOT / "data" / "konumlar.json"

WIDTH = 1000
LAT_TOP, LAT_BOTTOM = 78, -56          # Antarktika ve kutup bölgesi kırpılır
TOLERANCE = 0.32                       # sadeleştirme payı, harita birimi
LEFT, RIGHT = 128, 962                 # okyanustan ibaret yan kenarlar gösterilmez, harita birimi
SMALL = 2.2                            # bundan küçük alanlı ülke, görülebilsin diye daire olarak çizilir
CRIMEA = (34.2, 45.2)                  # kaynak veri burayı Rusya'ya yazar; harita uluslararası tanınan sınırı kullanır


def fetch(url):
    return json.loads(urllib.request.urlopen(url, timeout=120).read())


def equal_earth(lon, lat):
    a1, a2, a3, a4 = 1.340264, -0.081106, 0.000893, 0.003796
    lam, t = math.radians(lon), math.asin(math.sqrt(3) / 2 * math.sin(math.radians(lat)))
    x = 2 * math.sqrt(3) * lam * math.cos(t) / (3 * (9 * a4 * t ** 8 + 7 * a3 * t ** 6 + 3 * a2 * t ** 2 + a1))
    return x, a4 * t ** 9 + a3 * t ** 7 + a2 * t ** 3 + a1 * t


SCALE = WIDTH / (2 * equal_earth(180, 0)[0])
TOP = equal_earth(0, LAT_TOP)[1]
HEIGHT = round((TOP - equal_earth(0, LAT_BOTTOM)[1]) * SCALE)


def project(lon, lat):
    x, y = equal_earth(lon, lat)
    return WIDTH / 2 + x * SCALE, (TOP - y) * SCALE


def simplify(places):
    """Douglas-Peucker: uçları korur, haritada paydan az sapan (boylam, enlem) noktalarını atar."""
    if len(places) < 3:
        return places
    points = [project(*place) for place in places]
    (x1, y1), (x2, y2) = points[0], points[-1]
    length = math.hypot(x2 - x1, y2 - y1)
    far, index = 0, 0
    for i, (x, y) in enumerate(points[1:-1], 1):
        gap = abs((x2 - x1) * (y1 - y) - (x1 - x) * (y2 - y1)) / length if length else math.hypot(x - x1, y - y1)
        if gap > far:
            far, index = gap, i
    if far <= TOLERANCE:
        return [places[0], places[-1]]
    return simplify(places[:index + 1])[:-1] + simplify(places[index:])


def halves(ring):
    """180. boylamı aşan çokgeni (Çukotka, Fiji) o çizgiden ikiye böler; bölünmezse harita boyunca bant çizilir."""
    line = [ring[0]]
    for lon, lat in ring[1:]:
        while lon - line[-1][0] > 180:
            lon -= 360
        while lon - line[-1][0] < -180:
            lon += 360
        line.append((lon, lat))
    lons = [lon for lon, _ in line]
    edge = 180 if max(lons) > 180 else -180 if min(lons) < -180 else None
    if edge is None:
        return [ring]
    parts = []
    for side in (1, -1):
        part = []
        for (x1, y1), (x2, y2) in zip(line, line[1:] + line[:1]):
            if (x1 - edge) * side >= 0:
                part.append((x1, y1))
            if (x1 - edge) * (x2 - edge) < 0:
                part.append((edge, y1 + (y2 - y1) * (edge - x1) / (x2 - x1)))
        if len(part) > 2:
            outside = side * edge > 0
            parts.append([(lon - 2 * edge if outside else lon, lat) for lon, lat in part + part[:1]])
    return parts


def inside(lon, lat, ring):
    """Işın atma yöntemiyle nokta çokgenin içinde mi?"""
    hit = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


def area(ring):
    return abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(ring, ring[1:]))) / 2


def locations():
    points = {}
    for feature in fetch(LOCATIONS_SOURCE)["features"]:
        props = feature["properties"]
        iso2 = props.get("ISO_A2") if props.get("ISO_A2", "-99") != "-99" else props.get("ISO_A2_EH")
        if iso2 != "-99" and props.get("LABEL_X") is not None:
            points[iso2] = [round(props["LABEL_X"], 2), round(props["LABEL_Y"], 2)]
    LOCATIONS_FILE.write_text(json.dumps(points, separators=(",", ":")))
    return points


def build(points):
    topology = fetch(SHAPES_SOURCE)
    codes = {numeric: iso2 for iso2, _, numeric, *_ in fetch(CODES_SOURCE)}
    (sx, sy), (tx, ty) = topology["transform"]["scale"], topology["transform"]["translate"]
    raw = []
    for arc in topology["arcs"]:
        x = y = 0
        line = []
        for dx, dy in arc:
            x, y = x + dx, y + dy
            line.append((x * sx + tx, y * sy + ty))
        raw.append(line)
    thin = [simplify(line) for line in raw]

    def ring(indexes, arcs):
        line = []
        for index in indexes:
            part = arcs[index] if index >= 0 else arcs[~index][::-1]
            line += part[1:] if line else part
        return line

    shapes = {}
    for item in topology["objects"]["countries"]["geometries"]:
        name = item["properties"]["name"]
        iso2 = codes.get(item.get("id")) or ("XK" if name == "Kosovo" else "")
        if name == "Antarctica" or item["type"] not in ("Polygon", "MultiPolygon"):
            continue
        for polygon in item["arcs"] if item["type"] == "MultiPolygon" else [item["arcs"]]:
            owner = "UA" if iso2 == "RU" and inside(*CRIMEA, ring(polygon[0], raw)) else iso2
            shapes.setdefault(owner, []).extend([project(*place) for place in half] for part in polygon for half in halves(ring(part, thin)))

    def path(rings, limit):
        kept = [line for line in rings if len(line) > 3 and area(line) > limit and min(y for _, y in line) < HEIGHT]
        return "".join("M" + "L".join(f"{x:.1f},{y:.1f}" for x, y in line[:-1]) + "Z" for line in kept)

    centres = {iso2: [round(value, 1) for value in project(*points[iso2])] for iso2 in shapes if iso2 in points}
    small = sorted(iso2 for iso2 in centres if max(map(area, shapes[iso2])) < SMALL)
    countries = {iso2: path(rings, 0.25) for iso2, rings in sorted(shapes.items()) if iso2 in centres and iso2 not in small}
    other = "".join(path(rings, 0.25) for iso2, rings in shapes.items() if iso2 not in centres)
    OUT_FILE.write_text(json.dumps({"x": LEFT, "w": RIGHT - LEFT, "h": HEIGHT, "ulkeler": countries, "diger": other,
                                    "merkez": centres, "kucuk": small}, separators=(",", ":")))
    return len(countries), len(small), HEIGHT


if __name__ == "__main__":
    places = locations()
    print("konum:", len(places), "ülke, küçük, yükseklik:", build(places), OUT_FILE.stat().st_size, "bayt")
