"""產生「合成」範例資料 data/sample.json，僅供網頁展示與測試，不是真實觀測。

模擬高屏一帶 120 個雨量站，一個西南氣流降雨中心落在山區。
"""
import json
import math
import random
from pathlib import Path

random.seed(246)

# 豪雨中心（經度, 緯度, 24h 峰值 mm, 半徑 km）
CELLS = [(120.72, 22.95, 330, 11), (120.50, 22.65, 160, 9), (120.40, 23.20, 80, 12)]


def rain24(lon, lat):
    total = 0.0
    for clon, clat, peak, r in CELLS:
        dx = (lon - clon) * 102.5  # 北緯 23 度附近 1 度經度約 102.5 km
        dy = (lat - clat) * 110.6
        total += peak * math.exp(-(dx * dx + dy * dy) / (2 * r * r))
    return max(0.0, total * random.uniform(0.85, 1.15) - 3)


stations = []
while len(stations) < 120:
    lon = random.uniform(120.25, 120.95)
    lat = random.uniform(22.45, 23.35)
    # 粗略排除台灣海峽：越往南海岸線越往東
    if lon < 120.18 + (23.35 - lat) * 0.28:
        continue
    r24 = rain24(lon, lat)
    # 短時段雨量取 24h 的一部分，讓各時段看起來合理
    frac = {"10m": 0.02, "1h": 0.1, "3h": 0.28, "6h": 0.48, "12h": 0.75, "24h": 1.0}
    rain = {k: round(r24 * f * random.uniform(0.9, 1.1), 1) for k, f in frac.items()}
    i = len(stations) + 1
    stations.append({
        "id": f"S{i:03d}",
        "name": f"範例站{i:03d}",
        "county": "高雄市" if lat > 22.6 else "屏東縣",
        "town": "",
        "belong": "合成資料",
        "lat": round(lat, 5),
        "lon": round(lon, 5),
        "rain": rain,
    })

out = {
    "source": "synthetic (fetcher/make_sample.py)",
    "obs_time": "2026-08-08T14:00:00",
    "generated_at": "2026-08-08T14:05:00+08:00",
    "sample": True,
    "stations": stations,
}
path = Path(__file__).resolve().parent.parent / "data" / "sample.json"
path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"wrote {len(stations)} stations to {path}")
