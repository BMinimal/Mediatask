import {
  fetchCloudRatings,
  getUserRatings,
  initMediaModule,
  loadHomeRows,
  loadMedia,
  renderHeatmap,
  resolveRatingCardDisplay,
  setCloudRatings
} from "./media.js?v=2";

import {
  MAX_BIO_LENGTH,
  initProfileModule,
  renderProfilePage,
  resolveProfileBySlug,
  sanitizeAssetUrl,
  updateCommentsFriendsOnly,
  uploadProfileAsset
} from "./profile.js?v=4";

import {
  initSettingsModule,
  renderSettingsPage
} from "./settings.js?v=1";

import {
  getSocialState,
  initSocialModule,
  openSocialModal,
  refreshSocialData,
  resetSocialState
} from "./social.js?v=1";

const SETTINGS_STORAGE_KEY = "mediatask_settings";
const REDIRECT_STORAGE_KEY = "mediatask_redirect";
const VIEWED_HISTORY_KEY = "mediatask_viewed_history";

let sbClient = null;
if (window.SUPABASE_CONFIG?.URL && window.SUPABASE_CONFIG?.ANON_KEY) {
  sbClient = window.supabase.createClient(
    window.SUPABASE_CONFIG.URL,
    window.SUPABASE_CONFIG.ANON_KEY
  );
} else {
  console.warn("config.js not found. Running in local/guest mode without Supabase.");
}

let currentUser = null;
let userProfileData = null;
let viewMode = "tmdb";
let activeProfileSlug = null;
let isInitialAuthLoaded = false;

function consumeRedirectUrlIfPresent() {
  try {
    const saved = sessionStorage.getItem(REDIRECT_STORAGE_KEY);
    if (!saved) return;
    sessionStorage.removeItem(REDIRECT_STORAGE_KEY);

    const parsed = new URL(saved, window.location.origin);
    if (parsed.origin === window.location.origin) {
      const nextUrl = parsed.pathname + parsed.search + parsed.hash;
      window.history.replaceState(null, "", nextUrl);
    }
  } catch (_e) {}
}

function getScoreColor(score) {
  if (!score || score <= 0) return null;
  if (score >= 9.0) return "#10b981";
  if (score >= 8.0) return "#34d399";
  if (score >= 7.0) return "#fbbf24";
  if (score >= 6.0) return "#f97316";
  return "#ef4444";
}

function getBasePath() {
  const pathname = window.location.pathname || "/";
  if (pathname.toLowerCase() === "/mediatask" || pathname.toLowerCase().startsWith("/mediatask/")) {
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
  return cleanSub ? `${base || ""}/${cleanSub}` : `${base || ""}/`;
}

function slugifyUsername(name) {
  return encodeURIComponent(String(name || "").trim().replace(/\s+/g, "-"));
}

function parseRouteFromLocation() {
  const base = getBasePath();
  let relPath = window.location.pathname || "/";
  if (base && relPath.toLowerCase().startsWith(base.toLowerCase())) {
    relPath = relPath.slice(base.length);
  }
  const segments = relPath.split("/").filter(Boolean).map(seg => decodeURIComponent(seg));
  const reserved = new Set(["index.html", "404.html", "profile", "u"]);

  if (segments.length >= 2 && segments[1].toLowerCase() === "settings") {
    if (segments[0] && !reserved.has(segments[0].toLowerCase())) {
      return { view: "settings", slug: segments[0] };
    }
  }

  if (segments.length === 1 && !reserved.has(segments[0].toLowerCase())) {
    return { view: "profile", slug: segments[0] };
  }

  return { view: "home", slug: null };
}

function showSection(sectionId) {
  ["welcomeView", "mediaView", "profileView", "settingsView"].forEach(id => {
    document.getElementById(id)?.classList.toggle("hidden", id !== sectionId);
  });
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

async function navigateToSettings(slugOrUsername, pushHistory = true) {
  const cleanSlug = decodeURIComponent(String(slugOrUsername || "").trim());
  if (!cleanSlug) return;

  activeProfileSlug = cleanSlug;
  if (pushHistory) {
    const targetUrl = buildAppUrl(`${slugifyUsername(cleanSlug)}/settings`);
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({ view: "settings", slug: cleanSlug }, "", targetUrl);
    }
  }

  showSection("settingsView");
  await renderSettingsPage(cleanSlug);
}

function navigateToHome(pushHistory = true) {
  activeProfileSlug = null;
  if (pushHistory) {
    const homeUrl = buildAppUrl("");
    if (window.location.pathname !== homeUrl) {
      window.history.pushState({ view: "home" }, "", homeUrl);
    }
  }
  renderRecentlyViewedRow();
  showSection("welcomeView");
}

async function applyRoute(route) {
  if (route.view === "settings" && route.slug) {
    activeProfileSlug = route.slug;
    showSection("settingsView");
    await renderSettingsPage(route.slug);
    return;
  }

  if (route.view === "profile" && route.slug) {
    activeProfileSlug = route.slug;
    showSection("profileView");
    await renderProfilePage(route.slug);
    return;
  }

  activeProfileSlug = null;
  renderRecentlyViewedRow();
  showSection("welcomeView");
}

window.addEventListener("popstate", async () => {
  await applyRoute(parseRouteFromLocation());
});

function getViewedHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIEWED_HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (_e) {
    return [];
  }
}

