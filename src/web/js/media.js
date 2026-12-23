export const WORKER_URL = "https://tmdb-proxy.bjmcq.workers.dev";
export const IMG_URL = "https://image.tmdb.org/t/p/w300";
export const LOCAL_RATINGS_KEY = "mediatask_ratings";
export const SERIES_GRAPH_LOGO_URL =
  "https://play-lh.googleusercontent.com/z-ruwRN5Uwq3B1m89aJ849XDMq05V0nIqaCXNo0kaSgSTBCK5ll0qLSx9Vf8zJQB3g5pFk1JwFUxmu8vuSkeJQ=w240-h480-rw";

const mediaMetaCache = new Map();
const VIEWED_HISTORY_KEY = "mediatask_viewed_history";
const MAX_VIEWED_ITEMS = 20;

let currentMedia = null;
let activeRateKey = null;
let cloudRatings = {};
let searchTimer = null;

let deps = {
  getSbClient: () => null,
  getCurrentUser: () => null,
  getViewMode: () => "tmdb",
  setViewMode: (_mode) => {},
  onBeforeOpenMedia: () => {},
  onShowSection: (_sectionId) => {},
  getScoreColor: (score) => {
    if (!score || score <= 0) return null;
    if (score >= 9.0) return "#10b981";
    if (score >= 8.0) return "#34d399";
    if (score >= 7.0) return "#fbbf24";
    if (score >= 6.0) return "#f97316";
    return "#ef4444";
  }
};

export function buildWorkerUrl(source, pathOrQuery) {
  const cleanPath = String(pathOrQuery || "");
  if (cleanPath.startsWith("?")) {
    return `${WORKER_URL}/?source=${encodeURIComponent(source)}&path=${encodeURIComponent(cleanPath)}`;
  }
  const params = new URLSearchParams({ source, path: cleanPath });
  return `${WORKER_URL}?${params.toString()}`;
}

export async function fetchAPI(source, path) {
  try {
    const res = await fetch(buildWorkerUrl(source, path));
    if (!res.ok) {
      console.error("Worker HTTP error:", source, path, res.status);
      return {};
    }
    return await res.json();
  } catch (err) {
    console.error("fetchAPI failed:", source, path, err);
    return {};
  }
}

export async function fetchMediaDetails(type, id) {
  const cacheKey = `${type}_${id}`;
  if (mediaMetaCache.has(cacheKey)) return mediaMetaCache.get(cacheKey);

  const tmdbPath = type === "tv" ? `/tv/${encodeURIComponent(id)}` : `/movie/${encodeURIComponent(id)}`;
  const res = await fetch(buildWorkerUrl("tmdb", tmdbPath));
  if (!res.ok) return null;

  const data = await res.json();
  mediaMetaCache.set(cacheKey, data);
  return data;
}

export async function fetchSeasonEpisodeTitle(showId, seasonNum, episodeNum) {
  const epCacheKey = `ep_${showId}_s${seasonNum}_e${episodeNum}`;
  if (mediaMetaCache.has(epCacheKey)) return mediaMetaCache.get(epCacheKey);

  const tmdbPath = `/tv/${encodeURIComponent(showId)}/season/${encodeURIComponent(seasonNum)}`;
  const res = await fetch(buildWorkerUrl("tmdb", tmdbPath));
  if (!res.ok) return null;

  const seasonData = await res.json();
  const episodes = Array.isArray(seasonData?.episodes) ? seasonData.episodes : [];

  episodes.forEach(ep => {
    if (ep && typeof ep.episode_number !== "undefined") {
      mediaMetaCache.set(`ep_${showId}_s${seasonNum}_e${ep.episode_number}`, ep.name || "");
    }
  });

  const match = episodes.find(ep => Number(ep.episode_number) === Number(episodeNum));
  const title = match?.name || "";
  mediaMetaCache.set(epCacheKey, title);
  return title;
}

