const WORKER_URL = "https://tmdb-proxy.bjmcq.workers.dev";
const IMG_URL = "https://tmdb.org";

let currentMedia = null;
let viewMode = "tmdb";
let activeRateKey = null;

const getUserRatings = () =>
  JSON.parse(localStorage.getItem("mediatask_ratings") || "{}");

const saveUserRating = (key, score) => {
  const data = getUserRatings();

  if (score === null) {
    delete data[key];
  } else {
    data[key] = score;
  }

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

async function fetchAPI(source, path) {
  try {
    const url =
      WORKER_URL +
      "/?source=" +
      source +
      "&path=" +
      encodeURIComponent(path);

    const res = await fetch(url);
    return await res.json();
  } catch (err) {
    return {};
  }
}

const searchInput = document.getElementById("searchInput");
const searchResults = document.getElementById("searchResults");

let searchTimer = null;

searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);

  const q = searchInput.value.trim();

  if (!q) {
    return searchResults.classList.add("hidden");
  }

  searchTimer = setTimeout(async () => {
    const data = await fetchAPI(
      "tmdb",
      "/search/multi?query=" + encodeURIComponent(q)
    );

    const items = (data.results || [])
      .filter(
        (i) => i.media_type === "tv" || i.media_type === "movie"
      )
      .slice(0, 6);

    searchResults.innerHTML = items
      .map((item) => {
        const title = item.name || item.title;

        const year = (
          item.first_air_date ||
          item.release_date ||
          ""
        ).slice(0, 4);

        const poster = item.poster_path
          ? IMG_URL + item.poster_path
          : "";

        return (
          '<div class="search-item" data-id="' +
          item.id +
          '" data-type="' +
          item.media_type +
          '">' +
            '<img src="' + poster + '" alt="" />' +
            '<div>' +
              '<strong>' + title + '</strong>' +
              '<div style="font-size:0.8rem;color:#9ca3af">' +
                item.media_type.toUpperCase() +
                (year ? " • " + year : "") +
              '</div>' +
            '</div>' +
          '</div>'
        );
      })
      .join("");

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

document.querySelectorAll(".pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    loadMedia(btn.dataset.type, btn.dataset.id);
  });
});

document.getElementById("homeBtn").addEventListener("click", () => {
  document.getElementById("mediaView").classList.add("hidden");
  document.getElementById("welcomeView").classList.remove("hidden");
});

async function loadMedia(type, id) {
  document.getElementById("welcomeView").classList.add("hidden");
  document.getElementById("mediaView").classList.remove("hidden");

  const container = document.getElementById("heatmapContainer");

  container.innerHTML =
    "<p style='color:#9ca3af'>Loading ratings across TMDB, IMDb & Series Graph...</p>";

  const [details, extIds] = await Promise.all([
    fetchAPI("tmdb", "/" + type + "/" + id),
    fetchAPI("tmdb", "/" + type + "/" + id + "/external_ids")
  ]);

  const imdbId =
    extIds.imdb_id ||
    details.imdb_id ||
    null;

  document.getElementById("mediaTitle").textContent =
    details.name || details.title;

  document.getElementById("mediaPoster").src =
    details.poster_path
      ? IMG_URL + details.poster_path
      : "";

  // Movies
  if (type === "movie") {
    const year = (details.release_date || "").slice(0, 4);

    document.getElementById("mediaSub").textContent =
      "Movie • " + year + " • Switch tabs to compare sources";

    const omdbMovie = imdbId
      ? await fetchAPI("omdb", "?i=" + imdbId)
      : {};

    const imdbScore =
      omdbMovie &&
      omdbMovie.imdbRating &&
      omdbMovie.imdbRating !== "N/A"
        ? parseFloat(omdbMovie.imdbRating)
        : null;

    currentMedia = {
      type: "movie",
      id,
      details,
      imdbScore
    };

  } else {
    const validSeasons = (details.seasons || []).filter(
      (s) => s.season_number > 0
    );

    const [seasonsData, omdbSeasons, sgEpisodesRes] =
      await Promise.all([
        Promise.all(
          validSeasons.map((s) =>
            fetchAPI(
              "tmdb",
              "/tv/" + id + "/season/" + s.season_number
            )
          )
        ),

        imdbId
          ? Promise.all(
              validSeasons.map((s) =>
                fetchAPI(
                  "omdb",
                  "?i=" + imdbId + "&Season=" + s.season_number
                )
              )
            )
          : Promise.resolve([]),

        fetchAPI("sg", "/shows/" + id + "/episodes")
      ]);

    const imdbMap = {};

    omdbSeasons.forEach((sData, idx) => {
      const sNum = validSeasons[idx].season_number;

      (sData.Episodes || []).forEach((ep) => {
        const val = parseFloat(ep.imdbRating);

        if (!isNaN(val)) {
          imdbMap["s" + sNum + "_e" + ep.Episode] = val;
        }
      });
    });

    const sgMap = {};

    let sgAttributionUrl = "https://seriesgraph.com";

    if (
      sgEpisodesRes &&
      sgEpisodesRes.attribution &&
      sgEpisodesRes.attribution.url
    ) {
      sgAttributionUrl = sgEpisodesRes.attribution.url;
    }

    const sgList = Array.isArray(sgEpisodesRes)
      ? sgEpisodesRes
      : (sgEpisodesRes.episodes || sgEpisodesRes.data || []);

    sgList.forEach((ep) => {
      const sNum = ep.season_number || ep.season;
      const eNum = ep.episode_number || ep.episode;

      const val = parseFloat(
        ep.rating || ep.score || ep.average
      );

      if (sNum && eNum && !isNaN(val) && val > 0) {
        sgMap["s" + sNum + "_e" + eNum] = val;
      }
    });

    document.getElementById("mediaSub").textContent =
      validSeasons.length +
      " Seasons • Click any episode to add your rating";

    currentMedia = {
      type: "tv",
      id,
      details,
      seasons: seasonsData,
      imdbMap,
      sgMap,
      sgAttributionUrl
    };
  }

  renderHeatmap();
}

