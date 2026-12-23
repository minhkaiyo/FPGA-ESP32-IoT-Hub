/**
 * ota.js — Điều khiển ESP32 OTA Hub qua Firebase Realtime Database & GitHub Releases.
 * Dùng Fetch API thuần, hỗ trợ polling 2.5s, nhiều ESP32 Master và 3 chế độ OTA.
 */

const DEFAULT_RTDB_URL = "https://esp32-5e620-default-rtdb.asia-southeast1.firebasedatabase.app";
const DEFAULT_BASE_PATH = "ota_hub";
const DEFAULT_DEVICE_ID = "esp32-hub-01";
const DEFAULT_GITHUB_REPO = "minhkaiyo/esp-ota-firmware";
const POLL_INTERVAL_MS = 2500;
const STORAGE_KEY = "esp32_ota_hub_config_v1";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const state = {
  pollingTimer: null,
  isPolling: false,
  action: "flash_esp8266",
  devices: [],
  releasesAssets: [],
  lastStatusKey: ""
};

const els = {
  statusDot: $("#statusDot"),
  statusText: $("#statusText"),
  statusSubtext: $("#statusSubtext"),
  pollingPill: $("#pollingPill"),

  firebaseForm: $("#firebaseForm"),
  rtdbUrl: $("#rtdbUrl"),
  basePath: $("#basePath"),
  deviceId: $("#deviceId"),
  authToken: $("#authToken"),
  connectBtn: $("#connectBtn"),
  stopPollingBtn: $("#stopPollingBtn"),
  scanDevicesBtn: $("#scanDevicesBtn"),
  scanDevicesInlineBtn: $("#scanDevicesInlineBtn"),
  refreshStatusBtn: $("#refreshStatusBtn"),
  deviceChipList: $("#deviceChipList"),
  connectAlert: $("#connectAlert"),

  metricState: $("#metricState"),
  metricMasterFw: $("#metricMasterFw"),
  metricTargetFw: $("#metricTargetFw"),
  metricNet: $("#metricNet"),
  localIpLink: $("#localIpLink"),

  lastUpdatePill: $("#lastUpdatePill"),
  progressPercentText: $("#progressPercentText"),
  progressCmdText: $("#progressCmdText"),
  progressTrack: $("#progressTrack"),
  progressBar: $("#progressBar"),
  progressMessage: $("#progressMessage"),

  targetActionPill: $("#targetActionPill"),
  modeSegments: $$("#ota-flash .segment"),
  githubRepo: $("#githubRepo"),
  fetchReleasesBtn: $("#fetchReleasesBtn"),
  releaseAssetSelect: $("#releaseAssetSelect"),
  firmwareUrl: $("#firmwareUrl"),
  firmwareVersion: $("#firmwareVersion"),
  flashAddress: $("#flashAddress"),
  quickOffsetBtns: $$("[data-quick-offset]"),
  sendFlashBtn: $("#sendFlashBtn"),
  resetTargetBtn: $("#resetTargetBtn"),
  checkGithubBtn: $("#checkGithubBtn"),
  flashAlert: $("#flashAlert"),

  logConsole: $("#logConsole"),
  clearLogBtn: $("#clearLogBtn"),
  navItems: $$(".sidebar .nav-item")
};

function nowTime() {
  return new Date().toLocaleTimeString("vi-VN", { hour12: false });
}

function appendLog(level, message) {
  const line = `[${nowTime()}] [${level}] ${message}`;
  const existing = els.logConsole.textContent ? els.logConsole.textContent.split("\n") : [];
  existing.push(line);
  if (existing.length > 250) {
    existing.splice(0, existing.length - 250);
  }
  els.logConsole.textContent = existing.join("\n");
  els.logConsole.scrollTop = els.logConsole.scrollHeight;
}

function showAlert(el, type, message) {
  if (!message) {
    el.className = "ota-alert hidden";
    el.textContent = "";
    return;
  }
  el.className = `ota-alert ${type}`;
  el.textContent = message;
}

function normalizeRtdbUrl(raw) {
  return (raw || "").trim().replace(/\/+$/, "");
}

function normalizeSegment(raw) {
  return (raw || "").trim().replace(/^\/+|\/+$/g, "");
}