export async function resolveRatingCardDisplay(mediaKey) {
  const rawKey = String(mediaKey);

  const tvMatch = rawKey.match(/^tv_(\d+)_s(\d+)_e(\d+)$/);
  if (tvMatch) {
    const [, showId, seasonNum, epNum] = tvMatch;
    const [showData, epTitle] = await Promise.all([
      fetchMediaDetails("tv", showId),
      fetchSeasonEpisodeTitle(showId, seasonNum, epNum)
    ]);

    const showName = showData?.name || `Show #${showId}`;
    const code = `S${Number(seasonNum)}E${Number(epNum)}`;
    const cleanEpTitle = String(epTitle || "").trim();

    return {
      label: cleanEpTitle ? `${showName} · ${code} — ${cleanEpTitle}` : `${showName} · ${code}`,
      openType: "tv",
      openId: showId
    };
  }

  const movieMatch = rawKey.match(/^movie_(\d+)$/);
  if (movieMatch) {
    const [, movieId] = movieMatch;
    const movieData = await fetchMediaDetails("movie", movieId);
    return {
      label: movieData?.title || movieData?.name || `Movie #${movieId}`,
      openType: "movie",
      openId: movieId
    };
  }

  return { label: rawKey, openType: null, openId: null };
}

export function setCloudRatings(nextMap = {}) {
  cloudRatings = { ...nextMap };
}

export function getUserRatings() {
  if (deps.getCurrentUser()) return cloudRatings;
  try {
    return JSON.parse(localStorage.getItem(LOCAL_RATINGS_KEY) || "{}");
  } catch (_e) {
    return {};
  }
}

export async function fetchCloudRatings() {
  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();
  if (!sbClient || !currentUser) return;

  const { data, error } = await sbClient
    .from("user_ratings")
    .select("media_key, score")
    .eq("user_id", currentUser.id);

  if (!error && data) {
    cloudRatings = {};
    data.forEach(row => {
      cloudRatings[row.media_key] = Number(row.score);
    });
  }
}

export async function saveUserRating(key, score) {
  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();

  if (sbClient && currentUser) {
    if (score === null) {
      delete cloudRatings[key];
      await sbClient.from("user_ratings").delete().match({ user_id: currentUser.id, media_key: key });
    } else {
      cloudRatings[key] = score;
      await sbClient.from("user_ratings").upsert(
        {
          user_id: currentUser.id,
          media_key: key,
          score,
          updated_at: new Date().toISOString()
        },
        { onConflict: "user_id,media_key" }
      );
    }
    return;
  }

  const localData = getUserRatings();
  if (score === null) {
    delete localData[key];
  } else {
    localData[key] = score;
  }
  localStorage.setItem(LOCAL_RATINGS_KEY, JSON.stringify(localData));
}

function parseShowRatings(validSeasons, seasonsData, sgEpisodesRes, omdbSeasonsRes, imdbId) {
  const sgMap = {};
  let sgAttributionUrl = "https://seriesgraph.com";
  if (sgEpisodesRes?.attribution?.url) sgAttributionUrl = sgEpisodesRes.attribution.url;

  const sgList = Array.isArray(sgEpisodesRes)
    ? sgEpisodesRes
    : sgEpisodesRes?.episodes || sgEpisodesRes?.data || [];

  sgList.forEach(ep => {
    const sNum = ep.season_number || ep.season;
    const eNum = ep.episode_number || ep.episode;
    const val = parseFloat(ep.rating || ep.score || ep.average);
    if (sNum && eNum && !Number.isNaN(val) && val > 0) {
      sgMap[`s${sNum}_e${eNum}`] = val;
    }
  });

  const imdbMap = {};
  const missingLookups = [];

  omdbSeasonsRes.forEach((seasonRes, idx) => {
    const sNum = validSeasons[idx]?.season_number;
    if (!sNum) return;

    const seasonImdbByEp = {};
    (seasonRes?.Episodes || []).forEach(ep => {
      const eNum = parseInt(ep.Episode, 10);
      const val = parseFloat(ep.imdbRating);
      if (eNum && !Number.isNaN(val) && val > 0) {
        seasonImdbByEp[eNum] = val;
        imdbMap[`s${sNum}_e${eNum}`] = val;
      }
    });

    const tmdbSeason = seasonsData[idx];
    (tmdbSeason?.episodes || []).forEach(ep => {
      const eNum = ep.episode_number;
      if (!seasonImdbByEp[eNum] && imdbId) {
        missingLookups.push({ sNum, eNum });
      }
    });
  });

  return { sgMap, sgAttributionUrl, imdbMap, missingLookups };
}