function renderRecentlyViewedRow() {
  const sectionEl = document.getElementById("recentlyViewedSection");
  const rowEl = document.getElementById("recentlyViewedRow");
  if (!sectionEl || !rowEl) return;

  const history = getViewedHistory();
  if (!history.length) {
    sectionEl.classList.add("hidden");
    rowEl.innerHTML = "";
    return;
  }

  sectionEl.classList.remove("hidden");
  rowEl.innerHTML = "";

  history.forEach(item => {
    const card = document.createElement("div");
    card.className = "poster-card";

    const imgWrap = document.createElement("div");
    imgWrap.className = "poster-img-wrap";

    if (item.posterPath) {
      const img = document.createElement("img");
      img.src = item.posterPath.startsWith("http")
        ? item.posterPath
        : `https://image.tmdb.org/t/p/w342${item.posterPath}`;
      img.alt = item.title || "Viewed title";
      img.loading = "lazy";
      imgWrap.appendChild(img);
    }

    const scoreColor = getScoreColor(item.score);
    if (scoreColor && item.score > 0) {
      const badge = document.createElement("span");
      badge.className = "poster-badge";
      badge.style.backgroundColor = scoreColor;
      badge.textContent = Number(item.score).toFixed(1);
      imgWrap.appendChild(badge);
    }

    const info = document.createElement("div");
    info.className = "poster-info";

    const titleEl = document.createElement("div");
    titleEl.className = "poster-title";
    titleEl.textContent = item.title || "Untitled";

    const subEl = document.createElement("div");
    subEl.className = "poster-year";
    subEl.textContent = item.subtitle || "";

    info.append(titleEl, subEl);
    card.append(imgWrap, info);

    card.addEventListener("click", () => {
      loadMedia(item.mediaType, item.id);
    });

    rowEl.appendChild(card);
  });
}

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

  document.body.classList.toggle("light-mode", settings.theme === "light");
  document.body.classList.toggle("compact-overviews", Boolean(settings.compactOverviews));
  if (compactToggle) compactToggle.checked = Boolean(settings.compactOverviews);
  if (defaultSourceSelect && settings.defaultSource) {
    defaultSourceSelect.value = settings.defaultSource;
  }
  if (commentsFriendsOnlySetting) {
    commentsFriendsOnlySetting.checked = Boolean(userProfileData?.comments_friends_only);
  }
}

function setMode(mode) {
  viewMode = mode;
  document.querySelectorAll(".toggle-btn").forEach(btn => btn.classList.remove("active"));
  const modeMap = {
    tmdb: "modeTmdb",
    imdb: "modeImdb",
    sg: "modeSg",
    user: "modeUser"
  };
  const targetId = modeMap[mode];
  if (targetId) document.getElementById(targetId)?.classList.add("active");
  renderHeatmap();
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

    const displayName = userProfileData?.username || currentUser.email;
    if (userDisplay) userDisplay.textContent = displayName;

    if (userProfileData?.avatar_url && userAvatar) {
      userAvatar.src = userProfileData.avatar_url;
      userAvatar.classList.remove("hidden");
    } else {
      userAvatar?.classList.add("hidden");
    }
  } else {
    openSignInBtn.classList.remove("hidden");
    openSignUpBtn.classList.remove("hidden");
    userProfile.classList.add("hidden");
  }
}

async function initAuth() {
  if (!sbClient) return;

  const {
    data: { session }
  } = await sbClient.auth.getSession();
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

  sbClient.auth.onAuthStateChange(async (event, nextSession) => {
    if (event === "INITIAL_SESSION" && isInitialAuthLoaded) return;

    const nextUser = nextSession?.user || null;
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
      setCloudRatings({});
      resetSocialState();
    }

    updateAuthUI();
    renderHeatmap();

    if (userChanged && activeProfileSlug) {
      await renderProfilePage(activeProfileSlug);
    }
  });
}

