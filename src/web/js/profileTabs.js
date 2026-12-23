const WATCHLIST_STORAGE_KEY = "mediatask_profile_watchlist";
const POSTERS_STORAGE_KEY = "mediatask_profile_posters";

function readList(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "{}");
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch (_e) {
    return {};
  }
}

function writeList(key, map) {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch (_e) {}
}

export function setActiveProfileTab(tabName) {
  const validTabs = ["ratings", "charts", "watchlist", "posters"];
  const chosen = validTabs.includes(tabName) ? tabName : "ratings";

  document.querySelectorAll(".chrome-tab-btn[data-profile-tab]").forEach(btn => {
    const isActive = btn.dataset.profileTab === chosen;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });

  document.querySelectorAll(".profile-tab-panel[data-profile-panel]").forEach(panel => {
    panel.classList.toggle("hidden", panel.dataset.profilePanel !== chosen);
  });
}

export function renderProfileEpisodeCharts({
  profileKey,
  ratingsMap,
  fetchMediaDetails,
  fetchSeasonEpisodeTitle,
  loadMedia
}) {
  const listEl = document.getElementById("profileChartsList");
  if (!listEl) return;

  const grouped = new Map();
  Object.entries(ratingsMap || {}).forEach(([mediaKey, rawScore]) => {
    const match = String(mediaKey).match(/^tv_(\d+)_s(\d+)_e(\d+)$/);
    if (!match) return;
    const score = Number(rawScore);
    if (Number.isNaN(score) || score <= 0) return;

    const [, showId, seasonNum, epNum] = match;
    if (!grouped.has(showId)) {
      grouped.set(showId, []);
    }
    grouped.get(showId).push({
      season: Number(seasonNum),
      episode: Number(epNum),
      score
    });
  });

  if (grouped.size === 0) {
    listEl.innerHTML =
      '<p class="friends-empty">Rate an episode of a show or anime to generate a chart.</p>';
    return;
  }

  listEl.innerHTML = '<p class="friends-empty">Building show charts...</p>';

  Promise.all(
    Array.from(grouped.entries()).map(async ([showId, episodes]) => {
      const details = await fetchMediaDetails("tv", showId);
      const genres = Array.isArray(details?.genres) ? details.genres : [];
      const isAnime =
        details?.original_language === "ja" &&
        genres.some(g => Number(g.id) === 16 || String(g.name).toLowerCase() === "animation");

      const sorted = [...episodes].sort((a, b) =>
        a.season !== b.season ? a.season - b.season : a.episode - b.episode
      );
      const avg = (
        sorted.reduce((sum, item) => sum + item.score, 0) / sorted.length
      ).toFixed(1);

      return {
        showId,
        title: details?.name || details?.title || `Show #${showId}`,
        kind: isAnime ? "Anime" : "Show",
        count: sorted.length,
        avg,
        episodes: sorted
      };
    })
  ).then(cards => {
    listEl.innerHTML = "";
    cards.forEach(cardData => {
      const card = document.createElement("div");
      card.className = "profile-chart-card";

      const top = document.createElement("div");
      top.className = "profile-chart-card-top";

      const title = document.createElement("div");
      title.className = "profile-chart-title";
      title.textContent = cardData.title;

      const avgBadge = document.createElement("span");
      avgBadge.className = "social-tag";
      avgBadge.textContent = `${cardData.kind} · Avg ${cardData.avg}`;

      top.append(title, avgBadge);

      const meta = document.createElement("div");
      meta.className = "profile-chart-meta";
      meta.textContent = `${cardData.count} rated episode${cardData.count === 1 ? "" : "s"}`;

      const bars = document.createElement("div");
      bars.className = "profile-chart-bars";
      cardData.episodes.slice(0, 24).forEach(ep => {
        const bar = document.createElement("div");
        bar.className = "profile-chart-bar";
        const pct = Math.max(12, Math.min(100, Math.round((ep.score / 10) * 100)));
        bar.style.height = `${pct}%`;
        bar.title = `S${ep.season}E${ep.episode}: ${ep.score}`;
        bars.appendChild(bar);
      });

      card.append(top, meta, bars);
      card.addEventListener("click", () => {
        loadMedia("tv", cardData.showId);
      });
      listEl.appendChild(card);
    });
  });
}

export function renderProfileWatchlist({ profileKey, isOwner, loadMedia }) {
  const gridEl = document.getElementById("profileWatchlistGrid");
  const formEl = document.getElementById("watchlistPinForm");
  if (!gridEl) return;

  if (formEl) {
    formEl.classList.toggle("hidden", !isOwner);
  }

  const store = readList(WATCHLIST_STORAGE_KEY);
  const items = Array.isArray(store[profileKey]) ? store[profileKey] : [];

  if (!items.length) {
    gridEl.innerHTML = '<p class="friends-empty">No pinned titles yet.</p>';
    return;
  }

  gridEl.innerHTML = "";
  items.forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = "watchlist-card";

    const left = document.createElement("div");
    const title = document.createElement("div");
    title.className = "watchlist-card-title";
    title.textContent = item.title;

    const tag = document.createElement("div");
    tag.className = "watchlist-card-tag";
    tag.textContent = item.mediaType || "tv";

    left.append(title, tag);

    const actions = document.createElement("div");
    actions.className = "social-item-actions";

    if (item.tmdbId) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn-secondary";
      openBtn.textContent = "Open";
      openBtn.addEventListener("click", () => {
        const targetType = item.mediaType === "movie" ? "movie" : "tv";
        loadMedia(targetType, item.tmdbId);
      });
      actions.appendChild(openBtn);
    }

    if (isOwner) {
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn-secondary";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => {
        const nextMap = readList(WATCHLIST_STORAGE_KEY);
        const list = Array.isArray(nextMap[profileKey]) ? [...nextMap[profileKey]] : [];
        list.splice(idx, 1);
        nextMap[profileKey] = list;
        writeList(WATCHLIST_STORAGE_KEY, nextMap);
        renderProfileWatchlist({ profileKey, isOwner, loadMedia });
      });
      actions.appendChild(removeBtn);
    }

    card.append(left, actions);
    gridEl.appendChild(card);
  });
}

