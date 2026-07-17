const API_BASE = "https://api.openweathermap.org/data/2.5";
const STORAGE_KEY = "skye_openweather_api_key";
const CITIES_KEY = "skye_compare_cities";
const DEFAULT_API_KEY = "cefabd37d10090599788d482764bc643";
const MAX_CITIES = 5;
const DEFAULT_CITIES = ["Seoul", "Tokyo", "New York"];
const RAINY_DAY_POP = 0.5; // 50%+ = 비 올 가능성 높은 날
const IDEAL_TEMP = 22;

const els = {
  body: document.body,
  form: document.getElementById("addForm"),
  cityInput: document.getElementById("cityInput"),
  addBtn: document.getElementById("addBtn"),
  geoBtn: document.getElementById("geoBtn"),
  refreshBtn: document.getElementById("refreshBtn"),
  status: document.getElementById("status"),
  loader: document.getElementById("loader"),
  loaderText: document.getElementById("loaderText"),
  cityCount: document.getElementById("cityCount"),
  recommendSection: document.getElementById("recommendSection"),
  recommendCity: document.getElementById("recommendCity"),
  recommendScore: document.getElementById("recommendScore"),
  recommendReasons: document.getElementById("recommendReasons"),
  compareSection: document.getElementById("compareSection"),
  board: document.getElementById("board"),
  vizSection: document.getElementById("vizSection"),
  settingsBtn: document.getElementById("settingsBtn"),
  settingsModal: document.getElementById("settingsModal"),
  settingsForm: document.getElementById("settingsForm"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  closeModalBtn: document.getElementById("closeModalBtn"),
  canvas: document.getElementById("particles"),
};

/**
 * @typedef {{
 *   key: string,
 *   query: string,
 *   status: 'loading' | 'ok' | 'error',
 *   error?: string,
 *   id?: number,
 *   name?: string,
 *   country?: string,
 *   temp?: number,
 *   pop?: number,
 *   wind?: number,
 *   icon?: string,
 *   desc?: string,
 *   sky?: string,
 *   avgTemp?: number,
 *   rainyDays?: number,
 *   maxDiurnal?: number,
 *   avgPop?: number,
 *   score?: number,
 *   reasons?: string[],
 * }} CityEntry
 */

/** @type {CityEntry[]} */
let cities = [];
let activeRequests = 0;
let particleMode = "clear";
let particles = [];

/** @type {Record<string, import('chart.js').Chart | null>} */
const charts = {
  avgTemp: null,
  pop: null,
  score: null,
};

function uid() {
  return `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getApiKey() {
  return localStorage.getItem(STORAGE_KEY)?.trim() || DEFAULT_API_KEY;
}

function setApiKey(key) {
  localStorage.setItem(STORAGE_KEY, key.trim());
}

function loadSavedQueries() {
  try {
    const raw = localStorage.getItem(CITIES_KEY);
    if (!raw) return [...DEFAULT_CITIES];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_CITIES];
    return parsed.map(String).filter(Boolean).slice(0, MAX_CITIES);
  } catch {
    return [...DEFAULT_CITIES];
  }
}

function saveQueries() {
  localStorage.setItem(
    CITIES_KEY,
    JSON.stringify(cities.map((c) => c.query).filter(Boolean))
  );
}

function ensureApiKey() {
  if (getApiKey()) return true;
  setStatus("먼저 OpenWeather API 키를 설정해 주세요.");
  openSettings();
  return false;
}

function openSettings() {
  els.apiKeyInput.value = getApiKey();
  els.settingsModal.showModal();
  els.apiKeyInput.focus();
}

function setStatus(message) {
  els.status.textContent = message;
}

function setLoading(on, text = "불러오는 중…") {
  if (on) activeRequests += 1;
  else activeRequests = Math.max(0, activeRequests - 1);

  const show = activeRequests > 0;
  els.loader.hidden = !show;
  els.loader.setAttribute("aria-hidden", show ? "false" : "true");
  if (show) els.loaderText.textContent = text;
}

function iconUrl(icon) {
  return `https://openweathermap.org/img/wn/${icon}@2x.png`;
}

function isNight(weather) {
  return weather.dt < weather.sys.sunrise || weather.dt > weather.sys.sunset;
}

function skyFromWeather(weather) {
  const id = weather.weather[0]?.id ?? 800;
  const night = isNight(weather);
  if (id >= 200 && id < 300) return "thunder";
  if (id >= 300 && id < 600) return "rain";
  if (id >= 600 && id < 700) return "snow";
  if (id >= 700 && id < 800) return "mist";
  if (id === 800) return night ? "clear-night" : "clear-day";
  return "clouds";
}

function particleModeFromSky(sky) {
  if (sky === "rain" || sky === "thunder") return "rain";
  if (sky === "snow") return "snow";
  if (sky === "clear-night") return "stars";
  return "clear";
}

async function fetchJson(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const msg =
      data.message === "Invalid API key. Please see https://openweathermap.org/faq#error401 for more info."
        ? "API 키가 올바르지 않습니다."
        : data.message === "city not found"
          ? "도시를 찾을 수 없습니다."
          : data.message || `요청 실패 (${res.status})`;
    throw new Error(msg);
  }

  return data;
}

