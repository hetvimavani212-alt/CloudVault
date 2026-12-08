// public/app.js
// Vanilla JS SPA — no build step, no framework. Talks to the CloudVault API.
(() => {
  const state = { token: localStorage.getItem("cv_token") || null, user: null, activeShareFileId: null };

  const el = (id) => document.getElementById(id);
  const authScreen = el("authScreen");
  const appScreen = el("appScreen");

  // ---------------- toast ----------------
  let toastTimer;
  function toast(msg, isError = false) {
    const t = el("toast");
    t.textContent = msg;
    t.classList.toggle("error", isError);
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 3200);
  }

  // ---------------- API helper ----------------
  async function api(path, options = {}) {
    const headers = options.headers || {};
    if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
    if (options.body && !options.rawBody) headers["Content-Type"] = "application/json";
    const res = await fetch(path, {
      method: options.method || "GET",
      headers,
      body: options.body ? (options.rawBody ? options.body : JSON.stringify(options.body)) : undefined,
    });
    if (options.raw) return res;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function bytesToMB(n) { return (n / (1024 * 1024)).toFixed(2); }
  function fmtDate(iso) { return new Date(iso).toLocaleString(); }

  // ---------------- Auth screen wiring ----------------
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      el(btn.dataset.tab + "Form").classList.add("active");
    });
  });

  el("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const data = await api("/api/auth/login", {
        method: "POST",
        body: { email: el("loginEmail").value.trim(), password: el("loginPassword").value },
      });
      state.token = data.token;
      localStorage.setItem("cv_token", data.token);
      await bootApp();
    } catch (err) { toast(err.message, true); }
  });

  el("registerForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/auth/register", {
        method: "POST",
        body: { name: el("regName").value.trim(), email: el("regEmail").value.trim(), password: el("regPassword").value },
      });
      toast("Account created — please log in.");
      document.querySelector('.tab-btn[data-tab="login"]').click();
      el("loginEmail").value = el("regEmail").value;
      e.target.reset();
    } catch (err) { toast(err.message, true); }
  });

  el("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/auth/logout", { method: "POST" }); } catch (e) {}
    state.token = null; state.user = null;
    localStorage.removeItem("cv_token");
    appScreen.classList.add("hidden");
    authScreen.classList.remove("hidden");
  });

  // ---------------- Nav ----------------
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
      btn.classList.add("active");
      el("view-" + btn.dataset.view).classList.add("active");
      if (btn.dataset.view === "admin") loadAdmin();
      if (btn.dataset.view === "files" || btn.dataset.view === "shared") loadFiles();
    });
  });

  // ---------------- Upload ----------------
  el("fileInput").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const progress = el("uploadProgress");
    progress.textContent = `Uploading ${file.name}…`;
    progress.classList.remove("hidden");
    try {
      const dataBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      await api("/api/files/upload", {
        method: "POST",
        body: { fileName: file.name, mimeType: file.type || "application/octet-stream", dataBase64 },
      });
      toast(`${file.name} uploaded.`);
      await loadFiles();
      await refreshMe();
    } catch (err) {
      toast(err.message, true);
    } finally {
      progress.classList.add("hidden");
      e.target.value = "";
    }
  });

  // ---------------- Files ----------------
  async function loadFiles() {
    try {
      const data = await api("/api/files");
      renderMyFiles(data.myFiles);
      renderSharedFiles(data.sharedWithMe);
    } catch (err) { toast(err.message, true); }
  }

  function renderMyFiles(files) {
    const body = el("myFilesBody");
    body.innerHTML = "";
    el("myFilesEmpty").classList.toggle("hidden", files.length > 0);
    files.forEach((f) => {
      const tr = document.createElement("tr");
      const shareChips = (f.shares || []).map((s) =>
        `<span class="share-chip">${s.sharedWithEmail} · ${s.accessLevel}<button data-revoke="${s.id}" title="Revoke">✕</button></span>`
      ).join("") || `<span class="file-meta">—</span>`;
      tr.innerHTML = `
        <td class="file-name">${escapeHtml(f.fileName)}</td>
        <td class="file-meta">${bytesToMB(f.size)} MB</td>
        <td class="file-meta">v${f.version}</td>
        <td class="file-meta">${fmtDate(f.uploadedAt)}</td>
        <td>${shareChips}</td>
        <td class="row-actions">
          <button class="btn-link" data-download="${f.id}">Download</button>
          <button class="btn-link" data-share="${f.id}" data-name="${escapeHtml(f.fileName)}">Share</button>
          <button class="btn-danger" data-delete="${f.id}">Delete</button>
        </td>`;
      body.appendChild(tr);
    });
  }

  function renderSharedFiles(files) {
    const body = el("sharedFilesBody");
    body.innerHTML = "";
    el("sharedFilesEmpty").classList.toggle("hidden", files.length > 0);
    files.forEach((f) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="file-name">${escapeHtml(f.fileName)}</td>
        <td class="file-meta">${escapeHtml(f.ownerEmail)}</td>
        <td class="file-meta">${bytesToMB(f.size)} MB</td>
        <td><span class="tag ${f.accessLevel}">${f.accessLevel}</span></td>
        <td class="file-meta">${fmtDate(f.expiryDate)}</td>
        <td class="row-actions"><button class="btn-link" data-download="${f.id}">Download</button></td>`;
      body.appendChild(tr);
    });
  }

  document.body.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.dataset.download) return downloadFile(t.dataset.download);
    if (t.dataset.delete) return deleteFile(t.dataset.delete);
    if (t.dataset.share) return openShareModal(t.dataset.share, t.dataset.name);
    if (t.dataset.revoke) return revokeShare(t.dataset.revoke);
  });

  async function downloadFile(id) {
    try {
      const res = await api(`/api/files/${id}/download`, { raw: true });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error); }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") || "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const name = match ? decodeURIComponent(match[1]) : "download";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err) { toast(err.message, true); }
  }

  async function deleteFile(id) {
    if (!confirm("Delete this file? This cannot be undone.")) return;
    try {
      await api(`/api/files/${id}`, { method: "DELETE" });
      toast("File deleted.");
      await loadFiles();
      await refreshMe();
    } catch (err) { toast(err.message, true); }
  }

  // ---------------- Share modal ----------------
  function openShareModal(fileId, fileName) {
    state.activeShareFileId = fileId;
    el("shareFileName").textContent = fileName;
    el("shareEmail").value = "";
    el("shareExpiry").value = 7;
    el("shareModal").classList.remove("hidden");
    renderExistingShares(fileId);
  }
  el("shareCancel").addEventListener("click", () => el("shareModal").classList.add("hidden"));
  el("shareModal").addEventListener("click", (e) => { if (e.target.id === "shareModal") e.currentTarget.classList.add("hidden"); });

  async function renderExistingShares(fileId) {
    try {
      const data = await api("/api/files");
      const file = data.myFiles.find((f) => f.id === fileId);
      const box = el("existingShares");
      if (!file || !file.shares.length) { box.innerHTML = `<div class="label">Not currently shared with anyone.</div>`; return; }
      box.innerHTML = `<div class="label">Currently shared with</div>` + file.shares.map((s) =>
        `<span class="share-chip">${s.sharedWithEmail} · ${s.accessLevel}<button data-revoke="${s.id}" title="Revoke">✕</button></span>`
      ).join("");
    } catch (e) {}
  }

  el("shareForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api(`/api/files/${state.activeShareFileId}/share`, {
        method: "POST",
        body: {
          email: el("shareEmail").value.trim(),
          accessLevel: el("shareAccessLevel").value,
          expiryDays: Number(el("shareExpiry").value),
        },
      });
      toast("File shared.");
      el("shareEmail").value = "";
      await renderExistingShares(state.activeShareFileId);
      await loadFiles();
    } catch (err) { toast(err.message, true); }
  });

  async function revokeShare(shareId) {
    try {
      await api(`/api/shares/${shareId}`, { method: "DELETE" });
      toast("Access revoked.");
      if (!el("shareModal").classList.contains("hidden")) await renderExistingShares(state.activeShareFileId);
      await loadFiles();
    } catch (err) { toast(err.message, true); }
  }

  // ---------------- Admin ----------------
  async function loadAdmin() {
    try {
      const [stats, users, logs] = await Promise.all([
        api("/api/admin/stats"), api("/api/admin/users"), api("/api/admin/logs"),
      ]);
      el("statGrid").innerHTML = [
        ["Users", stats.totalUsers], ["Files", stats.totalFiles],
        ["Active Shares", stats.totalShares], ["Storage Used", bytesToMB(stats.totalStorageBytes) + " MB"],
      ].map(([label, num]) => `<div class="stat-card"><div class="num">${num}</div><div class="label">${label}</div></div>`).join("");

      el("usersBody").innerHTML = users.users.map((u) => `
        <tr>
          <td>${escapeHtml(u.name)}</td>
          <td class="file-meta">${escapeHtml(u.email)}</td>
          <td><span class="tag ${u.role}">${u.role}</span></td>
          <td class="file-meta">${bytesToMB(u.storageUsed)} / ${bytesToMB(u.storageQuota)} MB</td>
          <td class="row-actions">${u.id === state.user.id ? "" : `<button class="btn-danger" data-deluser="${u.id}">Remove</button>`}</td>
        </tr>`).join("");

      el("logsBody").innerHTML = logs.logs.map((l) => `
        <tr>
          <td class="file-meta">${fmtDate(l.timestamp)}</td>
          <td>${escapeHtml(l.userEmail)}</td>
          <td><span class="tag user">${l.action}</span></td>
          <td class="file-meta">${escapeHtml(l.details || "")}</td>
        </tr>`).join("");
    } catch (err) { toast(err.message, true); }
  }

  document.body.addEventListener("click", async (e) => {
    if (e.target.dataset.deluser) {
      if (!confirm("Remove this user and all their files?")) return;
      try {
        await api(`/api/admin/users/${e.target.dataset.deluser}`, { method: "DELETE" });
        toast("User removed.");
        loadAdmin();
      } catch (err) { toast(err.message, true); }
    }
  });

  // ---------------- Boot ----------------
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function refreshMe() {
    const data = await api("/api/me");
    state.user = data.user;
    el("userEmail").textContent = data.user.email;
    el("quotaText").textContent = `${bytesToMB(data.user.storageUsed)} / ${bytesToMB(data.user.storageQuota)} MB`;
    el("quotaFill").style.width = Math.min(100, (data.user.storageUsed / data.user.storageQuota) * 100) + "%";
    document.querySelectorAll(".admin-only").forEach((n) => n.classList.toggle("hidden", data.user.role !== "admin"));
  }

  async function bootApp() {
    try {
      await refreshMe();
      authScreen.classList.add("hidden");
      appScreen.classList.remove("hidden");
      await loadFiles();
    } catch (err) {
      state.token = null;
      localStorage.removeItem("cv_token");
      authScreen.classList.remove("hidden");
      appScreen.classList.add("hidden");
    }
  }

  if (state.token) bootApp(); else { authScreen.classList.remove("hidden"); }
})();
