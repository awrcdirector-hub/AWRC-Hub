const express = require("express");
const { createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID, timingSafeEqual } = require("crypto");
const fs = require("fs");
const path = require("path");
const webPush = require("web-push");
const { createDeliveryStore } = require("./notification-delivery");

const app = express();
const port = process.env.PORT || 10000;
const publicDir = __dirname;
const renderDiskStateFile = "/var/data/hub-notifications-state.json";
const stateFile = process.env.HUB_STATE_FILE
  || (fs.existsSync(path.dirname(renderDiskStateFile)) ? renderDiskStateFile : path.join(publicDir, "data", "hub-notifications-state.json"));
const hubBaseUrl = (process.env.HUB_BASE_URL || "https://awrc-hub.onrender.com").replace(/\/$/, "");
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || "";
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || "";
const vapidSubject = process.env.VAPID_SUBJECT || "mailto:admin@awrc.local";
const notifySecret = process.env.HUB_NOTIFY_SECRET || "";
const logbookNotifySecret = process.env.LOGBOOK_NOTIFY_SECRET || "";
const adminRecoveryEmail = "awrcdirector@gmail.com";
const adminCredentialFile = process.env.ADMIN_CREDENTIAL_FILE || "/var/data/hub-admin-credentials.json";
const adminResetFile = process.env.ADMIN_RESET_FILE || "/var/data/hub-admin-reset.json";
const defaultMembers = require("./default-members.json");
const deliveries = createDeliveryStore(path.join(path.dirname(stateFile), ".hub-deliveries.json"), (...args) => webPush.sendNotification(...args));

const allowedOrigins = new Set([
  "https://awrc-hub.onrender.com",
  "https://awrc-logbook.onrender.com",
  "https://awrc-video-library.onrender.com",
  "https://awrc-training-signup.onrender.com",
  "http://localhost:10000",
  "http://localhost:3000",
  "http://localhost:4173",
  "http://localhost:4185",
  "http://localhost:4186",
  "http://localhost:4190",
]);

const appIcons = {
  hub: "/awrc-hub-icon.png",
  logbook: "/logbook-icon-v11.png",
  "video-library": "/video-library-hub-icon.png",
  "training-signup": "/training-signup-icon.png",
};

if (vapidPublicKey && vapidPrivateKey) {
  webPush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}

app.use(express.json({ limit: "256kb" }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Hub-Notify-Secret,X-Admin-Password");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.use(
  express.static(publicDir, {
    extensions: ["html"],
  }),
);

app.get('/api/admin/notification-deliveries', (req, res) => {
  if (!adminAuthorised(req)) return res.status(401).json({ error: 'Admin login required' });
  res.setHeader('Cache-Control', 'no-store');
  try { res.json({ history: deliveries.history() }); }
  catch { res.status(503).json({ error: 'Delivery history is unavailable' }); }
});

app.post('/api/notifications/ack', (req, res) => {
  try {
    if (!deliveries.acknowledge(req.body || {})) return res.status(400).json({ error: 'Invalid acknowledgement' });
    res.json({ ok: true });
  } catch { res.status(503).json({ error: 'Acknowledgement storage unavailable' }); }
});

function requiredEnv(name) {
  const value = (process.env[name] || "").trim();
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return {
    hash: pbkdf2Sync(password, salt, 210000, 32, "sha256").toString("hex"),
    salt,
  };
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ""));
  const rightBuffer = Buffer.from(String(right || ""));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function readAdminCredentials() {
  try {
    const parsed = JSON.parse(fs.readFileSync(adminCredentialFile, "utf8"));
    if (parsed.passwordHash && parsed.passwordSalt) return parsed;
  } catch (_error) {}

  return {
    passwordHash: requiredEnv("ADMIN_PASSWORD_HASH"),
    passwordSalt: requiredEnv("ADMIN_PASSWORD_SALT"),
  };
}

function verifyAdminPassword(password) {
  const credential = readAdminCredentials();
  const { hash } = hashPassword(password, credential.passwordSalt);
  return safeEqual(hash, credential.passwordHash);
}