function getConfig() {
  return {
    rtdbUrl: normalizeRtdbUrl(els.rtdbUrl.value),
    basePath: normalizeSegment(els.basePath.value) || DEFAULT_BASE_PATH,
    deviceId: normalizeSegment(els.deviceId.value) || DEFAULT_DEVICE_ID,
    authToken: (els.authToken.value || "").trim(),
    githubRepo: (els.githubRepo.value || "").trim() || DEFAULT_GITHUB_REPO,
    action: state.action
  };
}

function saveConfig() {
  const cfg = getConfig();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch (err) {
    appendLog("WARN", `Không thể lưu localStorage: ${err.message}`);
  }
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const cfg = JSON.parse(raw);
    if (cfg.rtdbUrl) els.rtdbUrl.value = cfg.rtdbUrl;
    if (cfg.basePath) els.basePath.value = cfg.basePath;
    if (cfg.deviceId) els.deviceId.value = cfg.deviceId;
    if (cfg.authToken) els.authToken.value = cfg.authToken;
    if (cfg.githubRepo) els.githubRepo.value = cfg.githubRepo;
    if (cfg.action) setTargetMode(cfg.action, false);
  } catch (err) {
    appendLog("WARN", `Dữ liệu localStorage không hợp lệ, dùng cấu hình mặc định.`);
  }
}

