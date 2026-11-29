"""Refresh a bounded Bengaluru snapshot from the OpenStreetMap public data API."""
from datetime import datetime, timezone
from xml.etree import ElementTree
from .intelligence import fetch, store

URL = "https://api.openstreetmap.org/api/0.6/map?bbox=77.585,12.966,77.603,12.983"


def parse(raw):
    root = ElementTree.fromstring(raw)
    nodes = {node.attrib["id"]: (float(node.attrib["lat"]), float(node.attrib["lon"]))
             for node in root.findall("node")}
    seen = set()
    points = []
    for item in root:
        kind = item.tag
        if kind not in {"node", "way"}:
            continue
        tags = {tag.attrib["k"]: tag.attrib["v"] for tag in item.findall("tag")}
        service = tags.get("amenity")
        name = tags.get("name") or tags.get("brand") or tags.get("operator")
        if service not in {"bank", "atm"} or not name:
            continue
        number = item.attrib["id"]
        if kind == "node":
            latitude, longitude = nodes[number]
        else:
            locations = [nodes[nd.attrib["ref"]] for nd in item.findall("nd") if nd.attrib["ref"] in nodes]
            if not locations:
                continue
            latitude = sum(point[0] for point in locations) / len(locations)
            longitude = sum(point[1] for point in locations) / len(locations)
        key = (name.casefold(), service, round(latitude, 4), round(longitude, 4))
        if key in seen:
            continue
        seen.add(key)
        points.append(dict(id=f"{kind}/{number}", name=name, kind=service, latitude=latitude, longitude=longitude,
                           url=f"https://www.openstreetmap.org/{kind}/{number}"))
    return sorted(points, key=lambda p: p["name"].casefold())


def main(raw=None):
    points = parse(raw if raw is not None else fetch(URL, limit=16_000_000))
    if not points:
        raise RuntimeError("Source returned no named services")
    store("map.json", {"source": "OpenStreetMap contributors · Bengaluru central area",
                       "url": URL, "retrieved": datetime.now(timezone.utc).isoformat(), "points": points})
    print(f"Saved {len(points)} mapped services")


if __name__ == "__main__":
    main()
