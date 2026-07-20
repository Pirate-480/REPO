# kinematik/main.py — GCS backend giriş noktası (Uygulama montajı).
#
# Asıl mantık artık burada değil: models.py (Pydantic sözleşmeleri),
# state.py (paylaşılan mutable durum), validation.py, mavlink_codec.py,
# physics.py (CoordinatedUAVEngine/SwarmEngine), planner.py (aktif global
# planlayıcı), mission_tasks.py (asenkron görev orkestrasyonu), simulation.py
# (50Hz ana döngü), routes.py (tüm HTTP/WS endpoint'leri) — bkz. CHANGELOG.md
# "main.py modülerleştirme" girdisi. Bu dosya sadece: sys.path bootstrap
# (aşağıdaki tüm local import'lardan ÖNCE çalışmalı), FastAPI app'i kurmak,
# CORS'u eklemek, router'ı bağlamak ve sim döngüsünü başlatmaktan ibaret.
import asyncio
import sys
from pathlib import Path

# Add project root and kinematik directories to Python's system path to resolve imports
# (uav paketi kinematik/uav_adapter.py tarafından kendi sys.path.insert'iyle
# AYRICA eklenir, bkz. o dosya — PROJECT_ROOT zaten burada eklendiğinden bu
# ikinci ekleme sadece uav_adapter.py'nin bağımsız çalıştırılabilmesi için
# bir güvenlik ağı, normal akışta gereksiz tekrar değil).
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(PROJECT_ROOT))
sys.path.append(str(PROJECT_ROOT / "kinematik"))
# NOT: eski (route_core tabanlı) planlayıcı artık kullanılmıyor — kodu +
# 29GB store'u + 889MB DEM'i eski_yol/ altında ARŞİV olarak duruyor, bu
# sys.path'e BİLEREK eklenmiyor (bkz. CHANGELOG.md "uav motoru entegrasyonu"
# girdisi — aktif planlayıcı artık uav_adapter.py/uav_bridge.py).

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routes import router
from simulation import simulation_loop

app = FastAPI(title="UAV Swarm Orchestrator")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


@app.on_event("startup")
async def start_simulation():
    asyncio.create_task(simulation_loop())
