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
fetcher/fetch_rain.py   抓水保局 246 API（備用；246 擋國外連線，需在國內主機執行）
fetcher/make_sample.py  產生合成範例資料 data/sample.json
web/                    純前端網頁（Leaflet + h3-js，已放在 web/vendor，不靠 CDN）
docs/github-actions-pages.yml  GitHub Actions 工作流程（需手動放到 .github/workflows/，見下方）
```

網頁會先讀 `data/latest.json`，讀不到時自動改用 `data/sample.json`，並在畫面上標示「範例資料」。
也可以用網址參數指定資料檔：`web/?data=../data/xxx.json`。

## 網頁功能

- 累積時段：1 / 3 / 6 / 12 / 24 小時
- 網格大小：H3 解析度 6、7、8（邊長約 3.7 / 1.4 / 0.5 km）
- 計算方式
  - **內插（反距離加權，IDW）**：每格用內插半徑內所有測站加權平均，權重為距離平方的倒數；半徑外沒有測站的格子不著色。
  - **只看格內測站**：不內插，只畫有測站的格子，同格多站取最大值。
- 色階：中央氣象署累積雨量常用色階，小於 1 mm 不著色
- 點擊網格顯示估計雨量、參考測站數與 H3 編號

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

工作流程檔放在 `docs/github-actions-pages.yml`，需要在 GitHub 網頁上手動建立：

1. 在 repo 點 **Add file → Create new file**，檔名填 `.github/workflows/pages.yml`，內容貼上 `docs/github-actions-pages.yml` 的全文後 commit。
2. Settings → Secrets and variables → Actions：新增 `CWA_API_KEY`（只填金鑰本身，不加 `Bearer`）。
3. Settings → Pages：Source 選 **GitHub Actions**。

之後每 10 分鐘會自動抓氣象署資料並部署網頁。

## 待確認事項

- **氣象署的欄位依官方文件撰寫，尚未用真實回應驗證。** 第一次執行時可加 `--dump-raw raw.json` 檢查；欄位名稱比對不分大小寫。
- GitHub Actions 要在 repo 的 Settings → Secrets and variables → Actions 新增 `CWA_API_KEY`，並把 Settings → Pages 的 Source 設為 GitHub Actions。
- 246 API 擋國外連線，`fetch_rain.py` 的座標與累積雨量欄位也還沒核對，只能在國內主機使用。
- 內插只做簡單的 IDW，沒有考慮地形。山區測站稀疏時，估計值僅供參考。

## 授權

`web/vendor/` 內的 Leaflet（BSD-2-Clause）與 h3-js（Apache-2.0）授權檔一併附上。
