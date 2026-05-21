const DATA_PATHS = {
  administrasi: "administrasi.json",
  sekolah: "sekolah.json",
  permukiman: "permukiman.json",
  jalan: "jalan.json"
};

const state = {
  map: null,
  basemaps: {},
  activeBasemap: null,
  studyBoundary: null,
  layers: {},
  schools: [],
  settlements: [],
  settlementCentroids: [],
  roads: [],
  coveredSettlementIds: new Set()
};

const els = {};

document.addEventListener("DOMContentLoaded", () => {
  cacheElements();
  initMap();
  bindUi();
  loadSpatialData();
});

function cacheElements() {
  els.radiusSlider = document.getElementById("radiusSlider");
  els.radiusValue = document.getElementById("radiusValue");
  els.loading = document.getElementById("loading");
  els.errorPanel = document.getElementById("errorPanel");
  els.schoolCount = document.getElementById("schoolCount");
  els.settlementCount = document.getElementById("settlementCount");
  els.coveredCount = document.getElementById("coveredCount");
  els.priorityCount = document.getElementById("priorityCount");
  els.coverageBar = document.getElementById("coverageBar");
  els.coveragePercent = document.getElementById("coveragePercent");
}

function initMap() {
  state.map = L.map("map", {
    center: [-5.62, 119.74],
    zoom: 11,
    zoomControl: false
  });

  L.control.zoom({ position: "topright" }).addTo(state.map);
  L.control.scale({ imperial: false, position: "bottomleft" }).addTo(state.map);

  state.basemaps.osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 20,
    attribution: '&copy; OpenStreetMap contributors'
  });

  state.basemaps.satellite = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 20,
      attribution: "Tiles &copy; Esri"
    }
  );

  state.activeBasemap = state.basemaps.osm.addTo(state.map);

  state.layers.administrasi = L.geoJSON(null, {
    style: {
      color: "#087f73",
      weight: 2,
      fillColor: "#087f73",
      fillOpacity: 0.06,
      dashArray: "6 5"
    }
  }).addTo(state.map);

  state.layers.buffer = L.geoJSON(null, {
    style: {
      color: "#276ef1",
      weight: 1.4,
      fillColor: "#276ef1",
      fillOpacity: 0.18
    }
  }).addTo(state.map);

  state.layers.permukiman = L.geoJSON(null, {
    style: settlementStyle,
    onEachFeature: bindSettlementPopup
  }).addTo(state.map);

  state.layers.jalan = L.geoJSON(null, {
    style: roadStyle,
    interactive: false
  }).addTo(state.map);

  state.layers.heatmap = L.heatLayer([], {
    radius: 22,
    blur: 18,
    maxZoom: 15,
    minOpacity: 0.34,
    gradient: {
      0.25: "#24a148",
      0.55: "#e9a227",
      0.85: "#d64545"
    }
  }).addTo(state.map);

  state.layers.sekolah = L.geoJSON(null, {
    pointToLayer: schoolMarker,
    onEachFeature: bindSchoolPopup
  }).addTo(state.map);
}

function bindUi() {
  els.radiusSlider.addEventListener("input", () => {
    setRadius(Number(els.radiusSlider.value));
  });

  document.querySelectorAll("[data-radius]").forEach((button) => {
    button.addEventListener("click", () => setRadius(Number(button.dataset.radius)));
  });

  document.querySelectorAll("[data-layer]").forEach((input) => {
    input.addEventListener("change", () => {
      const layer = state.layers[input.dataset.layer];
      if (!layer) return;
      if (input.checked) {
        layer.addTo(state.map);
      } else {
        state.map.removeLayer(layer);
      }
    });
  });

  document.querySelectorAll("[data-basemap]").forEach((button) => {
    button.addEventListener("click", () => switchBasemap(button.dataset.basemap));
  });
}

