# frame_scan.py — minimal MAVLink frame boundary/CRC scanner.
#
# This is NOT a MAVLink parser: it never decodes message fields. Its only
# jobs are (1) finding where one complete, CRC-valid frame ends and the next
# begins inside a byte stream that may split frames across separate read()
# calls (TCP/serial only — UDP datagrams are already frame-aligned by the
# OS/kernel, so UDP never uses this), and (2) peeking a frame's *sender*
# sysid for logging/health only. The frontend (Code/frontend/src/services/
# mavlinkDecoder.js) already does 100% of the real field-level decoding —
# duplicating that here would be redundant and a source of protocol drift.
#
# Byte layout mirrors mavlinkDecoder.js's frameMetadata()/x25crc() exactly
# (same STX values, same header byte offsets, same resync-on-CRC-mismatch
# strategy) so the gateway can never disagree with the frontend about what
# counts as a valid frame.
from __future__ import annotations

from dataclasses import dataclass

from gateway_logging import log_event, log_trace_event

MAVLINK_V1_STX = 0xFE
MAVLINK_V2_STX = 0xFD
MAVLINK_V1_HEADER_SIZE = 6   # STX, len, seq, sysid, compid, msgid
MAVLINK_V2_HEADER_SIZE = 10  # STX, len, incompat, compat, seq, sysid, compid, msgid(3B LE)
CRC_SIZE = 2
SIGNATURE_SIZE = 13
INCOMPAT_FLAG_SIGNED = 0x01
# This gateway only needs to recognize a valid frame's boundaries, not verify
# a signature — matching mavlinkDecoder.js's own "signed frames are parsed
# and marked, but signature verification remains the responsibility of the
# authenticated transport" stance.
SUPPORTED_INCOMPAT_FLAGS = INCOMPAT_FLAG_SIGNED

