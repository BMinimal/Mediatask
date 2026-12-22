let settingsDeps = {
  getSbClient: () => null,
  getCurrentUser: () => null,
  getUserProfileData: () => null,
  setUserProfileData: (_data) => {},
  resolveProfileBySlug: async (_slug) => null,
  navigateToProfile: async (_slug, _pushHistory) => {},
  onUpdateCommentsFriendsOnly: async (_enabled) => {},
  onSignOut: async () => {}
};

export function initSettingsModule(options = {}) {
  settingsDeps = { ...settingsDeps, ...options };

  const friendsOnlyToggle = document.getElementById("settingsCommentsFriendsOnlyToggle");
  friendsOnlyToggle?.addEventListener("change", async e => {
    await settingsDeps.onUpdateCommentsFriendsOnly(e.target.checked);
  });

  const signOutBtn = document.getElementById("settingsSignOutBtn");
  signOutBtn?.addEventListener("click", async () => {
    await settingsDeps.onSignOut();
  });
}

export async function renderSettingsPage(slug) {
  const containerEl = document.getElementById("settingsPageView");
  const titleEl = document.getElementById("settingsPageUsername");
  const friendsOnlyToggle = document.getElementById("settingsCommentsFriendsOnlyToggle");
  const statusEl = document.getElementById("settingsAccessStatus");

  if (!containerEl) return;

  const currentUser = settingsDeps.getCurrentUser();
  const targetProfile = await settingsDeps.resolveProfileBySlug(slug);
  const isOwner = Boolean(
    currentUser &&
      targetProfile &&
      currentUser.id === targetProfile.id
  );

  if (!isOwner) {
    if (statusEl) {
      statusEl.textContent = "You can only manage settings for your own signed-in account.";
    }
    await settingsDeps.navigateToProfile(slug, false);
    return;
  }

  const displayName = targetProfile.username || slug;
  if (titleEl) titleEl.textContent = `${displayName} · Settings`;
  if (statusEl) statusEl.textContent = "";

  const profileData = settingsDeps.getUserProfileData() || targetProfile;
  if (friendsOnlyToggle) {
    friendsOnlyToggle.checked = Boolean(profileData?.comments_friends_only);
  }
}