/* ---------- Version 2: forecast analysis ---------- */

function groupForecastByDay(list) {
  const byDay = new Map();
  for (const item of list || []) {
    const date = item.dt_txt.slice(0, 10);
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(item);
  }
  return [...byDay.entries()].map(([date, slots]) => ({ date, slots }));
}

function analyzeForecast(list) {
  const days = groupForecastByDay(list);
  if (!days.length) {
    return { avgTemp: 0, rainyDays: 0, maxDiurnal: 0, avgPop: 0, dayCount: 0 };
  }

  const dailyAvgs = [];
  const diurnalRanges = [];
  let rainyDays = 0;
  const allPops = [];

  for (const { slots } of days) {
    const temps = slots.map((s) => s.main.temp);
    const pops = slots.map((s) => s.pop ?? 0);
    const dayAvg = temps.reduce((a, b) => a + b, 0) / temps.length;
    const dayMax = Math.max(...temps);
    const dayMin = Math.min(...temps);

    dailyAvgs.push(dayAvg);
    diurnalRanges.push(dayMax - dayMin);
    allPops.push(...pops);

    if (Math.max(...pops) >= RAINY_DAY_POP) rainyDays += 1;
  }

  const avgTemp =
    Math.round((dailyAvgs.reduce((a, b) => a + b, 0) / dailyAvgs.length) * 10) / 10;
  const maxDiurnal = Math.round(Math.max(...diurnalRanges) * 10) / 10;
  const avgPop = Math.round(
    (allPops.reduce((a, b) => a + b, 0) / allPops.length) * 100
  );

  return {
    avgTemp,
    rainyDays,
    maxDiurnal,
    avgPop,
    dayCount: days.length,
  };
}

