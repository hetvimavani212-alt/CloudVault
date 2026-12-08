// server.js
// -----------------------------------------------------------------------
// CloudVault — Secure Cloud-Based File and Resource Management System
// Zero-dependency reference implementation (pure Node.js built-ins).
//
// Modules (mirrors the project architecture):
//   - Upload / Storage    -> Member 1   (see routes: /api/files/upload, download)
//   - Sharing/Permissions -> Member 2   (see routes: /api/files/:id/share*)
//   - Auth/Security/Admin -> Member 3   (see routes: /api/auth/*, /api/admin/*)
//   - Activity Logs       -> cross-cutting, logAction() called from all of the above
// -----------------------------------------------------------------------
const http = require("http");
const path = require("path");
const url = require("url");
const crypto = require("crypto");

const db = require("./lib/db");
const authLib = require("./lib/auth");
const { LocalStorageProvider } = require("./lib/storage");
const { readJson, sendJson, serveStatic, Router } = require("./lib/http-utils");

const PORT = process.env.PORT || 4000;
const PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_QUOTA = 50 * 1024 * 1024; // 50 MB per user, demo default
const ADMIN_QUOTA = 500 * 1024 * 1024;

const storage = new LocalStorageProvider();
const router = new Router();
const serveFile = serveStatic(PUBLIC_DIR);

// ---------------------------------------------------------------------
// Bootstrap: seed a default admin account on first run
// ---------------------------------------------------------------------
db.transact((data) => {
  if (data.users.length === 0) {
    const { salt, hash } = authLib.hashPassword("Admin@123");
    data.users.push({
      id: db.nextId(data),
      name: "System Administrator",
      email: "admin@cloudvault.local",
      salt,
      passwordHash: hash,
      role: "admin",
      storageUsed: 0,
      storageQuota: ADMIN_QUOTA,
      createdAt: new Date().toISOString(),
    });
    console.log("Seeded default admin -> admin@cloudvault.local / Admin@123 (change this immediately)");
  }
});

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
function logAction(data, user, action, fileId, details) {
  data.logs.push({
    id: db.nextId(data),
    userId: user ? user.id : null,
    userEmail: user ? user.email : "anonymous",
    action,
    fileId: fileId || null,
    details: details || "",
    timestamp: new Date().toISOString(),
  });
}

function getAuthUser(req, data) {
  const authHeader = req.headers["authorization"] || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return null;
  const payload = authLib.verify(token);
  if (!payload) return null;
  const user = data.users.find((u) => u.id === payload.uid);
  return user || null;
}

function publicUser(u) {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role,
    storageUsed: u.storageUsed, storageQuota: u.storageQuota, createdAt: u.createdAt,
  };
}

function publicFile(f) {
  return {
    id: f.id, ownerId: f.ownerId, ownerEmail: f.ownerEmail, fileName: f.fileName,
    mimeType: f.mimeType, size: f.size, version: f.version, uploadedAt: f.uploadedAt,
  };
}

function activeShareFor(data, fileId, email) {
  const now = Date.now();
  return data.shares.find(
    (s) => s.fileId === fileId && s.sharedWithEmail === email && new Date(s.expiryDate).getTime() > now
  );
}

function requireAuth(handler) {
  return async (req, res, params, query) => {
    const data = db.load();
    const user = getAuthUser(req, data);
    if (!user) return sendJson(res, 401, { error: "Unauthorized. Please log in." });
    return handler(req, res, params, query, user);
  };
}

function requireAdmin(handler) {
  return requireAuth(async (req, res, params, query, user) => {
    if (user.role !== "admin") return sendJson(res, 403, { error: "Admin access required." });
    return handler(req, res, params, query, user);
  });
}