# Generated from Code/frontend/node_modules/mavlink-mappings/dist/lib/
# magic-numbers.js's MSG_ID_MAGIC_NUMBER export (336 entries) — the exact
# table the frontend's own decoder trusts, not pymavlink's own (potentially
# differently-versioned) dialect table. Keeping these in lockstep is the
# whole point: the gateway must never accept/reject a frame the frontend
# would disagree with.
CRC_EXTRA_BY_MSGID: dict[int, int] = {
    0: 50, 1: 124, 2: 137, 4: 237, 5: 217, 6: 104, 7: 119, 11: 89, 20: 214,
    21: 159, 22: 220, 23: 168, 24: 24, 25: 23, 26: 170, 27: 144, 28: 67,
    29: 115, 30: 39, 31: 246, 32: 185, 33: 104, 34: 237, 35: 244, 36: 222,
    37: 212, 38: 9, 39: 254, 40: 230, 41: 28, 42: 28, 43: 132, 44: 221,
    45: 232, 46: 11, 47: 153, 48: 41, 49: 39, 50: 78, 51: 196, 54: 15,
    55: 3, 61: 167, 62: 183, 63: 119, 64: 191, 65: 118, 66: 148, 67: 21,
    69: 243, 70: 124, 73: 38, 74: 20, 75: 158, 76: 152, 77: 143, 81: 106,
    82: 49, 83: 22, 84: 143, 85: 140, 86: 5, 87: 150, 89: 231, 90: 183,
    91: 63, 92: 54, 93: 47, 100: 175, 101: 102, 102: 158, 103: 208,
    104: 56, 105: 93, 106: 138, 107: 108, 108: 32, 109: 185, 110: 84,
    111: 34, 112: 174, 113: 124, 114: 237, 115: 4, 116: 76, 117: 128,
    118: 56, 119: 116, 120: 134, 121: 237, 122: 203, 123: 250, 124: 87,
    125: 203, 126: 220, 127: 25, 128: 226, 129: 46, 130: 29, 131: 223,
    132: 85, 133: 6, 134: 229, 135: 203, 136: 1, 137: 195, 138: 109,
    139: 168, 140: 181, 141: 47, 142: 72, 143: 131, 144: 127, 146: 103,
    147: 154, 148: 178, 149: 200, 150: 134, 151: 219, 152: 208, 153: 188,
    154: 84, 155: 22, 156: 19, 157: 21, 158: 134, 160: 78, 161: 68,
    162: 189, 163: 127, 164: 154, 165: 21, 166: 21, 167: 144, 168: 1,
    169: 234, 170: 73, 171: 181, 172: 22, 173: 83, 174: 167, 175: 138,
    176: 234, 177: 240, 178: 47, 179: 189, 180: 52, 181: 174, 182: 229,
    183: 85, 184: 159, 185: 186, 186: 72, 191: 92, 192: 36, 193: 71,
    194: 98, 195: 120, 200: 134, 201: 205, 214: 69, 215: 101, 216: 50,
    217: 202, 218: 17, 219: 162, 220: 34, 221: 71, 222: 15, 223: 119,
    224: 102, 225: 208, 226: 207, 230: 163, 231: 105, 232: 151, 233: 35,
    234: 150, 235: 179, 241: 90, 242: 104, 243: 85, 244: 95, 245: 130,
    246: 184, 247: 81, 248: 8, 249: 204, 250: 49, 251: 170, 252: 44,
    253: 83, 254: 46, 256: 71, 257: 131, 258: 187, 259: 92, 260: 146,
    261: 179, 262: 12, 263: 133, 264: 49, 265: 26, 266: 193, 267: 35,
    268: 14, 269: 109, 270: 59, 271: 22, 275: 126, 276: 18, 277: 62,
    280: 70, 281: 48, 282: 123, 283: 74, 284: 99, 285: 137, 286: 210,
    287: 1, 288: 20, 295: 234, 296: 50, 299: 19, 301: 243, 310: 28,
    311: 95, 320: 243, 321: 88, 322: 243, 323: 78, 324: 132, 330: 23,
    331: 91, 332: 236, 333: 231, 334: 72, 335: 225, 336: 245, 339: 199,
    340: 99, 350: 232, 360: 11, 369: 151, 370: 75, 371: 10, 373: 117,
    375: 251, 385: 147, 386: 132, 387: 4, 388: 8, 395: 0, 396: 50,
    400: 110, 401: 183, 414: 109, 415: 161, 420: 20, 435: 134, 436: 193,
    437: 30, 440: 66, 441: 169, 510: 245, 511: 28, 512: 184, 8002: 218,
    8003: 231, 8004: 172, 8005: 251, 8006: 97, 8007: 64, 8008: 234,
    8009: 144, 8010: 155, 8011: 20, 8012: 54, 8013: 222, 8014: 200,
    8015: 23, 8016: 149, 9000: 113, 9005: 117, 10001: 209, 10002: 186,
    10003: 4, 10004: 133, 10005: 103, 10006: 193, 10007: 71, 10008: 240,
    11000: 134, 11001: 15, 11002: 234, 11003: 64, 11004: 11, 11005: 93,
    11010: 46, 11011: 106, 11020: 205, 11030: 144, 11031: 133, 11032: 85,
    11033: 195, 11034: 79, 11035: 128, 11036: 177, 11037: 130, 11038: 47,
    11039: 142, 11040: 132, 11041: 208, 11042: 201, 11043: 193, 11044: 189,
    12900: 114, 12901: 254, 12902: 140, 12903: 249, 12904: 77, 12905: 49,
    12915: 94, 12918: 139, 12919: 7, 12920: 20, 42000: 227, 42001: 239,
    60010: 208, 60011: 183, 60012: 99, 60013: 129, 60014: 134, 60040: 156,
    60045: 14, 60046: 171,
}

# Bounded — a stream that never produces a valid frame (garbage source, wrong
# baud rate) must not let the internal buffer grow unboundedly forever.
DEFAULT_MAX_BUFFER_BYTES = 8192