function issueAdminToken() {
  const expires = Date.now() + 1000 * 60 * 60 * 12;
  const payload = `${expires}`;
  const signature = createHmac("sha256", requiredEnv("ADMIN_SESSION_SECRET")).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

function adminAuthorised(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const [expires, signature] = token.split(".");
  const expiresAt = Number(expires);
  if (!expires || !signature || !Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  const expected = createHmac("sha256", requiredEnv("ADMIN_SESSION_SECRET")).update(expires).digest("hex");
  return safeEqual(signature, expected);
}

function resetTokenHash(token) {
  return createHmac("sha256", requiredEnv("ADMIN_SESSION_SECRET")).update(token).digest("hex");
}

function createPasswordResetLink() {
  const token = randomBytes(32).toString("hex");
  const expiresAt = Date.now() + 1000 * 60 * 30;
  fs.mkdirSync(path.dirname(adminResetFile), { recursive: true });
  fs.writeFileSync(adminResetFile, JSON.stringify({ tokenHash: resetTokenHash(token), expiresAt }, null, 2));
  return `${hubBaseUrl}/reset-password.html?token=${encodeURIComponent(token)}`;
}

async function sendPasswordResetEmail(link) {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  const from = (process.env.PASSWORD_RESET_FROM_EMAIL || "").trim();
  if (!apiKey || !from) {
    throw new Error("Password reset email is not configured. Add RESEND_API_KEY and PASSWORD_RESET_FROM_EMAIL in Render.");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: adminRecoveryEmail,
      subject: "AWRC Hub password reset",
      html: `<p>Use this secure link to reset the AWRC Hub admin password:</p><p><a href="${link}">Reset password</a></p><p>This link expires in 30 minutes.</p>`,
      text: `Use this secure link to reset the AWRC Hub admin password: ${link}\n\nThis link expires in 30 minutes.`,
    }),
  });

  if (!response.ok) {
    throw new Error(`Email service returned ${response.status}.`);
  }
}

function resetAdminPassword(token, nextPassword) {
  let reset;
  try {
    reset = JSON.parse(fs.readFileSync(adminResetFile, "utf8"));
  } catch (_error) {
    return false;
  }
  if (!reset?.tokenHash || !reset?.expiresAt || Date.now() > Number(reset.expiresAt)) return false;
  if (!safeEqual(resetTokenHash(token), reset.tokenHash)) return false;
  if (!String(nextPassword || "").trim() || String(nextPassword).trim().length < 4) {
    throw new Error("Password must be at least 4 characters.");
  }
  const { hash, salt } = hashPassword(String(nextPassword).trim());
  fs.mkdirSync(path.dirname(adminCredentialFile), { recursive: true });
  fs.writeFileSync(adminCredentialFile, JSON.stringify({ passwordHash: hash, passwordSalt: salt }, null, 2));
  try {
    fs.rmSync(adminResetFile, { force: true });
  } catch (_error) {}
  return true;
}

