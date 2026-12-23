const SECTION_TITLES = {
  "account-profile": "Account · Profile Details",
  "account-privacy": "Account · Privacy",
  "interface-display": "Interface · Display",
  "preferences-ratings": "Preferences · Ratings & Sources"
};

let settingsDeps = {
  getSbClient: () => null,
  getCurrentUser: () => null,
  getUserProfileData: () => null,
  setUserProfileData: _data => {},
  resolveProfileBySlug: async _slug => null,
  navigateToProfile: async (_slug, _pushHistory) => {},
  onUpdateCommentsFriendsOnly: async _enabled => {},
  onOpenEditProfile: () => {},
  onChangeTheme: _theme => {},
  onChangeDefaultSource: _source => {},
  onChangeCompactOverview: _enabled => {},
  onDeactivateAccount: async () => {},
  onSignOut: async () => {}
};

function setActiveSection(sectionId) {
  const titleEl = document.getElementById("settingsPageTitle");
  if (titleEl && SECTION_TITLES[sectionId]) {
    titleEl.textContent = SECTION_TITLES[sectionId];
  }

  document.querySelectorAll(".settings-sub-item").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.section === sectionId);
  });

  document.querySelectorAll("[data-section-panel]").forEach(panel => {
    panel.classList.toggle("hidden", panel.dataset.sectionPanel !== sectionId);
  });
}

export function initSettingsModule(options = {}) {
  settingsDeps = { ...settingsDeps, ...options };

  function syncThemeToggleUI(theme) {
  const isLight = theme === "light";
  const btn = document.getElementById("settingsThemeToggleBtn");
  const img = document.getElementById("settingsThemeToggleImg");
  const hint = document.getElementById("settingsThemeHint");

  if (btn) btn.setAttribute("aria-pressed", String(isLight));
    if (img) {
      img.src = isLight ? "assets/light-mode-toggle.png" : "assets/dark-mode-toggle.png";
      img.alt = isLight ? "Light mode" : "Dark mode";
    }
    if (hint) {
      hint.textContent = isLight
        ? "Currently using light mode."
        : "Currently using dark mode.";
    }
  }

  document.querySelectorAll(".settings-nav-toggle").forEach(toggle => {
    toggle.addEventListener("click", () => {
      const group = toggle.dataset.group;
      const panel = document.querySelector(`[data-group-panel="${group}"]`);
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!expanded));
      panel?.classList.toggle("hidden", expanded);
    });
  });

  document.querySelectorAll(".settings-sub-item").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.section) setActiveSection(btn.dataset.section);
    });
  });

  document.getElementById("settingsOpenEditProfileBtn")?.addEventListener("click", () => {
    settingsDeps.onOpenEditProfile();
  });

  document.getElementById("settingsCommentsFriendsOnlyToggle")?.addEventListener("change", async e => {
    await settingsDeps.onUpdateCommentsFriendsOnly(e.target.checked);
  });

  document.getElementById("settingsCompactOverviewToggle")?.addEventListener("change", e => {
    settingsDeps.onChangeCompactOverview(e.target.checked);
  });

  document.getElementById("settingsDefaultSourceSelect")?.addEventListener("change", e => {
    settingsDeps.onChangeDefaultSource(e.target.value);
  });

  document.getElementById("settingsDeactivateBtn")?.addEventListener("click", async () => {
    const confirmed = window.confirm(
      "Deactivate your account? You can decide how deactivation is handled before deleting any data."
    );
    if (confirmed) {
      await settingsDeps.onDeactivateAccount();
    }
  });

  document.getElementById("settingsThemeToggleBtn")?.addEventListener("click", () => {
    const isCurrentlyLight = document.body.classList.contains("light-mode");
    const nextTheme = isCurrentlyLight ? "dark" : "light";
    syncThemeToggleUI(nextTheme);
    settingsDeps.onChangeTheme(nextTheme);
  });

  document.getElementById("settingsSignOutBtn")?.addEventListener("click", async () => {
    await settingsDeps.onSignOut();
  });
}

export async function renderSettingsPage(slug) {
  const containerEl = document.getElementById("settingsView");
  const subtitleEl = document.getElementById("settingsPageSubtitle");
  const statusEl = document.getElementById("settingsAccessStatus");
  const usernamePreview = document.getElementById("settingsUsernamePreview");
  const emailPreview = document.getElementById("settingsEmailPreview");
  const friendsOnlyToggle = document.getElementById("settingsCommentsFriendsOnlyToggle");
  const compactToggle = document.getElementById("settingsCompactOverviewToggle");
  const sourceSelect = document.getElementById("settingsDefaultSourceSelect");

  if (!containerEl) return;

  const currentUser = settingsDeps.getCurrentUser();
  const targetProfile = await settingsDeps.resolveProfileBySlug(slug);
  const isOwner = Boolean(currentUser && targetProfile && currentUser.id === targetProfile.id);

  if (!isOwner) {
  await settingsDeps.navigateToProfile(slug, false);
  return;
}

  const profileData = settingsDeps.getUserProfileData() || targetProfile;
  const displayName = profileData.username || slug;

  if (subtitleEl) subtitleEl.textContent = `Manage settings for ${displayName}`;
  if (statusEl) statusEl.textContent = "";
  if (usernamePreview) usernamePreview.textContent = displayName;
  if (emailPreview) emailPreview.textContent = currentUser.email || "—";
  if (friendsOnlyToggle) friendsOnlyToggle.checked = Boolean(profileData.comments_friends_only);

  try {
    const appSettings = JSON.parse(localStorage.getItem("mediatask_settings") || "{}");
    if (compactToggle) compactToggle.checked = Boolean(appSettings.compactOverviews);
    if (sourceSelect && appSettings.defaultSource) sourceSelect.value = appSettings.defaultSource;
    syncThemeToggleUI(appSettings.theme === "light" ? "light" : "dark");
  } catch (_e) {}

  setActiveSection("account-profile");
}