@dataclass(frozen=True)
class FrameHeader:
    version: int
    sysid: int
    compid: int
    msgid: int
    payload_length: int
    header_len: int
    signed: bool


def _x25_accumulate(crc: int, byte: int) -> int:
    tmp = (byte & 0xFF) ^ (crc & 0xFF)
    tmp = (tmp ^ (tmp << 4)) & 0xFF
    return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xFFFF


def _x25crc(frame_without_crc: bytes, magic: int) -> int:
    """CRC over frame_without_crc[1:] (skips STX) plus the message's magic
    number appended — identical algorithm/order to mavlinkDecoder.js's
    x25crc()."""
    crc = 0xFFFF
    for byte in frame_without_crc[1:]:
        crc = _x25_accumulate(crc, byte)
    crc = _x25_accumulate(crc, magic)
    return crc


def parse_header(buf: bytes, offset: int) -> FrameHeader | None:
    """Returns None if `buf` doesn't yet contain enough bytes at `offset` to
    read a full header — NOT the same as "invalid data", just "not enough
    bytes yet" (caller should wait for more)."""
    if offset >= len(buf):
        return None
    start_byte = buf[offset]
    if start_byte == MAVLINK_V2_STX:
        version, header_len = 2, MAVLINK_V2_HEADER_SIZE
    elif start_byte == MAVLINK_V1_STX:
        version, header_len = 1, MAVLINK_V1_HEADER_SIZE
    else:
        return None
    if offset + header_len > len(buf):
        return None
    if version == 2:
        incompat_flags = buf[offset + 2]
        return FrameHeader(
            version=2,
            sysid=buf[offset + 5],
            compid=buf[offset + 6],
            msgid=buf[offset + 7] | (buf[offset + 8] << 8) | (buf[offset + 9] << 16),
            payload_length=buf[offset + 1],
            header_len=header_len,
            signed=bool(incompat_flags & INCOMPAT_FLAG_SIGNED),
        )
    return FrameHeader(
        version=1,
        sysid=buf[offset + 3],
        compid=buf[offset + 4],
        msgid=buf[offset + 5],
        payload_length=buf[offset + 1],
        header_len=header_len,
        signed=False,
    )


def peek_datagram_sysid(datagram: bytes) -> int | None:
    """UDP-only: single-pass, NON-CRC-validated best-effort peek at the
    sender's own sysid, for gateway-side logging/health tagging only. UDP
    datagrams are forwarded byte-for-byte to browsers regardless of this
    result — this is never used to accept/reject/modify the datagram."""
    header = parse_header(datagram, 0)
    return header.sysid if header is not None else None


