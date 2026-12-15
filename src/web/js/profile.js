export const ALLOWED_MEDIA_TYPES = new Map([
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/png", "png"],
  ["image/jpeg", "jpg"]
]);
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_BIO_LENGTH = 240;

const PROFILE_SELECT_FIELDS =
  "id, username, avatar_url, banner_url, banner_position, banner_width, banner_height, bio, comments_friends_only";

let bannerPosState = { x: 50, y: 50 };
let bannerDraftPos = { x: 50, y: 50 };
let bannerDragStart = null;

const BANNER_SIZE_STORAGE_KEY = "mediatask_banner_sizes_v1";

function loadBannerSizes() {
  try {
    return JSON.parse(localStorage.getItem(BANNER_SIZE_STORAGE_KEY) || "{}");
  } catch (_e) {
    return {};
  }
}

function saveBannerSize(userId, size) {
  if (!userId) return;
  const all = loadBannerSizes();
  if (size) {
    all[userId] = size;
  } else {
    delete all[userId];
  }
  localStorage.setItem(BANNER_SIZE_STORAGE_KEY, JSON.stringify(all));
}

function applyBannerDimensions(bannerEl, size) {
  if (!bannerEl) return;
  const cardWidth = bannerEl.parentElement?.clientWidth || 760;

  if (size && Number.isFinite(size.width) && size.width > 0) {
    const clampedW = Math.min(Math.max(size.width, 200), cardWidth);
    bannerEl.style.width = `${clampedW}px`;
    bannerEl.style.maxWidth = "100%";
  } else {
    bannerEl.style.width = "";
    bannerEl.style.maxWidth = "";
  }

  if (size && Number.isFinite(size.height) && size.height > 0) {
    const clampedH = Math.min(Math.max(size.height, 80), 700);
    bannerEl.style.height = `${clampedH}px`;
  } else {
    bannerEl.style.height = "";
  }
}

function getProfileBannerSize(profile) {
  if (!profile) return null;
  const width = Number.isFinite(Number(profile.banner_width)) && Number(profile.banner_width) > 0
    ? Number(profile.banner_width)
    : null;
  const height = Number.isFinite(Number(profile.banner_height)) && Number(profile.banner_height) > 0
    ? Number(profile.banner_height)
    : null;
  return width || height ? { width, height } : null;
}

async function persistBannerSize(userId, size) {
  const sb = deps.getSbClient?.();
  if (!sb || !userId) return { error: null };

  const payload = {
    banner_width: size?.width ?? null,
    banner_height: size?.height ?? null,
  };

  const { error } = await sb
    .from("profiles")
    .update(payload)
    .eq("id", userId);

  if (!error) {
    if (activeProfileContext.profile?.id === userId) {
      activeProfileContext.profile = { ...activeProfileContext.profile, ...payload };
    }
    const currentProfileData = deps.getUserProfileData?.();
    if (currentProfileData?.id === userId) {
      deps.setUserProfileData?.({ ...currentProfileData, ...payload });
    }
  }

  return { error };
}