function isEmail(s) {
  return typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

// =======================================================================
// AUTH / SECURITY / ADMIN  (Member 3)
// =======================================================================
router.post("/api/auth/register", async (req, res) => {
  let body;
  try { body = await readJson(req); } catch (e) { return sendJson(res, 400, { error: "Invalid request body." }); }
  const { name, email, password } = body;
  if (!name || !isEmail(email) || !password || password.length < 6) {
    return sendJson(res, 400, { error: "Name, a valid email, and a password of at least 6 characters are required." });
  }
  const result = await db.transact((data) => {
    if (data.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
      return { error: "An account with this email already exists." };
    }
    const { salt, hash } = authLib.hashPassword(password);
    const user = {
      id: db.nextId(data), name, email: email.toLowerCase(), salt, passwordHash: hash,
      role: "user", storageUsed: 0, storageQuota: DEFAULT_QUOTA, createdAt: new Date().toISOString(),
    };
    data.users.push(user);
    logAction(data, user, "REGISTER", null, `New account created`);
    return { user };
  });
  if (result.error) return sendJson(res, 409, { error: result.error });
  return sendJson(res, 201, { message: "Registration successful. Please log in.", user: publicUser(result.user) });
});

router.post("/api/auth/login", async (req, res) => {
  let body;
  try { body = await readJson(req); } catch (e) { return sendJson(res, 400, { error: "Invalid request body." }); }
  const { email, password } = body;
  const result = await db.transact((data) => {
    const user = data.users.find((u) => u.email.toLowerCase() === (email || "").toLowerCase());
    if (!user || !authLib.verifyPassword(password || "", user.salt, user.passwordHash)) {
      logAction(data, null, "LOGIN_FAILED", null, `Attempt for ${email}`);
      return { error: "Invalid email or password." };
    }
    logAction(data, user, "LOGIN", null, "");
    return { user };
  });
  if (result.error) return sendJson(res, 401, { error: result.error });
  const token = authLib.sign({ uid: result.user.id, role: result.user.role });
  return sendJson(res, 200, { token, user: publicUser(result.user) });
});

router.get("/api/me", requireAuth(async (req, res, params, query, user) => {
  return sendJson(res, 200, { user: publicUser(user) });
}));


// ---------------- Forgot Password (Development Mode) ----------------

// Step 1: Generate a six-digit reset code
router.post("/api/auth/forgot-password", async (req, res) => {
  let body;

  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { error: "Invalid request body." });
  }

  const email = (body.email || "").trim().toLowerCase();

  if (!isEmail(email)) {
    return sendJson(res, 400, { error: "Please enter a valid email." });
  }

  const resetCode = crypto.randomInt(100000, 1000000).toString();
  const resetCodeHash = crypto
    .createHash("sha256")
    .update(resetCode)
    .digest("hex");

  const result = await db.transact((data) => {
    const user = data.users.find(
      (u) => u.email.toLowerCase() === email
    );

    if (!user) return { notFound: true };

    user.resetCodeHash = resetCodeHash;
    user.resetCodeExpiresAt = Date.now() + 10 * 60 * 1000;

    return { found: true };
  });

  // Same response whether the account exists or not
  if (result.notFound) {
    return sendJson(res, 200, {
      message: "If the account exists, a reset code has been generated."
    });
  }

  // Development only: code appears in the VS Code Terminal
  console.log("\n========== CLOUDVAULT PASSWORD RESET ==========");
  console.log("Email:", email);
  console.log("Reset Code:", resetCode);
  console.log("Expires in: 10 minutes");
  console.log("===============================================\n");

  return sendJson(res, 200, {
    message: "Reset code generated. Check the VS Code Terminal."
  });
});


