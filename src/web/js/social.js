let activeSocialTab = "friends";
let socialState = {
  profilesById: {},
  friendships: [],
  followingIds: [],
  followerIds: []
};

let deps = {
  getSbClient: () => null,
  getCurrentUser: () => null,
  navigateToProfile: async (_slug, _pushHistory) => {},
  onCloseFriendsModal: () => {}
};

export function getSocialState() {
  return socialState;
}

export function resetSocialState() {
  socialState = {
    profilesById: {},
    friendships: [],
    followingIds: [],
    followerIds: []
  };
  renderSocialPanels();
}

export function setSocialStatus(msg, isError = false) {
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

export function setSocialTab(tab) {
  activeSocialTab = tab;
  document.getElementById("socialTabFriends")?.classList.toggle("active", tab === "friends");
  document.getElementById("socialTabFollowing")?.classList.toggle("active", tab === "following");
  document.getElementById("socialTabFollowers")?.classList.toggle("active", tab === "followers");

  document.getElementById("socialPanelFriends")?.classList.toggle("hidden", tab !== "friends");
  document.getElementById("socialPanelFollowing")?.classList.toggle("hidden", tab !== "following");
  document.getElementById("socialPanelFollowers")?.classList.toggle("hidden", tab !== "followers");
}

export async function openSocialModal(tab = "friends") {
  setSocialStatus("");
  setSocialTab(tab);
  document.getElementById("friendsModal")?.classList.remove("hidden");
  await refreshSocialData();
}

export async function resolveTargetUserId(rawInput) {
  const trimmed = String(rawInput || "").trim();
  const sbClient = deps.getSbClient();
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

export async function loadProfilesMap(userIds) {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  const sbClient = deps.getSbClient();
  if (!sbClient || uniqueIds.length === 0) return;

  const { data, error } = await sbClient
    .from("profiles")
    .select("id, username, avatar_url")
    .in("id", uniqueIds);

  if (!error && Array.isArray(data)) {
    data.forEach(profile => {
      socialState.profilesById[profile.id] = profile;
    });
  }
}

function getUserLabel(userId) {
  const prof = socialState.profilesById[userId];
  return prof?.username || `${userId.slice(0, 8)}...`;
}

function renderUserLinkButton(userId) {
  const label = getUserLabel(userId);
  const slug = socialState.profilesById[userId]?.username || userId;
  return `<button type="button" class="social-user-link" data-profile-slug="${encodeURIComponent(slug)}">${label}</button>`;
}

export async function refreshSocialData() {
  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();

  if (!sbClient || !currentUser) {
    resetSocialState();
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
  socialState.followingIds = (followingRes.data || []).map(row => row.following_id);
  socialState.followerIds = (followersRes.data || []).map(row => row.follower_id);

  const relatedIds = [
    ...socialState.followingIds,
    ...socialState.followerIds,
    ...socialState.friendships.flatMap(f => [f.requester_id, f.addressee_id])
  ].filter(id => id && id !== uid);

  await loadProfilesMap(relatedIds);
  renderSocialPanels();
}

function renderEmptySocialLists(incomingEl, friendsEl, followingEl, followersEl) {
  incomingEl.innerHTML = '<li class="friends-empty">Sign in to manage friends.</li>';
  friendsEl.innerHTML = '<li class="friends-empty">Sign in to view friends.</li>';
  followingEl.innerHTML = '<li class="friends-empty">Sign in to view following.</li>';
  followersEl.innerHTML = '<li class="friends-empty">Sign in to view followers.</li>';
}

function attachSocialListActions(incomingEl, friendsEl, followingEl, followersEl) {
  const sbClient = deps.getSbClient();
  const currentUser = deps.getCurrentUser();
  const friendsModal = document.getElementById("friendsModal");

  friendsModal?.querySelectorAll(".social-user-link").forEach(linkBtn => {
    linkBtn.addEventListener("click", async () => {
      deps.onCloseFriendsModal();
      await deps.navigateToProfile(linkBtn.dataset.profileSlug, true);
    });
  });

  if (!sbClient || !currentUser) return;

  incomingEl.querySelectorAll(".accept-friend-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      await sbClient
        .from("friendships")
        .update({ status: "accepted", updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id);
      await refreshSocialData();
    });
  });

  incomingEl.querySelectorAll(".decline-friend-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      await sbClient
        .from("friendships")
        .update({ status: "declined", updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id);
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
        await sbClient
          .from("user_follows")
          .delete()
          .match({ follower_id: currentUser.id, following_id: targetId });
      } else {
        await sbClient.from("user_follows").insert({
          follower_id: currentUser.id,
          following_id: targetId
        });
      }
      await refreshSocialData();
    });
  });
}

export function renderSocialPanels() {
  const incomingEl = document.getElementById("incomingRequestsList");
  const friendsEl = document.getElementById("friendsList");
  const followingEl = document.getElementById("followingList");
  const followersEl = document.getElementById("followersList");
  if (!incomingEl || !friendsEl || !followingEl || !followersEl) return;

  const currentUser = deps.getCurrentUser();
  if (!currentUser) {
    renderEmptySocialLists(incomingEl, friendsEl, followingEl, followersEl);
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
        .map(
          targetId =>
            `<li class="friend-item">` +
            `<span>${renderUserLinkButton(targetId)}</span>` +
            `<button type="button" class="btn-secondary unfollow-btn" data-id="${targetId}">Unfollow</button>` +
            `</li>`
        )
        .join("")
    : '<li class="friends-empty">Not following anyone yet.</li>';

  followersEl.innerHTML = socialState.followerIds.length
    ? socialState.followerIds
        .map(followerId => {
          const isFollowingBack = socialState.followingIds.includes(followerId);
          return (
            `<li class="friend-item">` +
            `<span>${renderUserLinkButton(followerId)}</span>` +
            `<button type="button" class="btn-secondary follow-back-btn" data-id="${followerId}">${
              isFollowingBack ? "Following" : "Follow Back"
            }</button>` +
            `</li>`
          );
        })
        .join("")
    : '<li class="friends-empty">No followers yet.</li>';

  attachSocialListActions(incomingEl, friendsEl, followingEl, followersEl);
}

function attachSocialFormListeners() {
  document.getElementById("socialTabFriends")?.addEventListener("click", () => setSocialTab("friends"));
  document
    .getElementById("socialTabFollowing")
    ?.addEventListener("click", () => setSocialTab("following"));
  document
    .getElementById("socialTabFollowers")
    ?.addEventListener("click", () => setSocialTab("followers"));

  document.getElementById("addFriendBtn")?.addEventListener("click", async () => {
    setSocialStatus("");
    const sbClient = deps.getSbClient();
    const currentUser = deps.getCurrentUser();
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
      setSocialStatus(`Could not send friend request: ${error.message}`, true);
      return;
    }

    if (input) input.value = "";
    setSocialStatus("Friend request sent.");
    await refreshSocialData();
  });

  document.getElementById("followUserBtn")?.addEventListener("click", async () => {
    setSocialStatus("");
    const sbClient = deps.getSbClient();
    const currentUser = deps.getCurrentUser();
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
      setSocialStatus(`Could not follow user: ${error.message}`, true);
      return;
    }

    if (input) input.value = "";
    setSocialStatus("Now following user.");
    setSocialTab("following");
    await refreshSocialData();
  });

  document.getElementById("closeFriendsModalBtn")?.addEventListener("click", () => {
    deps.onCloseFriendsModal();
  });
}

export function initSocialModule(options = {}) {
  deps = { ...deps, ...options };
  attachSocialFormListeners();
  renderSocialPanels();
}