export function recordViewedMedia(entry) {
  if (!entry || !entry.id || !entry.mediaType) return;

  const entryKey =
    entry.seasonNumber != null && entry.episodeNumber != null
      ? `${entry.mediaType}:${entry.id}:s${entry.seasonNumber}e${entry.episodeNumber}`
      : `${entry.mediaType}:${entry.id}`;

  let current = [];
  try {
    current = JSON.parse(localStorage.getItem(VIEWED_HISTORY_KEY) || "[]");
    if (!Array.isArray(current)) current = [];
  } catch (_e) {}

  const next = [
    {
      key: entryKey,
      id: entry.id,
      mediaType: entry.mediaType,
      title: entry.title || "Untitled",
      subtitle:
        entry.seasonNumber != null && entry.episodeNumber != null
          ? `S${entry.seasonNumber} · E${entry.episodeNumber}${entry.episodeTitle ? ` — ${entry.episodeTitle}` : ""}`
          : entry.year || "",
      posterPath: entry.posterPath || null,
      score: typeof entry.score === "number" ? entry.score : null,
      viewedAt: Date.now()
    },
    ...current.filter(item => item.key !== entryKey)
  ].slice(0, MAX_VIEWED_ITEMS);

  try {
    localStorage.setItem(VIEWED_HISTORY_KEY, JSON.stringify(next));
  } catch (_e) {}
}