// Step 2: Verify the code and update the password
router.post("/api/auth/reset-password", async (req, res) => {
  let body;

  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { error: "Invalid request body." });
  }

  const email = (body.email || "").trim().toLowerCase();
  const resetCode = String(body.resetCode || "").trim();
  const newPassword = body.newPassword || "";

  if (!isEmail(email) || !/^\d{6}$/.test(resetCode)) {
    return sendJson(res, 400, {
      error: "Please enter a valid email and six-digit reset code."
    });
  }

  if (typeof newPassword !== "string" || newPassword.length < 6) {
    return sendJson(res, 400, {
      error: "Password must contain at least 6 characters."
    });
  }

  const result = await db.transact((data) => {
    const user = data.users.find(
      (u) => u.email.toLowerCase() === email
    );

    if (!user || !user.resetCodeHash || !user.resetCodeExpiresAt) {
      return { error: "Invalid or expired reset code." };
    }

    if (Date.now() > user.resetCodeExpiresAt) {
      delete user.resetCodeHash;
      delete user.resetCodeExpiresAt;
      return { error: "Reset code has expired. Request a new one." };
    }

    const submittedHash = crypto
      .createHash("sha256")
      .update(resetCode)
      .digest("hex");

    const submittedBuffer = Buffer.from(submittedHash, "hex");
    const storedBuffer = Buffer.from(user.resetCodeHash, "hex");

    if (
      submittedBuffer.length !== storedBuffer.length ||
      !crypto.timingSafeEqual(submittedBuffer, storedBuffer)
    ) {
      return { error: "Invalid or expired reset code." };
    }

    // Use the same password hashing method as registration
    const { salt, hash } = authLib.hashPassword(newPassword);

    user.salt = salt;
    user.passwordHash = hash;

    // Make the reset code single-use
    delete user.resetCodeHash;
    delete user.resetCodeExpiresAt;

    logAction(data, user, "PASSWORD_RESET", null, "Password reset completed");

    return { success: true };
  });

  if (result.error) {
    return sendJson(res, 400, { error: result.error });
  }

  return sendJson(res, 200, {
    message: "Password reset successful. Please log in with your new password."
  });
});


router.post("/api/auth/logout", requireAuth(async (req, res, params, query, user) => {
  await db.transact((data) => { logAction(data, user, "LOGOUT", null, ""); });
  return sendJson(res, 200, { message: "Logged out." });
}));

// ---- Admin ----
router.get("/api/admin/users", requireAdmin(async (req, res) => {
  const data = db.load();
  return sendJson(res, 200, { users: data.users.map(publicUser) });
}));

router.get("/api/admin/logs", requireAdmin(async (req, res) => {
  const data = db.load();
  const logs = [...data.logs].reverse().slice(0, 300);
  return sendJson(res, 200, { logs });
}));

router.get("/api/admin/stats", requireAdmin(async (req, res) => {
  const data = db.load();
  const totalStorage = data.users.reduce((sum, u) => sum + (u.storageUsed || 0), 0);
  return sendJson(res, 200, {
    totalUsers: data.users.length,
    totalFiles: data.files.length,
    totalShares: data.shares.filter((s) => new Date(s.expiryDate).getTime() > Date.now()).length,
    totalStorageBytes: totalStorage,
    totalLogEntries: data.logs.length,
  });
}));

router.del("/api/admin/users/:id", requireAdmin(async (req, res, params, query, admin) => {
  const result = await db.transact((data) => {
    const target = data.users.find((u) => u.id === params.id);
    if (!target) return { error: "User not found." };
    if (target.id === admin.id) return { error: "You cannot delete your own admin account." };
    data.users = data.users.filter((u) => u.id !== params.id);
    const theirFiles = data.files.filter((f) => f.ownerId === params.id);
    theirFiles.forEach((f) => { try { storage.delete(f.storagePath); } catch (e) {} });
    data.files = data.files.filter((f) => f.ownerId !== params.id);
    logAction(data, admin, "ADMIN_DELETE_USER", null, `Removed user ${target.email}`);
    return { ok: true };
  });
  if (result.error) return sendJson(res, 400, { error: result.error });
  return sendJson(res, 200, { message: "User removed." });
}));