function updateFooterAttribution() {
  const footer = document.getElementById("chartFooter");

  if (viewMode === "sg") {
    const url =
      (currentMedia && currentMedia.sgAttributionUrl) ||
      "https://seriesgraph.com";

    footer.innerHTML =
      'Generated with Mediatask • Community Ratings via ' +
      '<a href="' +
      url +
      '" target="_blank" rel="noopener" ' +
      'style="color:#9ca3af;text-decoration:underline;">' +
      'Series Graph</a>';

  } else if (viewMode === "imdb") {
    footer.textContent =
      "Generated with Mediatask • IMDb Scores via OMDb";

  } else if (viewMode === "user") {
    footer.textContent =
      "Generated with Mediatask • Personal User Chart";

  } else {
    footer.textContent =
      "Generated with Mediatask • Data via TMDB";
  }
}

function renderHeatmap() {
  const container = document.getElementById("heatmapContainer");
  const userRatings = getUserRatings();

  updateFooterAttribution();

  if (currentMedia.type === "movie") {
    const rKey = "movie_" + currentMedia.id;

    let score = null;
    let label = "TMDB Score";

    if (viewMode === "tmdb") {
      score = currentMedia.details.vote_average;
      label = "TMDB Score";

    } else if (viewMode === "imdb") {
      score = currentMedia.imdbScore;
      label = "IMDb Score";

    } else if (viewMode === "sg") {
      score = null;
      label = "Series Graph (TV Shows Only)";

    } else {
      score = userRatings[rKey];
      label = "Your Rating (Click to Rate)";
    }

    const color = getScoreColor(score);

    container.innerHTML =
      '<div class="movie-score-card ' +
      (!color ? "ep-empty" : "") +
      '" style="' +
      (color ? "background:" + color : "") +
      '" id="movieCard">' +
        '<span>' +
          (score ? Number(score).toFixed(1) : "—") +
        '</span>' +
        '<span style="font-size:0.95rem;font-weight:600">' +
          label +
        '</span>' +
      '</div>';

    document.getElementById("movieCard").onclick = () =>
      openRateModal(
        rKey,
        currentMedia.details.title,
        currentMedia.details.overview
      );

    return;
  }

  let html = '<div class="heatmap-grid">';

  currentMedia.seasons.forEach((season) => {
    html +=
      '<div class="season-col">' +
        '<div class="season-head">S' +
          season.season_number +
        '</div>';

    (season.episodes || []).forEach((ep) => {
      const seKey =
        "s" +
        season.season_number +
        "_e" +
        ep.episode_number;

      const rKey =
        "tv_" +
        currentMedia.id +
        "_" +
        seKey;

      let score = null;

      if (viewMode === "tmdb") {
        score = ep.vote_average;

      } else if (viewMode === "imdb") {
        score = currentMedia.imdbMap[seKey];

      } else if (viewMode === "sg") {
        score = currentMedia.sgMap[seKey];

      } else {
        score = userRatings[rKey];
      }

      const color = getScoreColor(score);

      const display =
        score && score > 0
          ? Number(score).toFixed(1)
          : "—";

      const safeTitle = (
        "S" +
        season.season_number +
        "E" +
        ep.episode_number +
        " — " +
        ep.name
      ).replace(/"/g, "&quot;");

      const safeOverview = (
        ep.overview || "No description available."
      ).replace(/"/g, "&quot;");

      html +=
        '<div class="ep-cell ' +
        (!color ? "ep-empty" : "") +
        '"' +
        ' style="' +
        (color ? "background:" + color : "") +
        '"' +
        ' title="' +
        safeTitle +
        '"' +
        ' data-key="' +
        rKey +
        '"' +
        ' data-title="' +
        safeTitle +
        '"' +
        ' data-overview="' +
        safeOverview +
        '">' +
          '<span>' + display + '</span>' +
          '<small>E' + ep.episode_number + '</small>' +
        '</div>';
    });

    html += '</div>';
  });

  html += '</div>';

  container.innerHTML = html;

  container.querySelectorAll(".ep-cell").forEach((cell) => {
    cell.addEventListener("click", () => {
      openRateModal(
        cell.dataset.key,
        cell.dataset.title,
        cell.dataset.overview
      );
    });
  });
}

function setMode(mode) {
  viewMode = mode;

  document.getElementById("modeTmdb").classList.toggle(
    "active",
    mode === "tmdb"
  );

  document.getElementById("modeImdb").classList.toggle(
    "active",
    mode === "imdb"
  );

  document.getElementById("modeSg").classList.toggle(
    "active",
    mode === "sg"
  );

  document.getElementById("modeUser").classList.toggle(
    "active",
    mode === "user"
  );

  renderHeatmap();
}

document.getElementById("modeTmdb").onclick = () =>
  setMode("tmdb");

document.getElementById("modeImdb").onclick = () =>
  setMode("imdb");

document.getElementById("modeSg").onclick = () =>
  setMode("sg");

document.getElementById("modeUser").onclick = () =>
  setMode("user");

const rateModal = document.getElementById("rateModal");
const scoreButtons = document.getElementById("scoreButtons");

for (let i = 1; i <= 10; i++) {
  const btn = document.createElement("button");

  btn.className = "score-btn";
  btn.textContent = i;

  btn.onclick = () => {
    saveUserRating(activeRateKey, i);
    setMode("user");
    rateModal.classList.add("hidden");
  };

  scoreButtons.appendChild(btn);
}

function openRateModal(key, title, overview) {
  activeRateKey = key;

  document.getElementById("modalEpTitle").textContent = title;
  document.getElementById("modalEpOverview").textContent = overview;

  const current = getUserRatings()[key];

  scoreButtons.querySelectorAll(".score-btn").forEach((b) => {
    b.classList.toggle(
      "selected",
      Number(b.textContent) === current
    );
  });

  rateModal.classList.remove("hidden");
}

document.getElementById("clearRatingBtn").onclick = () => {
  saveUserRating(activeRateKey, null);

  rateModal.classList.add("hidden");

  renderHeatmap();
};

document.getElementById("closeModalBtn").onclick = () =>
  rateModal.classList.add("hidden");

document.getElementById("exportBtn").onclick = async () => {
  const area = document.getElementById("exportArea");

  const canvas = await html2canvas(area, {
    backgroundColor: "#141821",
    useCORS: true
  });

  const link = document.createElement("a");

  link.download =
    (document.getElementById("mediaTitle").textContent ||
      "mediatask") +
    "-" +
    viewMode +
    "-heatmap.png";

  link.href = canvas.toDataURL("image/png");
  link.click();
};
