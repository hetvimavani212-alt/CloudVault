# CloudVault

**Secure Cloud-Based File and Resource Management System**
MCA Semester III — Research Work / Project

CloudVault is a working reference implementation of the system described in
the accompanying research report. It is intentionally built with **zero
external dependencies** — only Node.js built-in modules — so it runs
anywhere with a single command, with nothing to `npm install`.

---

## 1. Quick start

Requirements: Node.js 16 or later (nothing else).

```bash
cd cloudvault-app
node server.js
```

Then open **http://localhost:4000** in a browser.

A default administrator account is created automatically on first run:

| Email | Password |
|---|---|
| `admin@cloudvault.local` | `Admin@123` |

**Change or remove this account before using the app for anything real.**

To reset the app to a blank state, stop the server and delete the `data/`
and `storage/` folders (they are recreated automatically).

---

## 2. What's implemented

This maps directly to the four modules in the project brief:

| Module | Where | What it does |
|---|---|---|
| **Upload / Storage** | `server.js` (`/api/files/upload`, `/api/files/:id/download`), `lib/storage.js` | Uploads are base64-encoded client-side, stored on disk under `storage/<userId>/…`, versioned by filename, tracked against a per-user storage quota (50 MB default). |
| **Sharing & Permissions** | `server.js` (`/api/files/:id/share`, `/api/shares/:id`) | Owners share a file with another registered user's email at `view` or `edit` access, with an expiry date. Shares can be revoked at any time. |
| **Access Control** | `lib/auth.js`, `requireAuth` / `requireAdmin` middleware | Registration with salted+hashed passwords (`scrypt`), signed session tokens (HMAC-SHA256, JWT-equivalent), and role-based checks (`user` / `admin`) on every route. |
| **Activity Logs** | `logAction()` in `server.js`, `/api/admin/logs` | Every register, login, upload, download, share, unshare, and delete is written to an append-only log, visible to admins. |

The **Admin dashboard** (visible only to `role: admin`) shows live stats,
the full user list, and the activity log.

---

## 3. Architecture at a glance

```
Browser (public/index.html, app.js)
        │  fetch() + Bearer token
        ▼
server.js  ── tiny router ──▶  /api/auth/*     (lib/auth.js)
                              ▶  /api/files/*    (lib/storage.js)
                              ▶  /api/shares/*
                              ▶  /api/admin/*
        │
        ▼
lib/db.js  →  data/db.json        (users, files, shares, activity logs)
lib/storage.js → storage/<userId>/<file>   (the "cloud bucket", local disk today)
```

This mirrors the CloudVault architecture from the research report: Upload,
Storage and Sharing modules all pass through the Access Control layer, and
every operation is written to Activity Logs.

---

## 4. Design choices worth knowing about

- **No multipart parser.** Files travel as base64 inside a JSON body
  (`{ fileName, mimeType, dataBase64 }`). This keeps the server dependency-free
  at the cost of ~33% payload overhead — fine for a course project, not for
  production-scale uploads.
- **JSON file instead of a real database.** `lib/db.js` is a single module;
  swapping it for MongoDB/PostgreSQL only requires rewriting that one file,
  everything else calls it through the same functions.
- **Local disk instead of a real cloud bucket.** `lib/storage.js` defines a
  small `save/read/delete/exists` interface. See below for how to point it
  at real cloud storage.
- **Hand-rolled signed tokens instead of a JWT library.** `lib/auth.js`
  implements the same `header.payload.signature` (HMAC-SHA256) scheme a JWT
  library would, using only Node's `crypto` module.

---

## 5. Going to real cloud storage (recommended next step)

To match the "cloud" half of the report with real infrastructure, replace
`lib/storage.js` with a provider backed by an SDK, keeping the same method
names (`save`, `read`, `delete`, `exists`) so `server.js` doesn't change:

```js
// lib/storage.js (S3 version — requires `npm install @aws-sdk/client-s3`)
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const s3 = new S3Client({ region: process.env.AWS_REGION });

class S3StorageProvider {
  async save(ownerId, originalName, buffer) {
    const key = `${ownerId}/${Date.now()}_${originalName}`;
    await s3.send(new PutObjectCommand({
      Bucket: process.env.BUCKET_NAME, Key: key, Body: buffer, ServerSideEncryption: "AES256",
    }));
    return key;
  }
  async read(key) {
    const obj = await s3.send(new GetObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: key }));
    return Buffer.concat(await obj.Body.toArray());
  }
  async delete(key) {
    await s3.send(new DeleteObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: key }));
  }
}
module.exports = { LocalStorageProvider: S3StorageProvider };
```

(`server.js` currently calls storage methods synchronously; switching
providers this way means adding `await` at each call site.)

---

## 6. Suggested demo script (for a viva / presentation)

1. Register two users (e.g. `alice@example.com`, `bob@example.com`).
2. Log in as Alice, upload a file, note the storage-quota bar move.
3. Share the file with Bob at "View only" for a short expiry.
4. Log in as Bob (different browser/incognito), see it under **Shared With
   Me**, download it.
5. Log back in as Alice, revoke the share; show Bob can no longer access it.
6. Log in as the admin account, open **Admin**, show live stats, the user
   list, and the full activity log (register/login/upload/share/download
   events all recorded).

---

## 7. Known limitations (see report Chapter 9 for the full list)

- Single-process JSON "database" — fine for a demo/course project, not for
  concurrent production traffic.
- No email verification or password-reset flow.
- No offline sync or client-side encryption yet (listed as future scope).
