# kinematik/tests/test_state_bounded_set.py
# state.bounded_set regresyon guvencesi - mission_statuses/mission_completed_at/
# mission_arrived_at eskiden hicbir yerde sinirlanmiyordu (sadece mission_
# requests'in kendi MISSION_REQUEST_LOG_MAX kontrolu vardi), uzun oturumlarda
# sinirsiz buyuyordu.
import state


def test_var_olan_key_guncellemesi_boyutu_degistirmez():
    mapping: dict = {}
    state.bounded_set(mapping, "a", "ACCEPTED", max_size=2)
    state.bounded_set(mapping, "b", "ACCEPTED", max_size=2)
    state.bounded_set(mapping, "a", "READY", max_size=2)  # var olan key guncelleniyor
    assert mapping == {"a": "READY", "b": "ACCEPTED"}


def test_cap_asilinca_en_eski_key_atilir():
    mapping: dict = {}
    state.bounded_set(mapping, "a", 1, max_size=2)
    state.bounded_set(mapping, "b", 2, max_size=2)
    state.bounded_set(mapping, "c", 3, max_size=2)  # "a" (en eski) atilmali
    assert "a" not in mapping
    assert mapping == {"b": 2, "c": 3}


def test_varsayilan_max_size_mission_request_log_max():
    mapping: dict = {}
    for i in range(state.MISSION_REQUEST_LOG_MAX + 5):
        state.bounded_set(mapping, f"m{i}", i)
    assert len(mapping) == state.MISSION_REQUEST_LOG_MAX
    assert "m0" not in mapping  # en eski 5 tanesi atildi
    assert f"m{state.MISSION_REQUEST_LOG_MAX + 4}" in mapping
