const HUB_NOTIFY_NAME_KEY = "awrc-hub-notify-name";

let members = [];
let adminToken = "";

const form = document.querySelector("#hubNotifyForm");
const nameInput = document.querySelector("#hubNotifyName");
const memberOptions = document.querySelector("#memberOptions");
const statusText = document.querySelector("#hubNotifyStatus");
const enableButton = document.querySelector("#hubEnableNotifications");
const adminLogin = document.querySelector("#hubAdminLogin");
const adminPasswordInput = document.querySelector("#hubAdminPassword");
const adminResetEmail = document.querySelector("#hubAdminResetEmail");
const adminForgotPasswordButton = document.querySelector("#hubAdminForgotPasswordButton");
const adminTools = document.querySelector("#hubAdminTools");
const adminStatus = document.querySelector("#hubAdminStatus");
const storageStatus = document.querySelector("#hubStorageStatus");
const memberAddForm = document.querySelector("#hubMemberAddForm");
const memberAddName = document.querySelector("#hubMemberAddName");
const memberAddGrade = document.querySelector("#hubMemberAddGrade");
const memberAddGender = document.querySelector("#hubMemberAddGender");
const memberAddDateOfBirth = document.querySelector("#hubMemberAddDateOfBirth");
const memberAddRole = document.querySelector("#hubMemberAddRole");
const memberRemoveForm = document.querySelector("#hubMemberRemoveForm");
const memberRemoveName = document.querySelector("#hubMemberRemoveName");
const rosterBody = document.querySelector("#hubRosterBody");
const rosterSearch = document.querySelector("#hubRosterSearch");
const birthdayBanner = document.querySelector("#birthdayBanner");
const roleOptions = ["Athlete", "Coach", "Admin", "Coxswain"];

function savedNotificationName() {
  return localStorage.getItem(HUB_NOTIFY_NAME_KEY) || "";
}

if (nameInput) {
  nameInput.value = savedNotificationName();
}

function setEnabledButton(userName) {
  if (!enableButton) return;
  enableButton.textContent = userName ? "Renew" : "Enable";
  enableButton.dataset.enabled = userName ? "true" : "false";
  enableButton.setAttribute("aria-label", userName ? `Renew notifications for ${userName}` : "Enable notifications");
}

setEnabledButton("");

function syncEnabledButtonToName() {
  const selectedName = registeredName(nameInput?.value);
  const savedName = savedNotificationName();
  const stillEnabled = selectedName && savedName && selectedName.toLowerCase() === savedName.toLowerCase();
  if (!stillEnabled) setEnabledButton("");
}

function setStatus(message, kind = "neutral") {
  if (!statusText) return;
  statusText.textContent = message;
  statusText.dataset.kind = kind;
}

function setAdminStatus(message, kind = "neutral") {
  if (!adminStatus) return;
  adminStatus.textContent = message;
  adminStatus.dataset.kind = kind;
}

function setStorageStatus(message, kind = "neutral") {
  if (!storageStatus) return;
  storageStatus.textContent = message;
  storageStatus.dataset.kind = kind;
}

