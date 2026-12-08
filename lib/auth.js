// lib/auth.js
// -----------------------------------------------------------------------
// Password hashing (scrypt, salted) and a minimal signed-token scheme
// (functionally equivalent to a JWT: header.payload.signature, HMAC-SHA256)
// implemented with Node's built-in crypto module only.
// -----------------------------------------------------------------------
const crypto = require("crypto");

// In a real deployment this secret must come from an environment variable
// and never be committed to source control.
const TOKEN_SECRET = process.env.CLOUDVAULT_SECRET || "cloudvault-dev-secret-change-me";
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(expectedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function base64url(input) {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64urlDecode(input) {
  input = input.replace(/-/g, "+").replace(/_/g, "/");
  while (input.length % 4) input += "=";
  return Buffer.from(input, "base64").toString("utf8");
}

function sign(payloadObj) {
  const header = { alg: "HS256", typ: "CVT" }; // CloudVault Token
  const payload = { ...payloadObj, iat: Date.now(), exp: Date.now() + TOKEN_TTL_MS };
  const headerPart = base64url(JSON.stringify(header));
  const payloadPart = base64url(JSON.stringify(payload));
  const signature = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(`${headerPart}.${payloadPart}`)
    .digest("hex");
  return `${headerPart}.${payloadPart}.${signature}`;
}

function verify(token) {
  if (!token || typeof token !== "string" || token.split(".").length !== 3) return null;
  const [headerPart, payloadPart, signature] = token.split(".");
  const expected = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(`${headerPart}.${payloadPart}`)
    .digest("hex");
  const a = Buffer.from(signature, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(base64urlDecode(payloadPart));
  } catch (e) {
    return null;
  }
  if (!payload.exp || Date.now() > payload.exp) return null;
  return payload;
}

module.exports = { hashPassword, verifyPassword, sign, verify };