/* ---------- Version 3: recommendation score ---------- */

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function scoreTravel(city) {
  const reasons = [];

  // 기온: 22°C 근처가 최적 (0–35점)
  const tempDiff = Math.abs(city.avgTemp - IDEAL_TEMP);
  const tempScore = clamp(35 - tempDiff * 2.2, 0, 35);
  if (tempDiff <= 4) {
    reasons.push(`평균기온 ${city.avgTemp}°C로 야외 활동하기 좋습니다`);
  } else if (city.avgTemp < 12) {
    reasons.push(`평균기온 ${city.avgTemp}°C로 다소 쌀쌀합니다`);
  } else if (city.avgTemp > 30) {
    reasons.push(`평균기온 ${city.avgTemp}°C로 더위가 예상됩니다`);
  }

  // 강수: 비 오는 날·평균 강수확률 (0–30점)
  const rainScore = clamp(
    30 - city.rainyDays * 5 - city.avgPop * 0.15,
    0,
    30
  );
  if (city.rainyDays === 0) {
    reasons.push("앞으로 5일간 비 올 가능성이 높은 날이 없습니다");
  } else if (city.rainyDays <= 1) {
    reasons.push(`비 올 가능성 높은 날이 ${city.rainyDays}일로 적습니다`);
  } else {
    reasons.push(`비 올 가능성 높은 날이 ${city.rainyDays}일로 우산을 챙기세요`);
  }

  // 일교차 (0–15점)
  const diurnalScore = clamp(15 - Math.max(0, city.maxDiurnal - 8) * 1.5, 0, 15);
  if (city.maxDiurnal <= 8) {
    reasons.push(`최대 일교차 ${city.maxDiurnal}°C로 옷차림이 수월합니다`);
  } else if (city.maxDiurnal >= 12) {
    reasons.push(`최대 일교차 ${city.maxDiurnal}°C로 겹쳐 입기가 필요합니다`);
  }

  // 현재 풍속 (0–20점)
  const windScore = clamp(20 - city.wind * 2, 0, 20);
  if (city.wind <= 4) {
    reasons.push(`현재 풍속 ${city.wind} m/s로 바람이 穏やか합니다`);
  } else if (city.wind >= 8) {
    reasons.push(`현재 풍속 ${city.wind} m/s로 다소 강합니다`);
  }

  const score = Math.round(tempScore + rainScore + diurnalScore + windScore);

  const ranked = [
    ...reasons.filter((r) => /좋|없습|적습|수월|온화|완만|고요/.test(r)),
    ...reasons.filter((r) => !/좋|없습|적습|수월|온화|완만|고요/.test(r)),
  ];
  const unique = [...new Set(ranked)].slice(0, 3);

  if (score >= 75) {
    unique.unshift(`여행 적합도 ${score}점으로 비교 도시 중 상위권입니다`);
  }

  return { score: clamp(score, 0, 100), reasons: unique.slice(0, 4) };
}

function buildCityRecord(query, current, forecast) {
  const analysis = analyzeForecast(forecast.list);
  const base = {
    query,
    status: "ok",
    id: current.id,
    name: current.name,
    country: current.sys?.country || "",
    temp: Math.round(current.main.temp),
    pop: Math.round((forecast.list?.[0]?.pop ?? 0) * 100),
    wind: Number(current.wind.speed.toFixed(1)),
    icon: current.weather[0]?.icon || "01d",
    desc: current.weather[0]?.description || "",
    sky: skyFromWeather(current),
    ...analysis,
  };
  const { score, reasons } = scoreTravel(base);
  return { ...base, score, reasons };
}

async function fetchCityByQuery(query) {
  const key = getApiKey();
  const q = encodeURIComponent(query.trim());
  const [current, forecast] = await Promise.all([
    fetchJson(`${API_BASE}/weather?q=${q}&units=metric&lang=kr&appid=${key}`),
    fetchJson(`${API_BASE}/forecast?q=${q}&units=metric&lang=kr&appid=${key}`),
  ]);
  return buildCityRecord(query.trim(), current, forecast);
}

async function fetchCityByCoords(lat, lon) {
  const key = getApiKey();
  const [current, forecast] = await Promise.all([
    fetchJson(`${API_BASE}/weather?lat=${lat}&lon=${lon}&units=metric&lang=kr&appid=${key}`),
    fetchJson(`${API_BASE}/forecast?lat=${lat}&lon=${lon}&units=metric&lang=kr&appid=${key}`),
  ]);
  return buildCityRecord(current.name, current, forecast);
}

/* ---------- Rendering ---------- */

function okCities() {
  return cities.filter((c) => c.status === "ok");
}

function updateCountUI() {
  els.cityCount.textContent = `${cities.length} / ${MAX_CITIES} 도시`;
  const full = cities.length >= MAX_CITIES;
  els.addBtn.disabled = full || activeRequests > 0;
  els.cityInput.disabled = full;
  els.geoBtn.disabled = full || activeRequests > 0;
  els.refreshBtn.hidden = cities.length === 0;
  els.compareSection.hidden = cities.length === 0;
}