async function loadSpatialData() {
  try {
    const [admin, schools, settlements, roads] = await Promise.all([
      fetchGeoJson(DATA_PATHS.administrasi),
      fetchGeoJson(DATA_PATHS.sekolah),
      fetchGeoJson(DATA_PATHS.permukiman),
      fetchGeoJson(DATA_PATHS.jalan)
    ]);

    state.studyBoundary = findStudyBoundary(admin);
    if (!state.studyBoundary) {
      throw new Error("Polygon administrasi Jeneponto tidak ditemukan.");
    }

    state.schools = schools.features.filter((feature) => isInsideStudy(feature));
    state.settlements = settlements.features.filter((feature) => isInsideStudy(feature));
    state.roads = roads.features.filter((feature) => intersectsStudy(feature));
    state.settlementCentroids = state.settlements
      .map((feature) => createSettlementCentroid(feature))
      .filter(Boolean);

    renderLayers();

hideLoading();

setTimeout(() => {
  setRadius(Number(els.radiusSlider.value));
  fitToStudyArea();
}, 100);

  } catch (error) {
    showError(error);
  }
}

async function fetchGeoJson(path) {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`Gagal memuat ${path}`);
  }
  return response.json();
}

function findStudyBoundary(adminData) {
  return adminData.features.find((feature) => {
    const props = feature.properties || {};
    const names = [props.WADMKK, props.NAMOBJ, props.WADMKC, props.WADMKD].map(normalize);
    return names.includes("jeneponto");
  });
}

function renderLayers() {
  state.layers.administrasi.clearLayers().addData(state.studyBoundary);
  state.layers.jalan.clearLayers().addData(turf.featureCollection(state.roads));
  state.layers.permukiman.clearLayers().addData(turf.featureCollection(state.settlements));
  state.layers.sekolah.clearLayers().addData(turf.featureCollection(state.schools));
  state.layers.heatmap.setLatLngs(
    state.settlementCentroids.map((item) => [item.lat, item.lng, item.weight])
  );

  els.schoolCount.textContent = formatNumber(state.schools.length);
  els.settlementCount.textContent = formatNumber(state.settlements.length);
}

function setRadius(radius) {
  els.radiusSlider.value = radius;
  els.radiusValue.textContent = formatNumber(radius);
  updateBuffer(radius);
}

function updateBuffer(radiusMeters) {
  if (!state.schools.length) return;

  const bufferFeatures = state.schools
    .map((school) => {
      try {
        return turf.buffer(school, radiusMeters / 1000, { units: "kilometers", steps: 48 });
      } catch (error) {
        return null;
      }
    })
    .filter(Boolean);

  state.layers.buffer.clearLayers().addData(turf.featureCollection(bufferFeatures));
  updateCoverage(bufferFeatures);
}

function updateCoverage(bufferFeatures) {
  const indexedBuffers = bufferFeatures.map((feature) => ({
    feature,
    bbox: turf.bbox(feature)
  }));

  const coveredIds = new Set();

  state.settlementCentroids.forEach((item) => {
    const point = item.point;
    const [lng, lat] = point.geometry.coordinates;
    const isCovered = indexedBuffers.some(({ feature, bbox }) => {
      return lng >= bbox[0] &&
        lat >= bbox[1] &&
        lng <= bbox[2] &&
        lat <= bbox[3] &&
        safePointInPolygon(point, feature);
    });

    if (isCovered) {
      coveredIds.add(item.id);
    }
  });

  state.coveredSettlementIds = coveredIds;
  state.layers.permukiman.setStyle(settlementStyle);

  const total = state.settlementCentroids.length;
  const covered = coveredIds.size;
  const priority = Math.max(total - covered, 0);
  const percent = total ? Math.round((covered / total) * 100) : 0;

  els.coveredCount.textContent = formatNumber(covered);
  els.priorityCount.textContent = formatNumber(priority);
  els.coveragePercent.textContent = `${percent}%`;
  els.coverageBar.style.width = `${percent}%`;
}

function createSettlementCentroid(feature) {
  try {
    const centroid = turf.centroid(feature);
    const [lng, lat] = centroid.geometry.coordinates;
    const area = Number(feature.properties?.SHAPE_Area || 0);
    return {
      id: getFeatureId(feature),
      point: centroid,
      lng,
      lat,
      weight: Math.min(1, 0.35 + Math.sqrt(Math.max(area, 0)) * 95)
    };
  } catch (error) {
    return null;
  }
}

