const WORKER_URL = "https://tmdb-proxy.bjmcq.workers.dev";
const IMG_URL = "https://tmdb.org";

let currentMedia = null;
let viewMode = "tmdb";
let activeRateKey = null;

const getUserRatings = () => JSON.parse(localStorage.getItem("mediatask_ratings") || "{}");
const saveUserRating = (key, score) => {
  const data = getUserRatings();
  if (score === null) delete data[key];
  else data[key] = score;
  localStorage.setItem("mediatask_ratings", JSON.stringify(data));
};

function getScoreColor(score) {
  if (!score || score <= 0) return null;
  if (score >= 9.0) return "#10b981";
  if (score >= 8.0) return "#34d399";
  if (score >= 7.0) return "#fbbf24";
  if (score >= 6.0) return "#f97316";
  return "#ef4444";
}

async function fetchTMDB(endpoint) {
  const res = await fetch(`${WORKER_URL}/?path=${encodeURIComponent(endpoint)}`);
  return res.json();
}

const searchInput = document.getElementById("searchInput");
const searchResults = document.getElementById("searchResults");
let searchTimer = null;

searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (!q) return searchResults.classList.add("hidden");

  searchTimer = setTimeout(async () => {
    const data = await fetchTMDB(`/search/multi?query=${encodeURIComponent(q)}`);
    const items = (data.results || []).filter(i => i.media_type === "tv" || i.media_type === "movie").slice(0, 6);
    searchResults.innerHTML = items.map(item => {
      const title = item.name || item.title;
      const year = (item.first_air_date || item.release_date || "").slice(0, 4);
      const poster = item.poster_path ? `${IMG_URL}${item.poster_path}` : "";
      return `
        <div class="search-item" data-id="${item.id}" data-type="${item.media_type}">
          <img src="${poster}" alt="" />
          <div>
            <strong>${title}</strong>
            <div style="font-size:0.8rem;color:#9ca3af">${item.media_type.toUpperCase()} ${year ? "• " + year : ""}</div>
          </div>
        </div>`;
    }).join("");
    searchResults.classList.remove("hidden");
  }, 300);
});

searchResults.addEventListener("click", (e) => {
  const row = e.target.closest(".search-item");
  if (!row) return;
  searchResults.classList.add("hidden");
  searchInput.value = "";
  loadMedia(row.dataset.type, row.dataset.id);
});

document.querySelectorAll(".pill").forEach(btn => {
  btn.addEventListener("click", () => loadMedia(btn.dataset.type, btn.dataset.id));
});

document.getElementById("homeBtn").addEventListener("click", () => {
  document.getElementById("mediaView").classList.add("hidden");
  document.getElementById("welcomeView").classList.remove("hidden");
});

async function loadMedia(type, id) {
  document.getElementById("welcomeView").classList.add("hidden");
  document.getElementById("mediaView").classList.remove("hidden");
  const container = document.getElementById("heatmapContainer");
  container.innerHTML = "<p style='color:#9ca3af'>Loading ratings...</p>";

  const details = await fetchTMDB(`/${type}/${id}`);
  document.getElementById("mediaTitle").textContent = details.name || details.title;
  document.getElementById("mediaPoster").src = details.poster_path ? `${IMG_URL}${details.poster_path}` : "";

  if (type === "movie") {
    const year = (details.release_date || "").slice(0, 4);
    document.getElementById("mediaSub").textContent = `Movie • ${year} • Click card to set your rating`;
    currentMedia = { type: "movie", id, details };
  } else {
    const validSeasons = (details.seasons || []).filter(s => s.season_number > 0);
    const seasonsData = await Promise.all(
      validSeasons.map(s => fetchTMDB(`/tv/${id}/season/${s.season_number}`))
    );
    document.getElementById("mediaSub").textContent = `${validSeasons.length} Seasons • Click any episode to rate it`;
    currentMedia = { type: "tv", id, details, seasons: seasonsData };
  }
  renderHeatmap();
}

