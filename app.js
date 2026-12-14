const WORKER_URL = "https://tmdb-proxy.bjmcq.workers.dev";
const IMG_URL = "https://image.tmdb.org/t/p/w300";
const SETTINGS_STORAGE_KEY = "mediatask_settings";

const ALLOWED_MEDIA_TYPES = new Map([
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/png", "png"],
  ["image/jpeg", "jpg"]
]);
const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
const MAX_BIO_LENGTH = 240;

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
let activeProfileSlug = null;
let activeProfileContext = {
  profile: null,
  isOwnProfile: false,
  isAcceptedFriend: false
};

let activeSocialTab = "friends";
let socialState = {
  profilesById: {},
  friendships: [],
  followingIds: [],
  followerIds: []
};

let bannerPosState = { x: 50, y: 50 };
let bannerDraftPos = { x: 50, y: 50 };
let bannerDragStart = null;

function parseBannerPosition(rawPos) {
  const parts = String(rawPos || "50% 50%")
    .trim()
    .split(/\s+/);
  const x = Math.min(100, Math.max(0, parseFloat(parts[0]) || 50));
  const y = Math.min(100, Math.max(0, parseFloat(parts[1]) || 50));
  return { x, y };
}

function applyBannerPositionStyle(bannerEl, pos) {
  if (!bannerEl) return;
  const rx = Math.round(pos.x);
  const ry = Math.round(pos.y);
  bannerEl.style.backgroundPosition = `${rx}% ${ry}%`;
  const coordsEl = document.getElementById("bannerAdjustCoords");
  if (coordsEl) coordsEl.textContent = `${rx}% ${ry}%`;
}

function setBannerAdjustMode(active, bannerEl) {
  const adjustBox = document.getElementById("bannerAdjustBox");
  if (!bannerEl || !adjustBox) return;

  bannerEl.classList.toggle("is-adjusting", active);
  adjustBox.classList.toggle("hidden", !active);

  if (active) {
    bannerDraftPos = { ...bannerPosState };
    applyBannerPositionStyle(bannerEl, bannerDraftPos);
  } else {
    bannerDragStart = null;
    adjustBox.classList.remove("is-dragging");
    applyBannerPositionStyle(bannerEl, bannerPosState);
  }
}

function getBasePath() {
  const pathname = window.location.pathname || "/";
  if (pathname === "/Mediatask" || pathname.startsWith("/Mediatask/")) {
    return "/Mediatask";
  }
  const scriptEl = document.querySelector('script[src*="app.js"]');
  if (scriptEl) {
    try {
      const scriptUrl = new URL(scriptEl.src, window.location.origin);
      const dir = scriptUrl.pathname.replace(/\/[^/]*$/, "");
      if (dir && dir !== "/") return dir;
    } catch (_e) {}
  }
  return "";
}

function buildAppUrl(subPath = "") {
  const base = getBasePath();
  const cleanSub = String(subPath || "").replace(/^\/+/, "");
  if (!cleanSub) {
    return `${base || ""}/`;
  }
  return `${base || ""}/${cleanSub}`;
}

function getProfileSlugFromLocation() {
  const base = getBasePath();
  let relPath = window.location.pathname || "/";
  if (base && relPath.startsWith(base)) {
    relPath = relPath.slice(base.length);
  }
  const segments = relPath.split("/").filter(Boolean);
  if (segments.length === 1) {
    const reserved = new Set(["index.html", "404.html", "profile", "u"]);
    const candidate = decodeURIComponent(segments[0]);
    if (!reserved.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return null;
}

function showSection(sectionId) {
  ["welcomeView", "mediaView", "profileView"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("hidden", id !== sectionId);
  });
}

function slugifyUsername(name) {
  return encodeURIComponent(String(name || "").trim().replace(/\s+/g, "-"));
}

async function navigateToProfile(slugOrUsername, pushHistory = true) {
  const cleanSlug = decodeURIComponent(String(slugOrUsername || "").trim());
  if (!cleanSlug) return;

  activeProfileSlug = cleanSlug;
  if (pushHistory) {
    const targetUrl = buildAppUrl(slugifyUsername(cleanSlug));
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({ view: "profile", slug: cleanSlug }, "", targetUrl);
    }
  }

  showSection("profileView");
  await renderProfilePage(cleanSlug);
}

function navigateToHome(pushHistory = true) {
  activeProfileSlug = null;
  if (pushHistory) {
    const homeUrl = buildAppUrl("");
    if (window.location.pathname !== homeUrl) {
      window.history.pushState({ view: "home" }, "", homeUrl);
    }
  }
  showSection("welcomeView");
}

window.addEventListener("popstate", async () => {
  const slug = getProfileSlugFromLocation();
  if (slug) {
    activeProfileSlug = slug;
    showSection("profileView");
    await renderProfilePage(slug);
  } else {
    activeProfileSlug = null;
    showSection("welcomeView");
  }
});

function getAppSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || "{}");
  } catch (_e) {
    return {};
  }
}

function applyAppSettings() {
  const settings = getAppSettings();
  const compactToggle = document.getElementById("compactOverviewToggle");
  const defaultSourceSelect = document.getElementById("defaultSourceSelect");
  const commentsFriendsOnlySetting = document.getElementById("commentsFriendsOnlySetting");

  document.body.classList.toggle("compact-overviews", Boolean(settings.compactOverviews));
  if (compactToggle) compactToggle.checked = Boolean(settings.compactOverviews);
  if (defaultSourceSelect && settings.defaultSource) {
    defaultSourceSelect.value = settings.defaultSource;
  }
  if (commentsFriendsOnlySetting) {
    commentsFriendsOnlySetting.checked = Boolean(userProfileData?.comments_friends_only);
  }
}

function withCacheBust(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("v", String(Date.now()));
    return parsed.toString();
  } catch (_e) {
    return `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}`;
  }
}

function sanitizeAssetUrl(url) {
  if (!url) return null;
  const trimmed = String(url).trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch (_e) {
    return null;
  }
}

async function uploadProfileAsset(file, kind) {
  if (!file) return null;
  if (!sbClient || !currentUser) {
    throw new Error("Sign in with Supabase to upload images.");
  }

  const ext = ALLOWED_MEDIA_TYPES.get(file.type);
  if (!ext) {
    throw new Error("Unsupported file type. Please choose a GIF, WebP, PNG, or JPEG.");
  }
  if (file.size > MAX_MEDIA_BYTES) {
    throw new Error("File is too large. Maximum size is 5 MB.");
  }

  const filePath = `${currentUser.id}/${kind}-${Date.now()}.${ext}`;
  const { error: uploadError } = await sbClient.storage
    .from("profile-media")
    .upload(filePath, file, {
      contentType: file.type,
      cacheControl: "3600",
      upsert: false
    });

  if (uploadError) {
    throw new Error(uploadError.message);
  }

  const { data } = sbClient.storage.from("profile-media").getPublicUrl(filePath);
  return withCacheBust(data.publicUrl);
}

let isInitialAuthLoaded = false;