function closeProfileDropdown() {
  const profileDropdown = document.getElementById("profileDropdown");
  const profileMenuBtn = document.getElementById("profileMenuBtn");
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
  if (usernameInput) usernameInput.value = userProfileData?.username || "";
  if (bioInput) bioInput.value = userProfileData?.bio || "";
  if (avatarFileInput) avatarFileInput.value = "";
  if (avatarInput) avatarInput.value = userProfileData?.avatar_url || "";
  if (bannerFileInput) bannerFileInput.value = "";
  if (bannerInput) bannerInput.value = userProfileData?.banner_url || "";

  document.getElementById("profileModal")?.classList.remove("hidden");
}

function initNotifications() {
  const notifBtn = document.getElementById("notifBtn");
  const notifDropdown = document.getElementById("notifDropdown");
  const notifList = document.getElementById("notifList");
  const notifClearAllBtn = document.getElementById("notifClearAllBtn");
  const notifSelectBtn = document.getElementById("notifSelectBtn");
  const notifDeleteSelectedBtn = document.getElementById("notifDeleteSelectedBtn");

  if (!notifBtn || !notifDropdown) return;

  let notifSelecting = false;

  const setNotifSelecting = active => {
    notifSelecting = active;
    notifDropdown.classList.toggle("is-selecting", active);
    notifSelectBtn?.setAttribute("aria-pressed", String(active));
    if (notifSelectBtn) notifSelectBtn.textContent = active ? "Done" : "Select";
    notifDeleteSelectedBtn?.classList.toggle("hidden", !active);

    if (!active) {
      notifList?.querySelectorAll(".notif-checkbox").forEach(cb => {
        cb.checked = false;
      });
    }
  };

  const closeNotifDropdown = () => {
    notifDropdown.classList.add("hidden");
    notifBtn.setAttribute("aria-expanded", "false");
    setNotifSelecting(false);
  };

  notifBtn.addEventListener("click", e => {
    e.stopPropagation();
    const isOpening = notifDropdown.classList.contains("hidden");
    closeProfileDropdown();

    if (isOpening) {
      notifDropdown.classList.remove("hidden");
      notifBtn.setAttribute("aria-expanded", "true");
    } else {
      closeNotifDropdown();
    }
  });

  notifDropdown.addEventListener("click", e => e.stopPropagation());
  document.addEventListener("click", () => closeNotifDropdown());
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeNotifDropdown();
  });

  notifSelectBtn?.addEventListener("click", () => setNotifSelecting(!notifSelecting));

  notifDeleteSelectedBtn?.addEventListener("click", () => {
    notifList?.querySelectorAll(".notif-checkbox:checked").forEach(cb => {
      cb.closest(".notif-item")?.remove();
    });
    if (notifList && !notifList.querySelector(".notif-item")) {
      notifList.innerHTML = '<p class="notif-empty">No notifications yet.</p>';
    }
    setNotifSelecting(false);
  });

  notifClearAllBtn?.addEventListener("click", () => {
    if (notifList) notifList.innerHTML = '<p class="notif-empty">No notifications yet.</p>';
    setNotifSelecting(false);
  });
}