function isInsideStudy(feature) {
  if (!state.studyBoundary) return true;

  try {
    if (feature.geometry?.type === "Point") {
      return turf.booleanPointInPolygon(feature, state.studyBoundary);
    }
    const centroid = turf.centroid(feature);
    return turf.booleanPointInPolygon(centroid, state.studyBoundary);
  } catch (error) {
    return false;
  }
}

function intersectsStudy(feature) {
  if (!state.studyBoundary) return true;

  try {
    if (typeof turf.booleanIntersects === "function") {
      return turf.booleanIntersects(feature, state.studyBoundary);
    }
    return isInsideStudy(feature);
  } catch (error) {
    return isInsideStudy(feature);
  }
}

function safePointInPolygon(point, polygon) {
  try {
    return turf.booleanPointInPolygon(point, polygon);
  } catch (error) {
    return false;
  }
}

function schoolMarker(feature, latlng) {
  const category = feature.properties?.REMARK || "";
  const color = schoolColor(category);

  return L.circleMarker(latlng, {
    radius: 6,
    color: "#ffffff",
    weight: 2,
    fillColor: color,
    fillOpacity: 0.94,
    pane: "markerPane"
  });
}

function bindSchoolPopup(feature, layer) {
  const props = feature.properties || {};
  const name = sanitize(props.NAMOBJ || "Sekolah");
  const category = sanitize(props.REMARK || "Fasilitas pendidikan");
  const id = sanitize(props.OBJECTID || feature.id || "-");

  layer.bindPopup(`
    <h3 class="popup-title">${name}</h3>
    <p class="popup-meta">Kategori: ${category}<br>ID objek: ${id}</p>
  `);
}

function bindSettlementPopup(feature, layer) {
  const props = feature.properties || {};
  const id = sanitize(props.OBJECTID || feature.id || "-");
  const area = Number(props.SHAPE_Area || 0);

  layer.bindPopup(`
    <h3 class="popup-title">Permukiman</h3>
    <p class="popup-meta">ID objek: ${id}<br>Luas relatif: ${area.toExponential(3)}</p>
  `);
}

function settlementStyle(feature) {
  const covered = state.coveredSettlementIds.has(getFeatureId(feature));
  return {
    color: covered ? "#24a148" : "#d64545",
    weight: 0.7,
    fillColor: covered ? "#24a148" : "#d64545",
    fillOpacity: covered ? 0.28 : 0.22
  };
}

function roadStyle(feature) {
  const remark = (feature.properties?.REMARK || "").toLowerCase();
  const isArtery = remark.includes("arteri");
  const isLocal = remark.includes("lokal");

  return {
    color: isArtery ? "#6f3cc3" : isLocal ? "#6f7782" : "#99a2ad",
    weight: isArtery ? 2.2 : 1.1,
    opacity: isArtery ? 0.78 : 0.45
  };
}

function schoolColor(category) {
  const text = category.toLowerCase();
  if (text.includes("tinggi")) return "#6f3cc3";
  if (text.includes("keagamaan")) return "#e9a227";
  if (text.includes("khusus")) return "#d64545";
  if (text.includes("pertama")) return "#087f73";
  if (text.includes("menengah")) return "#276ef1";
  return "#455468";
}

function switchBasemap(key) {
  const next = state.basemaps[key];
  if (!next || next === state.activeBasemap) return;

  state.map.removeLayer(state.activeBasemap);
  state.activeBasemap = next.addTo(state.map);

  document.querySelectorAll("[data-basemap]").forEach((button) => {
    button.classList.toggle("active", button.dataset.basemap === key);
  });
}

function fitToStudyArea() {
  const bounds = state.layers.administrasi.getBounds();
  if (bounds.isValid()) {
    state.map.fitBounds(bounds, { padding: [24, 24] });
  }
}

function getFeatureId(feature) {
  return String(feature.id ?? feature.properties?.OBJECTID ?? JSON.stringify(feature.geometry?.coordinates?.[0] ?? ""));
}

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function sanitize(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatNumber(value) {
  return new Intl.NumberFormat("id-ID").format(value);
}

function hideLoading() {
  els.loading.hidden = true;
}

function showError(error) {
  els.loading.hidden = true;
  els.errorPanel.hidden = false;
  els.errorPanel.textContent = error.message || "Terjadi kesalahan saat memuat WebGIS.";
  console.error(error);
}