export async function loadMedia(type, id) {
  deps.onBeforeOpenMedia();
  deps.onShowSection("mediaView");

  const container = document.getElementById("heatmapContainer");
  if (container) container.innerHTML = "<p style='color:#9ca3af'>Loading ratings...</p>";

  const [details, extIds] = await Promise.all([
    fetchAPI("tmdb", `/${type}/${id}`),
    fetchAPI("tmdb", `/${type}/${id}/external_ids`)
  ]);
  const imdbId = extIds.imdb_id || details.imdb_id || null;

  const titleEl = document.getElementById("mediaTitle");
  const posterEl = document.getElementById("mediaPoster");
  const subEl = document.getElementById("mediaSub");

  if (titleEl) titleEl.textContent = details.name || details.title || "";
  if (posterEl) posterEl.src = details.poster_path ? IMG_URL + details.poster_path : "";

  recordViewedMedia({
    id,
    mediaType: type,
    title: details.title || details.name,
    year: (details.release_date || details.first_air_date || "").slice(0, 4),
    posterPath: details.poster_path || null,
    score: typeof details.vote_average === "number" ? details.vote_average : null
  });

  if (type === "movie") {
    const year = (details.release_date || "").slice(0, 4);
    if (subEl) subEl.textContent = `Movie - ${year}`;

    const omdbMovie = imdbId ? await fetchAPI("omdb", `?i=${encodeURIComponent(imdbId)}`) : {};
    const imdbScore =
      omdbMovie?.imdbRating && omdbMovie.imdbRating !== "N/A" ? parseFloat(omdbMovie.imdbRating) : null;

    currentMedia = { type: "movie", id, details, imdbScore };
    renderHeatmap();
    return;
  }

  const validSeasons = (details.seasons || []).filter(s => s.season_number > 0);
  const seasonsData = await Promise.all(
    validSeasons.map(s => fetchAPI("tmdb", `/tv/${id}/season/${s.season_number}`))
  );

  const [sgEpisodesRes, omdbSeasonsRes] = await Promise.all([
    fetchAPI("sg", `/shows/${id}/episodes`),
    imdbId
      ? Promise.all(
          validSeasons.map(s =>
            fetchAPI("omdb", `?i=${encodeURIComponent(imdbId)}&Season=${s.season_number}`)
          )
        )
      : Promise.resolve([])
  ]);

  const { sgMap, sgAttributionUrl, imdbMap, missingLookups } = parseShowRatings(
    validSeasons,
    seasonsData,
    sgEpisodesRes,
    omdbSeasonsRes,
    imdbId
  );

  if (missingLookups.length > 0 && missingLookups.length <= 20) {
    const epResults = await Promise.all(
      missingLookups.map(({ sNum, eNum }) =>
        fetchAPI("omdb", `?i=${encodeURIComponent(imdbId)}&Season=${sNum}&Episode=${eNum}`)
      )
    );
    epResults.forEach((epRes, i) => {
      const val = parseFloat(epRes?.imdbRating);
      if (!Number.isNaN(val) && val > 0) {
        const { sNum, eNum } = missingLookups[i];
        imdbMap[`s${sNum}_e${eNum}`] = val;
      }
    });
  }

  const firstSeasonNum = seasonsData[0]?.season_number || 1;
  if (subEl) {
    subEl.textContent = `${seasonsData.length} Seasons - Pick a season and click any episode to rate`;
  }

  currentMedia = {
    type: "tv",
    id,
    details,
    seasons: seasonsData,
    selectedSeason: firstSeasonNum,
    imdbMap,
    sgMap,
    sgAttributionUrl
  };

  renderHeatmap();
}

export function updateFooterAttribution() {
  const footer = document.getElementById("chartFooter");
  if (!footer) return;

  const mode = deps.getViewMode();
  if (mode === "sg") {
    const url = currentMedia?.sgAttributionUrl || "https://seriesgraph.com";
    footer.innerHTML =
      "Generated with Mediatask - Community Ratings via " +
      `<a href="${url}" target="_blank" rel="noopener" class="footer-attribution-link">` +
      `<img src="${SERIES_GRAPH_LOGO_URL}" alt="Series Graph" crossorigin="anonymous" class="footer-attribution-logo" onerror="this.style.display='none';" />` +
      "<span>Series Graph</span></a>";
  } else if (mode === "imdb") {
    footer.textContent = "Generated with Mediatask - IMDb Scores via OMDb";
  } else if (mode === "user") {
    footer.textContent = "Generated with Mediatask - Personal User Chart";
  } else {
    footer.textContent = "Generated with Mediatask - Data via TMDB";
  }
}

function renderScorePill(sourceLabel, rawScore, isHighlighted) {
  const num = Number(rawScore);
  const valid = !Number.isNaN(num) && num > 0;
  const color = valid ? deps.getScoreColor(num) : null;
  const text = valid ? num.toFixed(1) : "-";
  const style = color ? ` style="background:${color};color:#090d14;"` : "";

  return (
    `<div class="ep-score-col${isHighlighted ? " is-active-source" : ""}">` +
    `<span class="ep-score-label">${sourceLabel}</span>` +
    `<span class="ep-score-badge${valid ? "" : " is-empty"}"${style}>${text}</span>` +
    `</div>`
  );
}

function renderScoresRow(scores, activeMode) {
  return (
    `<div class="ep-scores-group">` +
    renderScorePill("TMDB", scores.tmdb, activeMode === "tmdb") +
    renderScorePill("IMDb", scores.imdb, activeMode === "imdb") +
    renderScorePill("Series Graph", scores.sg, activeMode === "sg") +
    renderScorePill("Personal", scores.personal, activeMode === "user") +
    `</div>`
  );
}