class StreamFrameScanner:
    """One instance per TCP/serial vehicle connection — carries a trailing
    partial frame across feed() calls, which is exactly the reassembly
    Code/frontend/src/services/mavlinkDecoder.js's decodeMavlinkBatch does
    NOT do across separate WebSocket messages (confirmed: each call is
    decoded independently, any trailing partial frame is silently dropped,
    never buffered for next time). For a byte STREAM transport (unlike a
    frame-aligned UDP datagram) that reassembly has to happen somewhere, and
    it must happen here — the browser side has no way to do it after the
    fact.

    Only whole, CRC-validated frames are ever returned for forwarding.
    Garbage or misaligned bytes are dropped via a byte-by-byte STX rescan on
    any CRC mismatch (mirrors mavlinkDecoder.js's own `offset += 1; continue`
    resync-on-corruption strategy) — never forwarded, never crash the
    scanner.
    """

    def __init__(self, max_buffer_bytes: int = DEFAULT_MAX_BUFFER_BYTES, label: str = "unknown") -> None:
        self._buffer = bytearray()
        self._max_buffer_bytes = max_buffer_bytes
        # Identifies which vehicle's stream this is in the two log_event/
        # log_trace_event calls below — see vehicle.py's construction
        # (StreamFrameScanner(..., label=spec.label)). Purely a logging tag;
        # never affects parsing.
        self._label = label

    def feed(self, chunk: bytes) -> tuple[bytes, list[int]]:
        """Returns (validated_frame_bytes_concatenated, sysids_seen_in_order)
        — sysids are the FRAME SENDER's own id (see module docstring), one
        entry per validated frame, in the order they were found."""
        self._buffer.extend(chunk)
        out = bytearray()
        sysids: list[int] = []
        offset = 0
        buf = self._buffer
        # Bytes skipped via the offset+=1 resync path below (unrecognized
        # STX or a CRC mismatch) — previously untracked, so a noisy/
        # misconfigured link (wrong baud rate, EM interference, a non-
        # MAVLink source) was completely invisible in the logs. Reported as
        # ONE trace-tier summary per feed() call rather than per byte —
        # this loop can resync many times in a single call on a truly
        # garbage stream, which would otherwise flood even the TRACE tier.
        resynced_bytes = 0

        while offset < len(buf):
            header = parse_header(bytes(buf), offset)
            if header is None:
                start_byte = buf[offset]
                if start_byte not in (MAVLINK_V1_STX, MAVLINK_V2_STX):
                    offset += 1
                    resynced_bytes += 1
                    continue
                # A recognized STX but not enough bytes yet for a full
                # header — stop here and wait for more data.
                break

            if header.version == 2 and (self._peek_incompat_flags(buf, offset) & ~SUPPORTED_INCOMPAT_FLAGS) != 0:
                offset += 1
                resynced_bytes += 1
                continue

            signature_len = SIGNATURE_SIZE if header.signed else 0
            unsigned_frame_size = header.header_len + header.payload_length + CRC_SIZE
            frame_size = unsigned_frame_size + signature_len
            if offset + frame_size > len(buf):
                # Full header seen, but the payload/CRC/signature hasn't
                # fully arrived yet — stop here and wait for more data.
                break

            magic = CRC_EXTRA_BY_MSGID.get(header.msgid)
            frame_without_crc = bytes(buf[offset:offset + unsigned_frame_size - CRC_SIZE])
            received_crc = buf[offset + header.header_len + header.payload_length] | (
                buf[offset + header.header_len + header.payload_length + 1] << 8
            )
            computed_crc = None if magic is None else _x25crc(frame_without_crc, magic)
            if computed_crc is None or received_crc != computed_crc:
                offset += 1
                resynced_bytes += 1
                continue

            out.extend(buf[offset:offset + frame_size])
            sysids.append(header.sysid)
            offset += frame_size

        if resynced_bytes > 0:
            log_trace_event(
                "frame_scan", "stream.resynced",
                "Skipped one or more bytes to resync onto a valid frame boundary.",
                vehicle=self._label, resynced_bytes=resynced_bytes, frames_recovered=len(sysids),
            )

        # Retain only the unresolved tail for the next feed() call.
        del self._buffer[:offset]
        if len(self._buffer) > self._max_buffer_bytes:
            # Never found a valid frame across a very long run of bytes
            # (garbage source, wrong baud rate) — drop the buffer rather
            # than grow it forever. A real source will resync on its next
            # valid frame regardless. Previously silent — this is exactly
            # the kind of "the link is misconfigured/noisy" condition an
            # operator needs surfaced, not just an internal buffer reset.
            log_event(
                "WARNING", "frame_scan", "buffer.dropped",
                "Stream buffer exceeded its max size without finding a valid frame; the buffer was cleared.",
                vehicle=self._label, dropped_bytes=len(self._buffer), max_buffer_bytes=self._max_buffer_bytes,
            )
            self._buffer.clear()
        return bytes(out), sysids

    @staticmethod
    def _peek_incompat_flags(buf: bytearray, offset: int) -> int:
        return buf[offset + 2]