function buildFirebaseUrl(path, queryParams = {}) {
  const cfg = getConfig();
  if (!cfg.rtdbUrl) {
    throw new Error("Thiếu Firebase RTDB URL.");
  }
  const cleanPath = normalizeSegment(path);
  const url = new URL(`${cfg.rtdbUrl}/${cleanPath}.json`);
  if (cfg.authToken) {
    url.searchParams.set("auth", cfg.authToken);
  }
  for (const [k, v] of Object.entries(queryParams)) {
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

function explainFetchError(err, response, context) {
  if (response) {
    if (response.status === 401 || response.status === 403) {
      return `${context}: Bị từ chối quyền truy cập (${response.status}). Kiểm tra Firebase Rules hoặc nhập Auth Token hợp lệ.`;
    }
    if (response.status === 404) {
      return `${context}: Không tìm thấy đường dẫn trên máy chủ (404). Kiểm tra lại RTDB URL / Base Path / Repo.`;
    }
    return `${context}: Máy chủ trả về lỗi HTTP ${response.status}.`;
  }
  if (err && err.name === "TypeError") {
    return `${context}: Lỗi mạng hoặc bị chặn CORS. Kiểm tra URL HTTPS, kết nối Internet hoặc cấu hình RTDB.`;
  }
  return `${context}: ${err?.message || "Lỗi không xác định"}`;
}

function updateSidebarStatus(mode, title, subtitle) {
  els.statusDot.classList.remove("online", "offline");
  if (mode === "online") {
    els.statusDot.classList.add("online");
  } else if (mode === "offline") {
    els.statusDot.classList.add("offline");
  }
  els.statusText.textContent = title;
  els.statusSubtext.textContent = subtitle;
}

function formatHeap(bytes) {
  if (typeof bytes !== "number" || Number.isNaN(bytes) || bytes <= 0) return null;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatTimestamp(ts) {
  if (!ts) return "Vừa cập nhật";
  // Hỗ trợ cả epoch giây (10 số) lẫn mili-giây (13 số) hoặc chuỗi ISO
  if (typeof ts === "number") {
    const ms = ts < 1e12 ? ts * 1000 : ts;
    return new Date(ms).toLocaleTimeString("vi-VN", { hour12: false });
  }
  const parsed = Date.parse(ts);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toLocaleTimeString("vi-VN", { hour12: false });
  }
  return String(ts);
}

function renderStatus(data) {
  const cfg = getConfig();

  if (!data || typeof data !== "object") {
    updateSidebarStatus("offline", "Chưa có status", `Device: ${cfg.deviceId}`);
    els.metricState.textContent = "Offline · no data";
    els.metricMasterFw.textContent = "--";
    els.metricTargetFw.textContent = "--";
    els.metricNet.textContent = "--";
    els.localIpLink.hidden = true;
    els.lastUpdatePill.textContent = "Chưa có dữ liệu";
    els.progressPercentText.textContent = "0%";
    els.progressCmdText.textContent = "cmd_id: --";
    els.progressBar.style.width = "0%";
    els.progressBar.className = "ota-progress-bar";
    els.progressTrack.setAttribute("aria-valuenow", "0");
    els.progressMessage.textContent = `Chưa thấy node ${cfg.basePath}/${cfg.deviceId}/status trên Firebase.`;
    return;
  }

  const rawState = data.state || data.status || "idle";
  const onlineFlag = data.online !== false;
  const statusLabel = onlineFlag ? "Online" : "Offline";

  updateSidebarStatus(
    onlineFlag ? "online" : "offline",
    `${statusLabel} (${rawState})`,
    `Device: ${cfg.deviceId}`
  );

  els.metricState.textContent = `${statusLabel} · ${rawState}`;

  const masterFw = data.esp32_version || data.esp32_ver || data.master_fw || data.esp32_fw || data.fw_version || "--";
  els.metricMasterFw.textContent = masterFw;

  const targetFw = data.target_version || data.target_ver || data.target_fw || "--";
  const targetChip = data.target_chip || data.chip || "";
  els.metricTargetFw.textContent = targetChip ? `${targetFw} · ${targetChip}` : targetFw;

  const localIp = data.local_ip || data.ip || "";
  const rssi = data.rssi !== undefined && data.rssi !== null ? `${data.rssi} dBm` : "";
  const heap = formatHeap(data.free_heap ?? data.heap);
  const netParts = [localIp || "--", rssi, heap].filter(Boolean);
  els.metricNet.textContent = netParts.join(" · ");

  if (localIp && /^\d{1,3}(\.\d{1,3}){3}$/.test(localIp)) {
    els.localIpLink.href = `http://${localIp}/`;
    els.localIpLink.textContent = `Mở http://${localIp}/ ↗`;
    els.localIpLink.hidden = false;
  } else {
    els.localIpLink.hidden = true;
  }

  const progress = Math.max(0, Math.min(100, Number(data.progress ?? 0) || 0));
  els.progressPercentText.textContent = `${progress}%`;
  els.progressCmdText.textContent = `cmd_id: ${data.cmd_id || "--"}`;
  els.progressBar.style.width = `${progress}%`;
  els.progressTrack.setAttribute("aria-valuenow", String(progress));

  els.progressBar.className = "ota-progress-bar";
  const lowerState = String(rawState).toLowerCase();
  if (lowerState.includes("error") || lowerState.includes("fail")) {
    els.progressBar.classList.add("error");
  } else if (progress >= 100 || lowerState === "done" || lowerState === "success") {
    els.progressBar.classList.add("done");
  }

  els.progressMessage.textContent = data.message || data.msg || `Trạng thái hiện tại: ${rawState}`;
  const uptimeVal = data.uptime_sec ?? data.uptime_s;
  if (data.updated_at || data.ts || data.timestamp) {
    els.lastUpdatePill.textContent = `Cập nhật: ${formatTimestamp(data.updated_at || data.ts || data.timestamp)}`;
  } else if (uptimeVal !== undefined && uptimeVal !== null) {
    els.lastUpdatePill.textContent = `Uptime: ${uptimeVal}s`;
  } else {
    els.lastUpdatePill.textContent = "Cập nhật: Vừa cập nhật";
  }

  // Ghi log khi trạng thái hoặc tiến độ thay đổi để tránh spam log mỗi 2.5s
  const summaryKey = `${onlineFlag}|${rawState}|${progress}|${data.cmd_id || ""}|${data.message || ""}`;
  if (summaryKey !== state.lastStatusKey) {
    state.lastStatusKey = summaryKey;
    appendLog("STATUS", `${cfg.deviceId} -> ${statusLabel} / ${rawState} (${progress}%) ${data.message ? "- " + data.message : ""}`);
  }
}

async function fetchStatusOnce(manual = false) {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(`${cfg.basePath}/${cfg.deviceId}/status`);
  } catch (err) {
    showAlert(els.connectAlert, "error", err.message);
    stopPolling();
    return false;
  }

  try {
    const res = await fetch(url, { method: "GET", cache: "no-store" });
    if (!res.ok) {
      const msg = explainFetchError(null, res, "Đọc status Firebase");
      showAlert(els.connectAlert, "error", msg);
      if (manual) appendLog("ERROR", msg);
      updateSidebarStatus("offline", `Lỗi HTTP ${res.status}`, `Device: ${cfg.deviceId}`);
      return false;
    }
    const data = await res.json();
    showAlert(els.connectAlert, "", "");
    renderStatus(data);
    if (manual) {
      appendLog("INFO", `Đã làm mới trạng thái của ${cfg.deviceId}.`);
    }
    return true;
  } catch (err) {
    const msg = explainFetchError(err, null, "Đọc status Firebase");
    showAlert(els.connectAlert, "error", msg);
    if (manual) appendLog("ERROR", msg);
    updateSidebarStatus("offline", "Lỗi kết nối", `Device: ${cfg.deviceId}`);
    return false;
  }
}

function startPolling() {
  stopPolling(true);
  const cfg = getConfig();
  if (!cfg.rtdbUrl) {
    showAlert(els.connectAlert, "error", "Vui lòng nhập Firebase RTDB URL hợp lệ.");
    return;
  }
  saveConfig();
  state.isPolling = true;
  els.pollingPill.textContent = `Đang theo dõi (${POLL_INTERVAL_MS / 1000}s)`;
  appendLog("INFO", `Bắt đầu theo dõi ${cfg.basePath}/${cfg.deviceId}/status trên ${cfg.rtdbUrl}`);

  fetchStatusOnce(false);
  state.pollingTimer = setInterval(() => {
    fetchStatusOnce(false);
  }, POLL_INTERVAL_MS);
}

function stopPolling(silent = false) {
  if (state.pollingTimer) {
    clearInterval(state.pollingTimer);
    state.pollingTimer = null;
  }
  state.isPolling = false;
  els.pollingPill.textContent = "Đã tạm dừng";
  if (!silent) {
    const cfg = getConfig();
    updateSidebarStatus("", "Tạm dừng theo dõi", `Device: ${cfg.deviceId}`);
    appendLog("INFO", "Đã tạm dừng polling Firebase.");
  }
}

function renderDeviceChips(deviceIds) {
  const cfg = getConfig();
  state.devices = deviceIds;
  els.deviceChipList.innerHTML = "";

  if (!deviceIds.length) {
    const empty = document.createElement("span");
    empty.className = "device-chip-empty";
    empty.textContent = `Không tìm thấy thiết bị nào dưới node /${cfg.basePath}.`;
    els.deviceChipList.appendChild(empty);
    return;
  }

  deviceIds.forEach((id) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `device-chip${id === cfg.deviceId ? " active" : ""}`;
    btn.textContent = id;
    btn.addEventListener("click", () => {
      els.deviceId.value = id;
      state.lastStatusKey = "";
      saveConfig();
      renderDeviceChips(state.devices);
      appendLog("INFO", `Chuyển sang thiết bị: ${id}`);
      startPolling();
    });
    els.deviceChipList.appendChild(btn);
  });
}