function initBannerResize(getActiveProfileUserId, isOwnProfile) {
  const bannerEl = document.getElementById("profileBanner");
  const triggerBtn = document.getElementById("bannerResizeTrigger");
  const popoverEl = document.getElementById("bannerResizePopover");
  const widthInput = document.getElementById("bannerWidthInput");
  const heightInput = document.getElementById("bannerHeightInput");
  const applyBtn = document.getElementById("applyBannerResizeBtn");
  const cancelBtn = document.getElementById("cancelBannerResizeBtn");
  const resetBtn = document.getElementById("resetBannerSizeBtn");

  if (!bannerEl || !triggerBtn || !popoverEl || !widthInput || !heightInput) return;

  function closePopover() {
    popoverEl.classList.add("hidden");
    bannerEl.classList.remove("is-resizing");
  }

  triggerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!isOwnProfile()) return;
    const isOpen = !popoverEl.classList.contains("hidden");
    if (isOpen) {
      closePopover();
      return;
    }
    const rect = bannerEl.getBoundingClientRect();
    widthInput.value = String(Math.round(rect.width));
    heightInput.value = String(Math.round(rect.height));
    popoverEl.classList.remove("hidden");
    bannerEl.classList.add("is-resizing");
    widthInput.focus();
  });

  applyBtn?.addEventListener("click", async () => {
    if (!isOwnProfile()) return;
    const userId = getActiveProfileUserId();
    const parsedW = parseInt(widthInput.value, 10);
    const parsedH = parseInt(heightInput.value, 10);
    const nextSize = {
      width: Number.isFinite(parsedW) && parsedW > 0 ? parsedW : null,
      height: Number.isFinite(parsedH) && parsedH > 0 ? parsedH : null,
    };
    applyBannerDimensions(bannerEl, nextSize);
    closePopover();

    const { error } = await persistBannerSize(userId, nextSize);
    if (error) {
      console.error("Failed to save banner size:", error);
    }
  });

  resetBtn?.addEventListener("click", async () => {
    if (!isOwnProfile()) return;
    const userId = getActiveProfileUserId();
    applyBannerDimensions(bannerEl, null);
    closePopover();

    const { error } = await persistBannerSize(userId, null);
    if (error) {
      console.error("Failed to reset banner size:", error);
      return;
    }

    const rect = bannerEl.getBoundingClientRect();
    widthInput.value = String(Math.round(rect.width));
    heightInput.value = String(Math.round(rect.height));
  });

  cancelBtn?.addEventListener("click", closePopover);
}

let activeProfileContext = {
  profile: null,
  isOwnProfile: false,
  isAcceptedFriend: false
};

let deps = {
  getSbClient: () => null,
  getCurrentUser: () => null,
  getUserProfileData: () => null,
  setUserProfileData: (_data) => {},
  getFollowingIds: () => [],
  getUserRatings: () => ({}),
  resolveRatingCardDisplay: async (_key) => ({ label: String(_key), openType: null, openId: null }),
  loadMedia: async (_type, _id) => {},
  navigateToProfile: async (_slug, _pushHistory) => {},
  onOpenEditModal: () => {},
  onAfterFollowChange: async () => {},
  onAfterRemoveFriend: async () => {},
  getScoreColor: (score) => {
    if (!score || score <= 0) return null;
    if (score >= 9.0) return "#10b981";
    if (score >= 8.0) return "#34d399";
    if (score >= 7.0) return "#fbbf24";
    if (score >= 6.0) return "#f97316";
    return "#ef4444";
  }
};

export function withCacheBust(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("v", String(Date.now()));
    return parsed.toString();
  } catch (_e) {
    return `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}`;
  }
}

