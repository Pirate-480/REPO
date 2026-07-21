# kinematik/tests/test_orphan_cleanup.py
# Mission yaşam döngüsü / öksüz temizliği regresyon güvencesi — bkz.
# state.py'nin "Mission yaşam döngüsü" notu ve simulation.py#
# cleanup_orphaned_missions. Gerçek SwarmEngine GEREKMEZ: temizlik sadece
# dict'ler üzerinde çalışır, sahte (sentinel) nesneler yeterli.
import pytest

import simulation
import state


@pytest.fixture(autouse=True)
def _clean_state():
    """Her test kendi izole state'iyle başlasın/bitsin — paylaşılan modül
    state'i diğer testlere (özellikle test_main_smoke'un gerçek mission
    akışına) sızmasın."""
    saved = (
        dict(state.active_missions), dict(state.mission_route_packets),
        dict(state.mission_packet_log), dict(state.mission_ws_clients),
        dict(state.mission_orphaned_at),
    )
    state.active_missions.clear()
    state.mission_route_packets.clear()
    state.mission_packet_log.clear()
    state.mission_ws_clients.clear()
    state.mission_orphaned_at.clear()
    yield
    (a, rp, pl, wc, oa) = saved
    state.active_missions.clear(); state.active_missions.update(a)
    state.mission_route_packets.clear(); state.mission_route_packets.update(rp)
    state.mission_packet_log.clear(); state.mission_packet_log.update(pl)
    state.mission_ws_clients.clear(); state.mission_ws_clients.update(wc)
    state.mission_orphaned_at.clear(); state.mission_orphaned_at.update(oa)


def _fake_mission(mission_id: str, orphaned_at: float | None = None, clients: int = 0):
    state.active_missions[mission_id] = object()  # SwarmEngine yerine sentinel
    state.mission_route_packets[mission_id] = b"GPLN..."
    state.mission_packet_log[mission_id] = ["paket"]
    if clients > 0:
        state.mission_ws_clients[mission_id] = clients
    if orphaned_at is not None:
        state.mission_orphaned_at[mission_id] = orphaned_at


def test_grace_suresi_dolan_oksuz_kaldirilir():
    now = 1000.0
    _fake_mission("eski", orphaned_at=now - state.MISSION_ORPHAN_GRACE_S - 1)
    removed = simulation.cleanup_orphaned_missions(now=now)
    assert removed == ["eski"]
    assert "eski" not in state.active_missions
    assert "eski" not in state.mission_route_packets
    assert "eski" not in state.mission_packet_log
    assert "eski" not in state.mission_orphaned_at


def test_grace_suresi_dolmamis_oksuz_korunur():
    now = 1000.0
    _fake_mission("taze", orphaned_at=now - state.MISSION_ORPHAN_GRACE_S + 5)
    assert simulation.cleanup_orphaned_missions(now=now) == []
    assert "taze" in state.active_missions
    assert "taze" in state.mission_orphaned_at  # saat işlemeye devam eder


def test_istemcisi_olan_mission_hic_dokunulmaz():
    now = 1000.0
    # Damga eski AMA istemci bağlı (yarış durumu) — silinmek yerine damga
    # temizlenir, mission yaşar.
    _fake_mission("canli", orphaned_at=now - state.MISSION_ORPHAN_GRACE_S - 99, clients=1)
    assert simulation.cleanup_orphaned_missions(now=now) == []
    assert "canli" in state.active_missions
    assert "canli" not in state.mission_orphaned_at  # damga düşürüldü


def test_damgasiz_mission_asla_silinmez():
    _fake_mission("baglanti-kopmadi")  # orphaned_at YOK (istemcisi hiç kopmadı)
    assert simulation.cleanup_orphaned_missions(now=99999.0) == []
    assert "baglanti-kopmadi" in state.active_missions


def test_oksuz_mission_dizini_silinir():
    """mission_tasks.py'nin missions/{id}/ altinda yazdigi path.csv vb. -
    eskiden in-memory temizlik disinda hic silinmiyordu (disk uzerinde kalici
    olarak birikiyordu, bu checkout'ta 20+ eski mission klasoru bulundu)."""
    now = 1000.0
    mission_id = "dizin-testi"
    mission_dir = state.PROJECT_ROOT / "kinematik" / "missions" / mission_id
    mission_dir.mkdir(parents=True, exist_ok=True)
    (mission_dir / "path.csv").write_text("x,y,z\n")
    try:
        _fake_mission(mission_id, orphaned_at=now - state.MISSION_ORPHAN_GRACE_S - 1)
        removed = simulation.cleanup_orphaned_missions(now=now)
        assert removed == [mission_id]
        assert not mission_dir.exists()
    finally:
        import shutil
        shutil.rmtree(mission_dir, ignore_errors=True)


def test_dizin_yokken_temizlik_hata_vermez():
    """Planlama basarisiz olup mission_dir hic olusturulmadiysa (ör. validation
    hatasi) shutil.rmtree(ignore_errors=True) sessizce gecmeli, exception
    atmamali."""
    now = 1000.0
    _fake_mission("dizin-yok", orphaned_at=now - state.MISSION_ORPHAN_GRACE_S - 1)
    assert simulation.cleanup_orphaned_missions(now=now) == ["dizin-yok"]