export function renderHeatmap() {
  const container = document.getElementById("heatmapContainer");
  if (!container || !currentMedia) return;

  const userRatings = getUserRatings();
  const mode = deps.getViewMode();
  updateFooterAttribution();

  if (currentMedia.type === "movie") {
    const rKey = `movie_${currentMedia.id}`;
    container.innerHTML =
      `<div class="movie-ratings-panel">` +
      `<div class="movie-summary-copy">` +
      `<h3>${currentMedia.details.title}</h3>` +
      `<p>${currentMedia.details.overview || "No synopsis available."}</p>` +
      `<button type="button" class="btn" id="movieRateBtn">Rate Movie</button>` +
      `</div>` +
      renderScoresRow(
        {
          tmdb: currentMedia.details.vote_average,
          imdb: currentMedia.imdbScore,
          sg: null,
          personal: userRatings[rKey]
        },
        mode
      ) +
      `</div>`;

    document.getElementById("movieRateBtn")?.addEventListener("click", () => {
      openRateModal(rKey, currentMedia.details.title, currentMedia.details.overview);
    });
    return;
  }

  const activeSeason =
    currentMedia.seasons.find(s => s.season_number === Number(currentMedia.selectedSeason)) ||
    currentMedia.seasons[0];

  if (!activeSeason) {
    container.innerHTML = "<p style='color:#9ca3af'>No season episodes found.</p>";
    return;
  }

  const episodes = activeSeason.episodes || [];
  const seasonOptionsHtml = currentMedia.seasons
    .map(s => {
      const selected = Number(s.season_number) === Number(activeSeason.season_number) ? " selected" : "";
      return `<option value="${s.season_number}"${selected}>Season ${s.season_number}</option>`;
    })
    .join("");

  const rowsHtml = episodes
    .map(ep => {
      const sNum = activeSeason.season_number;
      const eNum = ep.episode_number;
      const seKey = `s${sNum}_e${eNum}`;
      const rKey = `tv_${currentMedia.id}_${seKey}`;
      const epCode = `S${sNum}E${eNum}`;
      const epName = ep.name || `Episode ${eNum}`;
      const epOverview = ep.overview || "No episode description available.";
      const stillSrc = ep.still_path ? IMG_URL + ep.still_path : "";

      return (
        `<div class="ep-row" role="button" tabindex="0" data-key="${rKey}" data-season="${sNum}" data-episode="${eNum}">` +
        `<div class="ep-thumb-wrap">` +
        (stillSrc
          ? `<img class="ep-thumb" src="${stillSrc}" alt="${epCode} preview" loading="lazy" />`
          : `<div class="ep-thumb ep-thumb-placeholder">${epCode}</div>`) +
        `<span class="ep-code-tag">${epCode}</span>` +
        `</div>` +
        `<div class="ep-preview-col">` +
        `<div class="ep-row-title">${epCode} · ${epName}</div>` +
        `<p class="ep-row-overview">${epOverview}</p>` +
        `</div>` +
        renderScoresRow(
          {
            tmdb: ep.vote_average,
            imdb: currentMedia.imdbMap?.[seKey],
            sg: currentMedia.sgMap?.[seKey],
            personal: userRatings[rKey]
          },
          mode
        ) +
        `</div>`
      );
    })
    .join("");

  container.innerHTML =
    `<div class="season-list-header">` +
    `<div class="season-heading-control">` +
    `<label for="seasonSelect" class="sr-only">Choose season</label>` +
    `<select id="seasonSelect" class="season-heading-select" aria-label="Choose season">${seasonOptionsHtml}</select>` +
    `</div>` +
    `<span>${episodes.length} Episodes</span>` +
    `</div>` +
    `<div class="ep-list">${rowsHtml}</div>`;

  document.getElementById("seasonSelect")?.addEventListener("change", e => {
    if (!currentMedia || currentMedia.type !== "tv") return;
    currentMedia.selectedSeason = Number(e.target.value);
    renderHeatmap();
    document.querySelector(".season-list-header")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  const openEpFromRow = row => {
    const sNum = Number(row.dataset.season);
    const eNum = Number(row.dataset.episode);
    const epObj = episodes.find(e => e.episode_number === eNum);

    if (currentMedia?.type === "tv") {
      recordViewedMedia({
        id: currentMedia.id,
        mediaType: "tv",
        title: currentMedia.details?.name || currentMedia.details?.title || "Show",
        seasonNumber: sNum,
        episodeNumber: eNum,
        episodeTitle: epObj?.name || "",
        posterPath: epObj?.still_path || currentMedia.details?.poster_path || null,
        score: typeof epObj?.vote_average === "number" ? epObj.vote_average : null
      });
    }

    openRateModal(row.dataset.key, `S${sNum}E${eNum} - ${epObj?.name || ""}`, epObj?.overview || "");
  };

  container.querySelectorAll(".ep-row").forEach(row => {
    row.addEventListener("click", () => openEpFromRow(row));
    row.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openEpFromRow(row);
      }
    });
  });
}