async function initAuth() {
  if (!sbClient) return;

  const { data: { session } } = await sbClient.auth.getSession();
  currentUser = session?.user || null;

  if (currentUser) {
    await fetchUserProfile();
    updateAuthUI();
    await fetchCloudRatings();
    await refreshSocialData();
  } else {
    updateAuthUI();
  }
  isInitialAuthLoaded = true;

  sbClient.auth.onAuthStateChange(async (event, session) => {
    if (event === "INITIAL_SESSION" && isInitialAuthLoaded) return;

    const nextUser = session ? session.user : null;
    const userChanged = (currentUser?.id || null) !== (nextUser?.id || null);
    currentUser = nextUser;

    if (currentUser) {
      if (userChanged || !userProfileData) {
        await fetchUserProfile();
        await fetchCloudRatings();
        await refreshSocialData();
      }
    } else {
      userProfileData = null;
      cloudRatings = {};
      socialState = { profilesById: {}, friendships: [], followingIds: [], followerIds: [] };
      renderSocialPanels();
    }

    updateAuthUI();
    renderHeatmap();

    if (userChanged && activeProfileSlug) {
      await renderProfilePage(activeProfileSlug);
    }
  });
}

async function fetchUserProfile() {
  if (!sbClient || !currentUser) return;

  const { data, error } = await sbClient
    .from("profiles")
    .select("username, avatar_url, banner_url, banner_position, bio, comments_friends_only")
    .eq("id", currentUser.id)
    .maybeSingle();

  if (error) {
    console.error("Failed to fetch user profile:", error.message);
  }

  if (data) {
    userProfileData = {
      username: data.username || "",
      avatar_url: data.avatar_url || null,
      banner_url: data.banner_url || null,
      banner_position: data.banner_position || "50% 50%",
      bio: data.bio || "",
      comments_friends_only: Boolean(data.comments_friends_only)
    };
    const commentsFriendsOnlySetting = document.getElementById("commentsFriendsOnlySetting");
    if (commentsFriendsOnlySetting) {
      commentsFriendsOnlySetting.checked = userProfileData.comments_friends_only;
    }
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
    avatar_url: fallbackAvatar,
    banner_url: null,
    banner_position: "50% 50%",
    bio: "",
    comments_friends_only: false
  };

  await sbClient.from("profiles").upsert({
    id: currentUser.id,
    username: fallbackUsername,
    avatar_url: fallbackAvatar,
    banner_url: null,
    banner_position: "50% 50%",
    bio: "",
    comments_friends_only: false,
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

function formatRatingKeyLabel(mediaKey) {
  const tvMatch = String(mediaKey).match(/^tv_(\d+)_s(\d+)_e(\d+)$/);
  if (tvMatch) {
    return `Show #${tvMatch[1]} · S${tvMatch[2]}E${tvMatch[3]}`;
  }
  const movieMatch = String(mediaKey).match(/^movie_(\d+)$/);
  if (movieMatch) {
    return `Movie #${movieMatch[1]}`;
  }
  return String(mediaKey);
}

async function resolveProfileBySlug(slug) {
  const clean = decodeURIComponent(String(slug || "").trim());
  if (!clean) return null;

  if (sbClient) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(clean)) {
      const { data } = await sbClient
        .from("profiles")
        .select("id, username, avatar_url, banner_url, banner_position, bio, comments_friends_only")
        .eq("id", clean)
        .maybeSingle();
      if (data) return data;
    }

    const { data: rpcData, error: rpcErr } = await sbClient.rpc("find_profile_by_username", {
      target_username: clean
    });
    if (!rpcErr && Array.isArray(rpcData) && rpcData[0]) {
      const found = rpcData[0];
      if (!("banner_url" in found) || !("banner_position" in found) || !("bio" in found) || !("comments_friends_only" in found)) {
        const { data: fullRow } = await sbClient
          .from("profiles")
          .select("banner_url, banner_position, bio, comments_friends_only")
          .eq("id", found.id)
          .maybeSingle();
        found.banner_url = fullRow?.banner_url ?? found.banner_url ?? null;
        found.banner_position = fullRow?.banner_position ?? found.banner_position ?? "50% 50%";
        found.bio = fullRow?.bio ?? found.bio ?? "";
        found.comments_friends_only = Boolean(fullRow?.comments_friends_only ?? found.comments_friends_only);
      }
      return found;
    }

    const { data: directData } = await sbClient
      .from("profiles")
      .select("id, username, avatar_url, banner_url, banner_position, bio, comments_friends_only")
      .ilike("username", clean)
      .maybeSingle();
    if (directData) return directData;
  }

  if (currentUser) {
    const myName = userProfileData?.username || currentUser.email?.split("@")[0] || "user";
    if (myName.toLowerCase() === clean.toLowerCase() || currentUser.id === clean) {
      return {
        id: currentUser.id,
        username: myName,
        avatar_url: userProfileData?.avatar_url || null,
        banner_url: userProfileData?.banner_url || null,
        banner_position: userProfileData?.banner_position || "50% 50%",
        bio: userProfileData?.bio || "",
        comments_friends_only: Boolean(userProfileData?.comments_friends_only)
      };
    }
  }

  return null;
}

const mediaMetaCache = new Map();

function buildWorkerTmdbUrl(tmdbPath) {
  const params = new URLSearchParams({
    source: "tmdb",
    path: tmdbPath
  });
  return `${WORKER_URL}?${params.toString()}`;
}

async function fetchMediaDetails(type, id) {
  const cacheKey = `${type}_${id}`;
  if (mediaMetaCache.has(cacheKey)) {
    return mediaMetaCache.get(cacheKey);
  }

  const tmdbPath =
    type === "tv"
      ? `/tv/${encodeURIComponent(id)}`
      : `/movie/${encodeURIComponent(id)}`;

  try {
    const res = await fetch(buildWorkerTmdbUrl(tmdbPath));
    if (!res.ok) return null;
    const data = await res.json();
    mediaMetaCache.set(cacheKey, data);
    return data;
  } catch (_err) {
    return null;
  }
}

async function fetchSeasonEpisodeTitle(showId, seasonNum, episodeNum) {
  const epCacheKey = `ep_${showId}_s${seasonNum}_e${episodeNum}`;
  if (mediaMetaCache.has(epCacheKey)) {
    return mediaMetaCache.get(epCacheKey);
  }

  try {
    const tmdbPath = `/tv/${encodeURIComponent(showId)}/season/${encodeURIComponent(seasonNum)}`;
    const res = await fetch(buildWorkerTmdbUrl(tmdbPath));
    if (!res.ok) return null;
    const seasonData = await res.json();
    const episodes = Array.isArray(seasonData?.episodes) ? seasonData.episodes : [];

    episodes.forEach(ep => {
      if (ep && typeof ep.episode_number !== "undefined") {
        mediaMetaCache.set(
          `ep_${showId}_s${seasonNum}_e${ep.episode_number}`,
          ep.name || ""
        );
      }
    });

    const match = episodes.find(ep => Number(ep.episode_number) === Number(episodeNum));
    const title = match?.name || "";
    mediaMetaCache.set(epCacheKey, title);
    return title;
  } catch (_err) {
    return null;
  }
}

async function resolveRatingCardDisplay(mediaKey) {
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
    const movieTitle = movieData?.title || movieData?.name || `Movie #${movieId}`;

    return {
      label: movieTitle,
      openType: "movie",
      openId: movieId
    };
  }

  return {
    label: rawKey,
    openType: null,
    openId: null
  };
}