function initShellListeners() {
  document.getElementById("homeBtn")?.addEventListener("click", () => navigateToHome(true));
  document.getElementById("backFromProfileBtn")?.addEventListener("click", () => navigateToHome(true));

  document.getElementById("backFromSettingsBtn")?.addEventListener("click", async () => {
    const slug =
      activeProfileSlug ||
      userProfileData?.username ||
      (currentUser?.email ? currentUser.email.split("@")[0] : null);
    if (slug) {
      await navigateToProfile(slug, true);
    } else {
      navigateToHome(true);
    }
  });

  document.getElementById("modeTmdb")?.addEventListener("click", () => setMode("tmdb"));
  document.getElementById("modeImdb")?.addEventListener("click", () => setMode("imdb"));
  document.getElementById("modeSg")?.addEventListener("click", () => setMode("sg"));
  document.getElementById("modeUser")?.addEventListener("click", () => setMode("user"));

  const profileMenuBtn = document.getElementById("profileMenuBtn");
  const profileDropdown = document.getElementById("profileDropdown");
  const profileModal = document.getElementById("profileModal");
  const friendsModal = document.getElementById("friendsModal");
  const settingsModal = document.getElementById("settingsModal");

  profileMenuBtn?.addEventListener("click", e => {
    e.stopPropagation();
    if (!profileDropdown) return;
    const isOpen = !profileDropdown.classList.contains("hidden");
    if (isOpen) {
      closeProfileDropdown();
    } else {
      profileDropdown.classList.remove("hidden");
      profileMenuBtn.setAttribute("aria-expanded", "true");
    }
  });

  document.addEventListener("click", e => {
    if (!profileDropdown || profileDropdown.classList.contains("hidden")) return;
    if (!e.target.closest(".profile-menu-wrap")) closeProfileDropdown();
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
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

  document.getElementById("menuFriendsBtn")?.addEventListener("click", async () => {
    closeProfileDropdown();
    await openSocialModal("friends");
  });

  document.getElementById("menuSettingsBtn")?.addEventListener("click", async () => {
    closeProfileDropdown();
    const slug =
      userProfileData?.username ||
      (currentUser?.email ? currentUser.email.split("@")[0] : null) ||
      currentUser?.id;
    if (slug) {
      await navigateToSettings(slug, true);
    } else {
      document.getElementById("openSignInBtn")?.click();
    }
  });

  document.getElementById("closeProfileModalBtn")?.addEventListener("click", () => {
    profileModal?.classList.add("hidden");
  });

  document.getElementById("closeSettingsModalBtn")?.addEventListener("click", () => {
    settingsModal?.classList.add("hidden");
  });

  document.getElementById("saveProfileBtn")?.addEventListener("click", async () => {
    const saveBtn = document.getElementById("saveProfileBtn");
    const newUsername = document.getElementById("profileUsernameInput")?.value.trim() || "";
    const newBio = (document.getElementById("profileBioInput")?.value || "")
      .trim()
      .slice(0, MAX_BIO_LENGTH);
    const avatarFile = document.getElementById("profileAvatarFileInput")?.files?.[0] || null;
    const bannerFile = document.getElementById("profileBannerFileInput")?.files?.[0] || null;

    let avatarUrl =
      sanitizeAssetUrl(document.getElementById("profileAvatarInput")?.value || "") ??
      sanitizeAssetUrl(userProfileData?.avatar_url) ??
      null;
    let bannerUrl =
      sanitizeAssetUrl(document.getElementById("profileBannerInput")?.value || "") ??
      sanitizeAssetUrl(userProfileData?.banner_url) ??
      null;

    try {
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = avatarFile || bannerFile ? "Uploading..." : "Saving...";
      }

      if (avatarFile) avatarUrl = await uploadProfileAsset(avatarFile, "avatar");
      if (bannerFile) bannerUrl = await uploadProfileAsset(bannerFile, "banner");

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
          alert(`Could not save profile: ${error.message}`);
          return;
        }

        userProfileData = {
          username: savedRow?.username ?? updatedProfile.username,
          avatar_url: savedRow?.avatar_url ?? updatedProfile.avatar_url,
          banner_url: savedRow?.banner_url ?? updatedProfile.banner_url,
          banner_position: savedRow?.banner_position ?? updatedProfile.banner_position,
          bio: savedRow?.bio ?? updatedProfile.bio,
          comments_friends_only: Boolean(
            savedRow?.comments_friends_only ?? updatedProfile.comments_friends_only
          )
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

  document.getElementById("defaultSourceSelect")?.addEventListener("change", e => {
    const next = { ...getAppSettings(), defaultSource: e.target.value };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    setMode(e.target.value);
  });

  document.getElementById("compactOverviewToggle")?.addEventListener("change", e => {
    const next = { ...getAppSettings(), compactOverviews: e.target.checked };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    document.body.classList.toggle("compact-overviews", e.target.checked);
  });

  const authModal = document.getElementById("authModal");
  const tabSignIn = document.getElementById("tabSignIn");
  const tabSignUp = document.getElementById("tabSignUp");
  const signInForm = document.getElementById("signInForm");
  const signUpForm = document.getElementById("signUpForm");

  document.getElementById("openSignInBtn")?.addEventListener("click", () => {
    tabSignIn?.click();
    authModal?.classList.remove("hidden");
  });

  document.getElementById("openSignUpBtn")?.addEventListener("click", () => {
    tabSignUp?.click();
    authModal?.classList.remove("hidden");
  });

  document.getElementById("closeAuthModalBtn")?.addEventListener("click", () => {
    authModal?.classList.add("hidden");
  });

  tabSignIn?.addEventListener("click", () => {
    tabSignIn.classList.add("active");
    tabSignUp?.classList.remove("active");
    signInForm?.classList.remove("hidden");
    signUpForm?.classList.add("hidden");
  });

  tabSignUp?.addEventListener("click", () => {
    tabSignUp.classList.add("active");
    tabSignIn?.classList.remove("active");
    signUpForm?.classList.remove("hidden");
    signInForm?.classList.add("hidden");
  });

  document.getElementById("submitSignUp")?.addEventListener("click", async () => {
    if (!sbClient) {
      alert("Supabase is not configured (config.js missing). Running in guest mode.");
      return;
    }
    const username = document.getElementById("signupUsername")?.value.trim() || "";
    const email = document.getElementById("signupEmail")?.value.trim() || "";
    const password = document.getElementById("signupPassword")?.value || "";

    if (!username || !email || !password) return alert("Fill in required fields.");

    const { data, error } = await sbClient.auth.signUp({
      email,
      password,
      options: { data: { username, avatar_url: null } }
    });

    if (error) return alert(`Sign up error: ${error.message}`);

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
    tabSignIn?.click();
  });

  document.getElementById("submitSignIn")?.addEventListener("click", async () => {
    if (!sbClient) return alert("sbClient not configured.");
    const email = document.getElementById("signinEmail")?.value.trim() || "";
    const password = document.getElementById("signinPassword")?.value || "";
    const { error } = await sbClient.auth.signInWithPassword({ email, password });
    if (error) alert(`Sign in failed: ${error.message}`);
    else authModal?.classList.add("hidden");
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
}

initMediaModule({
  getSbClient: () => sbClient,
  getCurrentUser: () => currentUser,
  getViewMode: () => viewMode,
  setViewMode: nextMode => setMode(nextMode),
  onBeforeOpenMedia: () => {
    activeProfileSlug = null;
    const homeUrl = buildAppUrl("");
    if (window.location.pathname !== homeUrl) {
      window.history.replaceState({ view: "media" }, "", homeUrl);
    }
  },
  onShowSection: sectionId => showSection(sectionId),
  getScoreColor
});

initProfileModule({
  getSbClient: () => sbClient,
  getCurrentUser: () => currentUser,
  getUserProfileData: () => userProfileData,
  setUserProfileData: nextData => {
    userProfileData = nextData;
  },
  getFollowingIds: () => getSocialState().followingIds,
  getUserRatings,
  resolveRatingCardDisplay,
  loadMedia,
  navigateToProfile,
  onOpenEditModal: () => openProfileEditModal(),
  onAfterFollowChange: async () => {
    await refreshSocialData();
    if (activeProfileSlug) await renderProfilePage(activeProfileSlug);
  },
  onAfterRemoveFriend: async () => {
    await refreshSocialData();
    if (activeProfileSlug) await renderProfilePage(activeProfileSlug);
  },
  getScoreColor
});

initSocialModule({
  getSbClient: () => sbClient,
  getCurrentUser: () => currentUser,
  navigateToProfile,
  onCloseFriendsModal: () => {
    document.getElementById("friendsModal")?.classList.add("hidden");
  }
});

initSettingsModule({
  getSbClient: () => sbClient,
  getCurrentUser: () => currentUser,
  getUserProfileData: () => userProfileData,
  setUserProfileData: nextData => {
    userProfileData = nextData;
  },
  resolveProfileBySlug,
  navigateToProfile,
  onUpdateCommentsFriendsOnly: updateCommentsFriendsOnly,
  onOpenEditProfile: () => openProfileEditModal(),
  onChangeCompactOverview: checked => {
    const next = { ...getAppSettings(), compactOverviews: checked };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    document.body.classList.toggle("compact-overviews", checked);
  },
  onChangeDefaultSource: source => {
    const next = { ...getAppSettings(), defaultSource: source };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    setMode(source);
  },
  onChangeTheme: theme => {
    const next = { ...getAppSettings(), theme };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    document.body.classList.toggle("light-mode", theme === "light");
  },
  onDeactivateAccount: async () => {
    if (sbClient) await sbClient.auth.signOut();
    navigateToHome(true);
  },
  onSignOut: async () => {
    if (sbClient) await sbClient.auth.signOut();
    navigateToHome(true);
  }
});

initNotifications();
initShellListeners();

document.addEventListener("DOMContentLoaded", async () => {
  consumeRedirectUrlIfPresent();
  applyAppSettings();
  viewMode = getAppSettings().defaultSource || "tmdb";
  await initAuth();

  await applyRoute(parseRouteFromLocation());
  await loadHomeRows();
});