function normaliseName(name) {
  return String(name || "").trim().replace(/\s+/g, " ");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function normaliseMember(member) {
  const source = typeof member === "string" ? { name: member } : member || {};
  const name = normaliseName(source.name);
  if (!name) return null;
  const roles = normaliseRoles(source.roles || source.role);

  return {
    id: normaliseName(source.id) || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
    name,
    grade: normaliseName(source.grade),
    gender: normaliseName(source.gender),
    ageGroup: normaliseName(source.ageGroup || source.age),
    dateOfBirth: normaliseName(source.dateOfBirth || source.dob),
    roles,
    role: roles.join(", "),
    active: source.active === false ? false : true,
  };
}

function normaliseRoles(value) {
  const rawRoles = Array.isArray(value)
    ? value
    : String(value || "").split(/[,/]/);
  const roles = rawRoles
    .map(normaliseName)
    .flatMap((role) => role === "Coach/Admin" ? ["Coach", "Admin"] : [role])
    .filter((role) => roleOptions.includes(role));
  return [...new Set(roles.length ? roles : ["Athlete"])];
}

function normaliseMemberList(nextMembers) {
  return (Array.isArray(nextMembers) ? nextMembers : [])
    .map(normaliseMember)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function memberNames() {
  return members.map((member) => member.name);
}

function renderMembers() {
  if (!memberOptions) return;
  memberOptions.innerHTML = memberNames().map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
  renderBirthdayBanner();
  renderRoster();
}

function dateParts(dateText) {
  const match = String(dateText || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function birthdayItems() {
  const today = new Date();
  const month = today.getMonth() + 1;
  const day = today.getDate();
  const year = today.getFullYear();

  return members
    .filter((member) => member.active !== false)
    .map((member) => ({ member, dob: dateParts(member.dateOfBirth) }))
    .filter(({ dob }) => dob && dob.month === month && dob.day === day)
    .map(({ member, dob }) => ({
      name: member.name,
      age: year - dob.year,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function birthdayMessage(item) {
  if (item.age >= 0 && item.age <= 21) {
    return `Happy Birthday, ${item.name} - ${item.age} today!`;
  }
  return `Happy Birthday, ${item.name}!`;
}

function renderBirthdayBanner() {
  if (!birthdayBanner) return;
  const birthdays = birthdayItems();
  if (!birthdays.length) {
    birthdayBanner.hidden = true;
    birthdayBanner.innerHTML = "";
    return;
  }

  birthdayBanner.hidden = false;
  birthdayBanner.innerHTML = birthdays.map((item) => `<p><span aria-hidden="true">🎉</span> ${escapeHtml(birthdayMessage(item))} <span aria-hidden="true">🎉</span></p>`).join("");
}

function memberGaps(member) {
  return [
    member.grade ? "" : "grade",
    member.gender ? "" : "gender",
    member.dateOfBirth ? "" : "DOB",
    member.roles?.length ? "" : "role",
  ].filter(Boolean);
}

function rosterRow(member) {
  const gaps = memberGaps(member);
  const missingText = gaps.length ? `Missing ${gaps.join(", ")}` : "Complete";
  return `
    <tr data-member-id="${escapeHtml(member.id)}">
      <td><input data-field="name" value="${escapeHtml(member.name)}" /></td>
      <td><input data-field="grade" value="${escapeHtml(member.grade)}" placeholder="Ability grade" /></td>
      <td>
        <select data-field="gender">
          ${["", "Female", "Male", "Other"].map((gender) => (
            `<option value="${escapeHtml(gender)}"${member.gender === gender ? " selected" : ""}>${escapeHtml(gender || "Select")}</option>`
          )).join("")}
        </select>
      </td>
      <td><input data-field="dateOfBirth" type="date" value="${escapeHtml(member.dateOfBirth)}" /></td>
      <td><span class="age-group">${escapeHtml(member.ageGroup || "Set DOB")}</span></td>
      <td>
        <div class="role-checkboxes" data-field="roles">
          ${roleOptions.map((role) => (
            `<label><input type="checkbox" value="${escapeHtml(role)}"${member.roles.includes(role) ? " checked" : ""} /> ${escapeHtml(role)}</label>`
          )).join("")}
        </div>
      </td>
      <td>
        <select data-field="active">
          <option value="true"${member.active ? " selected" : ""}>Active</option>
          <option value="false"${member.active ? "" : " selected"}>Inactive</option>
        </select>
        <small class="${gaps.length ? "missing" : "complete"}">${escapeHtml(missingText)}</small>
      </td>
      <td class="roster-actions">
        <button class="roster-save" data-roster-save="${escapeHtml(member.id)}" type="button">Save</button>
        <button class="roster-delete" data-roster-delete="${escapeHtml(member.name)}" type="button">Delete</button>
      </td>
    </tr>
  `;
}

function renderRoster() {
  if (!rosterBody) return;
  const search = normaliseName(rosterSearch?.value).toLowerCase();
  const visibleMembers = search
    ? members.filter((member) => [member.name, member.grade, member.gender, member.ageGroup, member.role].join(" ").toLowerCase().includes(search))
    : members;

  rosterBody.innerHTML = visibleMembers.map(rosterRow).join("");
}

async function loadMembers() {
  try {
    const response = await fetch("/api/members", { cache: "no-store" });
    if (!response.ok) throw new Error("Member list could not be loaded.");
    const data = await response.json();
    members = normaliseMemberList(data.members || data.names);
    renderMembers();
    await verifySavedNotificationStatus();
  } catch (error) {
    setStatus(error.message || "Member list could not be loaded.", "error");
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = `${base64String}${padding}`.replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
}

async function getPublicKey() {
  const response = await fetch("/api/push/public-key", { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Could not load notification key.");
  const data = await response.json();
  if (!data.configured || !data.publicKey) {
    throw new Error("Hub notifications need VAPID keys on Render first.");
  }
  return data.publicKey;
}

async function currentPushSubscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  return subscription || null;
}

async function savePushSubscription(userName, subscription, restoreOnly = false) {
  const response = await fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userName, subscription, restoreOnly }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Could not save this device.");
  }
}

function subscriptionMatchesKey(subscription, publicKey) {
  const actual = subscription?.options?.applicationServerKey;
  if (!actual) return true; // Some browsers do not expose it.
  const expected = urlBase64ToUint8Array(publicKey);
  const bytes = new Uint8Array(actual);
  return bytes.length === expected.length && bytes.every((byte, i) => byte === expected[i]);
}

let checkingSavedRegistration = false;

async function verifySavedNotificationStatus() {
  if (checkingSavedRegistration || enableButton?.disabled) return;
  const savedName = registeredName(savedNotificationName());
  if (!savedName) {
    setEnabledButton("");
    return;
  }

  checkingSavedRegistration = true;
  // Do not overwrite a different name the user is currently choosing.
  if (normaliseName(nameInput.value).toLowerCase() !== normaliseName(savedName).toLowerCase()) {
    checkingSavedRegistration = false;
    return;
  }
  try {
    if (!("Notification" in window) || Notification.permission !== 'granted') throw new Error('Notifications are not allowed');
    const subscription = await currentPushSubscription();
    const endpoint = subscription?.endpoint;
    if (!endpoint) {
      setEnabledButton('');
      setStatus('Enable notifications on this device to receive Training Signup and Logbook alerts.', 'error');
      return;
    }
    if (!subscriptionMatchesKey(subscription, await getPublicKey())) {
      setEnabledButton("");
      setStatus("The push key has changed. Tap Enable to renew this device.", "error");
      return;
    }
    const params = new URLSearchParams({ userName: savedName });
    if (endpoint) params.set("endpoint", endpoint);
    const response = await fetch(`/api/push/status?${params.toString()}`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("Could not check notification status.");
    const data = await response.json();
    if (!data.registered && !data.deviceRegistered) {
      if (!members.some(member => member.name === savedName && member.active !== false)) { setEnabledButton(""); setStatus("This roster profile is inactive. Contact your coach.", "error"); return; }
      // Re-register only a previously saved identity and an existing browser
      // subscription. Never take over a device assigned to someone else.
      if (registeredName(nameInput.value) !== savedName || savedNotificationName() !== savedName || enableButton?.disabled) return;
      await savePushSubscription(savedName, subscription, true);
    } else if (!data.registered) {
      setEnabledButton("");
      setStatus("This device has a different registration. Confirm your name and tap Enable.", "error");
      return;
    }
    if (registeredName(nameInput.value) === savedName && savedNotificationName() === savedName) {
      setEnabledButton(savedName);
      setStatus(`${savedName} is set up for Hub notifications on this device.`, "success");
      return;
    }
    setEnabledButton("");
    setStatus(`${savedName} needs notifications enabled again on this device.`, "error");
  } catch (error) {
    setEnabledButton("");
    setStatus(error.message || "Could not verify notifications. Tap Enable to retry.", "error");
  } finally {
    checkingSavedRegistration = false;
  }
}

function registeredName(input) {
  const userName = normaliseName(input);
  return members.find((member) => member.name.toLowerCase() === userName.toLowerCase())?.name || "";
}

async function enableHubNotifications(event) {
  event.preventDefault();

  const userName = registeredName(nameInput?.value);
  if (!userName) {
    setStatus("Choose a name from the member list first.", "error");
    nameInput?.focus();
    return;
  }

  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    setStatus("This browser does not support web push notifications.", "error");
    return;
  }

  enableButton.disabled = true;
  setStatus("Setting up notifications...", "neutral");

  try {
    const publicKey = await getPublicKey();
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setStatus("Notifications were not allowed on this device.", "error");
      return;
    }

    await navigator.serviceWorker.register("/service-worker.js");
    const registration = await navigator.serviceWorker.ready;
    if (!registration.active) {
      throw new Error("Notifications are not ready yet. Refresh the Hub and try once more.");
    }
    let existing = await registration.pushManager.getSubscription();
    if (existing) {
      // An explicit Enable/Renew tap may be needed even when a browser still
      // reports an endpoint the push provider has already rejected.
      await existing.unsubscribe();
      existing = null;
    }
    const subscription = existing || await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });

    await savePushSubscription(userName, subscription);

    nameInput.value = userName;
    localStorage.setItem(HUB_NOTIFY_NAME_KEY, userName);
    setEnabledButton(userName);
    setStatus(`${userName} is set up for Hub notifications on this device.`, "success");
  } catch (error) {
    setStatus(error.message || "Hub notifications could not be set up.", "error");
  } finally {
    enableButton.disabled = false;
  }
}

function adminHeaders() {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${adminToken}`,
  };
}

async function unlockAdmin(event) {
  event.preventDefault();
  const password = adminPasswordInput?.value || "";
  if (!password) {
    setAdminStatus("Enter the admin password.", "error");
    return;
  }

  const response = await fetch("/api/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setAdminStatus(data.error || "Incorrect admin password.", "error");
    return;
  }

  adminToken = data.token || "";
  if (adminPasswordInput) adminPasswordInput.value = "";
  adminTools.hidden = false;
  setAdminStatus("Admin tools unlocked.", "success");
  void loadStorageStatus();
}

async function sendPasswordResetEmail() {
  const response = await fetch("/api/admin/forgot-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: adminResetEmail?.value || "",
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setAdminStatus(data.error || "Reset email could not be sent.", "error");
    return;
  }

  setAdminStatus(data.message || "Password reset email sent.", "success");
}

async function loadStorageStatus() {
  try {
    const response = await fetch("/api/storage/status", { cache: "no-store" });
    if (!response.ok) throw new Error("Storage status could not be checked.");
    const status = await response.json();
    if (status.usingPersistentDisk) {
      setStorageStatus(`Persistent storage active. ${status.memberCount} profiles saved.`, "success");
      return;
    }
    setStorageStatus("Profile changes are not using persistent storage yet. Attach a Render disk at /var/data before relying on updates.", "error");
  } catch (error) {
    setStorageStatus(error.message || "Storage status could not be checked.", "error");
  }
}

async function addMember(event) {
  event.preventDefault();
  const name = normaliseName(memberAddName?.value);
  if (!name) {
    setAdminStatus("Enter a member name to add.", "error");
    return;
  }

  const response = await fetch("/api/members", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({
      name,
      grade: memberAddGrade?.value || "",
      gender: memberAddGender?.value || "",
      dateOfBirth: memberAddDateOfBirth?.value || "",
      roles: [...(memberAddRole?.querySelectorAll("input:checked") || [])].map((option) => option.value),
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setAdminStatus(data.error || "Member could not be added.", "error");
    return;
  }
  members = normaliseMemberList(data.members || data.names || members);
  renderMembers();
  memberAddForm?.reset();
  setAdminStatus(`${name} added to the Hub register.`, "success");
}

async function removeMember(event) {
  event.preventDefault();
  const name = registeredName(memberRemoveName?.value);
  if (!name) {
    setAdminStatus("Choose a member from the list to remove.", "error");
    return;
  }

  const response = await fetch("/api/members", {
    method: "DELETE",
    headers: adminHeaders(),
    body: JSON.stringify({ name }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setAdminStatus(data.error || "Member could not be removed.", "error");
    return;
  }
  members = normaliseMemberList(data.members || data.names || members);
  renderMembers();
  memberRemoveName.value = "";
  setAdminStatus(`${name} removed from the Hub register.`, "success");
}

async function saveRosterRow(button) {
  const row = button.closest("tr");
  if (!row) return;
  const originalId = button.dataset.rosterSave;
  const existing = members.find((member) => member.id === originalId);
  const fields = Object.fromEntries(
    [...row.querySelectorAll("[data-field]:not([multiple])")].map((field) => [field.dataset.field, field.value])
  );
  fields.roles = [...row.querySelectorAll("[data-field='roles'] input:checked")].map((option) => option.value);
  const name = normaliseName(fields.name);
  if (!name) {
    setAdminStatus("Roster row needs a name before saving.", "error");
    return;
  }

  button.disabled = true;
  const response = await fetch("/api/members", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({
      id: existing?.id || originalId,
      name,
      grade: fields.grade || "",
      gender: fields.gender || "",
      dateOfBirth: fields.dateOfBirth || "",
      roles: fields.roles,
      active: fields.active !== "false",
    }),
  });
  const data = await response.json().catch(() => ({}));
  button.disabled = false;
  if (!response.ok) {
    setAdminStatus(data.error || "Roster row could not be saved.", "error");
    return;
  }
  members = normaliseMemberList(data.members || data.names || members);
  renderMembers();
  setAdminStatus(`${name} saved in the Hub register.`, "success");
}

async function deleteRosterRow(button) {
  const name = normaliseName(button.dataset.rosterDelete);
  if (!name) return;
  if (!window.confirm(`Delete ${name} from the Hub register?`)) return;

  button.disabled = true;
  const response = await fetch("/api/members", {
    method: "DELETE",
    headers: adminHeaders(),
    body: JSON.stringify({ name }),
  });
  const data = await response.json().catch(() => ({}));
  button.disabled = false;
  if (!response.ok) {
    setAdminStatus(data.error || "Member could not be deleted.", "error");
    return;
  }
  members = normaliseMemberList(data.members || data.names || members);
  renderMembers();
  setAdminStatus(`${name} deleted from the Hub register.`, "success");
}

form?.addEventListener("submit", enableHubNotifications);
nameInput?.addEventListener("input", syncEnabledButtonToName);
nameInput?.addEventListener("change", syncEnabledButtonToName);
adminLogin?.addEventListener("submit", unlockAdmin);
adminForgotPasswordButton?.addEventListener("click", sendPasswordResetEmail);
memberAddForm?.addEventListener("submit", addMember);
memberRemoveForm?.addEventListener("submit", removeMember);
rosterSearch?.addEventListener("input", renderRoster);
rosterBody?.addEventListener("click", (event) => {
  const saveButton = event.target.closest("[data-roster-save]");
  if (saveButton) void saveRosterRow(saveButton);
  const deleteButton = event.target.closest("[data-roster-delete]");
  if (deleteButton) void deleteRosterRow(deleteButton);
});
window.addEventListener("focus", () => { void verifySavedNotificationStatus(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void verifySavedNotificationStatus();
});
if (location.hash === "#notifications" || location.hash === "#hubNotifyForm") {
  const panel = document.querySelector(".notify-panel");
  if (panel) panel.open = true;
}
void loadMembers();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' }).then(async registration => {
    await registration.update();
    registration.active?.postMessage({ type: 'flush-notification-acks' });
  }).catch(() => undefined);
}
