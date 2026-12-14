document.getElementById("profileCommentForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const inputEl = document.getElementById("profileCommentInput");
  const hintEl = document.getElementById("profileCommentHint");
  const target = activeProfileContext.profile;

  if (!sbClient || !currentUser || !target || !inputEl) return;
  const body = inputEl.value.trim();
  if (!body) return;

  if (hintEl) hintEl.textContent = "";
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
});

document.getElementById("profileCommentsFriendsOnlyToggle")?.addEventListener("change", async (e) => {
  await updateCommentsFriendsOnly(e.target.checked);
});

document.getElementById("commentsFriendsOnlySetting")?.addEventListener("change", async (e) => {
  await updateCommentsFriendsOnly(e.target.checked);
});