async function renderProfilePage(slug) {
  const usernameEl = document.getElementById("profilePageUsername");
  const urlTextEl = document.getElementById("profilePageUrlText");
  const bioEl = document.getElementById("profilePageBio");
  const bannerEl = document.getElementById("profileBanner");
  const avatarEl = document.getElementById("profilePageAvatar");
  const fallbackEl = document.getElementById("profilePageAvatarFallback");
  const editBtn = document.getElementById("editOwnProfileBtn");
  const ratingsListEl = document.getElementById("profileRatingsList");
  const statRatingsEl = document.getElementById("profileStatRatings");
  const statFriendsEl = document.getElementById("profileStatFriends");
  const statFollowingEl = document.getElementById("profileStatFollowing");
  const statFollowersEl = document.getElementById("profileStatFollowers");

  if (!usernameEl || !ratingsListEl) return;

  const decodedSlug = decodeURIComponent(String(slug || "").trim());
  const fullShareUrl = `${window.location.origin}${buildAppUrl(slugifyUsername(decodedSlug))}`;
  if (urlTextEl) urlTextEl.textContent = fullShareUrl;

  usernameEl.textContent = decodedSlug;
  if (bioEl) {
    bioEl.textContent = "";
    bioEl.classList.add("hidden");
  }
  ratingsListEl.innerHTML = '<p class="friends-empty">Loading profile...</p>';
  editBtn?.classList.add("hidden");
  if (bannerEl) bannerEl.style.backgroundImage = "";

  const targetProfile = await resolveProfileBySlug(decodedSlug);

  if (!targetProfile) {
    activeProfileContext = { profile: null, isOwnProfile: false, isAcceptedFriend: false };
    usernameEl.textContent = decodedSlug;
    avatarEl?.classList.add("hidden");
    if (fallbackEl) {
      fallbackEl.textContent = (decodedSlug[0] || "?").toUpperCase();
      fallbackEl.classList.remove("hidden");
    }
    if (statRatingsEl) statRatingsEl.textContent = "0";
    if (statFriendsEl) statFriendsEl.textContent = "0";
    if (statFollowingEl) statFollowingEl.textContent = "0";
    if (statFollowersEl) statFollowersEl.textContent = "0";
    ratingsListEl.innerHTML =
      '<p class="friends-empty">No public profile found for "' +
      decodedSlug +
      '".</p>';
    document.getElementById("profileCommentForm")?.classList.add("hidden");
    document.getElementById("profileCommentsPrivacyWrap")?.classList.add("hidden");
    document.getElementById("profileCommentLockMsg")?.classList.add("hidden");
    const commentsListEl = document.getElementById("profileCommentsList");
    if (commentsListEl) commentsListEl.innerHTML = '<p class="friends-empty">No comments yet.</p>';
    return;
  }

  const displayName = targetProfile.username || decodedSlug;
  usernameEl.textContent = displayName;
  if (urlTextEl) {
    urlTextEl.textContent = `${window.location.origin}${buildAppUrl(slugifyUsername(displayName))}`;
  }

  const cleanBio = String(targetProfile.bio || "").trim();
  if (bioEl) {
    if (cleanBio) {
      bioEl.textContent = cleanBio;
      bioEl.classList.remove("hidden");
    } else {
      bioEl.textContent = "";
      bioEl.classList.add("hidden");
    }
  }

  const safeBanner = sanitizeAssetUrl(targetProfile.banner_url);
  if (bannerEl) {
    if (safeBanner) {
      bannerEl.style.backgroundImage = `url("${safeBanner}")`;
    } else {
      bannerEl.style.backgroundImage =
        "linear-gradient(135deg, rgba(59, 130, 246, 0.28), rgba(28, 35, 49, 0.95))";
    }
  }

  const safeAvatar = sanitizeAssetUrl(targetProfile.avatar_url);
  if (safeAvatar && avatarEl) {
    avatarEl.src = safeAvatar;
    avatarEl.alt = `${displayName}'s avatar`;
    avatarEl.classList.remove("hidden");
    fallbackEl?.classList.add("hidden");
  } else {
    avatarEl?.classList.add("hidden");
    if (fallbackEl) {
      fallbackEl.textContent = (displayName[0] || "?").toUpperCase();
      fallbackEl.classList.remove("hidden");
    }
  }

  const isOwnProfile = Boolean(currentUser && currentUser.id === targetProfile.id);
  activeProfileContext.isOwnProfile = isOwnProfile;

  const followBtn = document.getElementById("profileFollowBtn");
  const removeFriendBtn = document.getElementById("profileRemoveFriendBtn");
  const bannerEditTrigger = document.getElementById("bannerEditTrigger");
  const bannerHoverScrim = document.getElementById("bannerHoverScrim");
  const canEditBanner = Boolean(isOwnProfile && safeBanner);

  bannerPosState = parseBannerPosition(targetProfile.banner_position);
  applyBannerPositionStyle(bannerEl, bannerPosState);
  setBannerAdjustMode(false, bannerEl);

  bannerEl?.classList.toggle("can-edit-banner", canEditBanner);
  bannerHoverScrim?.classList.toggle("hidden", !canEditBanner);
  bannerEditTrigger?.classList.toggle("hidden", !canEditBanner);

  if (!currentUser || isOwnProfile) {
    followBtn?.classList.add("hidden");
    removeFriendBtn?.classList.add("hidden");
  } else {
    const isFollowingTarget = socialState.followingIds.includes(targetProfile.id);
    if (followBtn) {
      followBtn.textContent = isFollowingTarget ? "Following" : "Follow";
      followBtn.classList.toggle("btn-secondary", isFollowingTarget);
      followBtn.classList.toggle("btn", !isFollowingTarget);
      followBtn.classList.remove("hidden");
    }
  }

  if (isOwnProfile && editBtn) {
    editBtn.classList.remove("hidden");
  }

  let ratingsRows = [];
  let friendsCount = 0;
  let followingCount = 0;
  let followersCount = 0;
  let isAcceptedFriend = false;

  if (sbClient) {
    const queries = [
      sbClient
        .from("user_ratings")
        .select("media_key, score, updated_at")
        .eq("user_id", targetProfile.id)
        .order("updated_at", { ascending: false }),
      sbClient
        .from("friendships")
        .select("id")
        .eq("status", "accepted")
        .or(`requester_id.eq.${targetProfile.id},addressee_id.eq.${targetProfile.id}`),
      sbClient
        .from("user_follows")
        .select("following_id")
        .eq("follower_id", targetProfile.id),
      sbClient
        .from("user_follows")
        .select("follower_id")
        .eq("following_id", targetProfile.id)
    ];

    if (currentUser && !isOwnProfile) {
      queries.push(
        sbClient
          .from("friendships")
          .select("id")
          .eq("status", "accepted")
          .or(
            `and(requester_id.eq.${currentUser.id},addressee_id.eq.${targetProfile.id}),and(requester_id.eq.${targetProfile.id},addressee_id.eq.${currentUser.id})`
          )
          .maybeSingle()
      );
    }

    const [ratingsRes, friendsRes, followingRes, followersRes, friendCheckRes] = await Promise.all(queries);

    ratingsRows = ratingsRes.data || [];
    friendsCount = (friendsRes.data || []).length;
    followingCount = (followingRes.data || []).length;
    followersCount = (followersRes.data || []).length;
    isAcceptedFriend = Boolean(friendCheckRes?.data);
  } else if (isOwnProfile) {
    const localMap = getUserRatings();
    ratingsRows = Object.entries(localMap).map(([media_key, score]) => ({ media_key, score }));
  }

  if (removeFriendBtn) {
    removeFriendBtn.classList.toggle("hidden", !currentUser || isOwnProfile || !isAcceptedFriend);
  }

  if (statRatingsEl) statRatingsEl.textContent = String(ratingsRows.length);
  if (statFriendsEl) statFriendsEl.textContent = String(friendsCount);
  if (statFollowingEl) statFollowingEl.textContent = String(followingCount);
  if (statFollowersEl) statFollowersEl.textContent = String(followersCount);

  if (!ratingsRows.length) {
    ratingsListEl.innerHTML = '<p class="friends-empty">No ratings saved yet.</p>';
  } else {
    const enrichedRows = await Promise.all(
      ratingsRows.map(async row => {
        const display = await resolveRatingCardDisplay(row.media_key);
        return { row, display };
      })
    );

    ratingsListEl.innerHTML = enrichedRows
      .map(({ row, display }) => {
        const scoreNum = Number(row.score);
        const badgeColor = getScoreColor(scoreNum) || "#9ca3af";
        const dataAttrs =
          display.openType && display.openId
            ? ` data-open-type="${display.openType}" data-open-id="${display.openId}"`
            : "";

        return (
          `<div class="profile-rating-item"${dataAttrs}>` +
          `<div>` +
          `<div class="profile-rating-title">${display.label}</div>` +
          `</div>` +
          `<span class="poster-badge" style="position:static;background:${badgeColor}">${scoreNum.toFixed(1)}</span>` +
          `</div>`
        );
      })
      .join("");

    ratingsListEl.querySelectorAll("[data-open-type]").forEach(item => {
      item.addEventListener("click", () => {
        loadMedia(item.dataset.openType, item.dataset.openId);
      });
    });
  }

  await loadProfileComments(targetProfile, isOwnProfile, isAcceptedFriend);
}

