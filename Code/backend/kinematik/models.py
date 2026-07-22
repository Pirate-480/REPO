# kinematik/models.py
# API veri modelleri (Frontend Sözleşmesi) — main.py'den taşındı.
from typing import List, Optional, Dict, Any
from pydantic import BaseModel


class GeoPoint(BaseModel):
    lat: float
    lon: float
    alt: float


class MissionPayload(BaseModel):
    start: GeoPoint
    goal: GeoPoint
    formation: str = "V"
    N: int = 5
    restricted_areas: Optional[List[Dict[str, Any]]] = None
    # Kullanıcının haritada çizdiği çok noktalı rotanın start/goal ARASINDAKİ ara
    # noktaları (sırayla ziyaret edilir) — bkz. _plan_chained_path. None/boş ise
    # eskisi gibi start->goal arası backend'in kendi roadmap'i doğrudan planlar.
    waypoints: Optional[List[GeoPoint]] = None
    # "Çember At" komutu — verilirse `goal` çemberin KENAR (yaklaşım) noktası
    # sayılır: sürü önce oraya normal rota/kaçınmayla gider, vardığında YENİ
    # bir komut verilene kadar bu merkez etrafında sonsuza dek döner (bkz.
    # _run_global_planner_in_process'in dairesel kuyruk eklemesi,
    # CoordinatedUAVEngine.orbit_loop_start_idx).
    orbit_center: Optional[GeoPoint] = None
    orbit_radius_m: Optional[float] = None


class ReformPayload(BaseModel):
    """Bir mission'da kalan 1-tabanli UAV numaralarini yeniden formasyona al
    (bkz. routes.py#api_reform_remaining, physics.py#SwarmEngine.reform_remaining)."""
    aircraft_ids: List[int]
    formation: str