export function openRateModal(key, title, overview) {
  activeRateKey = key;
  const rateModal = document.getElementById("rateModal");
  const scoreButtons = document.getElementById("scoreButtons");
  const customScoreInput = document.getElementById("customScoreInput");
  const modalEpTitle = document.getElementById("modalEpTitle");
  const modalEpOverview = document.getElementById("modalEpOverview");

  if (modalEpTitle) modalEpTitle.textContent = title;
  if (modalEpOverview) modalEpOverview.textContent = overview;

  const current = getUserRatings()[key];
  scoreButtons?.querySelectorAll(".score-btn").forEach(btn => {
    btn.classList.toggle("selected", Number(btn.textContent) === current);
  });

  if (customScoreInput) {
    customScoreInput.value = current !== undefined && current !== null ? current : "";
  }

  rateModal?.classList.remove("hidden");
}

function initRateModal() {
  const rateModal = document.getElementById("rateModal");
  const scoreButtons = document.getElementById("scoreButtons");
  const customScoreInput = document.getElementById("customScoreInput");

  if (scoreButtons) {
    for (let i = 1; i <= 10; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "score-btn";
      btn.textContent = String(i);
      btn.addEventListener("click", async () => {
        await saveUserRating(activeRateKey, i);
        deps.setViewMode("user");
        rateModal?.classList.add("hidden");
      });
      scoreButtons.appendChild(btn);
    }
  }

  document.getElementById("saveCustomScoreBtn")?.addEventListener("click", async () => {
    if (!customScoreInput) return;
    const rawVal = parseFloat(customScoreInput.value);
    if (Number.isNaN(rawVal) || rawVal < 0.1 || rawVal > 10) {
      alert("Please enter a valid rating between 0.1 and 10.");
      return;
    }
    await saveUserRating(activeRateKey, Math.round(rawVal * 100) / 100);
    deps.setViewMode("user");
    rateModal?.classList.add("hidden");
  });

  document.getElementById("clearRatingBtn")?.addEventListener("click", async () => {
    await saveUserRating(activeRateKey, null);
    rateModal?.classList.add("hidden");
    renderHeatmap();
  });

  document.getElementById("closeModalBtn")?.addEventListener("click", () => {
    rateModal?.classList.add("hidden");
  });

  document.getElementById("exportBtn")?.addEventListener("click", async () => {
    const area = document.getElementById("exportArea");
    if (!area || typeof html2canvas !== "function") return;
    const canvas = await html2canvas(area, { backgroundColor: "#141923", useCORS: true });
    const link = document.createElement("a");
    const mediaName = document.getElementById("mediaTitle")?.textContent || "mediatask";
    link.download = `${mediaName}-${deps.getViewMode()}-heatmap.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  });
}

function initSearch() {
  const searchInput = document.getElementById("searchInput");
  const searchResults = document.getElementById("searchResults");
  if (!searchInput || !searchResults) return;

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (!q) {
      searchResults.classList.add("hidden");
      return;
    }

    searchTimer = setTimeout(async () => {
      const data = await fetchAPI("tmdb", `/search/multi?query=${encodeURIComponent(q)}`);
      const items = (data.results || [])
        .filter(item => item.media_type === "tv" || item.media_type === "movie")
        .slice(0, 6);

      searchResults.innerHTML = items
        .map(item => {
          const title = item.name || item.title || "Untitled";
          const year = (item.first_air_date || item.release_date || "").slice(0, 4);
          const poster = item.poster_path ? IMG_URL + item.poster_path : "";
          const meta = `${item.media_type.toUpperCase()}${year ? ` - ${year}` : ""}`;
          return (
            `<div class="search-item" data-id="${item.id}" data-type="${item.media_type}">` +
            `<img src="${poster}" alt="" />` +
            `<div><strong>${title}</strong><div style="font-size:0.8rem;color:#9ca3af">${meta}</div></div>` +
            `</div>`
          );
        })
        .join("");

      searchResults.classList.remove("hidden");
    }, 300);
  });

  searchResults.addEventListener("click", e => {
    const row = e.target.closest(".search-item");
    if (!row) return;
    searchResults.classList.add("hidden");
    searchInput.value = "";
    loadMedia(row.dataset.type, row.dataset.id);
  });
}

export function renderPosterRow(containerId, items, mediaType) {
  const row = document.getElementById(containerId);
  if (!row) return;

  const list = (items || []).slice(0, 15);
  if (list.length === 0) {
    row.innerHTML = '<div class="row-loading">No titles available.</div>';
    return;
  }

  row.innerHTML = list
    .map(item => {
      const title = item.name || item.title || "Untitled";
      const year = (item.first_air_date || item.release_date || "").slice(0, 4);
      const poster = item.poster_path ? IMG_URL + item.poster_path : "";
      const score = item.vote_average ? Number(item.vote_average).toFixed(1) : "-";
      const badgeColor = deps.getScoreColor(item.vote_average) || "#9ca3af";

      return (
        `<div class="poster-card" data-id="${item.id}" data-type="${mediaType}">` +
        `<div class="poster-img-wrap"><img src="${poster}" alt="" loading="lazy" />` +
        `<span class="poster-badge" style="background:${badgeColor}">${score}</span></div>` +
        `<div class="poster-info"><div class="poster-title">${title}</div>` +
        `<div class="poster-year">${year || mediaType.toUpperCase()}</div></div>` +
        `</div>`
      );
    })
    .join("");

  row.querySelectorAll(".poster-card").forEach(card => {
    card.addEventListener("click", () => loadMedia(card.dataset.type, card.dataset.id));
  });
}

export async function loadHomeRows() {
  try {
    const [showsData, moviesData, animeData] = await Promise.all([
      fetchAPI("tmdb", "/tv/top_rated?language=en-US&page=1"),
      fetchAPI("tmdb", "/movie/top_rated?language=en-US&page=1"),
      fetchAPI(
        "tmdb",
        "/discover/tv?with_genres=16&with_original_language=ja&sort_by=vote_average.desc&vote_count.gte=500&page=1"
      )
    ]);
    renderPosterRow("rowShows", showsData.results || [], "tv");
    renderPosterRow("rowMovies", moviesData.results || [], "movie");
    renderPosterRow("rowAnime", animeData.results || [], "tv");
  } catch (err) {
    console.error("Failed to load home rows", err);
  }
}

export function initMediaModule(options = {}) {
  deps = { ...deps, ...options };
  initSearch();
  initRateModal();
}
