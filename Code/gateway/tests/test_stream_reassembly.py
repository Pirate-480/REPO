# test_stream_reassembly.py — StreamFrameScanner unit tests, no network.
# This is the piece that makes TCP/serial relaying correct at all: the
# frontend's decodeMavlinkBatch does NOT buffer a trailing partial frame
# across separate WebSocket messages (confirmed by reading
# Code/frontend/src/services/mavlinkDecoder.js directly), so the gateway
# must never hand it one.
from __future__ import annotations

from pymavlink.dialects.v20 import common as dialect

from frame_scan import StreamFrameScanner


def _real_heartbeat_frame(sysid: int = 1) -> bytes:
    mav = dialect.MAVLink(file=None, srcSystem=sysid, srcComponent=1)
    msg = mav.heartbeat_encode(
        dialect.MAV_TYPE_QUADROTOR, dialect.MAV_AUTOPILOT_ARDUPILOTMEGA, 0, 0, dialect.MAV_STATE_ACTIVE,
    )
    return msg.pack(mav)


def test_frame_split_across_two_reads():
    frame = _real_heartbeat_frame(sysid=4)
    split_at = len(frame) // 2
    scanner = StreamFrameScanner()

    out1, sysids1 = scanner.feed(frame[:split_at])
    assert out1 == b""
    assert sysids1 == []

    out2, sysids2 = scanner.feed(frame[split_at:])
    assert out2 == frame
    assert sysids2 == [4]


def test_garbage_byte_resync():
    frame = _real_heartbeat_frame(sysid=2)
    garbage = bytes([0x00, 0x11, 0x22, 0x33])
    scanner = StreamFrameScanner()

    out, sysids = scanner.feed(garbage + frame)
    assert out == frame
    assert sysids == [2]


def test_corrupt_crc_resync():
    good_frame = _real_heartbeat_frame(sysid=1)
    corrupt_frame = bytearray(_real_heartbeat_frame(sysid=3))
    # Flip one payload byte — breaks the CRC without touching STX/header,
    # so the scanner must resync byte-by-byte rather than getting stuck.
    header_len = 10
    corrupt_frame[header_len] ^= 0xFF
    scanner = StreamFrameScanner()

    out, sysids = scanner.feed(bytes(corrupt_frame) + good_frame)
    assert out == good_frame
    assert sysids == [1]


def test_no_data_returns_empty():
    scanner = StreamFrameScanner()
    out, sysids = scanner.feed(b"")
    assert out == b""
    assert sysids == []


def test_two_whole_frames_in_one_feed_call():
    frame1 = _real_heartbeat_frame(sysid=1)
    frame2 = _real_heartbeat_frame(sysid=2)
    scanner = StreamFrameScanner()

    out, sysids = scanner.feed(frame1 + frame2)
    assert out == frame1 + frame2
    assert sysids == [1, 2]