function renderRecommendation() {
  const ok = okCities();
  if (ok.length === 0) {
    els.recommendSection.hidden = true;
    return;
  }

  const best = ok.reduce((a, b) => (a.score >= b.score ? a : b));
  els.recommendSection.hidden = false;
  els.recommendCity.textContent = `${best.name}${best.country ? `, ${best.country}` : ""}`;
  els.recommendScore.textContent = `여행 적합도 ${best.score}점`;
  els.recommendReasons.innerHTML = (best.reasons || [])
    .map((r) => `<li>${r}</li>`)
    .join("");
}

function bestMetricIds(metric) {
  const ok = okCities();
  if (!ok.length) return new Set();
  // For rainyDays / maxDiurnal lower is better for travel — highlight best score separately
  const preferHigh = metric === "temp" || metric === "score" || metric === "avgTemp";
  const preferLow = metric === "rainyDays" || metric === "maxDiurnal" || metric === "avgPop" || metric === "pop" || metric === "wind";
  const values = ok.map((c) => c[metric]);
  const target = preferLow
    ? Math.min(...values)
    : preferHigh
      ? Math.max(...values)
      : Math.max(...values);
  return new Set(ok.filter((c) => c[metric] === target).map((c) => c.key));
}

function renderBoard() {
  const bestScore = bestMetricIds("score");
  const bestTemp = bestMetricIds("temp");
  const bestPop = bestMetricIds("pop");
  const bestWind = bestMetricIds("wind");

  els.board.innerHTML = cities
    .map((c) => {
      if (c.status === "loading") {
        return `
          <article class="city-row is-loading" data-key="${c.key}">
            <div class="city-row__head">
              <div class="city-row__place">
                <div>
                  <p class="city-row__name">${c.query}</p>
                  <p class="city-row__loading"><span class="loader__spin"></span>날씨 불러오는 중…</p>
                </div>
              </div>
              <div class="city-row__actions">
                <button type="button" class="city-row__remove" data-remove="${c.key}" aria-label="제거">×</button>
              </div>
            </div>
          </article>
        `;
      }

      if (c.status === "error") {
        return `
          <article class="city-row is-error" data-key="${c.key}">
            <div class="city-row__head">
              <div class="city-row__place">
                <div>
                  <p class="city-row__name">${c.query}</p>
                  <p class="city-row__error">${c.error || "불러오기 실패"}</p>
                </div>
              </div>
              <div class="city-row__actions">
                <button type="button" class="retry-btn" data-retry="${c.key}">다시 시도</button>
                <button type="button" class="city-row__remove" data-remove="${c.key}" aria-label="제거">×</button>
              </div>
            </div>
          </article>
        `;
      }

      return `
        <article class="city-row" data-key="${c.key}" role="listitem">
          <div class="city-row__head">
            <div class="city-row__place">
              <img src="${iconUrl(c.icon)}" alt="" width="42" height="42" />
              <div>
                <p class="city-row__name">${c.name}</p>
                <p class="city-row__meta">${c.country}${c.desc ? ` · ${c.desc}` : ""}</p>
              </div>
            </div>
            <div class="city-row__actions">
              <span class="score-pill ${bestScore.has(c.key) ? "is-top" : ""}" title="여행 적합도">
                ${c.score}<small>/100</small>
              </span>
              <button type="button" class="city-row__remove" data-remove="${c.key}" aria-label="${c.name} 제거">×</button>
            </div>
          </div>

          <div class="metrics">
            <div class="metric ${bestTemp.has(c.key) ? "is-best" : ""}">
              <span>현재 기온</span>
              <strong>${c.temp}°</strong>
            </div>
            <div class="metric ${bestPop.has(c.key) ? "is-best" : ""}">
              <span>현재 강수확률</span>
              <strong>${c.pop}%</strong>
            </div>
            <div class="metric ${bestWind.has(c.key) ? "is-best" : ""}">
              <span>풍속</span>
              <strong>${c.wind} <small>m/s</small></strong>
            </div>
          </div>

          <div class="analysis">
            <div class="analysis__item">
              <span>5일 평균기온</span>
              <strong>${c.avgTemp}°</strong>
            </div>
            <div class="analysis__item">
              <span>비 가능성 높은 날</span>
              <strong>${c.rainyDays}일</strong>
            </div>
            <div class="analysis__item">
              <span>최대 일교차</span>
              <strong>${c.maxDiurnal}°</strong>
            </div>
            <div class="analysis__item">
              <span>평균 강수확률</span>
              <strong>${c.avgPop}%</strong>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

/* ---------- Version 4: Chart.js ---------- */

function chartColors() {
  const styles = getComputedStyle(document.body);
  const ink = styles.getPropertyValue("--ink").trim() || "#0e1a24";
  const soft = styles.getPropertyValue("--ink-soft").trim() || "rgba(14,26,36,0.7)";
  const accent = styles.getPropertyValue("--accent").trim() || "#0f5f52";
  const line = styles.getPropertyValue("--line").trim() || "rgba(14,26,36,0.12)";
  return { ink, soft, accent, line };
}

function destroyCharts() {
  for (const key of Object.keys(charts)) {
    charts[key]?.destroy();
    charts[key] = null;
  }
}

function makeBarChart(canvasId, labels, data, label, chartKey, suggestedMax) {
  const ctx = document.getElementById(canvasId);
  if (!ctx || typeof Chart === "undefined") return;

  const { soft, accent, line } = chartColors();
  charts[chartKey]?.destroy();

  charts[chartKey] = new Chart(ctx, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label,
          data,
          backgroundColor: accent,
          borderRadius: 8,
          maxBarThickness: 48,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${label}: ${ctx.parsed.y}`,
          },
        },
      },
      scales: {
        x: {
          ticks: { color: soft, font: { family: "Figtree", size: 11 } },
          grid: { display: false },
          border: { color: line },
        },
        y: {
          beginAtZero: true,
          suggestedMax,
          ticks: { color: soft, font: { family: "Figtree", size: 11 } },
          grid: { color: line },
          border: { display: false },
        },
      },
      animation: { duration: 700 },
    },
  });
}