function renderHeatmap() {
  const container = document.getElementById("heatmapContainer");
  const userRatings = getUserRatings();

  if (currentMedia.type === "movie") {
    const rKey = `movie_${currentMedia.id}`;
    const score = viewMode === "tmdb" ? currentMedia.details.vote_average : userRatings[rKey];
    const color = getScoreColor(score);
    container.innerHTML = `
      <div class="movie-score-card ${!color ? "ep-empty" : ""}" style="${color ? `background:${color}` : ""}" id="movieCard">
        <span>${score ? Number(score).toFixed(1) : "—"}</span>
        <span style="font-size:0.95rem;font-weight:600">${viewMode === "tmdb" ? "TMDB Score" : "Your Rating (Click to Rate)"}</span>
      </div>`;
    document.getElementById("movieCard").onclick = () =>
      openRateModal(rKey, currentMedia.details.title, currentMedia.details.overview);
    return;
  }

  let html = `<div class="heatmap-grid">`;
  currentMedia.seasons.forEach(season => {
    html += `<div class="season-col"><div class="season-head">S${season.season_number}</div>`;
    (season.episodes || []).forEach(ep => {
      const rKey = `tv_${currentMedia.id}_s${season.season_number}_e${ep.episode_number}`;
      const score = viewMode === "tmdb" ? ep.vote_average : userRatings[rKey];
      const color = getScoreColor(score);
      const display = score && score > 0 ? Number(score).toFixed(1) : "—";
      html += `
        <div class="ep-cell ${!color ? "ep-empty" : ""}"
             style="${color ? `background:${color}` : ""}"
             title="S${season.season_number}E${ep.episode_number}: ${ep.name}"
             data-key="${rKey}"
             data-title="S${season.season_number}E${ep.episode_number} — ${ep.name.replace(/"/g, "&quot;")}"
             data-overview="${(ep.overview || "No description available.").replace(/"/g, "&quot;")}">
          <span>${display}</span>
          <small>E${ep.episode_number}</small>
        </div>`;
    });
    html += `</div>`;
  });
  html += `</div>`;
  container.innerHTML = html;

  container.querySelectorAll(".ep-cell").forEach(cell => {
    cell.addEventListener("click", () => {
      openRateModal(cell.dataset.key, cell.dataset.title, cell.dataset.overview);
    });
  });
}

document.getElementById("modeTmdb").onclick = () => {
  viewMode = "tmdb";
  document.getElementById("modeTmdb").classList.add("active");
  document.getElementById("modeUser").classList.remove("active");
  renderHeatmap();
};
document.getElementById("modeUser").onclick = () => {
  viewMode = "user";
  document.getElementById("modeUser").classList.add("active");
  document.getElementById("modeTmdb").classList.remove("active");
  renderHeatmap();
};

const rateModal = document.getElementById("rateModal");
const scoreButtons = document.getElementById("scoreButtons");
for (let i = 1; i <= 10; i++) {
  const btn = document.createElement("button");
  btn.className = "score-btn";
  btn.textContent = i;
  btn.onclick = () => {
    saveUserRating(activeRateKey, i);
    viewMode = "user";
    document.getElementById("modeUser").classList.add("active");
    document.getElementById("modeTmdb").classList.remove("active");
    rateModal.classList.add("hidden");
    renderHeatmap();
  };
  scoreButtons.appendChild(btn);
}

function openRateModal(key, title, overview) {
  activeRateKey = key;
  document.getElementById("modalEpTitle").textContent = title;
  document.getElementById("modalEpOverview").textContent = overview;
  const current = getUserRatings()[key];
  scoreButtons.querySelectorAll(".score-btn").forEach(b => {
    b.classList.toggle("selected", Number(b.textContent) === current);
  });
  rateModal.classList.remove("hidden");
}

document.getElementById("clearRatingBtn").onclick = () => {
  saveUserRating(activeRateKey, null);
  rateModal.classList.add("hidden");
  renderHeatmap();
};
document.getElementById("closeModalBtn").onclick = () => rateModal.classList.add("hidden");

document.getElementById("exportBtn").onclick = async () => {
  const area = document.getElementById("exportArea");
  const canvas = await html2canvas(area, { backgroundColor: "#141821", useCORS: true });
  const link = document.createElement("a");
  link.download = `${document.getElementById("mediaTitle").textContent || "mediatask"}-heatmap.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
};