async function scanDevices() {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(cfg.basePath, { shallow: "true" });
  } catch (err) {
    showAlert(els.connectAlert, "error", err.message);
    return;
  }

  appendLog("INFO", `Đang quét danh sách thiết bị tại /${cfg.basePath}.json?shallow=true ...`);
  try {
    const res = await fetch(url, { method: "GET", cache: "no-store" });
    if (!res.ok) {
      const msg = explainFetchError(null, res, "Quét thiết bị Firebase");
      showAlert(els.connectAlert, "error", msg);
      appendLog("ERROR", msg);
      return;
    }
    const data = await res.json();
    const ids = data && typeof data === "object" ? Object.keys(data).sort() : [];
    renderDeviceChips(ids);
    showAlert(els.connectAlert, "ok", `Đã phát hiện ${ids.length} thiết bị dưới /${cfg.basePath}.`);
    appendLog("INFO", `Tìm thấy ${ids.length} thiết bị: ${ids.join(", ") || "(trống)"}`);
  } catch (err) {
    const msg = explainFetchError(err, null, "Quét thiết bị Firebase");
    showAlert(els.connectAlert, "error", msg);
    appendLog("ERROR", msg);
  }
}

function setTargetMode(action, updateAddress = true) {
  state.action = action;
  els.targetActionPill.textContent = `action: ${action}`;

  els.modeSegments.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.action === action);
  });

  const isSelf = action === "flash_self";
  els.flashAddress.disabled = isSelf;
  els.quickOffsetBtns.forEach((btn) => {
    btn.disabled = isSelf;
  });

  if (isSelf) {
    els.flashAddress.placeholder = "Self-OTA không cần offset";
    if (updateAddress) els.flashAddress.value = "";
  } else {
    els.flashAddress.placeholder = action === "flash_esp32" ? "0x10000" : "0x00000";
    if (updateAddress) {
      els.flashAddress.value = action === "flash_esp32" ? "0x10000" : "0x00000";
    }
  }
}

