# 累積雨量 H3 熱度圖

把雨量站的累積雨量內插到 [H3](https://h3geo.org/) 六角網格上，畫成熱度圖。

![畫面](docs/screenshot.png)

> 截圖使用的是 `data/sample.json` 合成範例資料，不是真實觀測。

這是由以下幾個舊專案整合出來的第一步（方案 1：坡地災害整合儀表板的「累積雨量圖」部分）：

| 來源專案 | 沿用的東西 |
|---|---|
| s246 | 抓雨量資料的流程；246 API 的抓取程式保留在 `fetcher/fetch_rain.py`（備用，246 擋國外連線） |
| H3-Map | Leaflet + h3-js 的六角網格做法 |
| LocalWeatherStationSystem | 定時更新資料的流程（這裡改用 GitHub Actions 排程，不需要資料庫） |

## 架構

```
fetcher/fetch_cwa.py    抓中央氣象署自動雨量站 → data/latest.json（主要資料來源，只用標準函式庫）
fetcher/fetch_alerts.py 抓天氣警特報 W-C0033-001/002 → data/alerts.json
fetcher/fetch_radar.py  抓雷達整合回波圖 O-A0058-003 → data/radar.png + radar.json（去背與投影轉換在網頁端做）
fetcher/fetch_rain.py   抓水保局 246 API（備用；246 擋國外連線，需在國內主機執行）
fetcher/make_sample.py  產生合成範例資料 data/sample.json
web/                    純前端網頁（Leaflet + h3-js + topojson-client，已放在 web/vendor，不靠 CDN）
data/boundaries/        縣市、鄉鎮市區、村里界線（taiwan-atlas 的 TopoJSON，開啟圖層時才載入）
.github/workflows/pages.yml    GitHub Actions 工作流程：每 10 分鐘抓資料並部署到 GitHub Pages
```

網頁會先讀 `data/latest.json`，讀不到時自動改用 `data/sample.json`，並在畫面上標示「範例資料」。
也可以用網址參數指定資料檔：`web/?data=../data/xxx.json`。

## 網頁功能

- 摘要：最大累積雨量（測站與位置）、有效測站數、豪大雨特報縣市數，加上資料觀測時間
- 累積時段：10 分鐘、1 / 3 / 6 / 12 / 24 小時
- 網格大小：H3 解析度 6、7、8（邊長約 3.7 / 1.4 / 0.5 km）
- 計算方式
  - **內插（反距離加權，IDW）**：每格用內插半徑內所有測站加權平均，權重為距離平方的倒數；半徑外沒有測站的格子不著色。
  - **只看格內測站**：不內插，只畫有測站的格子，同格多站取最大值。
- 色階：中央氣象署累積雨量常用色階，小於 1 mm 不著色
- 圖層可自選：
  - 底圖：國土測繪中心通用電子地圖（預設）、通用電子地圖灰階、正射影像，或 OpenStreetMap、無底圖
  - 雨量網格、雷達回波、天氣警特報、雨量站、縣市界、鄉鎮市區界、村里界，各自開關
  - 村里界檔案約 4 MB、雷達圖約 1 MB，勾選時才下載
- **天氣警特報**：有豪大雨特報的縣市依等級上色並加粗框線（大雨／豪雨／大豪雨以上），其他特報（強風、低溫等）用灰色細框；
  側欄列出每則特報的時間、影響區域（點選可移過去）與內文
- **雷達回波**：氣象署原圖是含底圖、標題、色標的成品圖，網頁端只保留色標上的 66 種顏色（0–65 dBZ）、
  補上格線留下的空隙，再從經緯度網格轉成 Web Mercator 疊在地圖上（已用海岸線比對，誤差小於一個像素）
- 滑鼠移到地圖上，右上角顯示該點的鄉鎮、估計雨量、雷達回波與該縣市的警特報；點擊則用彈出視窗顯示
- **我的位置**：可用瀏覽器定位（地圖左上角也有定位按鈕）、在地圖上選點（標記可拖曳），或選縣市、鄉鎮市區；
  顯示該點 10 分鐘到 24 小時的估計雨量、所在縣市的警特報、雷達回波，以及最近的 3 個測站。
  位置存在瀏覽器（localStorage），下次開啟會自動帶出；也可以用網址 `web/?at=緯度,經度` 指定，方便分享。
  開頁面時不會自動要求定位權限，要按「目前位置」才會詢問；定位需要 https（GitHub Pages 符合）
- 雨量前 10 名測站列表，點選可移到該站
- 支援深色模式（跟隨系統設定）與手機版面，面板可以收合

同一色階的格子會用 `cellsToMultiPolygon` 合併成一個多邊形再畫，所以解析度 8、上萬格也能順暢操作。

## 資料來源：中央氣象署 O-A0002-001

「自動雨量站-雨量觀測資料」，全台約 1,000 多站，每 10 分鐘更新，內含測站 WGS84 座標與
10 分鐘、1/3/6/12/24 小時累積雨量。需要免費的 API 金鑰：到 [氣象資料開放平臺](https://opendata.cwa.gov.tw) 註冊會員後取得。

金鑰放在環境變數 `CWA_API_KEY`。**只放金鑰本身（`CWA-` 開頭），不要加 `Bearer`**，氣象署不接受 Bearer 格式。
負值（如 -998）是氣象署的特殊代碼，程式一律當作缺值，不畫在圖上。

## 本機執行

```bash
export CWA_API_KEY=CWA-xxxx
python fetcher/fetch_cwa.py --county 高雄市    # 抓真實資料（可省略 --county 抓全台）
python -m http.server 8000
# 開 http://localhost:8000/web/
```

沒有網路或 API 抓不到時，直接啟動 http.server 就會顯示範例資料。

## 啟用自動更新（GitHub Actions）

工作流程檔已放在 `.github/workflows/pages.yml`，只要在 GitHub 上設定兩件事：

1. Settings → Secrets and variables → Actions：新增 `CWA_API_KEY`（只填金鑰本身，不加 `Bearer`）。
2. Settings → Pages：Source 選 **GitHub Actions**。

之後每 10 分鐘會自動抓氣象署的雨量、警特報與雷達資料並部署網頁。三項各自獨立，其中一項失敗不影響其他項目。

## 待確認事項

- **氣象署的欄位依官方文件撰寫，尚未用真實回應驗證。** 第一次執行時可加 `--dump-raw raw.json` 檢查；欄位名稱比對不分大小寫。
- GitHub Actions 要在 repo 的 Settings → Secrets and variables → Actions 新增 `CWA_API_KEY`，並把 Settings → Pages 的 Source 設為 GitHub Actions。
- 246 API 擋國外連線，`fetch_rain.py` 的座標與累積雨量欄位也還沒核對，只能在國內主機使用。
- 內插只做簡單的 IDW，沒有考慮地形。山區測站稀疏時，估計值僅供參考。

## 授權

`web/vendor/` 內的 Leaflet（BSD-2-Clause）、h3-js（Apache-2.0）與 topojson-client（ISC）授權檔一併附上。

`data/boundaries/` 的行政區界取自 [taiwan-atlas](https://github.com/dkaoster/taiwan-atlas)（MIT，2021.9.20 版），
原始資料為內政部[村里界圖](https://data.gov.tw/dataset/7438)與[鄉鎮市區界線](https://data.gov.tw/dataset/7441)，
依[政府資料開放授權條款](https://data.gov.tw/license)使用。界線是 2021 年的版本，之後若有行政區調整需要另行更新。
