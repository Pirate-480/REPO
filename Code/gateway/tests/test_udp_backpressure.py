import asyncio

from transports.udp_transport import INBOUND_QUEUE_MAX_SIZE, UdpTransport


def test_udp_transport_drops_oldest_datagram_when_reader_is_slow():
    transport = UdpTransport("127.0.0.1", 14550, "listen")

    for sequence in range(INBOUND_QUEUE_MAX_SIZE + 10):
        transport._on_datagram(sequence.to_bytes(4, "little"), ("127.0.0.1", 14551))

    assert transport._queue.qsize() == INBOUND_QUEUE_MAX_SIZE
    oldest_retained = asyncio.run(transport.read())
    assert int.from_bytes(oldest_retained, "little") == 10