document.getElementById("bannerEditTrigger")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const bannerEl = document.getElementById("profileBanner");
  if (!activeProfileContext.isOwnProfile || !bannerEl) return;
  setBannerAdjustMode(true, bannerEl);
});

const bannerAdjustBox = document.getElementById("bannerAdjustBox");
bannerAdjustBox?.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return;
  const bannerEl = document.getElementById("profileBanner");
  if (!bannerEl) return;
  const rect = bannerEl.getBoundingClientRect();
  bannerDragStart = {
    clientX: e.clientX,
    clientY: e.clientY,
    startX: bannerDraftPos.x,
    startY: bannerDraftPos.y,
    width: Math.max(rect.width, 1),
    height: Math.max(rect.height, 1)
  };
  bannerAdjustBox.classList.add("is-dragging");
  bannerAdjustBox.setPointerCapture(e.pointerId);
});

bannerAdjustBox?.addEventListener("pointermove", (e) => {
  if (!bannerDragStart) return;
  const bannerEl = document.getElementById("profileBanner");
  const dxPct = ((e.clientX - bannerDragStart.clientX) / bannerDragStart.width) * 100;
  const dyPct = ((e.clientY - bannerDragStart.clientY) / bannerDragStart.height) * 100;

  bannerDraftPos = {
    x: Math.min(100, Math.max(0, bannerDragStart.startX - dxPct)),
    y: Math.min(100, Math.max(0, bannerDragStart.startY - dyPct))
  };
  applyBannerPositionStyle(bannerEl, bannerDraftPos);
});

function finishBannerDrag() {
  if (!bannerDragStart) return;
  bannerDragStart = null;
  bannerAdjustBox?.classList.remove("is-dragging");
}

bannerAdjustBox?.addEventListener("pointerup", finishBannerDrag);
bannerAdjustBox?.addEventListener("pointercancel", finishBannerDrag);

document.getElementById("cancelBannerAdjustBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  setBannerAdjustMode(false, document.getElementById("profileBanner"));
});

document.getElementById("saveBannerAdjustBtn")?.addEventListener("click", async (e) => {
  e.stopPropagation();
  const bannerEl = document.getElementById("profileBanner");
  const posString = `${Math.round(bannerDraftPos.x)}% ${Math.round(bannerDraftPos.y)}%`;
  bannerPosState = { ...bannerDraftPos };

  if (userProfileData) {
    userProfileData.banner_position = posString;
  }
  if (activeProfileContext.profile) {
    activeProfileContext.profile.banner_position = posString;
  }

  if (sbClient && currentUser) {
    const { error } = await sbClient
      .from("profiles")
      .update({ banner_position: posString, updated_at: new Date().toISOString() })
      .eq("id", currentUser.id);
    if (error) {
      console.warn("Add text column 'banner_position' to profiles to persist across reloads:", error.message);
    }
  }

  setBannerAdjustMode(false, bannerEl);
});

async function loadProfileComments(profile, isOwnProfile, isAcceptedFriend) {
  activeProfileContext = {
    profile,
    isOwnProfile: Boolean(isOwnProfile),
    isAcceptedFriend: Boolean(isAcceptedFriend)
  };

  const listEl = document.getElementById("profileCommentsList");
  const formEl = document.getElementById("profileCommentForm");
  const lockMsgEl = document.getElementById("profileCommentLockMsg");
  const privacyWrap = document.getElementById("profileCommentsPrivacyWrap");
  const privacyToggle = document.getElementById("profileCommentsFriendsOnlyToggle");
  const composerAvatarEl = document.getElementById("profileCommentComposerAvatar");
  const composerFallbackEl = document.getElementById("profileCommentComposerAvatarFallback");

  if (!listEl) return;

  const viewer = currentUser;
  const friendsOnly = Boolean(profile?.comments_friends_only);

  if (privacyWrap && privacyToggle) {
    privacyWrap.classList.toggle("hidden", !isOwnProfile);
    privacyToggle.checked = friendsOnly;
  }

  if (viewer) {
    const viewerName =
      userProfileData?.username ||
      (viewer.email ? viewer.email.split("@")[0] : "User");
    const safeViewerAvatar = sanitizeAssetUrl(userProfileData?.avatar_url);

    if (safeViewerAvatar && composerAvatarEl) {
      composerAvatarEl.src = safeViewerAvatar;
      composerAvatarEl.alt = `${viewerName}'s avatar`;
      composerAvatarEl.classList.remove("hidden");
      composerFallbackEl?.classList.add("hidden");
    } else {
      composerAvatarEl?.classList.add("hidden");
      if (composerFallbackEl) {
        composerFallbackEl.textContent = (viewerName[0] || "?").toUpperCase();
        composerFallbackEl.classList.remove("hidden");
      }
    }
  }

  const canComment = Boolean(
    viewer && (isOwnProfile || !friendsOnly || isAcceptedFriend)
  );

  if (formEl) formEl.classList.toggle("hidden", !canComment);
  if (lockMsgEl) {
    if (!viewer) {
      lockMsgEl.textContent = "Sign in to leave a comment.";
      lockMsgEl.classList.remove("hidden");
    } else if (!canComment && friendsOnly) {
      lockMsgEl.textContent = "This user only allows friends to comment on their profile.";
      lockMsgEl.classList.remove("hidden");
    } else {
      lockMsgEl.classList.add("hidden");
    }
  }

  if (!sbClient || !profile?.id) {
    listEl.innerHTML = `<p class="friends-empty">No comments yet.</p>`;
    return;
  }

  const { data: comments, error } = await sbClient
    .from("profile_comments")
    .select(`
      id,
      profile_id,
      author_id,
      body,
      created_at,
      author:profiles!author_id (
        id,
        username,
        avatar_url
      )
    `)
    .eq("profile_id", profile.id)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to load profile comments:", error.message);
    listEl.innerHTML = `<p class="friends-empty">Could not load comments.</p>`;
    return;
  }

  if (!comments || comments.length === 0) {
    listEl.innerHTML = `<p class="friends-empty">No comments yet.</p>`;
    return;
  }

  listEl.innerHTML = "";
  comments.forEach((c) => {
    const authorName = c.author?.username || "User";
    const authorSlug = c.author?.username || c.author_id;
    const canDelete = Boolean(
      viewer && (viewer.id === c.author_id || viewer.id === c.profile_id)
    );

    const item = document.createElement("div");
    item.className = "profile-comment-item";

    const safeAvatar = sanitizeAssetUrl(c.author?.avatar_url);
    const avatar = safeAvatar
      ? Object.assign(document.createElement("img"), {
          src: safeAvatar,
          alt: authorName,
          className: "profile-comment-avatar",
        })
      : Object.assign(document.createElement("div"), {
          textContent: authorName.charAt(0).toUpperCase(),
          className: "profile-comment-avatar",
        });

    const main = document.createElement("div");
    main.className = "profile-comment-main";

    const meta = document.createElement("div");
    meta.className = "profile-comment-meta";

    const leftMeta = document.createElement("div");
    const authorBtn = document.createElement("button");
    authorBtn.type = "button";
    authorBtn.className = "profile-comment-author";
    authorBtn.textContent = authorName;
    authorBtn.addEventListener("click", () => navigateToProfile(authorSlug, true));

    const timeSpan = document.createElement("span");
    timeSpan.className = "profile-comment-time";
    timeSpan.textContent = " · " + new Date(c.created_at).toLocaleDateString();

    leftMeta.append(authorBtn, timeSpan);
    meta.appendChild(leftMeta);

    if (canDelete) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "profile-comment-delete";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        const { error: delErr } = await sbClient
          .from("profile_comments")
          .delete()
          .eq("id", c.id);
        if (!delErr) {
          await loadProfileComments(profile, isOwnProfile, isAcceptedFriend);
        }
      });
      meta.appendChild(delBtn);
    }

    const bodyP = document.createElement("p");
    bodyP.className = "profile-comment-body";
    bodyP.textContent = c.body;

    main.append(meta, bodyP);
    item.append(avatar, main);
    listEl.appendChild(item);
  });
}