function renderCharts() {
  const ok = okCities();
  if (!ok.length || typeof Chart === "undefined") {
    els.vizSection.hidden = true;
    destroyCharts();
    return;
  }

  els.vizSection.hidden = false;
  const labels = ok.map((c) => c.name);
  const avgTemps = ok.map((c) => c.avgTemp);
  const pops = ok.map((c) => c.avgPop);
  const scores = ok.map((c) => c.score);

  const tempMax = Math.max(...avgTemps, 1);
  const tempMin = Math.min(...avgTemps, 0);
  const suggestedTemp = Math.ceil(Math.max(Math.abs(tempMax), Math.abs(tempMin), 10) / 5) * 5 + 5;

  makeBarChart("avgTempChart", labels, avgTemps, "평균기온", "avgTemp", suggestedTemp);
  makeBarChart("popChartCanvas", labels, pops, "강수확률", "pop", 100);
  makeBarChart("scoreChart", labels, scores, "적합도", "score", 100);
}

function applyAtmosphere() {
  const ok = okCities();
  if (!ok.length) {
    els.body.dataset.sky = "clear-day";
    particleMode = "clear";
  } else {
    const top = ok.reduce((a, b) => (a.score >= b.score ? a : b));
    els.body.dataset.sky =
      top.avgPop >= 45 || top.rainyDays >= 3
        ? "rain"
        : top.sky === "clear-night"
          ? "clear-night"
          : top.sky || "clear-day";
    particleMode = particleModeFromSky(els.body.dataset.sky);
  }
  initParticles();
}