export function renderProfilePosters({ profileKey, isOwner, filter = "all" }) {
  const wallEl = document.getElementById("profilePostersMasonry");
  const formEl = document.getElementById("posterPinForm");
  if (!wallEl) return;

  if (formEl) {
    formEl.classList.toggle("hidden", !isOwner);
  }

  const store = readList(POSTERS_STORAGE_KEY);
  const allItems = Array.isArray(store[profileKey]) ? store[profileKey] : [];
  const filtered =
    filter === "all" ? allItems : allItems.filter(item => item.category === filter);

  if (!filtered.length) {
    wallEl.innerHTML = '<p class="friends-empty">No posters pinned yet.</p>';
    return;
  }

  wallEl.innerHTML = "";
  filtered.forEach(item => {
    const pin = document.createElement("article");
    pin.className = "profile-poster-pin";

    const img = document.createElement("img");
    img.src = item.imageUrl;
    img.alt = item.title || "Pinned poster";
    img.loading = "lazy";

    const footer = document.createElement("div");
    footer.className = "profile-poster-pin-footer";

    const title = document.createElement("span");
    title.className = "profile-poster-pin-title";
    title.textContent = item.title || "Untitled Poster";

    const tag = document.createElement("span");
    tag.className = "social-tag";
    tag.textContent = item.category || "tv";

    footer.append(title, tag);
    pin.append(img, footer);
    wallEl.appendChild(pin);
  });
}

export function initProfileTabs({ getActiveContext }) {
  let activeFilter = "all";

  document.querySelectorAll(".chrome-tab-btn[data-profile-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      setActiveProfileTab(btn.dataset.profileTab);
    });
  });

  document.querySelectorAll("[data-poster-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      activeFilter = btn.dataset.posterFilter || "all";
      document.querySelectorAll("[data-poster-filter]").forEach(b => {
        b.classList.toggle("active", b === btn);
      });
      const ctx = getActiveContext?.();
      if (ctx) {
        renderProfilePosters({
          profileKey: ctx.profileKey,
          isOwner: ctx.isOwner,
          filter: activeFilter
        });
      }
    });
  });

  document.getElementById("watchlistPinForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const ctx = getActiveContext?.();
    if (!ctx?.isOwner) return;

    const titleInput = document.getElementById("watchlistTitleInput");
    const typeSelect = document.getElementById("watchlistTypeSelect");
    const idInput = document.getElementById("watchlistTmdbIdInput");

    const title = titleInput?.value.trim() || "";
    if (!title) return;

    const nextMap = readList(WATCHLIST_STORAGE_KEY);
    const list = Array.isArray(nextMap[ctx.profileKey]) ? [...nextMap[ctx.profileKey]] : [];
    list.unshift({
      title,
      mediaType: typeSelect?.value || "tv",
      tmdbId: idInput?.value.trim() || ""
    });
    nextMap[ctx.profileKey] = list;
    writeList(WATCHLIST_STORAGE_KEY, nextMap);

    if (titleInput) titleInput.value = "";
    if (idInput) idInput.value = "";
    renderProfileWatchlist({
      profileKey: ctx.profileKey,
      isOwner: ctx.isOwner,
      loadMedia: ctx.loadMedia
    });
  });

  document.getElementById("posterPinForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const ctx = getActiveContext?.();
    if (!ctx?.isOwner) return;

    const titleInput = document.getElementById("posterTitleInput");
    const catSelect = document.getElementById("posterCategorySelect");
    const urlInput = document.getElementById("posterImageUrlInput");

    const title = titleInput?.value.trim() || "";
    const rawUrl = urlInput?.value.trim() || "";
    if (!title || !rawUrl) return;

    let safeUrl = "";
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        safeUrl = parsed.href;
      }
    } catch (_e) {}
    if (!safeUrl) return;

    const nextMap = readList(POSTERS_STORAGE_KEY);
    const list = Array.isArray(nextMap[ctx.profileKey]) ? [...nextMap[ctx.profileKey]] : [];
    list.unshift({
      title,
      category: catSelect?.value || "tv",
      imageUrl: safeUrl
    });
    nextMap[ctx.profileKey] = list;
    writeList(POSTERS_STORAGE_KEY, nextMap);

    if (titleInput) titleInput.value = "";
    if (urlInput) urlInput.value = "";
    renderProfilePosters({
      profileKey: ctx.profileKey,
      isOwner: ctx.isOwner,
      filter: activeFilter
    });
  });
}