// =======================================================================
// UPLOAD / STORAGE  (Member 1)
// File bytes travel as base64 JSON — see README for why (zero-dependency
// design goal: no multipart parser / no external body-parser library).
// =======================================================================
router.post("/api/files/upload", requireAuth(async (req, res, params, query, user) => {
  let body;
  try { body = await readJson(req); } catch (e) {
    if (e.message === "PAYLOAD_TOO_LARGE") return sendJson(res, 413, { error: "File too large for this demo server." });
    return sendJson(res, 400, { error: "Invalid request body." });
  }
  const { fileName, mimeType, dataBase64 } = body;
  if (!fileName || !dataBase64) return sendJson(res, 400, { error: "fileName and dataBase64 are required." });

  let buffer;
  try { buffer = Buffer.from(dataBase64, "base64"); } catch (e) { return sendJson(res, 400, { error: "Invalid file data." }); }

  const result = await db.transact((data) => {
    const fresh = data.users.find((u) => u.id === user.id);
    if (fresh.storageUsed + buffer.length > fresh.storageQuota) {
      return { error: `Storage quota exceeded. Used ${fresh.storageUsed} of ${fresh.storageQuota} bytes.` };
    }
    const key = storage.save(user.id, fileName, buffer);
    const existingVersion = data.files.filter((f) => f.ownerId === user.id && f.fileName === fileName).length;
    const file = {
      id: db.nextId(data), ownerId: user.id, ownerEmail: user.email, fileName,
      mimeType: mimeType || "application/octet-stream", size: buffer.length,
      storagePath: key, version: existingVersion + 1, uploadedAt: new Date().toISOString(),
    };
    data.files.push(file);
    fresh.storageUsed += buffer.length;
    logAction(data, user, "UPLOAD", file.id, `${fileName} (${buffer.length} bytes)`);
    return { file };
  });
  if (result.error) return sendJson(res, 413, { error: result.error });
  return sendJson(res, 201, { file: publicFile(result.file) });
}));

router.get("/api/files", requireAuth(async (req, res, params, query, user) => {
  const data = db.load();
  const own = data.files.filter((f) => f.ownerId === user.id);
  const shared = data.files.filter((f) => activeShareFor(data, f.id, user.email));
  const sharedOut = own.map((f) => ({
    ...publicFile(f),
    shares: data.shares.filter((s) => s.fileId === f.id && new Date(s.expiryDate).getTime() > Date.now())
      .map((s) => ({ id: s.id, sharedWithEmail: s.sharedWithEmail, accessLevel: s.accessLevel, expiryDate: s.expiryDate })),
  }));
  return sendJson(res, 200, {
    myFiles: sharedOut,
    sharedWithMe: shared.map((f) => {
      const share = activeShareFor(data, f.id, user.email);
      return { ...publicFile(f), accessLevel: share.accessLevel, expiryDate: share.expiryDate };
    }),
  });
}));

function fileAccessLevel(data, file, user) {
  if (file.ownerId === user.id) return "owner";
  const share = activeShareFor(data, file.id, user.email);
  return share ? share.accessLevel : null;
}

router.get("/api/files/:id/download", requireAuth(async (req, res, params, query, user) => {
  const data = db.load();
  const file = data.files.find((f) => f.id === params.id);
  if (!file) return sendJson(res, 404, { error: "File not found." });
  const access = fileAccessLevel(data, file, user);
  if (!access) return sendJson(res, 403, { error: "You do not have permission to access this file." });

  let buffer;
  try { buffer = storage.read(file.storagePath); } catch (e) { return sendJson(res, 500, { error: "File missing from storage backend." }); }

  await db.transact((d) => { logAction(d, user, "DOWNLOAD", file.id, file.fileName); });
  res.writeHead(200, {
    "Content-Type": file.mimeType,
    "Content-Length": buffer.length,
    "Content-Disposition": `attachment; filename="${encodeURIComponent(file.fileName)}"`,
  });
  res.end(buffer);
}));

