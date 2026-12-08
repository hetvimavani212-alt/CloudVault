// lib/http-utils.js
const fs = require("fs");
const path = require("path");

const MAX_BODY_BYTES = 120 * 1024 * 1024; // hard socket-level cap (base64 request body); well above the default per-user quota so quota errors surface as clean JSON, not a dropped connection

function readBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch (e) {
    const err = new Error("INVALID_JSON");
    throw err;
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

function serveStatic(publicDir) {
  return function (req, res, urlPath) {
    let rel = urlPath === "/" ? "/index.html" : urlPath;
    const full = path.join(publicDir, rel);
    if (!full.startsWith(publicDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      return false;
    }
    const ext = path.extname(full);
    const data = fs.readFileSync(full);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Content-Length": data.length });
    res.end(data);
    return true;
  };
}

// ---- Tiny router with :param support ----
class Router {
  constructor() {
    this.routes = []; // { method, segments, handler }
  }
  add(method, routePath, handler) {
    const segments = routePath.split("/").filter(Boolean);
    this.routes.push({ method, segments, handler });
  }
  get(p, h) { this.add("GET", p, h); }
  post(p, h) { this.add("POST", p, h); }
  put(p, h) { this.add("PUT", p, h); }
  del(p, h) { this.add("DELETE", p, h); }

  match(method, urlPath) {
    const parts = urlPath.split("/").filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.segments.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const seg = route.segments[i];
        if (seg.startsWith(":")) {
          params[seg.slice(1)] = decodeURIComponent(parts[i]);
        } else if (seg !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { handler: route.handler, params };
    }
    return null;
  }
}

module.exports = { readBody, readJson, sendJson, serveStatic, Router, MAX_BODY_BYTES };