async function fetchGithubReleases() {
  const repo = (els.githubRepo.value || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "");
  if (!repo || !repo.includes("/")) {
    showAlert(els.flashAlert, "error", "Tên GitHub Repo phải có dạng owner/repo (vd: minhkaiyo/esp-ota-firmware).");
    return;
  }

  saveConfig();
  els.fetchReleasesBtn.disabled = true;
  els.fetchReleasesBtn.textContent = "Đang tải...";
  showAlert(els.flashAlert, "info", `Đang lấy danh sách Releases từ github.com/${repo}...`);

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=15`;
    const res = await fetch(apiUrl, {
      headers: { Accept: "application/vnd.github+json" }
    });

    if (!res.ok) {
      let msg = explainFetchError(null, res, "GitHub Releases API");
      if (res.status === 403) {
        msg = "GitHub API bị giới hạn tốc độ (403 Rate Limit). Thử lại sau hoặc dán trực tiếp HTTPS URL .bin.";
      } else if (res.status === 404) {
        msg = `Không tìm thấy repository "${repo}" hoặc repo đang để chế độ Private (404).`;
      }
      showAlert(els.flashAlert, "error", msg);
      appendLog("ERROR", msg);
      return;
    }

    const releases = await res.json();
    const assets = [];
    if (Array.isArray(releases)) {
      for (const rel of releases) {
        const tag = rel.tag_name || rel.name || "untagged";
        const relAssets = Array.isArray(rel.assets) ? rel.assets : [];
        for (const asset of relAssets) {
          if (asset.name && asset.name.toLowerCase().endsWith(".bin")) {
            assets.push({
              tag,
              name: asset.name,
              sizeKb: Math.max(1, Math.round((asset.size || 0) / 1024)),
              url: asset.browser_download_url
            });
          }
        }
      }
    }

    state.releasesAssets = assets;
    els.releaseAssetSelect.innerHTML = "";

    if (!assets.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "-- Không tìm thấy file .bin nào trong Releases --";
      els.releaseAssetSelect.appendChild(opt);
      showAlert(els.flashAlert, "error", `Repo ${repo} chưa có release đính kèm file .bin.`);
      appendLog("WARN", `Repo ${repo} không có asset .bin.`);
      return;
    }

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = `-- Chọn 1 trong ${assets.length} file .bin --`;
    els.releaseAssetSelect.appendChild(placeholder);

    assets.forEach((item, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = `[${item.tag}] ${item.name} (${item.sizeKb} KB)`;
      els.releaseAssetSelect.appendChild(opt);
    });

    // Tự chọn asset đầu tiên nếu người dùng chưa nhập URL
    if (!els.firmwareUrl.value.trim()) {
      els.releaseAssetSelect.value = "0";
      applySelectedReleaseAsset(0);
    }

    showAlert(els.flashAlert, "ok", `Đã tải ${assets.length} file .bin từ GitHub Releases.`);
    appendLog("INFO", `GitHub Releases (${repo}): tìm thấy ${assets.length} file .bin.`);
  } catch (err) {
    const msg = explainFetchError(err, null, "GitHub Releases API");
    showAlert(els.flashAlert, "error", msg);
    appendLog("ERROR", msg);
  } finally {
    els.fetchReleasesBtn.disabled = false;
    els.fetchReleasesBtn.textContent = "Tải Releases";
  }
}

function applySelectedReleaseAsset(index) {
  const asset = state.releasesAssets[index];
  if (!asset) return;
  els.firmwareUrl.value = asset.url;
  els.firmwareVersion.value = asset.tag;
  appendLog("INFO", `Đã chọn firmware [${asset.tag}] ${asset.name} (${asset.sizeKb} KB)`);
}

async function sendCommandToFirebase(payload, label) {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(`${cfg.basePath}/${cfg.deviceId}/command`);
  } catch (err) {
    showAlert(els.flashAlert, "error", err.message);
    return;
  }

  appendLog("TX", `Gửi ${label} tới ${cfg.deviceId}: ${JSON.stringify(payload)}`);
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const msg = explainFetchError(null, res, `Gửi lệnh ${label}`);
      showAlert(els.flashAlert, "error", msg);
      appendLog("ERROR", msg);
      return;
    }

    showAlert(els.flashAlert, "ok", `Đã gửi lệnh "${label}" (${payload.cmd_id}) lên Firebase thành công.`);
    appendLog("OK", `Firebase đã nhận lệnh ${payload.cmd_id} (${payload.action}).`);

    // Chủ động cập nhật status sau 1 nhịp ngắn
    setTimeout(() => fetchStatusOnce(false), 600);
  } catch (err) {
    const msg = explainFetchError(err, null, `Gửi lệnh ${label}`);
    showAlert(els.flashAlert, "error", msg);
    appendLog("ERROR", msg);
  }
}

function handleFlashCommand() {
  const url = (els.firmwareUrl.value || "").trim();
  const version = (els.firmwareVersion.value || "").trim() || "manual";
  const address = state.action === "flash_self" ? "" : (els.flashAddress.value || "").trim();

  if (!url) {
    showAlert(els.flashAlert, "error", "Vui lòng nhập Firmware HTTPS URL hoặc chọn từ GitHub Releases.");
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    showAlert(els.flashAlert, "error", "Firmware URL phải bắt đầu bằng https:// hoặc http://.");
    return;
  }
  if (state.action !== "flash_self" && !/^0x[0-9a-f]+$/i.test(address)) {
    showAlert(els.flashAlert, "error", "Flash Offset phải ở dạng hex hợp lệ (ví dụ: 0x00000 hoặc 0x10000).");
    return;
  }

  const payload = {
    cmd_id: `cmd-${Date.now()}`,
    action: state.action,
    url,
    version,
    address,
    issued_at: new Date().toISOString()
  };

  sendCommandToFirebase(payload, state.action);
}

function handleSimpleAction(action, label) {
  const payload = {
    cmd_id: `cmd-${Date.now()}`,
    action,
    issued_at: new Date().toISOString()
  };
  sendCommandToFirebase(payload, label);
}

function bindEvents() {
  els.firebaseForm.addEventListener("submit", (e) => {
    e.preventDefault();
    state.lastStatusKey = "";
    startPolling();
  });

  els.stopPollingBtn.addEventListener("click", () => stopPolling(false));
  els.scanDevicesBtn.addEventListener("click", scanDevices);
  els.scanDevicesInlineBtn.addEventListener("click", scanDevices);
  els.refreshStatusBtn.addEventListener("click", () => fetchStatusOnce(true));

  els.modeSegments.forEach((btn) => {
    btn.addEventListener("click", () => {
      setTargetMode(btn.dataset.action, true);
      saveConfig();
    });
  });

  els.quickOffsetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.action === "flash_self") return;
      els.flashAddress.value = btn.dataset.quickOffset;
    });
  });

  els.fetchReleasesBtn.addEventListener("click", fetchGithubReleases);

  els.releaseAssetSelect.addEventListener("change", (e) => {
    const idx = Number(e.target.value);
    if (e.target.value !== "" && !Number.isNaN(idx)) {
      applySelectedReleaseAsset(idx);
    }
  });

  els.sendFlashBtn.addEventListener("click", handleFlashCommand);
  els.resetTargetBtn.addEventListener("click", () => handleSimpleAction("reset_target", "Reset Target (UART2)"));
  els.checkGithubBtn.addEventListener("click", () => handleSimpleAction("check_github", "Ép check GitHub Manifest"));

  els.clearLogBtn.addEventListener("click", () => {
    els.logConsole.textContent = "";
    appendLog("INFO", "Đã xóa nhật ký.");
  });

  els.navItems.forEach((item) => {
    item.addEventListener("click", () => {
      els.navItems.forEach((n) => n.classList.remove("active"));
      item.classList.add("active");
    });
  });
}

function init() {
  // Đảm bảo giá trị mặc định khớp firebasePreset.databaseURL
  if (!els.rtdbUrl.value) els.rtdbUrl.value = DEFAULT_RTDB_URL;
  if (!els.basePath.value) els.basePath.value = DEFAULT_BASE_PATH;
  if (!els.deviceId.value) els.deviceId.value = DEFAULT_DEVICE_ID;
  if (!els.githubRepo.value) els.githubRepo.value = DEFAULT_GITHUB_REPO;

  loadConfig();
  setTargetMode(state.action, false);
  bindEvents();

  appendLog("INFO", "Sẵn sàng ESP32 OTA Hub.");

  // Tự động kết nối ngay khi mở trang nếu đã có RTDB URL
  if (normalizeRtdbUrl(els.rtdbUrl.value)) {
    startPolling();
  }
}

document.addEventListener("DOMContentLoaded", init);