router.del("/api/files/:id", requireAuth(async (req, res, params, query, user) => {
  const result = await db.transact((data) => {
    const file = data.files.find((f) => f.id === params.id);
    if (!file) return { error: "File not found.", code: 404 };
    if (file.ownerId !== user.id && user.role !== "admin") return { error: "Only the owner can delete this file.", code: 403 };
    try { storage.delete(file.storagePath); } catch (e) {}
    data.files = data.files.filter((f) => f.id !== params.id);
    data.shares = data.shares.filter((s) => s.fileId !== params.id);
    const owner = data.users.find((u) => u.id === file.ownerId);
    if (owner) owner.storageUsed = Math.max(0, owner.storageUsed - file.size);
    logAction(data, user, "DELETE", params.id, file.fileName);
    return { ok: true };
  });
  if (result.error) return sendJson(res, result.code, { error: result.error });
  return sendJson(res, 200, { message: "File deleted." });
}));

// =======================================================================
// SHARING & PERMISSIONS  (Member 2)
// =======================================================================
router.post("/api/files/:id/share", requireAuth(async (req, res, params, query, user) => {
  let body;
  try { body = await readJson(req); } catch (e) { return sendJson(res, 400, { error: "Invalid request body." }); }
  const { email, accessLevel, expiryDays } = body;
  if (!isEmail(email)) return sendJson(res, 400, { error: "A valid recipient email is required." });
  if (!["view", "edit"].includes(accessLevel)) return sendJson(res, 400, { error: "accessLevel must be 'view' or 'edit'." });
  const days = Number(expiryDays) > 0 ? Number(expiryDays) : 7;

  const result = await db.transact((data) => {
    const file = data.files.find((f) => f.id === params.id);
    if (!file) return { error: "File not found.", code: 404 };
    if (file.ownerId !== user.id) return { error: "Only the owner can share this file.", code: 403 };
    if (email.toLowerCase() === user.email.toLowerCase()) return { error: "You cannot share a file with yourself.", code: 400 };
    data.shares = data.shares.filter((s) => !(s.fileId === file.id && s.sharedWithEmail === email.toLowerCase()));
    const share = {
      id: db.nextId(data), fileId: file.id, sharedWithEmail: email.toLowerCase(),
      accessLevel, expiryDate: new Date(Date.now() + days * 86400000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    data.shares.push(share);
    logAction(data, user, "SHARE", file.id, `Shared with ${email} (${accessLevel}, ${days}d)`);
    return { share };
  });
  if (result.error) return sendJson(res, result.code, { error: result.error });
  return sendJson(res, 201, { share: result.share });
}));

router.del("/api/shares/:shareId", requireAuth(async (req, res, params, query, user) => {
  const result = await db.transact((data) => {
    const share = data.shares.find((s) => s.id === params.shareId);
    if (!share) return { error: "Share not found.", code: 404 };
    const file = data.files.find((f) => f.id === share.fileId);
    if (!file || (file.ownerId !== user.id && user.role !== "admin")) return { error: "Not authorised to revoke this share.", code: 403 };
    data.shares = data.shares.filter((s) => s.id !== params.shareId);
    logAction(data, user, "UNSHARE", file.id, `Revoked access for ${share.sharedWithEmail}`);
    return { ok: true };
  });
  if (result.error) return sendJson(res, result.code, { error: result.error });
  return sendJson(res, 200, { message: "Share revoked." });
}));

// =======================================================================
// HTTP SERVER
// =======================================================================
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);

  if (pathname.startsWith("/api/")) {
    const match = router.match(req.method, pathname);
    if (!match) return sendJson(res, 404, { error: "Not found." });
    try {
      await match.handler(req, res, match.params, parsed.query);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: "Internal server error." });
    }
    return;
  }

  if (req.method === "GET" && serveFile(req, res, pathname)) return;
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`CloudVault server running at http://localhost:${PORT}`);
});
