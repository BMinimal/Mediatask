const WORKER_URL = "https://tmdb-proxy.bjmcq.workers.dev";
const IMG_URL = "https://image.tmdb.org/t/p/w300";

let sbClient = null;
if (window.SUPABASE_CONFIG && window.SUPABASE_CONFIG.URL && window.SUPABASE_CONFIG.ANON_KEY) {
  sbClient = window.supabase.createClient(
    window.SUPABASE_CONFIG.URL,
    window.SUPABASE_CONFIG.ANON_KEY
  );
} else {
  console.warn("config.js not found. Running in local/guest mode without Supabase.");
}

let currentUser = null;
let userProfileData = null;
let cloudRatings = {};
let currentMedia = null;
let viewMode = "tmdb";
let activeRateKey = null;

async function initAuth() {
  if (!sbClient) return;
  const { data: { session } } = await sbClient.auth.getSession();
  if (session) {
    currentUser = session.user;
    await fetchUserProfile();
    updateAuthUI();
    await fetchCloudRatings();
  }

  sbClient.auth.onAuthStateChange(async (_event, session) => {
    currentUser = session ? session.user : null;
    if (currentUser) {
      await fetchUserProfile();
      await fetchCloudRatings();
    } else {
      userProfileData = null;
      cloudRatings = {};
    }
    updateAuthUI();
    renderHeatmap();
  });
}

async function fetchUserProfile() {
  if (!sbClient || !currentUser) return;

  const { data, error } = await sbClient
    .from("profiles")
    .select("username, avatar_url")
    .eq("id", currentUser.id)
    .maybeSingle();

  if (error) {
    console.error("Failed to fetch user profile:", error.message);
  }

  if (data) {
    userProfileData = data;
    return;
  }

  const meta = currentUser.user_metadata || {};
  const fallbackUsername =
    meta.user_name ||
    meta.preferred_username ||
    meta.full_name ||
    meta.name ||
    (currentUser.email ? currentUser.email.split("@")[0] : "User");
  const fallbackAvatar = meta.avatar_url || meta.picture || null;

  userProfileData = {
    username: fallbackUsername,
    avatar_url: fallbackAvatar
  };

  await sbClient.from("profiles").upsert({
    id: currentUser.id,
    username: fallbackUsername,
    avatar_url: fallbackAvatar,
    updated_at: new Date().toISOString()
  });
}

function updateAuthUI() {
  const openSignInBtn = document.getElementById("openSignInBtn");
  const openSignUpBtn = document.getElementById("openSignUpBtn");
  const userProfile = document.getElementById("userProfile");
  const userDisplay = document.getElementById("userDisplay");
  const userAvatar = document.getElementById("userAvatar");

  if (!openSignInBtn || !userProfile) return;

  if (currentUser) {
    openSignInBtn.classList.add("hidden");
    openSignUpBtn.classList.add("hidden");
    userProfile.classList.remove("hidden");

    const displayName = (userProfileData && userProfileData.username) ? userProfileData.username : currentUser.email;
    userDisplay.textContent = displayName;

    if (userProfileData && userProfileData.avatar_url) {
      userAvatar.src = userProfileData.avatar_url;
      userAvatar.classList.remove("hidden");
    } else {
      userAvatar.classList.add("hidden");
    }
  } else {
    openSignInBtn.classList.remove("hidden");
    openSignUpBtn.classList.remove("hidden");
    userProfile.classList.add("hidden");
  }
}

