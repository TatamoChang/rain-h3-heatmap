/* 累積雨量 H3 熱度圖
 * 資料: ../data/latest.json（fetcher/fetch_cwa.py 產生），讀不到時改用 ../data/sample.json
 * 行政區界: ../data/boundaries/*.json（taiwan-atlas，內政部資料轉成的 TopoJSON），開啟圖層時才載入
 */
(function () {
  'use strict';

  // 中央氣象署累積雨量常用色階（下限 mm, 顏色）。小於 1 mm 不畫。
  const BINS = [
    [1, '#c1c1c1'], [2, '#99ffff'], [6, '#00ccff'], [10, '#0099ff'], [15, '#0166ff'],
    [20, '#329900'], [30, '#33ff00'], [40, '#ffff00'], [50, '#ffcc00'], [70, '#ff9900'],
    [90, '#ff0000'], [110, '#cc0000'], [130, '#990000'], [150, '#990099'],
    [200, '#cc00cc'], [300, '#ff00ff'],
  ];
  const binIndex = (v) => {
    for (let i = BINS.length - 1; i >= 0; i--) if (v >= BINS[i][0]) return i;
    return -1;
  };

  const $ = (id) => document.getElementById(id);
  const ui = {
    period: $('period'), res: $('res'), method: $('method'), radius: $('radius'),
    radiusOut: $('radiusOut'), opacity: $('opacity'),
  };

  const map = L.map('map', { preferCanvas: true }).setView([23.0, 120.6], 9);

  // 疊放順序（下→上）：網格 < 村里界 < 鄉鎮界 < 縣市界 < 雨量站。
  // 每個 pane 用自己的 canvas，才能照順序疊，不受加入先後影響。
  function makePane(name, zIndex) {
    map.createPane(name).style.zIndex = zIndex;
    return L.canvas({ pane: name });
  }
  const renderers = {
    hex: makePane('hexPane', 400),
    villages: makePane('villagePane', 410),
    towns: makePane('townPane', 420),
    counties: makePane('countyPane', 430),
    stations: makePane('stationPane', 450),
  };
  for (const name of ['hexPane', 'villagePane', 'townPane', 'countyPane']) {
    map.getPane(name).style.pointerEvents = 'none'; // 點擊要穿透到地圖，才能查網格雨量
  }

  // 國土測繪中心 WMTS（GoogleMapsCompatible 圖磚，網址順序是 z/y/x）
  const nlsc = (layer) => L.tileLayer(
    `https://wmts.nlsc.gov.tw/wmts/${layer}/default/GoogleMapsCompatible/{z}/{y}/{x}`, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://maps.nlsc.gov.tw/">內政部國土測繪中心</a>',
    });
  const basemaps = {
    emap: nlsc('EMAP'),
    emapGray: nlsc('EMAP01'),
    photo: nlsc('PHOTO2'),
    osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    none: null,
  };
  let currentBasemap = null;

  const hexLayer = L.layerGroup().addTo(map);
  const stationLayer = L.layerGroup().addTo(map);
  const BOUNDARY_SRC = {
    towns: '../data/boundaries/towns-10t.json',      // 含 towns、counties
    villages: '../data/boundaries/villages-10t.json', // 含 villages（檔案較大，開啟時才載入）
  };
  const BOUNDARY_STYLE = {
    counties: { color: '#222', weight: 1.6, opacity: 0.9 },
    towns: { color: '#444', weight: 0.9, opacity: 0.8, dashArray: '4 3' },
    villages: { color: '#666', weight: 0.6, opacity: 0.7 },
  };
  const boundaryLayers = {}; // counties / towns / villages -> L.GeoJSON
  const topoCache = {};      // 檔案路徑 -> Promise<topology>
  let data = null;
  let cellValues = new Map(); // h3 index -> { value, n }

  // ---------- 計算 ----------

  function validStations(period) {
    return data.stations.filter((s) => s.rain && s.rain[period] != null);
  }

  /** 反距離加權：每個站把半徑內的網格都登記一次，再對每格做加權平均。 */
  function computeIdw(stations, period, res, radiusKm) {
    const spacing = h3.getHexagonEdgeLengthAvg(res, 'km') * Math.sqrt(3);
    const k = Math.ceil(radiusKm / spacing) + 1;
    const acc = new Map(); // cell -> [sumW, sumWV, n, exact]
    for (const s of stations) {
      const origin = h3.latLngToCell(s.lat, s.lon, res);
      const v = s.rain[period];
      for (const cell of h3.gridDisk(origin, k)) {
        const [clat, clon] = h3.cellToLatLng(cell);
        const d = h3.greatCircleDistance([clat, clon], [s.lat, s.lon], 'km');
        if (d > radiusKm) continue;
        let a = acc.get(cell);
        if (!a) acc.set(cell, (a = [0, 0, 0, null]));
        if (d < 0.05) { a[3] = v; a[2]++; continue; } // 站幾乎就在格中心
        const w = 1 / (d * d);
        a[0] += w; a[1] += w * v; a[2]++;
      }
    }
    const out = new Map();
    for (const [cell, [sw, swv, n, exact]] of acc) {
      out.set(cell, { value: exact != null ? exact : swv / sw, n });
    }
    return out;
  }

  /** 不內插：只畫有測站的格子，同格多站取最大值。 */
  function computeMax(stations, period, res) {
    const out = new Map();
    for (const s of stations) {
      const cell = h3.latLngToCell(s.lat, s.lon, res);
      const cur = out.get(cell);
      const v = s.rain[period];
      if (!cur) out.set(cell, { value: v, n: 1 });
      else { cur.value = Math.max(cur.value, v); cur.n++; }
    }
    return out;
  }

  // ---------- 繪圖 ----------

  function render() {
    if (!data) return;
    const period = ui.period.value;
    const res = Number(ui.res.value);
    const radius = Number(ui.radius.value);
    const opacity = Number(ui.opacity.value);
    ui.radiusOut.textContent = radius;
    ui.radius.disabled = ui.method.value !== 'idw';

    const stations = validStations(period);
    const t0 = performance.now();
    cellValues = ui.method.value === 'idw'
      ? computeIdw(stations, period, res, radius)
      : computeMax(stations, period, res);

    // 同色的格子合併成一個多邊形再畫，數萬格也不會卡
    const groups = BINS.map(() => []);
    for (const [cell, { value }] of cellValues) {
      const i = binIndex(value);
      if (i >= 0) groups[i].push(cell);
    }
    hexLayer.clearLayers();
    groups.forEach((cells, i) => {
      if (!cells.length) return;
      const polys = h3.cellsToMultiPolygon(cells, false); // [lat, lng]，Leaflet 可直接用
      L.polygon(polys, {
        stroke: false, fillColor: BINS[i][1], fillOpacity: opacity, interactive: false,
        renderer: renderers.hex,
      }).addTo(hexLayer);
    });

    stationLayer.clearLayers();
    for (const s of stations) {
      L.circleMarker([s.lat, s.lon], {
        radius: 3, weight: 1, color: '#333', fillColor: '#fff', fillOpacity: 1,
        renderer: renderers.stations,
      }).bindTooltip(
        `<b>${escapeHtml(s.name)}</b> ${escapeHtml(s.county)}${escapeHtml(s.town)}<br>` +
        `${periodLabel(period)}：${s.rain[period]} mm`,
        { className: 'station-tip' },
      ).addTo(stationLayer);
    }

    const top = stations.reduce((a, b) => (b.rain[period] > (a ? a.rain[period] : -1) ? b : a), null);
    const drawn = groups.reduce((n, g) => n + g.length, 0);
    $('stats').innerHTML =
      `有效雨量站：${stations.length} / ${data.stations.length}<br>` +
      `著色網格：${drawn.toLocaleString()} 格<br>` +
      (top ? `最大值：${escapeHtml(top.name)} ${top.rain[period]} mm<br>` : '') +
      `計算耗時：${Math.round(performance.now() - t0)} ms`;
  }

  function renderLegend() {
    const rows = BINS.map(([lo, color], i) => {
      const hi = BINS[i + 1] ? BINS[i + 1][0] : null;
      const label = hi ? `${lo} – ${hi}` : `≥ ${lo}`;
      return `<div class="row"><span class="sw" style="background:${color}"></span>${label} mm</div>`;
    });
    $('legend').innerHTML = rows.reverse().join('');
  }

  map.on('click', (e) => {
    if (!data) return;
    const cell = h3.latLngToCell(e.latlng.lat, e.latlng.lng, Number(ui.res.value));
    const hit = cellValues.get(cell);
    const body = hit
      ? `估計 ${periodLabel(ui.period.value)}累積雨量：<b>${hit.value.toFixed(1)} mm</b><br>參考測站數：${hit.n}`
      : '此格沒有測站資料（超出內插半徑）';
    L.popup().setLatLng(e.latlng).setContent(`${body}<br><small>H3：${cell}</small>`).openOn(map);
  });

  // ---------- 圖層 ----------

  function setBasemap(key) {
    if (currentBasemap) map.removeLayer(currentBasemap);
    currentBasemap = basemaps[key] || null;
    if (currentBasemap) currentBasemap.addTo(map);
  }

  function loadTopo(url) {
    if (!topoCache[url]) {
      topoCache[url] = loadJson(url).catch((err) => { delete topoCache[url]; throw err; });
    }
    return topoCache[url];
  }

  /** 把 TopoJSON 的某個物件轉成「不重複的界線」（相鄰區只畫一條線），畫成不可點的線圖層。 */
  async function buildBoundary(kind) {
    const url = kind === 'villages' ? BOUNDARY_SRC.villages : BOUNDARY_SRC.towns;
    const topo = await loadTopo(url);
    const lines = topojson.mesh(topo, topo.objects[kind]);
    return L.geoJSON(lines, {
      style: BOUNDARY_STYLE[kind], interactive: false, renderer: renderers[kind],
    });
  }

  const BOUNDARY_LABEL = { counties: '縣市界', towns: '鄉鎮市區界', villages: '村里界' };
  const pending = new Set();

  function updateLayerStatus(msg) {
    $('layerStatus').textContent = msg || (pending.size
      ? `載入中：${[...pending].map((k) => BOUNDARY_LABEL[k]).join('、')}…` : '');
  }

  async function toggleBoundary(kind, on) {
    if (!on) {
      if (boundaryLayers[kind]) map.removeLayer(boundaryLayers[kind]);
      return;
    }
    if (!boundaryLayers[kind]) {
      pending.add(kind);
      updateLayerStatus();
      try {
        boundaryLayers[kind] = await buildBoundary(kind);
      } catch (err) {
        pending.delete(kind);
        layerInputs[kind].checked = false;
        updateLayerStatus(`${BOUNDARY_LABEL[kind]}載入失敗：${err.message}`);
        return;
      }
      pending.delete(kind);
      updateLayerStatus();
    }
    // 載入期間使用者可能又把勾勾取消了
    if (layerInputs[kind].checked) boundaryLayers[kind].addTo(map);
  }

  function toggleGroup(layer, on) {
    if (on) layer.addTo(map); else map.removeLayer(layer);
  }

  const layerInputs = {
    hex: $('layerHex'), stations: $('layerStations'),
    counties: $('layerCounties'), towns: $('layerTowns'), villages: $('layerVillages'),
  };

  function initLayers() {
    const basemapSel = $('basemap');
    setBasemap(basemapSel.value);
    basemapSel.addEventListener('change', () => setBasemap(basemapSel.value));

    map.attributionControl.addAttribution(
      '行政區界：<a href="https://data.gov.tw/dataset/7438">內政部</a>（政府資料開放授權條款）');

    layerInputs.hex.addEventListener('change', (e) => toggleGroup(hexLayer, e.target.checked));
    layerInputs.stations.addEventListener('change', (e) => toggleGroup(stationLayer, e.target.checked));
    toggleGroup(hexLayer, layerInputs.hex.checked);
    toggleGroup(stationLayer, layerInputs.stations.checked);
    for (const kind of ['counties', 'towns', 'villages']) {
      layerInputs[kind].addEventListener('change', (e) => toggleBoundary(kind, e.target.checked));
      if (layerInputs[kind].checked) toggleBoundary(kind, true);
    }
  }

  // ---------- 工具 ----------

  function periodLabel(p) {
    return { '10m': '10 分鐘', '1h': '1 小時', '3h': '3 小時', '6h': '6 小時', '12h': '12 小時', '24h': '24 小時' }[p] || p;
  }
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function loadJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }

  async function init() {
    renderLegend();
    initLayers();
    const params = new URLSearchParams(location.search);
    const src = params.get('data');
    try {
      data = await loadJson(src || '../data/latest.json');
    } catch (err) {
      if (src) { $('meta').textContent = `讀取失敗：${err.message}`; return; }
      data = await loadJson('../data/sample.json');
    }
    if (data.sample) {
      const b = $('banner');
      b.hidden = false;
      b.textContent = '目前顯示的是合成範例資料，不是真實觀測。';
    }
    $('meta').innerHTML = `觀測時間：${escapeHtml(data.obs_time || '未知')}<br>` +
      `資料來源：${escapeHtml(data.source || '')}`;

    // 縮放到所有測站的範圍
    if (data.stations.length) {
      map.fitBounds(data.stations.map((s) => [s.lat, s.lon]), { padding: [20, 20] });
    }
    for (const el of Object.values(ui)) {
      if (el && el.tagName !== 'OUTPUT') el.addEventListener('input', render);
    }
    render();
  }

  init();
})();
