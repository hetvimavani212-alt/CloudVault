// lib/storage.js
// -----------------------------------------------------------------------
// StorageProvider abstraction. This is the piece Chapter 2 of the report
// recommends keeping swappable: today it writes to local disk so the app
// runs anywhere with zero setup; in production this same interface would
// be backed by an S3Client / BlobServiceClient / Cloud Storage client
// (see README "Going to real cloud storage").
// -----------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const STORAGE_ROOT = path.join(__dirname, "..", "storage");

class LocalStorageProvider {
  constructor(root = STORAGE_ROOT) {
    this.root = root;
    if (!fs.existsSync(this.root)) fs.mkdirSync(this.root, { recursive: true });
  }

  // Returns a provider-relative key; callers persist this key in the DB.
  save(ownerId, originalName, buffer) {
    const ownerDir = path.join(this.root, String(ownerId));
    if (!fs.existsSync(ownerDir)) fs.mkdirSync(ownerDir, { recursive: true });
    const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const key = `${ownerId}/${Date.now()}_${crypto.randomBytes(4).toString("hex")}_${safeName}`;
    fs.writeFileSync(path.join(this.root, key), buffer);
    return key;
  }

  read(key) {
    const full = path.join(this.root, key);
    if (!full.startsWith(this.root)) throw new Error("Invalid storage key");
    return fs.readFileSync(full);
  }

  delete(key) {
    const full = path.join(this.root, key);
    if (!full.startsWith(this.root)) throw new Error("Invalid storage key");
    if (fs.existsSync(full)) fs.unlinkSync(full);
  }

  exists(key) {
    return fs.existsSync(path.join(this.root, key));
  }
}

module.exports = { LocalStorageProvider, STORAGE_ROOT };
