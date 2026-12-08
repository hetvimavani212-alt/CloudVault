
// CloudVault SQLite Database
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const DATA_DIR = path.join(__dirname, "..", "data");
const JSON_FILE = path.join(DATA_DIR, "db.json");

const DATABASE_DIR = path.join(__dirname, "..", "database");
const DB_FILE = path.join(DATABASE_DIR, "cloudvault.db");

// Create required folders
if (!fs.existsSync(DATABASE_DIR)) {
  fs.mkdirSync(DATABASE_DIR, { recursive: true });
}

// Connect to SQLite
const sqlite = new Database(DB_FILE);

sqlite.pragma("journal_mode = WAL");

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT,
    email TEXT,
    salt TEXT,
    password_hash TEXT,
    role TEXT,
    storage_used INTEGER DEFAULT 0,
    storage_quota INTEGER DEFAULT 0,
    created_at TEXT,
    reset_code_hash TEXT,
    reset_code_expires_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    owner_id TEXT,
    owner_email TEXT,
    file_name TEXT,
    mime_type TEXT,
    size INTEGER,
    storage_path TEXT,
    version INTEGER,
    uploaded_at TEXT
  );

  CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    file_id TEXT,
    shared_with_email TEXT,
    access_level TEXT,
    expiry_date TEXT,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    user_email TEXT,
    action TEXT,
    file_id TEXT,
    details TEXT,
    timestamp TEXT
  );

  CREATE TABLE IF NOT EXISTS metadata (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
  CREATE INDEX IF NOT EXISTS idx_files_owner ON files(owner_id);
  CREATE INDEX IF NOT EXISTS idx_shares_file ON shares(file_id);
  CREATE INDEX IF NOT EXISTS idx_shares_email ON shares(shared_with_email);
  CREATE INDEX IF NOT EXISTS idx_logs_user ON logs(user_id);
`);

function replaceData(data) {
  const update = sqlite.transaction(() => {
    sqlite.exec(`
      DELETE FROM shares;
      DELETE FROM files;
      DELETE FROM logs;
      DELETE FROM users;
    `);

    const insertUser = sqlite.prepare(`
      INSERT INTO users VALUES (
        @id, @name, @email, @salt, @password_hash,
        @role, @storage_used, @storage_quota, @created_at,
        @reset_code_hash, @reset_code_expires_at
      )
    `);

    const insertFile = sqlite.prepare(`
      INSERT INTO files VALUES (
        @id, @owner_id, @owner_email, @file_name,
        @mime_type, @size, @storage_path, @version, @uploaded_at
      )
    `);

    const insertShare = sqlite.prepare(`
      INSERT INTO shares VALUES (
        @id, @file_id, @shared_with_email,
        @access_level, @expiry_date, @created_at
      )
    `);

    const insertLog = sqlite.prepare(`
      INSERT INTO logs VALUES (
        @id, @user_id, @user_email, @action,
        @file_id, @details, @timestamp
      )
    `);

    for (const u of data.users) {
      insertUser.run({
        id: u.id,
        name: u.name,
        email: u.email,
        salt: u.salt,
        password_hash: u.passwordHash,
        role: u.role,
        storage_used: u.storageUsed || 0,
        storage_quota: u.storageQuota || 0,
        created_at: u.createdAt,
        reset_code_hash: u.resetCodeHash || null,
        reset_code_expires_at: u.resetCodeExpiresAt || null
      });
    }

    for (const f of data.files) {
      insertFile.run({
        id: f.id,
        owner_id: f.ownerId,
        owner_email: f.ownerEmail || null,
        file_name: f.fileName,
        mime_type: f.mimeType,
        size: f.size,
        storage_path: f.storagePath,
        version: f.version,
        uploaded_at: f.uploadedAt
      });
    }

    for (const s of data.shares) {
      insertShare.run({
        id: s.id,
        file_id: s.fileId,
        shared_with_email: s.sharedWithEmail,
        access_level: s.accessLevel,
        expiry_date: s.expiryDate,
        created_at: s.createdAt
      });
    }

    for (const l of data.logs) {
      insertLog.run({
        id: l.id,
        user_id: l.userId || null,
        user_email: l.userEmail,
        action: l.action,
        file_id: l.fileId || null,
        details: l.details || "",
        timestamp: l.timestamp
      });
    }

    sqlite.prepare(`
      INSERT OR REPLACE INTO metadata (key, value)
      VALUES ('sequence', ?)
    `).run(String(data.seq || 1));
  });

  update();
}

// Migrate existing JSON data only once
function migrateJson() {
  const migrated = sqlite.prepare(`
    SELECT value FROM metadata WHERE key = 'migration_complete'
  `).get();

  if (migrated) return;

  if (fs.existsSync(JSON_FILE)) {
    const jsonData = JSON.parse(fs.readFileSync(JSON_FILE, "utf8"));

    replaceData({
      users: jsonData.users || [],
      files: jsonData.files || [],
      shares: jsonData.shares || [],
      logs: jsonData.logs || [],
      seq: jsonData.seq || 1
    });

    console.log("Existing JSON data migrated to SQLite.");
  }

  sqlite.prepare(`
    INSERT OR REPLACE INTO metadata (key, value)
    VALUES ('migration_complete', 'yes')
  `).run();
}

migrateJson();

// Read all database records
function load() {
  const users = sqlite.prepare("SELECT * FROM users").all().map(u => ({
    id: u.id,
    name: u.name,
    email: u.email,
    salt: u.salt,
    passwordHash: u.password_hash,
    role: u.role,
    storageUsed: u.storage_used,
    storageQuota: u.storage_quota,
    createdAt: u.created_at,
    ...(u.reset_code_hash ? { resetCodeHash: u.reset_code_hash } : {}),
    ...(u.reset_code_expires_at
      ? { resetCodeExpiresAt: u.reset_code_expires_at }
      : {})
  }));

  const files = sqlite.prepare("SELECT * FROM files").all().map(f => ({
    id: f.id,
    ownerId: f.owner_id,
    ownerEmail: f.owner_email,
    fileName: f.file_name,
    mimeType: f.mime_type,
    size: f.size,
    storagePath: f.storage_path,
    version: f.version,
    uploadedAt: f.uploaded_at
  }));

  const shares = sqlite.prepare("SELECT * FROM shares").all().map(s => ({
    id: s.id,
    fileId: s.file_id,
    sharedWithEmail: s.shared_with_email,
    accessLevel: s.access_level,
    expiryDate: s.expiry_date,
    createdAt: s.created_at
  }));

  const logs = sqlite.prepare("SELECT * FROM logs").all().map(l => ({
    id: l.id,
    userId: l.user_id,
    userEmail: l.user_email,
    action: l.action,
    fileId: l.file_id,
    details: l.details,
    timestamp: l.timestamp
  }));

  const sequence = sqlite.prepare(`
    SELECT value FROM metadata WHERE key = 'sequence'
  `).get();

  return {
    users,
    files,
    shares,
    logs,
    sessions: {},
    seq: sequence ? Number(sequence.value) : 1
  };
}

// Save all changes inside a SQLite transaction
function transact(fn) {
  const operation = sqlite.transaction(() => {
    const data = load();
    const result = fn(data);
    replaceData(data);
    return result;
  });

  
  return operation();
}

function save(data) {
  replaceData(data);
}

function nextId(data) {
  const id = data.seq;
  data.seq += 1;
  return String(id);
}

module.exports = {
  load,
  save,
  transact,
  nextId,
  DATA_DIR,
  DB_FILE
};