export function sanitizeAssetUrl(url) {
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

export async function uploadProfileAsset(file, kind) {
  if (!file) return null;
  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();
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

export function parseBannerPosition(rawPos) {
  const parts = String(rawPos || "50% 50%")
    .trim()
    .split(/\s+/);
  const x = Math.min(100, Math.max(0, parseFloat(parts[0]) || 50));
  const y = Math.min(100, Math.max(0, parseFloat(parts[1]) || 50));
  return { x, y };
}

export function applyBannerPositionStyle(bannerEl, pos) {
  if (!bannerEl) return;
  const rx = Math.round(pos.x);
  const ry = Math.round(pos.y);
  bannerEl.style.backgroundPosition = `${rx}% ${ry}%`;
  const coordsEl = document.getElementById("bannerAdjustCoords");
  if (coordsEl) coordsEl.textContent = `${rx}% ${ry}%`;
}

export function setBannerAdjustMode(active, bannerEl) {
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

export function getActiveProfileContext() {
  return activeProfileContext;
}

export async function resolveProfileBySlug(slug) {
  const clean = decodeURIComponent(String(slug || "").trim());
  if (!clean) return null;

  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();
  const userProfileData = deps.getUserProfileData();

  if (sbClient) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(clean)) {
      const { data } = await sbClient
        .from("profiles")
        .select(PROFILE_SELECT_FIELDS)
        .eq("id", clean)
        .maybeSingle();
      if (data) return data;
    }

    const { data: rpcData, error: rpcErr } = await sbClient.rpc("find_profile_by_username", {
      target_username: clean
    });
    if (!rpcErr && Array.isArray(rpcData) && rpcData[0]) {
      const found = rpcData[0];
      if (
        !("banner_url" in found) ||
        !("banner_position" in found) ||
        !("banner_width" in found) ||
        !("banner_height" in found) ||
        !("bio" in found) ||
        !("comments_friends_only" in found)
      ) {
        const { data: fullRow } = await sbClient
          .from("profiles")
          .select("banner_url, banner_position, banner_width, banner_height, bio, comments_friends_only")
          .eq("id", found.id)
          .maybeSingle();
        found.banner_url = fullRow?.banner_url ?? found.banner_url ?? null;
        found.banner_position = fullRow?.banner_position ?? found.banner_position ?? "50% 50%";
        found.banner_width = fullRow?.banner_width ?? found.banner_width ?? null;
        found.banner_height = fullRow?.banner_height ?? found.banner_height ?? null;
        found.bio = fullRow?.bio ?? found.bio ?? "";
        found.comments_friends_only = Boolean(
          fullRow?.comments_friends_only ?? found.comments_friends_only
        );
      }
      return found;
    }

    const { data: directData } = await sbClient
      .from("profiles")
      .select(PROFILE_SELECT_FIELDS)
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
        banner_width: userProfileData?.banner_width ?? null,
        banner_height: userProfileData?.banner_height ?? null,
        bio: userProfileData?.bio || "",
        comments_friends_only: Boolean(userProfileData?.comments_friends_only)
      };
    }
  }

  return null;
}