async function fetchCloudRatings() {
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

function getUserRatings() {
  if (currentUser) {
    return cloudRatings;
  }
  try {
    return JSON.parse(localStorage.getItem("mediatask_ratings") || "{}");
  } catch (_e) {
    return {};
  }
}

async function saveUserRating(key, score) {
  if (sbClient && currentUser) {
    if (score === null) {
      delete cloudRatings[key];
      await sbClient.from("user_ratings").delete().match({ user_id: currentUser.id, media_key: key });
    } else {
      cloudRatings[key] = score;
      await sbClient.from("user_ratings").upsert({
        user_id: currentUser.id,
        media_key: key,
        score: score,
        updated_at: new Date().toISOString()
      }, { onConflict: "user_id,media_key" });
    }
  } else {
    const data = getUserRatings();
    if (score === null) {
      delete data[key];
    } else {
      data[key] = score;
    }
    localStorage.setItem("mediatask_ratings", JSON.stringify(data));
  }
}

const authModal = document.getElementById("authModal");
const tabSignIn = document.getElementById("tabSignIn");
const tabSignUp = document.getElementById("tabSignUp");
const signInForm = document.getElementById("signInForm");
const signUpForm = document.getElementById("signUpForm");

document.getElementById("openSignInBtn")?.addEventListener("click", () => {
  tabSignIn.click();
  authModal.classList.remove("hidden");
});

document.getElementById("openSignUpBtn")?.addEventListener("click", () => {
  tabSignUp.click();
  authModal.classList.remove("hidden");
});

document.getElementById("closeAuthModalBtn")?.addEventListener("click", () => {
  authModal.classList.add("hidden");
});

tabSignIn?.addEventListener("click", () => {
  tabSignIn.classList.add("active");
  tabSignUp.classList.remove("active");
  signInForm.classList.remove("hidden");
  signUpForm.classList.add("hidden");
});

tabSignUp?.addEventListener("click", () => {
  tabSignUp.classList.add("active");
  tabSignIn.classList.remove("active");
  signUpForm.classList.remove("hidden");
  signInForm.classList.add("hidden");
});

document.getElementById("submitSignUp")?.addEventListener("click", async () => {
  if (!sbClient) {
    alert("Supabase is not configured (config.js missing). Running in guest mode.");
    return;
  }
  const username = document.getElementById("signupUsername").value.trim();
  const email = document.getElementById("signupEmail").value.trim();
  const password = document.getElementById("signupPassword").value;

  if (!username || !email || !password) return alert("Fill in required fields.");

  const { data, error } = await sbClient.auth.signUp({
    email, password, options: { data: { username, avatar_url: null } }
  });

  if (error) return alert("Sign up error: " + error.message);

  if (data?.user) {
    await sbClient.from("profiles").upsert({
      id: data.user.id, username, avatar_url: null, updated_at: new Date().toISOString()
    });
  }

  alert("Account created successfully! Please sign in.");
  tabSignIn.click();
});

document.getElementById("submitSignIn")?.addEventListener("click", async () => {
  if (!sbClient) return alert("sbClient not configured.");
  const email = document.getElementById("signinEmail").value.trim();
  const password = document.getElementById("signinPassword").value;
  const { error } = await sbClient.auth.signInWithPassword({ email, password });
  if (error) alert("Sign in failed: " + error.message);
  else authModal.classList.add("hidden");
});

document.getElementById("googleLoginBtn")?.addEventListener("click", async () => {
  if (!sbClient) {
    alert("Supabase is not configured (config.js missing). Running in guest mode.");
    return;
  }
  await sbClient.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
});

document.getElementById("appleLoginBtn")?.addEventListener("click", async () => {
  if (!sbClient) {
    alert("Supabase is not configured (config.js missing). Running in guest mode.");
    return;
  }
  await sbClient.auth.signInWithOAuth({
    provider: "apple",
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
});

document.getElementById("logoutBtn")?.addEventListener("click", async () => {
  if (sbClient) await sbClient.auth.signOut();
});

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
    const res = await fetch(WORKER_URL + "/?source=" + source + "&path=" + encodeURIComponent(path));
    return await res.json();
  } catch (_err) {
    return {};
  }
}

const searchInput = document.getElementById("searchInput");
const searchResults = document.getElementById("searchResults");
let searchTimer = null;

searchInput?.addEventListener("input", function () {
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (!q) { searchResults.classList.add("hidden"); return; }

  searchTimer = setTimeout(async function () {
    const data = await fetchAPI("tmdb", "/search/multi?query=" + encodeURIComponent(q));
    const items = (data.results || []).filter(i => i.media_type === "tv" || i.media_type === "movie").slice(0, 6);

    searchResults.innerHTML = items.map(item => {
      const title = item.name || item.title;
      const year = (item.first_air_date || item.release_date || "").slice(0, 4);
      const poster = item.poster_path ? IMG_URL + item.poster_path : "";
      return '<div class="search-item" data-id="' + item.id + '" data-type="' + item.media_type + '">' +
        '<img src="' + poster + '" alt="" /><div><strong>' + title + '</strong>' +
        '<div style="font-size:0.8rem;color:#9ca3af">' + item.media_type.toUpperCase() + (year ? " - " + year : "") + '</div></div></div>';
    }).join("");
    searchResults.classList.remove("hidden");
  }, 300);
});

searchResults?.addEventListener("click", function (e) {
  const row = e.target.closest(".search-item");
  if (!row) return;
  searchResults.classList.add("hidden");
  searchInput.value = "";
  loadMedia(row.dataset.type, row.dataset.id);
});

document.getElementById("homeBtn")?.addEventListener("click", function () {
  document.getElementById("mediaView").classList.add("hidden");
  document.getElementById("welcomeView").classList.remove("hidden");
});

function attachSeasonSelectListener() {
  const selectEl = document.getElementById("seasonSelect");
  selectEl?.addEventListener("change", () => {
    if (!currentMedia || currentMedia.type !== "tv") return;
    currentMedia.selectedSeason = Number(selectEl.value);
    renderHeatmap();
    document
      .querySelector(".season-list-header")
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}

async function loadMedia(type, id) {
  document.getElementById("welcomeView").classList.add("hidden");
  document.getElementById("mediaView").classList.remove("hidden");
  const container = document.getElementById("heatmapContainer");
  container.innerHTML = "<p style='color:#9ca3af'>Loading ratings...</p>";

  const details = await fetchAPI("tmdb", "/" + type + "/" + id);
  const extIds = await fetchAPI("tmdb", "/" + type + "/" + id + "/external_ids");
  const imdbId = extIds.imdb_id || details.imdb_id || null;

  document.getElementById("mediaTitle").textContent = details.name || details.title;
  document.getElementById("mediaPoster").src = details.poster_path ? IMG_URL + details.poster_path : "";

  if (type === "movie") {
    const year = (details.release_date || "").slice(0, 4);
    document.getElementById("mediaSub").textContent = "Movie - " + year;
    const omdbMovie = imdbId ? await fetchAPI("omdb", "?i=" + encodeURIComponent(imdbId)) : {};
    const imdbScore = omdbMovie && omdbMovie.imdbRating && omdbMovie.imdbRating !== "N/A"
      ? parseFloat(omdbMovie.imdbRating)
      : null;
    currentMedia = { type: "movie", id, details, imdbScore };
  } else {
    const validSeasons = (details.seasons || []).filter(s => s.season_number > 0);
    const seasonsData = await Promise.all(
      validSeasons.map(s => fetchAPI("tmdb", "/tv/" + id + "/season/" + s.season_number))
    );

    const [sgEpisodesRes, omdbSeasonsRes] = await Promise.all([
      fetchAPI("sg", "/shows/" + id + "/episodes"),
      imdbId
        ? Promise.all(
            validSeasons.map(s =>
              fetchAPI("omdb", "?i=" + encodeURIComponent(imdbId) + "&Season=" + s.season_number)
            )
          )
        : Promise.resolve([])
    ]);

    const sgMap = {};
    let sgAttributionUrl = "https://seriesgraph.com";
    if (sgEpisodesRes?.attribution?.url) sgAttributionUrl = sgEpisodesRes.attribution.url;
    const sgList = Array.isArray(sgEpisodesRes)
      ? sgEpisodesRes
      : (sgEpisodesRes.episodes || sgEpisodesRes.data || []);

    sgList.forEach(ep => {
      const sNum = ep.season_number || ep.season;
      const eNum = ep.episode_number || ep.episode;
      const val = parseFloat(ep.rating || ep.score || ep.average);
      if (sNum && eNum && !isNaN(val) && val > 0) sgMap["s" + sNum + "_e" + eNum] = val;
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
        if (eNum && !isNaN(val) && val > 0) {
          seasonImdbByEp[eNum] = val;
          imdbMap["s" + sNum + "_e" + eNum] = val;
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

    if (missingLookups.length > 0 && missingLookups.length <= 20) {
      const epResults = await Promise.all(
        missingLookups.map(({ sNum, eNum }) =>
          fetchAPI("omdb", "?i=" + encodeURIComponent(imdbId) + "&Season=" + sNum + "&Episode=" + eNum)
        )
      );
      epResults.forEach((epRes, i) => {
        const val = parseFloat(epRes?.imdbRating);
        if (!isNaN(val) && val > 0) {
          const { sNum, eNum } = missingLookups[i];
          imdbMap["s" + sNum + "_e" + eNum] = val;
        }
      });
    }

    const firstSeasonNum = seasonsData[0]?.season_number || 1;
    document.getElementById("mediaSub").textContent =
      seasonsData.length + " Seasons - Pick a season and click any episode to rate";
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
  }
  renderHeatmap();
}

function updateFooterAttribution() {
  const footer = document.getElementById("chartFooter");
  if (!footer) return;
  if (viewMode === "sg") {
    const url = (currentMedia && currentMedia.sgAttributionUrl) || "https://seriesgraph.com";
    footer.innerHTML = 'Generated with Mediatask - Community Ratings via <a href="' + url + '" target="_blank" rel="noopener" style="color:#9ca3af;text-decoration:underline;">Series Graph</a>';
  } else if (viewMode === "imdb") {
    footer.textContent = "Generated with Mediatask - IMDb Scores via OMDb";
  } else if (viewMode === "user") {
    footer.textContent = "Generated with Mediatask - Personal User Chart";
  } else {
    footer.textContent = "Generated with Mediatask - Data via TMDB";
  }
}

function renderScorePill(sourceLabel, rawScore, isHighlighted) {
  const num = Number(rawScore);
  const valid = !Number.isNaN(num) && num > 0;
  const color = valid ? getScoreColor(num) : null;
  const text = valid ? num.toFixed(1) : "-";
  const style = color ? ` style="background:${color};color:#090d14;"` : "";

  return (
    `<div class="ep-score-col${isHighlighted ? " is-active-source" : ""}">` +
      `<span class="ep-score-label">${sourceLabel}</span>` +
      `<span class="ep-score-badge${valid ? "" : " is-empty"}"${style}>${text}</span>` +
    `</div>`
  );
}

function renderHeatmap() {
  const container = document.getElementById("heatmapContainer");
  if (!container || !currentMedia) return;

  const userRatings = getUserRatings();
  updateFooterAttribution();

  if (currentMedia.type === "movie") {
    const rKey = "movie_" + currentMedia.id;
    const tmdbVal = currentMedia.details.vote_average;
    const imdbVal = currentMedia.imdbScore;
    const userVal = userRatings[rKey];

    container.innerHTML =
      `<div class="movie-ratings-panel">` +
        `<div class="movie-summary-copy">` +
          `<h3>${currentMedia.details.title}</h3>` +
          `<p>${currentMedia.details.overview || "No synopsis available."}</p>` +
          `<button type="button" class="btn" id="movieRateBtn">Rate Movie</button>` +
        `</div>` +
        `<div class="ep-scores-group">` +
          renderScorePill("TMDB", tmdbVal, viewMode === "tmdb") +
          renderScorePill("IMDb", imdbVal, viewMode === "imdb") +
          renderScorePill("Series Graph", null, viewMode === "sg") +
          renderScorePill("Personal", userVal, viewMode === "user") +
        `</div>` +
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
      const isSelected = Number(s.season_number) === Number(activeSeason.season_number);
      return `<option value="${s.season_number}"${isSelected ? " selected" : ""}>Season ${s.season_number}</option>`;
    })
    .join("");

  const rowsHtml = episodes
    .map(ep => {
      const sNum = activeSeason.season_number;
      const eNum = ep.episode_number;
      const seKey = "s" + sNum + "_e" + eNum;
      const rKey = "tv_" + currentMedia.id + "_" + seKey;

      const tmdbScore = ep.vote_average;
      const imdbScore = currentMedia.imdbMap?.[seKey];
      const sgScore = currentMedia.sgMap?.[seKey];
      const personalScore = userRatings[rKey];

      const stillSrc = ep.still_path ? IMG_URL + ep.still_path : "";
      const epCode = `S${sNum}E${eNum}`;
      const epName = ep.name || `Episode ${eNum}`;
      const epOverview = ep.overview || "No episode description available.";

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
          `<div class="ep-scores-group">` +
            renderScorePill("TMDB", tmdbScore, viewMode === "tmdb") +
            renderScorePill("IMDb", imdbScore, viewMode === "imdb") +
            renderScorePill("Series Graph", sgScore, viewMode === "sg") +
            renderScorePill("Personal", personalScore, viewMode === "user") +
          `</div>` +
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

  attachSeasonSelectListener();

  const openEpFromRow = row => {
    const sNum = Number(row.dataset.season);
    const eNum = Number(row.dataset.episode);
    const epObj = episodes.find(e => e.episode_number === eNum);
    openRateModal(
      row.dataset.key,
      `S${sNum}E${eNum} - ${epObj?.name || ""}`,
      epObj?.overview || ""
    );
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

function setMode(mode) {
  viewMode = mode;
  document.querySelectorAll(".toggle-btn").forEach(b => b.classList.remove("active"));
  if (mode === "tmdb") document.getElementById("modeTmdb")?.classList.add("active");
  if (mode === "imdb") document.getElementById("modeImdb")?.classList.add("active");
  if (mode === "sg") document.getElementById("modeSg")?.classList.add("active");
  if (mode === "user") document.getElementById("modeUser")?.classList.add("active");
  renderHeatmap();
}

document.getElementById("modeTmdb")?.addEventListener("click", () => setMode("tmdb"));
document.getElementById("modeImdb")?.addEventListener("click", () => setMode("imdb"));
document.getElementById("modeSg")?.addEventListener("click", () => setMode("sg"));
document.getElementById("modeUser")?.addEventListener("click", () => setMode("user"));

const rateModal = document.getElementById("rateModal");
const scoreButtons = document.getElementById("scoreButtons");
const customScoreInput = document.getElementById("customScoreInput");
const saveCustomScoreBtn = document.getElementById("saveCustomScoreBtn");

if (scoreButtons) {
  for (let i = 1; i <= 10; i++) {
    const btn = document.createElement("button");
    btn.className = "score-btn";
    btn.textContent = i;
    btn.onclick = async () => {
      await saveUserRating(activeRateKey, i);
      setMode("user");
      rateModal?.classList.add("hidden");
    };
    scoreButtons.appendChild(btn);
  }
}

saveCustomScoreBtn?.addEventListener("click", async () => {
  if (!customScoreInput) return;
  const rawVal = parseFloat(customScoreInput.value);

  if (Number.isNaN(rawVal) || rawVal < 0.1 || rawVal > 10) {
    alert("Please enter a valid rating between 0.1 and 10.");
    return;
  }

  const roundedScore = Math.round(rawVal * 100) / 100;
  await saveUserRating(activeRateKey, roundedScore);
  setMode("user");
  rateModal?.classList.add("hidden");
});

function openRateModal(key, title, overview) {
  activeRateKey = key;
  const modalEpTitle = document.getElementById("modalEpTitle");
  const modalEpOverview = document.getElementById("modalEpOverview");
  if (modalEpTitle) modalEpTitle.textContent = title;
  if (modalEpOverview) modalEpOverview.textContent = overview;

  const current = getUserRatings()[key];
  scoreButtons?.querySelectorAll(".score-btn").forEach(b => {
    b.classList.toggle("selected", Number(b.textContent) === current);
  });

  if (customScoreInput) {
    customScoreInput.value = current !== undefined && current !== null ? current : "";
  }

  rateModal?.classList.remove("hidden");
}

document.getElementById("clearRatingBtn")?.addEventListener("click", async () => {
  await saveUserRating(activeRateKey, null);
  rateModal?.classList.add("hidden");
  renderHeatmap();
});
document.getElementById("closeModalBtn")?.addEventListener("click", () => rateModal?.classList.add("hidden"));

document.getElementById("exportBtn")?.addEventListener("click", async () => {
  const area = document.getElementById("exportArea");
  if (!area) return;
  const canvas = await html2canvas(area, { backgroundColor: "#141923", useCORS: true });
  const link = document.createElement("a");
  link.download = (document.getElementById("mediaTitle")?.textContent || "mediatask") + "-" + viewMode + "-heatmap.png";
  link.href = canvas.toDataURL("image/png");
  link.click();
});

function renderPosterRow(containerId, items, mediaType) {
  const row = document.getElementById(containerId);
  if (!row) return;
  const list = (items || []).slice(0, 15);
  if (list.length === 0) { row.innerHTML = '<div class="row-loading">No titles available.</div>'; return; }

  row.innerHTML = list.map(item => {
    const title = item.name || item.title || "Untitled";
    const year = (item.first_air_date || item.release_date || "").slice(0, 4);
    const poster = item.poster_path ? IMG_URL + item.poster_path : "";
    const score = item.vote_average ? Number(item.vote_average).toFixed(1) : "-";
    const badgeColor = getScoreColor(item.vote_average) || "#9ca3af";

    return '<div class="poster-card" data-id="' + item.id + '" data-type="' + mediaType + '">' +
      '<div class="poster-img-wrap"><img src="' + poster + '" alt="" loading="lazy" />' +
      '<span class="poster-badge" style="background:' + badgeColor + '">' + score + '</span></div>' +
      '<div class="poster-info"><div class="poster-title">' + title + '</div><div class="poster-year">' + (year || mediaType.toUpperCase()) + '</div></div></div>';
  }).join("");

  row.querySelectorAll(".poster-card").forEach(card => {
    card.onclick = () => loadMedia(card.dataset.type, card.dataset.id);
  });
}

async function loadHomeRows() {
  try {
    const [showsData, moviesData, animeData] = await Promise.all([
      fetchAPI("tmdb", "/tv/top_rated?language=en-US&page=1"),
      fetchAPI("tmdb", "/movie/top_rated?language=en-US&page=1"),
      fetchAPI("tmdb", "/discover/tv?with_genres=16&with_original_language=ja&sort_by=vote_average.desc&vote_count.gte=500&page=1")
    ]);
    renderPosterRow("rowShows", showsData.results || [], "tv");
    renderPosterRow("rowMovies", moviesData.results || [], "movie");
    renderPosterRow("rowAnime", animeData.results || [], "tv");
  } catch (err) {
    console.error("Failed to load home rows", err);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initAuth();
  loadHomeRows();
});