function readState() {
  try {
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = JSON.parse(raw);
    return {
      subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
      members: normaliseMembers(parsed.members),
    };
  } catch (error) {
    // A corrupt/unreadable live file is not an empty roster. Never overwrite it.
    if (error.code !== "ENOENT") throw error;
    return { subscriptions: [], members: normaliseMembers(defaultMembers) };
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const temporary = `${stateFile}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(temporary, stateFile);
}

function stateStorageStatus() {
  const usingPersistentDisk = stateFile.startsWith("/var/data/");
  return {
    stateFile,
    usingPersistentDisk,
    persistentMountExists: fs.existsSync("/var/data"),
    memberCount: readState().members.length,
    subscriptionCount: readState().subscriptions.length,
  };
}

function normaliseName(name) {
  return String(name || "").trim().replace(/\s+/g, " ");
}

function nameKey(name) { return normaliseName(name).toLowerCase(); }

function memberSlug(name) {
  return normaliseName(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function normaliseDate(value) {
  const raw = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

const validRoles = ["Athlete", "Coach", "Admin", "Coxswain"];

function normaliseRoles(value) {
  const rawRoles = Array.isArray(value)
    ? value
    : String(value || "").split(/[,/]/);
  const roles = rawRoles
    .map(normaliseName)
    .flatMap((role) => role === "Coach/Admin" ? ["Coach", "Admin"] : [role])
    .filter((role) => validRoles.includes(role));
  return [...new Set(roles.length ? roles : ["Athlete"])];
}

function hasBodyField(body, key) {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function nonBlankBodyValue(body, keys, fallback = "") {
  for (const key of keys) {
    if (!hasBodyField(body, key)) continue;
    const value = normaliseName(body[key]);
    if (value) return value;
  }
  return fallback;
}

function validBodyDate(body, keys, fallback = "") {
  for (const key of keys) {
    if (!hasBodyField(body, key)) continue;
    const value = normaliseDate(body[key]);
    if (value) return value;
  }
  return fallback;
}

function ageInSeasonYear(dateOfBirth, seasonYear = new Date().getFullYear()) {
  const dob = normaliseDate(dateOfBirth);
  if (!dob) return null;
  const [birthYear] = dob.split("-").map(Number);
  const age = seasonYear - birthYear;
  return age >= 0 && age < 130 ? age : null;
}

function mastersAgeGroup(age) {
  if (age === null || age < 27) return "";
  if (age <= 35) return "Masters A";
  if (age <= 42) return "Masters B";
  if (age <= 49) return "Masters C";
  if (age <= 54) return "Masters D";
  if (age <= 59) return "Masters E";
  if (age <= 64) return "Masters F";
  if (age <= 69) return "Masters G";
  if (age <= 74) return "Masters H";
  if (age <= 79) return "Masters I";
  if (age <= 82) return "Masters J";
  if (age <= 85) return "Masters K";
  if (age <= 88) return "Masters L";
  return "Masters M";
}

function calculatedAgeGroup(profile) {
  const age = ageInSeasonYear(profile.dateOfBirth);
  if (age === null) return profile.ageGroup || "";
  if (age < 23) return `U${age + 1}`;
  if (age < 27) return "Open";
  return mastersAgeGroup(age);
}

function normaliseMemberProfile(member) {
  const source = typeof member === "string" ? { name: member } : member || {};
  const name = normaliseName(source.name);
  if (!name) return null;

  const profile = {
    id: normaliseName(source.id) || memberSlug(name),
    name,
    grade: normaliseName(source.grade),
    gender: normaliseName(source.gender),
    ageGroup: normaliseName(source.ageGroup || source.age),
    dateOfBirth: normaliseDate(source.dateOfBirth || source.dob),
    roles: normaliseRoles(source.roles || source.role),
    active: source.active === false ? false : true,
  };
  return { ...profile, role: profile.roles.join(", "), ageGroup: calculatedAgeGroup(profile) };
}

function normaliseMembers(members) {
  const source = Array.isArray(members) && members.length ? members : defaultMembers;
  const membersByName = new Map();
  source.forEach((member) => {
    const profile = normaliseMemberProfile(member);
    if (!profile) return;
    membersByName.set(profile.name.toLowerCase(), { ...membersByName.get(profile.name.toLowerCase()), ...profile });
  });
  return [...membersByName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function memberNames(members) {
  return normaliseMembers(members).map((member) => member.name);
}

function membersPayload(members) {
  const normalisedMembers = normaliseMembers(members);
  return { members: normalisedMembers, names: normalisedMembers.map((member) => member.name) };
}

function subscriptionKey(item) {
  return item?.subscription?.endpoint || "";
}

function absoluteIcon(appName) {
  const src = appIcons[appName] || appIcons.hub;
  return `${hubBaseUrl}${src}`;
}

function authorised(req) {
  if (!notifySecret) return true;
  const auth = req.headers.authorization || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return bearer === notifySecret || req.headers["x-hub-notify-secret"] === notifySecret;
}

app.get("/api/push/public-key", (_req, res) => {
  res.json({
    publicKey: vapidPublicKey,
    configured: Boolean(vapidPublicKey && vapidPrivateKey),
  });
});

app.get("/api/push/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const userName = normaliseName(req.query.userName);
  const endpoint = normaliseName(req.query.endpoint);
  const state = readState();
  const users = [...new Set(state.subscriptions.map((item) => item.userName).filter(Boolean))].sort();
  const userRegistered = userName
    ? state.subscriptions.some((item) => nameKey(item.userName) === nameKey(userName))
    : null;
  const deviceRegistered = endpoint
    ? state.subscriptions.some((item) => item.subscription?.endpoint === endpoint)
    : null;
  res.json({
    configured: Boolean(vapidPublicKey && vapidPrivateKey),
    subscriptionCount: state.subscriptions.length,
    users,
    userRegistered,
    deviceRegistered,
    registered: Boolean(endpoint && state.subscriptions.some(item => item.subscription?.endpoint === endpoint && nameKey(item.userName) === nameKey(userName))),
  });
});

app.get("/api/members", (_req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  const state = readState();
  res.json(membersPayload(state.members));
});

app.get("/api/storage/status", (_req, res) => {
  res.json(stateStorageStatus());
});

app.get("/api/admin/notification-status", (req, res) => {
  if (!adminAuthorised(req)) {
    res.status(401).json({ error: "Admin login required" });
    return;
  }

  const state = readState();
  const enabledUsers = [...new Set(state.subscriptions.map((item) => normaliseName(item.userName)).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  const enabledSet = new Set(enabledUsers.map((name) => name.toLowerCase()));
  const activeMembers = normaliseMembers(state.members).filter((member) => member.active !== false);
  const missingUsers = activeMembers
    .filter((member) => !enabledSet.has(member.name.toLowerCase()))
    .map((member) => member.name);

  res.json({
    enabledUsers,
    missingUsers,
    enabledCount: enabledUsers.length,
    missingCount: missingUsers.length,
    activeMemberCount: activeMembers.length,
    subscriptionCount: state.subscriptions.length,
  });
});

app.post("/api/admin/login", (req, res) => {
  if (!verifyAdminPassword(req.body.password || "")) {
    res.status(401).json({ error: "Incorrect admin password." });
    return;
  }
  res.json({ token: issueAdminToken() });
});

app.post("/api/admin/forgot-password", async (req, res) => {
  if (normaliseName(req.body.email).toLowerCase() !== adminRecoveryEmail) {
    res.status(403).json({ error: `Password recovery is only available for ${adminRecoveryEmail}.` });
    return;
  }

  try {
    await sendPasswordResetEmail(createPasswordResetLink());
    res.json({ ok: true, message: `Password reset email sent to ${adminRecoveryEmail}.` });
  } catch (error) {
    res.status(500).json({ error: error.message || "Password reset email could not be sent." });
  }
});

app.post("/api/admin/reset-password", (req, res) => {
  try {
    if (!resetAdminPassword(req.body.token || "", req.body.nextPassword || "")) {
      res.status(401).json({ error: "Reset link is invalid or expired." });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message || "Password could not be reset." });
  }
});

app.post("/api/members", (req, res) => {
  if (!adminAuthorised(req)) {
    res.status(401).json({ error: "Admin password required" });
    return;
  }

  const name = normaliseName(req.body.name);
  if (!name) {
    res.status(400).json({ error: "Member name is required" });
    return;
  }

  const state = readState();
  const members = normaliseMembers(state.members);
  const bodyId = normaliseName(req.body.id);
  const existing = members.find((member) => bodyId && member.id === bodyId)
    || members.find((member) => member.name.toLowerCase() === name.toLowerCase());
  const incomingRoles = hasBodyField(req.body, "roles")
    ? req.body.roles
    : hasBodyField(req.body, "role")
      ? req.body.role
      : existing?.roles ?? existing?.role;
  const nextProfile = normaliseMemberProfile({
    ...(existing || {}),
    name,
    grade: nonBlankBodyValue(req.body, ["grade"], existing?.grade),
    gender: nonBlankBodyValue(req.body, ["gender"], existing?.gender),
    ageGroup: nonBlankBodyValue(req.body, ["ageGroup", "age"], existing?.ageGroup),
    dateOfBirth: validBodyDate(req.body, ["dateOfBirth", "dob"], existing?.dateOfBirth),
    roles: incomingRoles,
    active: hasBodyField(req.body, "active") ? req.body.active : existing?.active,
  });
  // A rename of the same roster ID must retain that member's devices.
  if (existing && nameKey(existing.name) !== nameKey(name)) {
    if (members.some(member => member.id !== existing.id && nameKey(member.name) === nameKey(name)) ||
        state.subscriptions.some(item => nameKey(item.userName) === nameKey(name))) {
      return res.status(409).json({ error: "That name already belongs to another registration. Resolve the duplicate before renaming." });
    }
    state.subscriptions = state.subscriptions.map(item => nameKey(item.userName) === nameKey(existing.name)
      ? { ...item, userName: name, updatedAt: new Date().toISOString() } : item);
  }
  const nextMembers = existing
    ? members.map((member) => (member.id === existing.id ? nextProfile : member))
    : [...members, nextProfile];
  state.members = normaliseMembers(nextMembers);
  writeState(state);
  res.json({ ok: true, ...membersPayload(state.members) });
});

app.delete("/api/members", (req, res) => {
  if (!adminAuthorised(req)) {
    res.status(401).json({ error: "Admin password required" });
    return;
  }

  const name = normaliseName(req.body.name);
  if (!name) {
    res.status(400).json({ error: "Member name is required" });
    return;
  }

  const state = readState();
  state.members = normaliseMembers(state.members).filter((member) => member.name.toLowerCase() !== name.toLowerCase());
  state.subscriptions = state.subscriptions.filter((item) => item.userName?.toLowerCase() !== name.toLowerCase());
  writeState(state);
  res.json({ ok: true, ...membersPayload(state.members) });
});

app.post("/api/push/subscribe", (req, res) => {
  const userName = normaliseName(req.body.userName);
  const subscription = req.body.subscription;
  const endpoint = subscription?.endpoint;

  if (!userName || !subscription || typeof endpoint !== "string" || !endpoint) {
    res.status(400).json({ error: "userName and subscription are required" });
    return;
  }

  const state = readState();
  const existing = state.subscriptions.find(item => item.subscription?.endpoint === endpoint);
  if (req.body.restoreOnly === true && !state.members.some(member => member.active !== false && nameKey(member.name) === nameKey(userName))) {
    return res.status(409).json({ error: "This name is not an active Hub member. Choose your current roster name." });
  }
  if (req.body.restoreOnly === true && existing && nameKey(existing.userName) !== nameKey(userName)) {
    return res.status(409).json({ error: "This device is registered to another name. Choose your name and tap Enable to confirm." });
  }
  state.subscriptions = state.subscriptions.filter((item) => {
    const sameEndpoint = item.subscription?.endpoint === endpoint;
    return !sameEndpoint;
  });
  state.subscriptions.push({
    id: existing?.id || randomUUID(),
    userName,
    subscription,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  writeState(state);

  res.json({ ok: true, userName, subscriptionCount: state.subscriptions.length });
});

app.post("/api/notifications/send", async (req, res) => {
  const appName = String(req.body.app || "hub").trim().toLowerCase();
  // This newly centralised path requires a dedicated server-to-server secret.
  // Preserve established Signup and other Hub callers during the migration.
  if (appName === "logbook") {
    if (!logbookNotifySecret) return res.status(503).json({ error: "Logbook notification routing is not configured" });
    if (!safeEqual(req.headers["x-hub-notify-secret"], logbookNotifySecret)) return res.status(401).json({ error: "Not authorised" });
  } else if (!authorised(req)) {
    res.status(401).json({ error: "Not authorised" });
    return;
  }

  if (!vapidPublicKey || !vapidPrivateKey) {
    res.status(503).json({ error: "Hub notifications are not configured" });
    return;
  }

  const recipients = Array.isArray(req.body.recipients)
    ? req.body.recipients.map(normaliseName).filter(Boolean)
    : [normaliseName(req.body.recipient)].filter(Boolean);

  if (!recipients.length) {
    res.status(400).json({ error: "At least one recipient is required" });
    return;
  }

  const recipientSet = new Set(recipients.map(nameKey));
  const state = readState();
  const targets = state.subscriptions.filter(item => item.subscription?.endpoint && recipientSet.has(nameKey(item.userName)))
    .map(item => ({ ...item, userName: recipients.find(name => nameKey(name) === nameKey(item.userName)) }));
  const payload = {
    title: req.body.title || "AWRC Hub",
    body: req.body.body || req.body.message || "Open AWRC Hub for details.",
    url: req.body.url || `${hubBaseUrl}/#`,
    icon: absoluteIcon(appName),
    badge: absoluteIcon(appName),
    tag: req.body.tag || `awrc-${appName}`,
    app: appName,
    requireInteraction: Boolean(req.body.requireInteraction),
  };

  try {
    const legacyKey = appName === 'training-signup' && /^awrc-(training|coach)-/.test(String(req.body.tag || ''))
      ? `legacy:${req.body.tag}:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}` : undefined;
    const result = await deliveries.send({ key: typeof req.body.notificationId === 'string' ? req.body.notificationId.slice(0, 500) : legacyKey,
      payload, recipients: [...new Set(recipients)], targets, ttl: req.body.ttlSeconds });
    if (result.expiredEndpoints.length) {
      const current = readState();
      current.subscriptions = current.subscriptions.filter(item => !result.expiredEndpoints.includes(subscriptionKey(item))
        || !targets.some(target => subscriptionKey(target) === subscriptionKey(item) && target.updatedAt === item.updatedAt));
      writeState(current);
    }
    const { expiredEndpoints, ...publicResult } = result;
    console.log(JSON.stringify({ event: 'notification-provider-result', deliveryId: result.deliveryId, accepted: result.accepted, failed: result.failed, missingRecipients: result.missingRecipients.length, matchedDevices: result.matchedDevices, app: appName }));
    res.status(result.ok ? 200 : 502).json(publicResult);
  } catch (error) {
    res.status(error.statusCode === 409 ? 409 : 503).json({ ok: false, error: error.statusCode === 409 ? error.message : 'Notification storage unavailable; acceptance unconfirmed' });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

if (require.main === module) app.listen(port, () => {
  console.log(`AWRC Hub running on port ${port}`);
});
module.exports = app;