function renderAll() {
  updateCountUI();
  if (!cities.length) {
    els.recommendSection.hidden = true;
    els.vizSection.hidden = true;
    setStatus("비교할 도시를 추가해 보세요.");
    applyAtmosphere();
    destroyCharts();
    return;
  }

  renderBoard();
  renderRecommendation();
  renderCharts();
  applyAtmosphere();

  const ok = okCities().length;
  const failed = cities.filter((c) => c.status === "error").length;
  const loading = cities.filter((c) => c.status === "loading").length;

  if (loading) setStatus(`${loading}개 도시 불러오는 중…`);
  else if (failed && ok) setStatus(`${ok}개 성공 · ${failed}개 실패 — 실패한 도시는 다시 시도할 수 있습니다`);
  else if (failed && !ok) setStatus("모든 도시 요청에 실패했습니다. 다시 시도해 주세요.");
  else setStatus(`${ok}개 도시 비교 중`);
}

/* ---------- Data mutations (Version 5) ---------- */

async function hydrateCity(entry, fetcher) {
  entry.status = "loading";
  entry.error = undefined;
  renderAll();
  setLoading(true, `"${entry.query}" 불러오는 중…`);

  try {
    const data = await fetcher();
    // Keep same key; merge success data
    const idx = cities.findIndex((c) => c.key === entry.key);
    if (idx === -1) return; // removed while loading

    // Duplicate check against other ok cities
    if (cities.some((c) => c.key !== entry.key && c.status === "ok" && c.id === data.id)) {
      cities[idx] = {
        ...entry,
        status: "error",
        error: `${data.name}은(는) 이미 등록되어 있습니다.`,
      };
    } else {
      cities[idx] = { key: entry.key, ...data };
    }
    saveQueries();
  } catch (err) {
    const idx = cities.findIndex((c) => c.key === entry.key);
    if (idx === -1) return;
    cities[idx] = {
      key: entry.key,
      query: entry.query,
      status: "error",
      error: err.message || "불러오기 실패",
    };
    saveQueries();
  } finally {
    setLoading(false);
    renderAll();
  }
}

async function addCityFromQuery(query) {
  if (!ensureApiKey()) return;
  const trimmed = query.trim();
  if (!trimmed) return;

  if (cities.length >= MAX_CITIES) {
    setStatus(`도시는 최대 ${MAX_CITIES}개까지 등록할 수 있습니다.`);
    return;
  }

  const entry = { key: uid(), query: trimmed, status: "loading" };
  cities.push(entry);
  els.cityInput.value = "";
  saveQueries();
  await hydrateCity(entry, () => fetchCityByQuery(trimmed));
}

async function retryCity(key) {
  if (!ensureApiKey()) return;
  const entry = cities.find((c) => c.key === key);
  if (!entry) return;
  await hydrateCity(entry, () => fetchCityByQuery(entry.query));
}

function removeCity(key) {
  cities = cities.filter((c) => c.key !== key);
  saveQueries();
  renderAll();
}

async function refreshAll() {
  if (!ensureApiKey() || !cities.length) return;

  // Snapshot queries; refresh each independently so successes stay
  const snapshot = cities.map((c) => ({ key: c.key, query: c.query }));
  setStatus("날씨 데이터를 새로고침하는 중…");

  await Promise.all(
    snapshot.map(async ({ key, query }) => {
      const entry = cities.find((c) => c.key === key);
      if (!entry) return;
      await hydrateCity(entry, () => fetchCityByQuery(query));
    })
  );
}

async function bootstrap() {
  if (!ensureApiKey()) return;
  const queries = loadSavedQueries();
  if (!queries.length) {
    renderAll();
    return;
  }

  cities = queries.map((q) => ({ key: uid(), query: q, status: "loading" }));
  renderAll();

  await Promise.all(
    cities.map((entry) =>
      hydrateCity(entry, () => fetchCityByQuery(entry.query))
    )
  );
}

/* ---------- Particles ---------- */

function resizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  els.canvas.width = Math.floor(window.innerWidth * dpr);
  els.canvas.height = Math.floor(window.innerHeight * dpr);
  els.canvas.style.width = `${window.innerWidth}px`;
  els.canvas.style.height = `${window.innerHeight}px`;
  const ctx = els.canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function initParticles() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const count =
    particleMode === "stars" ? 50 : particleMode === "clear" ? 0 : particleMode === "snow" ? 45 : 55;

  particles = Array.from({ length: count }, () => {
    if (particleMode === "stars") {
      return {
        x: Math.random() * w,
        y: Math.random() * h * 0.7,
        r: Math.random() * 1.4 + 0.3,
        a: Math.random() * 0.7 + 0.2,
        tw: Math.random() * Math.PI * 2,
      };
    }
    return {
      x: Math.random() * w,
      y: Math.random() * h,
      len: Math.random() * 12 + 8,
      speed: Math.random() * 4 + 3,
      drift: Math.random() * 1.2 - 0.6,
      size: Math.random() * 2.5 + 1,
    };
  });
}

function drawParticles() {
  const ctx = els.canvas.getContext("2d");
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx.clearRect(0, 0, w, h);

  if (particleMode !== "clear") {
    if (particleMode === "stars") {
      for (const p of particles) {
        p.tw += 0.02;
        ctx.beginPath();
        ctx.fillStyle = `rgba(230, 240, 255, ${p.a * (0.6 + 0.4 * Math.sin(p.tw))})`;
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (particleMode === "snow") {
      ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
      for (const p of particles) {
        p.y += p.speed * 0.35;
        p.x += Math.sin(p.y * 0.01) * 0.6 + p.drift * 0.2;
        if (p.y > h) {
          p.y = -4;
          p.x = Math.random() * w;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.strokeStyle = "rgba(210, 230, 245, 0.45)";
      ctx.lineWidth = 1.25;
      ctx.lineCap = "round";
      for (const p of particles) {
        p.y += p.speed;
        p.x += p.drift;
        if (p.y > h) {
          p.y = -10;
          p.x = Math.random() * w;
        }
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + p.drift * 2, p.y + p.len);
        ctx.stroke();
      }
    }
  }

  requestAnimationFrame(drawParticles);
}

/* ---------- Events ---------- */

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  addCityFromQuery(els.cityInput.value);
});

els.board.addEventListener("click", (e) => {
  const removeBtn = e.target.closest("[data-remove]");
  if (removeBtn) {
    removeCity(removeBtn.dataset.remove);
    return;
  }
  const retryBtn = e.target.closest("[data-retry]");
  if (retryBtn) {
    retryCity(retryBtn.dataset.retry);
  }
});

els.geoBtn.addEventListener("click", () => {
  if (!ensureApiKey()) return;
  if (cities.length >= MAX_CITIES) {
    setStatus(`도시는 최대 ${MAX_CITIES}개까지 등록할 수 있습니다.`);
    return;
  }
  if (!navigator.geolocation) {
    setStatus("이 브라우저는 위치 정보를 지원하지 않습니다.");
    return;
  }

  setStatus("위치를 확인하는 중…");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const entry = {
        key: uid(),
        query: "현재 위치",
        status: "loading",
      };
      cities.push(entry);
      saveQueries();
      await hydrateCity(entry, () =>
        fetchCityByCoords(pos.coords.latitude, pos.coords.longitude)
      );
    },
    () => setStatus("위치 권한을 허용해 주세요."),
    { enableHighAccuracy: false, timeout: 10000 }
  );
});

els.refreshBtn.addEventListener("click", refreshAll);
els.settingsBtn.addEventListener("click", openSettings);
els.closeModalBtn.addEventListener("click", () => els.settingsModal.close());

els.settingsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const key = els.apiKeyInput.value.trim();
  if (!key) {
    els.apiKeyInput.focus();
    return;
  }
  setApiKey(key);
  els.settingsModal.close();
  refreshAll();
});

window.addEventListener("resize", () => {
  resizeCanvas();
  initParticles();
});

resizeCanvas();
initParticles();
drawParticles();
bootstrap();