async function updateCommentsFriendsOnly(enabled) {
  const checked = Boolean(enabled);
  if (!sbClient || !currentUser) return;

  const { error } = await sbClient
    .from("profiles")
    .update({ comments_friends_only: checked, updated_at: new Date().toISOString() })
    .eq("id", currentUser.id);

  if (!error) {
    if (userProfileData) {
      userProfileData.comments_friends_only = checked;
    }
    if (activeProfileContext.profile && activeProfileContext.profile.id === currentUser.id) {
      activeProfileContext.profile.comments_friends_only = checked;
    }
    const profileToggle = document.getElementById("profileCommentsFriendsOnlyToggle");
    const settingsToggle = document.getElementById("commentsFriendsOnlySetting");
    if (profileToggle) profileToggle.checked = checked;
    if (settingsToggle) settingsToggle.checked = checked;
    if (activeProfileContext.profile) {
      await loadProfileComments(
        activeProfileContext.profile,
        activeProfileContext.isOwnProfile,
        activeProfileContext.isAcceptedFriend
      );
    }
  }
}

document.getElementById("profileCommentForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const inputEl = document.getElementById("profileCommentInput");
  const hintEl = document.getElementById("profileCommentHint");
  const submitBtn = document.getElementById("postProfileCommentBtn");
  const target = activeProfileContext.profile;

  if (!sbClient || !currentUser || !target || !inputEl) return;
  const body = inputEl.value.trim();
  if (!body) return;

  if (hintEl) hintEl.textContent = "";
  if (submitBtn) submitBtn.disabled = true;

  try {
    const { error } = await sbClient.from("profile_comments").insert({
      profile_id: target.id,
      author_id: currentUser.id,
      body
    });

    if (error) {
      if (hintEl) hintEl.textContent = error.message;
      return;
    }

    inputEl.value = "";
    await loadProfileComments(
      target,
      activeProfileContext.isOwnProfile,
      activeProfileContext.isAcceptedFriend
    );
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

document.getElementById("profileCommentsFriendsOnlyToggle")?.addEventListener("change", async (e) => {
  await updateCommentsFriendsOnly(e.target.checked);
});

document.getElementById("commentsFriendsOnlySetting")?.addEventListener("change", async (e) => {
  await updateCommentsFriendsOnly(e.target.checked);
});

document.getElementById("profileCommentInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    document.getElementById("profileCommentForm")?.requestSubmit();
  }
});

document.getElementById("backFromProfileBtn")?.addEventListener("click", () => {
  navigateToHome(true);
});

document.getElementById("editOwnProfileBtn")?.addEventListener("click", () => {
  openProfileEditModal();
});

document.getElementById("profileFollowBtn")?.addEventListener("click", async () => {
  const targetId = activeProfileContext.profile?.id;
  if (!sbClient || !currentUser || !targetId || targetId === currentUser.id) return;

  const followBtn = document.getElementById("profileFollowBtn");
  const isCurrentlyFollowing = socialState.followingIds.includes(targetId);
  if (followBtn) followBtn.disabled = true;

  try {
    const { error } = isCurrentlyFollowing
      ? await sbClient
          .from("user_follows")
          .delete()
          .eq("follower_id", currentUser.id)
          .eq("following_id", targetId)
      : await sbClient
          .from("user_follows")
          .insert({
            follower_id: currentUser.id,
            following_id: targetId
          });

    if (error) {
      console.error("Failed to update follow state:", error);
      return;
    }

    await refreshSocialData();
    if (activeProfileSlug) {
      await renderProfilePage(activeProfileSlug);
    }
  } finally {
    if (followBtn) followBtn.disabled = false;
  }
});

document.getElementById("profileRemoveFriendBtn")?.addEventListener("click", async () => {
  const targetId = activeProfileContext.profile?.id;
  if (!sbClient || !currentUser || !targetId || targetId === currentUser.id) return;

  const removeFriendBtn = document.getElementById("profileRemoveFriendBtn");
  if (removeFriendBtn) removeFriendBtn.disabled = true;

  try {
    const { error } = await sbClient
      .from("friendships")
      .delete()
      .or(
        `and(requester_id.eq.${currentUser.id},addressee_id.eq.${targetId}),and(requester_id.eq.${targetId},addressee_id.eq.${currentUser.id})`
      );

    if (error) {
      console.error("Failed to remove friend:", error);
      return;
    }

    await refreshSocialData();
    if (activeProfileSlug) {
      await renderProfilePage(activeProfileSlug);
    }
  } finally {
    if (removeFriendBtn) removeFriendBtn.disabled = false;
  }
});

const notifBtn = document.getElementById("notifBtn");
const notifDropdown = document.getElementById("notifDropdown");
const notifList = document.getElementById("notifList");
const notifClearAllBtn = document.getElementById("notifClearAllBtn");
const notifSelectBtn = document.getElementById("notifSelectBtn");
const notifDeleteSelectedBtn = document.getElementById("notifDeleteSelectedBtn");

let notifSelecting = false;

