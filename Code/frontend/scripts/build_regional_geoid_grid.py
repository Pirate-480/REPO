"""Crop GeographicLib geoid PGM files into compact browser calibration grids.

The source PGM uses a global north-to-south, 0E-to-360E grid with 16-bit
big-endian samples. Output samples are little-endian and cover only the
configured operational envelope. The accompanying JSON contains everything
the browser needs for bilinear interpolation.
"""

from __future__ import annotations

import argparse
import json
import re
import struct
from pathlib import Path


def parse_header(data: bytes) -> tuple[int, int, int, float, float]:
    if not data.startswith(b"P5"):
        raise ValueError("Expected a binary PGM (P5)")

    cursor = 2
    tokens: list[bytes] = []
    comments: list[str] = []
    while len(tokens) < 3:
        while cursor < len(data) and data[cursor] in b" \t\r\n":
            cursor += 1
        if data[cursor] == ord("#"):
            end = data.index(b"\n", cursor)
            comments.append(data[cursor + 1:end].decode("ascii", errors="replace").strip())
            cursor = end + 1
            continue
        end = cursor
        while end < len(data) and data[end] not in b" \t\r\n":
            end += 1
        tokens.append(data[cursor:end])
        cursor = end

    while cursor < len(data) and data[cursor] in b" \t\r\n":
        cursor += 1

    width, height, maximum = map(int, tokens)
    if maximum != 65535:
        raise ValueError(f"Expected 16-bit samples, got max value {maximum}")

    def comment_number(name: str) -> float:
        pattern = re.compile(rf"^{re.escape(name)}\s+([-+0-9.eE]+)$")
        for comment in comments:
            match = pattern.match(comment)
            if match:
                return float(match.group(1))
        raise ValueError(f"Missing {name} metadata")

    return width, height, cursor, comment_number("Offset"), comment_number("Scale")


def crop_grid(
    source: Path,
    output_dir: Path,
    model: str,
    bounds: tuple[float, float, float, float],
    region_name: str,
) -> None:
    data = source.read_bytes()
    width, height, pixel_start, offset, scale = parse_header(data)
    latitude_step = 180.0 / (height - 1)
    longitude_step = 360.0 / width
    south, west, north, east = bounds

    first_row = round((90.0 - north) / latitude_step)
    last_row = round((90.0 - south) / latitude_step)
    first_col = round((west % 360.0) / longitude_step)
    last_col = round((east % 360.0) / longitude_step)
    if not (0 <= first_row <= last_row < height and 0 <= first_col <= last_col < width):
        raise ValueError("Requested bounds must be a non-wrapping subset of the source grid")

    rows = last_row - first_row + 1
    columns = last_col - first_col + 1
    output = bytearray(rows * columns * 2)
    output_offset = 0
    for row in range(first_row, last_row + 1):
        source_offset = pixel_start + (row * width + first_col) * 2
        for column in range(columns):
            value = struct.unpack_from(">H", data, source_offset + column * 2)[0]
            struct.pack_into("<H", output, output_offset, value)
            output_offset += 2

    output_dir.mkdir(parents=True, exist_ok=True)
    stem = model.lower()
    binary_name = f"{stem}-{region_name}-5min.bin"
    (output_dir / binary_name).write_bytes(output)
    metadata = {
        "model": model,
        "description": f"WGS84 {model} geoid separation, 5-minute grid",
        "source": "GeographicLib/NGA",
        "binary": binary_name,
        "encoding": "uint16-little-endian",
        "rows": rows,
        "columns": columns,
        "originLatitude": 90.0 - first_row * latitude_step,
        "originLongitude": first_col * longitude_step,
        "latitudeStep": -latitude_step,
        "longitudeStep": longitude_step,
        "offsetMeters": offset,
        "scaleMeters": scale,
        "bounds": {
            "south": 90.0 - last_row * latitude_step,
            "west": first_col * longitude_step,
            "north": 90.0 - first_row * latitude_step,
            "east": last_col * longitude_step,
        },
    }
    (output_dir / f"{stem}-{region_name}-5min.json").write_text(
        json.dumps(metadata, indent=2) + "\n", encoding="ascii"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("model", choices=("EGM96", "EGM2008"))
    parser.add_argument("--south", type=float, default=34.0)
    parser.add_argument("--west", type=float, default=24.0)
    parser.add_argument("--north", type=float, default=44.0)
    parser.add_argument("--east", type=float, default=48.0)
    parser.add_argument("--region-name", default="turkey")
    args = parser.parse_args()
    crop_grid(
        args.source,
        args.output_dir,
        args.model,
        (args.south, args.west, args.north, args.east),
        args.region_name,
    )


if __name__ == "__main__":
    main()
