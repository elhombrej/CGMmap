"""Builds public/data/montevideo-corners.json from an OpenStreetMap extract of Uruguay.

A corner is a map node shared by streets with at least two different names. The file is the offline
fallback that src/trafficLights/placeValidation.ts uses when the IDE Uruguay address service does not answer.

Usage (needs `pip install osmium`, and the extract from https://download.geofabrik.de/south-america/uruguay.html):
    python scripts/build_corners.py uruguay-latest.osm.pbf public/data/montevideo-corners.json
"""

import json
import math
import sys

import osmium

# The same area as MONTEVIDEO_AREA in src/trafficLights/placeValidation.ts.
SOUTH, NORTH, WEST, EAST = -34.95, -34.69, -56.45, -56.02
STREET_TYPES = {
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
    "living_street", "pedestrian", "road", "motorway_link", "trunk_link", "primary_link",
    "secondary_link", "tertiary_link",
}
# Two crossings of the same pair of streets closer than this are the same corner.
SAME_CORNER_METERS = 120


class StreetCollector(osmium.SimpleHandler):
    """Collects, for every node of a named street, the street names that pass through it, and node positions."""

    def __init__(self) -> None:
        super().__init__()
        self.names_by_node: dict[int, set[str]] = {}
        self.positions: dict[int, tuple[float, float]] = {}

    def way(self, way: "osmium.osm.Way") -> None:
        if way.tags.get("highway") not in STREET_TYPES:
            return
        name = way.tags.get("name")
        if not name:
            return
        for node in way.nodes:
            if not node.location.valid():
                continue
            latitude, longitude = node.location.lat, node.location.lon
            if not (SOUTH <= latitude <= NORTH and WEST <= longitude <= EAST):
                continue
            self.names_by_node.setdefault(node.ref, set()).add(name.strip())
            self.positions[node.ref] = (latitude, longitude)


def distance_meters(first: tuple[float, float], second: tuple[float, float]) -> float:
    """Straight-line distance, good enough at city scale."""
    latitude_meters = (first[0] - second[0]) * 111_320
    longitude_meters = (first[1] - second[1]) * 111_320 * math.cos(math.radians(first[0]))
    return math.hypot(latitude_meters, longitude_meters)


def main(source_path: str, output_path: str) -> None:
    collector = StreetCollector()
    collector.apply_file(source_path, locations=True)
    names: list[str] = []
    name_index: dict[str, int] = {}
    points_by_pair: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for node_id, node_names in collector.names_by_node.items():
        if len(node_names) < 2:
            continue
        ordered = sorted(node_names)
        for name in ordered:
            if name not in name_index:
                name_index[name] = len(names)
                names.append(name)
        position = collector.positions[node_id]
        for first_position in range(len(ordered)):
            for second_position in range(first_position + 1, len(ordered)):
                pair = (name_index[ordered[first_position]], name_index[ordered[second_position]])
                known = points_by_pair.setdefault(pair, [])
                if all(distance_meters(position, other) > SAME_CORNER_METERS for other in known):
                    known.append(position)
    corners = [
        [first, second, round(latitude, 5), round(longitude, 5)]
        for (first, second), positions in points_by_pair.items()
        for latitude, longitude in positions
    ]
    with open(output_path, "w", encoding="utf-8") as output:
        json.dump({"source": "OpenStreetMap contributors (ODbL), Geofabrik extract", "names": names, "corners": corners}, output, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(names)} street names, {len(corners)} corners")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