function setNotifSelecting(active) {
  notifSelecting = active;
  notifDropdown.classList.toggle("is-selecting", active);
  notifSelectBtn.setAttribute("aria-pressed", String(active));
  notifSelectBtn.textContent = active ? "Done" : "Select";
  notifDeleteSelectedBtn.classList.toggle("hidden", !active);

  if (!active) {
    notifList.querySelectorAll(".notif-checkbox").forEach((cb) => {
      cb.checked = false;
    });
  }
}

function closeNotifDropdown() {
  if (!notifDropdown || !notifBtn) return;
  notifDropdown.classList.add("hidden");
  notifBtn.setAttribute("aria-expanded", "false");
  setNotifSelecting(false);
}

if (notifBtn && notifDropdown) {
  notifBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpening = notifDropdown.classList.contains("hidden");

    const profileDropdown = document.getElementById("profileDropdown");
    const profileMenuBtn = document.getElementById("profileMenuBtn");
    if (profileDropdown && !profileDropdown.classList.contains("hidden")) {
      profileDropdown.classList.add("hidden");
      if (profileMenuBtn) profileMenuBtn.setAttribute("aria-expanded", "false");
    }

    if (isOpening) {
      notifDropdown.classList.remove("hidden");
      notifBtn.setAttribute("aria-expanded", "true");
    } else {
      closeNotifDropdown();
    }
  });

  notifDropdown.addEventListener("click", (e) => e.stopPropagation());

  document.addEventListener("click", () => closeNotifDropdown());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeNotifDropdown();
  });

  notifSelectBtn.addEventListener("click", () => {
    setNotifSelecting(!notifSelecting);
  });

  notifDeleteSelectedBtn.addEventListener("click", () => {
    notifList.querySelectorAll(".notif-checkbox:checked").forEach((cb) => {
      cb.closest(".notif-item")?.remove();
    });
    if (!notifList.querySelector(".notif-item")) {
      notifList.innerHTML = '<p class="notif-empty">No notifications yet.</p>';
    }
    setNotifSelecting(false);
  });

  notifClearAllBtn.addEventListener("click", () => {
    notifList.innerHTML = '<p class="notif-empty">No notifications yet.</p>';
    setNotifSelecting(false);
  });
}

const profileMenuBtn = document.getElementById("profileMenuBtn");
const profileDropdown = document.getElementById("profileDropdown");
const profileModal = document.getElementById("profileModal");
const friendsModal = document.getElementById("friendsModal");
const settingsModal = document.getElementById("settingsModal");

function closeProfileDropdown() {
  if (!profileDropdown || !profileMenuBtn) return;
  profileDropdown.classList.add("hidden");
  profileMenuBtn.setAttribute("aria-expanded", "false");
}

function openProfileEditModal() {
  const usernameInput = document.getElementById("profileUsernameInput");
  const bioInput = document.getElementById("profileBioInput");
  const avatarFileInput = document.getElementById("profileAvatarFileInput");
  const avatarInput = document.getElementById("profileAvatarInput");
  const bannerFileInput = document.getElementById("profileBannerFileInput");
  const bannerInput = document.getElementById("profileBannerInput");
  const emailText = document.getElementById("profileEmailText");

  if (emailText) {
    emailText.textContent = currentUser?.email ? `Signed in as ${currentUser.email}` : "Guest session";
  }
  if (usernameInput) {
    usernameInput.value = userProfileData?.username || "";
  }
  if (bioInput) {
    bioInput.value = userProfileData?.bio || "";
  }
  if (avatarFileInput) avatarFileInput.value = "";
  if (avatarInput) {
    avatarInput.value = userProfileData?.avatar_url || "";
  }
  if (bannerFileInput) bannerFileInput.value = "";
  if (bannerInput) {
    bannerInput.value = userProfileData?.banner_url || "";
  }
  profileModal?.classList.remove("hidden");
}

profileMenuBtn?.addEventListener("click", event => {
  event.stopPropagation();
  if (!profileDropdown) return;
  const isOpen = !profileDropdown.classList.contains("hidden");
  if (isOpen) {
    closeProfileDropdown();
  } else {
    profileDropdown.classList.remove("hidden");
    profileMenuBtn.setAttribute("aria-expanded", "true");
  }
});

document.addEventListener("click", event => {
  if (!profileDropdown || profileDropdown.classList.contains("hidden")) return;
  if (!event.target.closest(".profile-menu-wrap")) {
    closeProfileDropdown();
  }
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    closeProfileDropdown();
    profileModal?.classList.add("hidden");
    friendsModal?.classList.add("hidden");
    settingsModal?.classList.add("hidden");
  }
});

document.getElementById("menuProfileBtn")?.addEventListener("click", async () => {
  closeProfileDropdown();
  const slug =
    userProfileData?.username ||
    (currentUser?.email ? currentUser.email.split("@")[0] : null) ||
    currentUser?.id;
  if (slug) {
    await navigateToProfile(slug, true);
  } else {
    openProfileEditModal();
  }
});

document.getElementById("saveProfileBtn")?.addEventListener("click", async () => {
  const saveBtn = document.getElementById("saveProfileBtn");
  const newUsername = document.getElementById("profileUsernameInput")?.value.trim() || "";
  const newBio = (document.getElementById("profileBioInput")?.value || "")
    .trim()
    .slice(0, MAX_BIO_LENGTH);
  const avatarFile = document.getElementById("profileAvatarFileInput")?.files?.[0] || null;
  const bannerFile = document.getElementById("profileBannerFileInput")?.files?.[0] || null;

  const currentAvatar =
    sanitizeAssetUrl(document.getElementById("profileAvatarInput")?.value || "") ??
    sanitizeAssetUrl(userProfileData?.avatar_url) ??
    null;
  const currentBanner =
    sanitizeAssetUrl(document.getElementById("profileBannerInput")?.value || "") ??
    sanitizeAssetUrl(userProfileData?.banner_url) ??
    null;

  let avatarUrl = currentAvatar;
  let bannerUrl = currentBanner;

  try {
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = avatarFile || bannerFile ? "Uploading..." : "Saving...";
    }

    if (avatarFile) {
      avatarUrl = await uploadProfileAsset(avatarFile, "avatar");
    }
    if (bannerFile) {
      bannerUrl = await uploadProfileAsset(bannerFile, "banner");
    }

    const nextUsername =
      newUsername || userProfileData?.username || currentUser?.email || "User";

    const rowPayload = {
      id: currentUser?.id,
      username: nextUsername,
      bio: newBio,
      updated_at: new Date().toISOString()
    };

    if (avatarUrl) {
      rowPayload.avatar_url = avatarUrl;
    } else if (userProfileData && "avatar_url" in userProfileData) {
      rowPayload.avatar_url = userProfileData.avatar_url ?? null;
    }

    if (bannerUrl) {
      rowPayload.banner_url = bannerUrl;
    } else if (userProfileData && "banner_url" in userProfileData) {
      rowPayload.banner_url = userProfileData.banner_url ?? null;
    }

    const updatedProfile = {
      username: nextUsername,
      avatar_url: rowPayload.avatar_url ?? null,
      banner_url: rowPayload.banner_url ?? null,
      banner_position: userProfileData?.banner_position || "50% 50%",
      bio: newBio,
      comments_friends_only: Boolean(userProfileData?.comments_friends_only)
    };

    if (sbClient && currentUser) {
      const { data: savedRow, error } = await sbClient
        .from("profiles")
        .upsert(rowPayload, { onConflict: "id" })
        .select("username, avatar_url, banner_url, banner_position, bio, comments_friends_only")
        .single();

      if (error) {
        alert("Could not save profile: " + error.message);
        return;
      }

      userProfileData = {
        username: savedRow?.username ?? updatedProfile.username,
        avatar_url: savedRow?.avatar_url ?? updatedProfile.avatar_url,
        banner_url: savedRow?.banner_url ?? updatedProfile.banner_url,
        banner_position: savedRow?.banner_position ?? updatedProfile.banner_position,
        bio: savedRow?.bio ?? updatedProfile.bio,
        comments_friends_only: Boolean(savedRow?.comments_friends_only ?? updatedProfile.comments_friends_only)
      };
    } else {
      userProfileData = updatedProfile;
    }

    updateAuthUI();
    profileModal?.classList.add("hidden");

    if (activeProfileSlug) {
      await navigateToProfile(userProfileData.username, true);
    }
  } catch (err) {
    alert(err.message || "Could not update profile.");
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Profile";
    }
  }
});