function renderAvatarAndBanner(targetProfile, displayName, els) {
  const { bannerEl, avatarEl, fallbackEl } = els;
  const safeBanner = sanitizeAssetUrl(targetProfile.banner_url);
  if (bannerEl) {
    bannerEl.style.backgroundImage = safeBanner
      ? `url("${safeBanner}")`
      : "linear-gradient(135deg, rgba(59, 130, 246, 0.28), rgba(28, 35, 49, 0.95))";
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

  return safeBanner;
}

async function renderProfileRatings(ratingsRows, ratingsListEl) {
  if (!ratingsRows.length) {
    ratingsListEl.innerHTML = '<p class="friends-empty">No ratings saved yet.</p>';
    return;
  }

  const enrichedRows = await Promise.all(
    ratingsRows.map(async row => {
      const display = await deps.resolveRatingCardDisplay(row.media_key);
      return { row, display };
    })
  );

  ratingsListEl.innerHTML = enrichedRows
    .map(({ row, display }) => {
      const scoreNum = Number(row.score);
      const badgeColor = deps.getScoreColor(scoreNum) || "#9ca3af";
      const dataAttrs =
        display.openType && display.openId
          ? ` data-open-type="${display.openType}" data-open-id="${display.openId}"`
          : "";

      return (
        `<div class="profile-rating-item"${dataAttrs}>` +
        `<div><div class="profile-rating-title">${display.label}</div></div>` +
        `<span class="poster-badge" style="position:static;background:${badgeColor}">${scoreNum.toFixed(1)}</span>` +
        `</div>`
      );
    })
    .join("");

  ratingsListEl.querySelectorAll("[data-open-type]").forEach(item => {
    item.addEventListener("click", () => {
      deps.loadMedia(item.dataset.openType, item.dataset.openId);
    });
  });
}

export async function renderProfilePage(slug) {
  const usernameEl = document.getElementById("profilePageUsername");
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
  usernameEl.textContent = decodedSlug;
  if (bioEl) {
    bioEl.textContent = "";
    bioEl.classList.add("hidden");
  }
  ratingsListEl.innerHTML = '<p class="friends-empty">Loading profile...</p>';
  editBtn?.classList.add("hidden");
  if (bannerEl) bannerEl.style.backgroundImage = "";

  const targetProfile = await resolveProfileBySlug(decodedSlug);
  const currentUser = deps.getCurrentUser();
  const sbClient = deps.getSbClient();

  if (!targetProfile) {
    activeProfileContext = { profile: null, isOwnProfile: false, isAcceptedFriend: false };
    avatarEl?.classList.add("hidden");
    if (fallbackEl) {
      fallbackEl.textContent = (decodedSlug[0] || "?").toUpperCase();
      fallbackEl.classList.remove("hidden");
    }
    if (statRatingsEl) statRatingsEl.textContent = "0";
    if (statFriendsEl) statFriendsEl.textContent = "0";
    if (statFollowingEl) statFollowingEl.textContent = "0";
    if (statFollowersEl) statFollowersEl.textContent = "0";
    ratingsListEl.innerHTML = `<p class="friends-empty">No public profile found for "${decodedSlug}".</p>`;
    document.getElementById("profileCommentForm")?.classList.add("hidden");
    document.getElementById("profileCommentsPrivacyWrap")?.classList.add("hidden");
    document.getElementById("profileCommentLockMsg")?.classList.add("hidden");
    const commentsListEl = document.getElementById("profileCommentsList");
    if (commentsListEl) commentsListEl.innerHTML = '<p class="friends-empty">No comments yet.</p>';
    return;
  }

  const displayName = targetProfile.username || decodedSlug;
  usernameEl.textContent = displayName;

  const cleanBio = String(targetProfile.bio || "").trim();
  if (bioEl) {
    bioEl.textContent = cleanBio;
    bioEl.classList.toggle("hidden", !cleanBio);
  }

  const safeBanner = renderAvatarAndBanner(targetProfile, displayName, {
    bannerEl,
    avatarEl,
    fallbackEl
  });

  const isOwnProfile = Boolean(currentUser && currentUser.id === targetProfile.id);
  activeProfileContext = {
    profile: targetProfile,
    isOwnProfile,
    isAcceptedFriend: false
  };

  const followBtn = document.getElementById("profileFollowBtn");
  const removeFriendBtn = document.getElementById("profileRemoveFriendBtn");
  const bannerEditTrigger = document.getElementById("bannerEditTrigger");
  const bannerResizeTrigger = document.getElementById("bannerResizeTrigger");
  const bannerResizePopover = document.getElementById("bannerResizePopover");
  const bannerHoverScrim = document.getElementById("bannerHoverScrim");
  const canEditBanner = Boolean(isOwnProfile && safeBanner);

  bannerPosState = parseBannerPosition(targetProfile.banner_position);
  applyBannerPositionStyle(bannerEl, bannerPosState);
  setBannerAdjustMode(false, bannerEl);

  bannerResizePopover?.classList.add("hidden");
  bannerEl?.classList.remove("is-resizing");
  bannerEl?.classList.toggle("can-edit-banner", canEditBanner);
  bannerHoverScrim?.classList.toggle("hidden", !canEditBanner);
  bannerEditTrigger?.classList.toggle("hidden", !canEditBanner);
  bannerResizeTrigger?.classList.toggle("hidden", !canEditBanner);
  applyBannerDimensions(bannerEl, loadBannerSizes()[targetProfile.id] || null);

  if (!currentUser || isOwnProfile) {
    followBtn?.classList.add("hidden");
    removeFriendBtn?.classList.add("hidden");
  } else if (followBtn) {
    const isFollowingTarget = deps.getFollowingIds().includes(targetProfile.id);
    followBtn.textContent = isFollowingTarget ? "Following" : "Follow";
    followBtn.classList.toggle("btn-secondary", isFollowingTarget);
    followBtn.classList.toggle("btn", !isFollowingTarget);
    followBtn.classList.remove("hidden");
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

    const [ratingsRes, friendsRes, followingRes, followersRes, friendCheckRes] =
      await Promise.all(queries);

    ratingsRows = ratingsRes.data || [];
    friendsCount = (friendsRes.data || []).length;
    followingCount = (followingRes.data || []).length;
    followersCount = (followersRes.data || []).length;
    isAcceptedFriend = Boolean(friendCheckRes?.data);
  } else if (isOwnProfile) {
    ratingsRows = Object.entries(deps.getUserRatings()).map(([media_key, score]) => ({
      media_key,
      score
    }));
  }

  activeProfileContext.isAcceptedFriend = isAcceptedFriend;

  if (removeFriendBtn) {
    removeFriendBtn.classList.toggle("hidden", !currentUser || isOwnProfile || !isAcceptedFriend);
  }

  if (statRatingsEl) statRatingsEl.textContent = String(ratingsRows.length);
  if (statFriendsEl) statFriendsEl.textContent = String(friendsCount);
  if (statFollowingEl) statFollowingEl.textContent = String(followingCount);
  if (statFollowersEl) statFollowersEl.textContent = String(followersCount);

  await renderProfileRatings(ratingsRows, ratingsListEl);
  await loadProfileComments(targetProfile, isOwnProfile, isAcceptedFriend);
}

export async function loadProfileComments(profile, isOwnProfile, isAcceptedFriend) {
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

  const viewer = deps.getCurrentUser();
  const userProfileData = deps.getUserProfileData();
  const sbClient = deps.getSbClient();
  const friendsOnly = Boolean(profile?.comments_friends_only);

  if (privacyWrap && privacyToggle) {
    privacyWrap.classList.toggle("hidden", !isOwnProfile);
    privacyToggle.checked = friendsOnly;
  }

  if (viewer) {
    const viewerName =
      userProfileData?.username || (viewer.email ? viewer.email.split("@")[0] : "User");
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

  const canComment = Boolean(viewer && (isOwnProfile || !friendsOnly || isAcceptedFriend));
  formEl?.classList.toggle("hidden", !canComment);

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
    listEl.innerHTML = '<p class="friends-empty">No comments yet.</p>';
    return;
  }

  const { data: comments, error } = await sbClient
    .from("profile_comments")
    .select(
      `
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
    `
    )
    .eq("profile_id", profile.id)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to load profile comments:", error.message);
    listEl.innerHTML = '<p class="friends-empty">Could not load comments.</p>';
    return;
  }

  if (!comments || comments.length === 0) {
    listEl.innerHTML = '<p class="friends-empty">No comments yet.</p>';
    return;
  }

  listEl.innerHTML = "";
  comments.forEach(c => {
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
          className: "profile-comment-avatar"
        })
      : Object.assign(document.createElement("div"), {
          textContent: authorName.charAt(0).toUpperCase(),
          className: "profile-comment-avatar"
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
    authorBtn.addEventListener("click", () => deps.navigateToProfile(authorSlug, true));

    const timeSpan = document.createElement("span");
    timeSpan.className = "profile-comment-time";
    timeSpan.textContent = ` · ${new Date(c.created_at).toLocaleDateString()}`;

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

export async function updateCommentsFriendsOnly(enabled) {
  const checked = Boolean(enabled);
  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();
  if (!sbClient || !currentUser) return;

  const { error } = await sbClient
    .from("profiles")
    .update({ comments_friends_only: checked, updated_at: new Date().toISOString() })
    .eq("id", currentUser.id);

  if (error) return;

  const currentProfileData = deps.getUserProfileData();
  if (currentProfileData) {
    deps.setUserProfileData({ ...currentProfileData, comments_friends_only: checked });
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

function attachBannerListeners() {
  document.getElementById("bannerEditTrigger")?.addEventListener("click", e => {
    e.stopPropagation();
    const bannerEl = document.getElementById("profileBanner");
    if (!activeProfileContext.isOwnProfile || !bannerEl) return;
    setBannerAdjustMode(true, bannerEl);
  });

  const bannerAdjustBox = document.getElementById("bannerAdjustBox");
  bannerAdjustBox?.addEventListener("pointerdown", e => {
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

  bannerAdjustBox?.addEventListener("pointermove", e => {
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

  const finishBannerDrag = () => {
    if (!bannerDragStart) return;
    bannerDragStart = null;
    bannerAdjustBox?.classList.remove("is-dragging");
  };

  bannerAdjustBox?.addEventListener("pointerup", finishBannerDrag);
  bannerAdjustBox?.addEventListener("pointercancel", finishBannerDrag);

  document.getElementById("cancelBannerAdjustBtn")?.addEventListener("click", e => {
    e.stopPropagation();
    setBannerAdjustMode(false, document.getElementById("profileBanner"));
  });

  document.getElementById("saveBannerAdjustBtn")?.addEventListener("click", async e => {
    e.stopPropagation();
    const bannerEl = document.getElementById("profileBanner");
    const posString = `${Math.round(bannerDraftPos.x)}% ${Math.round(bannerDraftPos.y)}%`;
    bannerPosState = { ...bannerDraftPos };

    const sbClient = deps.getSbClient();
    const currentUser = deps.getCurrentUser();
    const currentProfileData = deps.getUserProfileData();

    if (currentProfileData) {
      deps.setUserProfileData({ ...currentProfileData, banner_position: posString });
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
        console.warn("Failed to save banner_position:", error.message);
      }
    }

    setBannerAdjustMode(false, bannerEl);
  });
}

function attachProfileAndCommentListeners() {
  document.getElementById("editOwnProfileBtn")?.addEventListener("click", () => {
    deps.onOpenEditModal();
  });

  document.getElementById("profileFollowBtn")?.addEventListener("click", async () => {
    const targetId = activeProfileContext.profile?.id;
    const sbClient = deps.getSbClient();
    const currentUser = deps.getCurrentUser();
    if (!sbClient || !currentUser || !targetId || targetId === currentUser.id) return;

    const followBtn = document.getElementById("profileFollowBtn");
    const isCurrentlyFollowing = deps.getFollowingIds().includes(targetId);
    if (followBtn) followBtn.disabled = true;

    try {
      const { error } = isCurrentlyFollowing
        ? await sbClient
            .from("user_follows")
            .delete()
            .eq("follower_id", currentUser.id)
            .eq("following_id", targetId)
        : await sbClient.from("user_follows").insert({
            follower_id: currentUser.id,
            following_id: targetId
          });

      if (error) {
        console.error("Failed to update follow state:", error);
        return;
      }

      await deps.onAfterFollowChange();
    } finally {
      if (followBtn) followBtn.disabled = false;
    }
  });

  document.getElementById("profileRemoveFriendBtn")?.addEventListener("click", async () => {
    const targetId = activeProfileContext.profile?.id;
    const sbClient = deps.getSbClient();
    const currentUser = deps.getCurrentUser();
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

      await deps.onAfterRemoveFriend();
    } finally {
      if (removeFriendBtn) removeFriendBtn.disabled = false;
    }
  });

  document.getElementById("profileCommentForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const inputEl = document.getElementById("profileCommentInput");
    const hintEl = document.getElementById("profileCommentHint");
    const submitBtn = document.getElementById("postProfileCommentBtn");
    const target = activeProfileContext.profile;
    const sbClient = deps.getSbClient();
    const currentUser = deps.getCurrentUser();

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

  document
    .getElementById("profileCommentsFriendsOnlyToggle")
    ?.addEventListener("change", async e => {
      await updateCommentsFriendsOnly(e.target.checked);
    });

  document.getElementById("commentsFriendsOnlySetting")?.addEventListener("change", async e => {
    await updateCommentsFriendsOnly(e.target.checked);
  });

  document.getElementById("profileCommentInput")?.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      document.getElementById("profileCommentForm")?.requestSubmit();
    }
  });
}

export function initProfileModule(options = {}) {
  deps = { ...deps, ...options };
  attachBannerListeners();
  attachProfileAndCommentListeners();
  initBannerResize(
    () => activeProfileContext.profile?.id || deps.getCurrentUser()?.id || null,
    () => Boolean(activeProfileContext.isOwnProfile)
  );
}