document.getElementById("closeProfileModalBtn")?.addEventListener("click", () => {
  profileModal?.classList.add("hidden");
});

function setSocialStatus(msg, isError = false) {
  const el = document.getElementById("socialStatusMsg");
  if (!el) return;
  if (!msg) {
    el.textContent = "";
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.classList.toggle("is-error", isError);
  el.classList.remove("hidden");
}

function setSocialTab(tab) {
  activeSocialTab = tab;
  document.getElementById("socialTabFriends")?.classList.toggle("active", tab === "friends");
  document.getElementById("socialTabFollowing")?.classList.toggle("active", tab === "following");
  document.getElementById("socialTabFollowers")?.classList.toggle("active", tab === "followers");

  document.getElementById("socialPanelFriends")?.classList.toggle("hidden", tab !== "friends");
  document.getElementById("socialPanelFollowing")?.classList.toggle("hidden", tab !== "following");
  document.getElementById("socialPanelFollowers")?.classList.toggle("hidden", tab !== "followers");
}

async function resolveTargetUserId(rawInput) {
  const trimmed = (rawInput || "").trim();
  if (!trimmed || !sbClient) return null;

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (uuidRegex.test(trimmed)) {
    const { data } = await sbClient
      .from("profiles")
      .select("id, username, avatar_url")
      .eq("id", trimmed)
      .maybeSingle();
    if (data) {
      socialState.profilesById[data.id] = data;
      return data.id;
    }
    return trimmed;
  }

  const { data, error } = await sbClient.rpc("find_profile_by_username", {
    target_username: trimmed
  });
  if (!error && Array.isArray(data) && data[0]?.id) {
    socialState.profilesById[data[0].id] = data[0];
    return data[0].id;
  }
  return null;
}

async function loadProfilesMap(userIds) {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  if (!sbClient || uniqueIds.length === 0) return;

  const { data, error } = await sbClient
    .from("profiles")
    .select("id, username, avatar_url")
    .in("id", uniqueIds);

  if (!error && Array.isArray(data)) {
    data.forEach(p => {
      socialState.profilesById[p.id] = p;
    });
  }
}

function getUserLabel(userId) {
  const prof = socialState.profilesById[userId];
  return prof?.username || userId.slice(0, 8) + "...";
}

function renderUserLinkButton(userId) {
  const label = getUserLabel(userId);
  const slug = socialState.profilesById[userId]?.username || userId;
  return `<button type="button" class="social-user-link" data-profile-slug="${encodeURIComponent(slug)}">${label}</button>`;
}

async function refreshSocialData() {
  if (!sbClient || !currentUser) {
    socialState = { profilesById: {}, friendships: [], followingIds: [], followerIds: [] };
    renderSocialPanels();
    return;
  }

  const uid = currentUser.id;
  const [friendsRes, followingRes, followersRes] = await Promise.all([
    sbClient
      .from("friendships")
      .select("id, requester_id, addressee_id, status, created_at")
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`)
      .order("created_at", { ascending: false }),
    sbClient
      .from("user_follows")
      .select("following_id")
      .eq("follower_id", uid),
    sbClient
      .from("user_follows")
      .select("follower_id")
      .eq("following_id", uid)
  ]);

  socialState.friendships = friendsRes.data || [];
  socialState.followingIds = (followingRes.data || []).map(r => r.following_id);
  socialState.followerIds = (followersRes.data || []).map(r => r.follower_id);

  const relatedIds = [
    ...socialState.followingIds,
    ...socialState.followerIds,
    ...socialState.friendships.flatMap(f => [f.requester_id, f.addressee_id])
  ].filter(id => id && id !== uid);

  await loadProfilesMap(relatedIds);
  renderSocialPanels();
}

function renderSocialPanels() {
  const incomingEl = document.getElementById("incomingRequestsList");
  const friendsEl = document.getElementById("friendsList");
  const followingEl = document.getElementById("followingList");
  const followersEl = document.getElementById("followersList");
  if (!incomingEl || !friendsEl || !followingEl || !followersEl) return;

  if (!currentUser) {
    incomingEl.innerHTML = '<li class="friends-empty">Sign in to manage friends.</li>';
    friendsEl.innerHTML = '<li class="friends-empty">Sign in to view friends.</li>';
    followingEl.innerHTML = '<li class="friends-empty">Sign in to view following.</li>';
    followersEl.innerHTML = '<li class="friends-empty">Sign in to view followers.</li>';
    return;
  }

  const uid = currentUser.id;
  const incoming = socialState.friendships.filter(
    f => f.addressee_id === uid && f.status === "pending"
  );
  const friendsOrSent = socialState.friendships.filter(
    f => f.status === "accepted" || (f.requester_id === uid && f.status === "pending")
  );

  incomingEl.innerHTML = incoming.length
    ? incoming
      .map(req => {
        const otherId = req.requester_id;
        return (
          `<li class="friend-item">` +
          `<span>${renderUserLinkButton(otherId)} <small class="social-tag">Pending</small></span>` +
          `<div class="social-item-actions">` +
          `<button type="button" class="btn accept-friend-btn" data-id="${req.id}">Accept</button>` +
          `<button type="button" class="btn-secondary decline-friend-btn" data-id="${req.id}">Decline</button>` +
          `</div>` +
          `</li>`
        );
      })
      .join("")
    : '<li class="friends-empty">No incoming requests.</li>';

  friendsEl.innerHTML = friendsOrSent.length
    ? friendsOrSent
      .map(f => {
        const otherId = f.requester_id === uid ? f.addressee_id : f.requester_id;
        const badge = f.status === "pending" ? "Requested" : "Friend";
        return (
          `<li class="friend-item">` +
          `<span>${renderUserLinkButton(otherId)} <small class="social-tag">${badge}</small></span>` +
          `<button type="button" class="btn-secondary remove-friend-btn" data-id="${f.id}">Remove</button>` +
          `</li>`
        );
      })
      .join("")
    : '<li class="friends-empty">No friends yet.</li>';

  followingEl.innerHTML = socialState.followingIds.length
    ? socialState.followingIds
      .map(targetId => (
        `<li class="friend-item">` +
        `<span>${renderUserLinkButton(targetId)}</span>` +
        `<button type="button" class="btn-secondary unfollow-btn" data-id="${targetId}">Unfollow</button>` +
        `</li>`
      ))
      .join("")
    : '<li class="friends-empty">Not following anyone yet.</li>';

  followersEl.innerHTML = socialState.followerIds.length
    ? socialState.followerIds
      .map(followerId => {
        const isFollowingBack = socialState.followingIds.includes(followerId);
        return (
          `<li class="friend-item">` +
          `<span>${renderUserLinkButton(followerId)}</span>` +
          `<button type="button" class="btn-secondary follow-back-btn" data-id="${followerId}">${isFollowingBack ? "Following" : "Follow Back"}</button>` +
          `</li>`
        );
      })
      .join("")
    : '<li class="friends-empty">No followers yet.</li>';

  friendsModal?.querySelectorAll(".social-user-link").forEach(linkBtn => {
    linkBtn.addEventListener("click", async () => {
      friendsModal.classList.add("hidden");
      await navigateToProfile(linkBtn.dataset.profileSlug, true);
    });
  });

  incomingEl.querySelectorAll(".accept-friend-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      await sbClient.from("friendships").update({ status: "accepted", updated_at: new Date().toISOString() }).eq("id", btn.dataset.id);
      await refreshSocialData();
    });
  });

  incomingEl.querySelectorAll(".decline-friend-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      await sbClient.from("friendships").update({ status: "declined", updated_at: new Date().toISOString() }).eq("id", btn.dataset.id);
      await refreshSocialData();
    });
  });

  friendsEl.querySelectorAll(".remove-friend-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      await sbClient.from("friendships").delete().eq("id", btn.dataset.id);
      await refreshSocialData();
    });
  });

  followingEl.querySelectorAll(".unfollow-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      await sbClient
        .from("user_follows")
        .delete()
        .match({ follower_id: currentUser.id, following_id: btn.dataset.id });
      await refreshSocialData();
    });
  });

  followersEl.querySelectorAll(".follow-back-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.id;
      if (socialState.followingIds.includes(targetId)) {
        await sbClient.from("user_follows").delete().match({ follower_id: currentUser.id, following_id: targetId });
      } else {
        await sbClient.from("user_follows").insert({ follower_id: currentUser.id, following_id: targetId });
      }
      await refreshSocialData();
    });
  });
}

document.getElementById("socialTabFriends")?.addEventListener("click", () => setSocialTab("friends"));
document.getElementById("socialTabFollowing")?.addEventListener("click", () => setSocialTab("following"));
document.getElementById("socialTabFollowers")?.addEventListener("click", () => setSocialTab("followers"));

document.getElementById("menuFriendsBtn")?.addEventListener("click", async () => {
  closeProfileDropdown();
  setSocialStatus("");
  setSocialTab("friends");
  friendsModal?.classList.remove("hidden");
  await refreshSocialData();
});

document.getElementById("addFriendBtn")?.addEventListener("click", async () => {
  setSocialStatus("");
  if (!sbClient || !currentUser) return setSocialStatus("Please sign in first.", true);
  const input = document.getElementById("friendHandleInput");
  const targetId = await resolveTargetUserId(input?.value);
  if (!targetId) return setSocialStatus("User not found.", true);
  if (targetId === currentUser.id) return setSocialStatus("You cannot add yourself.", true);

  const { error } = await sbClient.from("friendships").insert({
    requester_id: currentUser.id,
    addressee_id: targetId,
    status: "pending"
  });

  if (error) {
    setSocialStatus("Could not send friend request: " + error.message, true);
    return;
  }
  if (input) input.value = "";
  setSocialStatus("Friend request sent.");
  await refreshSocialData();
});

document.getElementById("followUserBtn")?.addEventListener("click", async () => {
  setSocialStatus("");
  if (!sbClient || !currentUser) return setSocialStatus("Please sign in first.", true);
  const input = document.getElementById("friendHandleInput");
  const targetId = await resolveTargetUserId(input?.value);
  if (!targetId) return setSocialStatus("User not found.", true);
  if (targetId === currentUser.id) return setSocialStatus("You cannot follow yourself.", true);

  const { error } = await sbClient.from("user_follows").insert({
    follower_id: currentUser.id,
    following_id: targetId
  });

  if (error) {
    setSocialStatus("Could not follow user: " + error.message, true);
    return;
  }
  if (input) input.value = "";
  setSocialStatus("Now following user.");
  setSocialTab("following");
  await refreshSocialData();
});

document.getElementById("closeFriendsModalBtn")?.addEventListener("click", () => {
  friendsModal?.classList.add("hidden");
});

document.getElementById("menuSettingsBtn")?.addEventListener("click", () => {
  closeProfileDropdown();
  applyAppSettings();
  settingsModal?.classList.remove("hidden");
});

document.getElementById("defaultSourceSelect")?.addEventListener("change", event => {
  const next = { ...getAppSettings(), defaultSource: event.target.value };
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  setMode(event.target.value);
});

document.getElementById("compactOverviewToggle")?.addEventListener("change", event => {
  const next = { ...getAppSettings(), compactOverviews: event.target.checked };
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  document.body.classList.toggle("compact-overviews", event.target.checked);
});

document.getElementById("closeSettingsModalBtn")?.addEventListener("click", () => {
  settingsModal?.classList.add("hidden");
});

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
      id: data.user.id,
      username,
      avatar_url: null,
      banner_url: null,
      banner_position: "50% 50%",
      bio: "",
      comments_friends_only: false,
      updated_at: new Date().toISOString()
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
    options: { redirectTo: window.location.origin + buildAppUrl("") }
  });
});

document.getElementById("appleLoginBtn")?.addEventListener("click", async () => {
  if (!sbClient) {
    alert("Supabase is not configured (config.js missing). Running in guest mode.");
    return;
  }
  await sbClient.auth.signInWithOAuth({
    provider: "apple",
    options: { redirectTo: window.location.origin + buildAppUrl("") }
  });
});

document.getElementById("logoutBtn")?.addEventListener("click", async () => {
  closeProfileDropdown();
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
    const res = await fetch(`${WORKER_URL}/?source=${source}&path=${encodeURIComponent(path)}`);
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
  navigateToHome(true);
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
  activeProfileSlug = null;
  if (window.location.pathname !== buildAppUrl("")) {
    window.history.replaceState({ view: "media" }, "", buildAppUrl(""));
  }
  showSection("mediaView");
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
    const logoUrl = "https://play-lh.googleusercontent.com/z-ruwRN5Uwq3B1m89aJ849XDMq05V0nIqaCXNo0kaSgSTBCK5ll0qLSx9Vf8zJQB3g5pFk1JwFUxmu8vuSkeJQ=w240-h480-rw";
    footer.innerHTML =
      'Generated with Mediatask - Community Ratings via ' +
      '<a href="' + url + '" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:0.35rem;color:#9ca3af;text-decoration:underline;vertical-align:middle;">' +
        '<img src="' + logoUrl + '" alt="Series Graph" crossorigin="anonymous" style="height:16px;width:auto;display:inline-block;" onerror="this.style.display=\'none\';" />' +
        '<span>Series Graph</span>' +
      '</a>';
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

document.addEventListener("DOMContentLoaded", async () => {
  applyAppSettings();
  viewMode = getAppSettings().defaultSource || "tmdb";
  await initAuth();
  loadHomeRows();

  const initialSlug = getProfileSlugFromLocation();
  if (initialSlug) {
    activeProfileSlug = initialSlug;
    showSection("profileView");
    await renderProfilePage(initialSlug);
  } else {
    showSection("welcomeView");
  }
});
