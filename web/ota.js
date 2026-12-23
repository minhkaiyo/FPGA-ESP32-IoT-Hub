/**
 * ota.js — Điều hướng Portal (Home / FPGA / Multi-Kit) và điều khiển
 * ESP32 ↔ Các Kit Khác (ESP8266, ESP32, Arduino AVR STK500, STM32 AN3155, Self-OTA)
 * qua Firebase Realtime Database & GitHub Releases.
 */

const DEFAULT_RTDB_URL = "https://esp32-5e620-default-rtdb.asia-southeast1.firebasedatabase.app";
const DEFAULT_BASE_PATH = "ota_hub";
const DEFAULT_DEVICE_ID = "esp32-hub-01";
const DEFAULT_GITHUB_REPO = "minhkaiyo/esp-ota-firmware";
const POLL_INTERVAL_MS = 1500;
const SERVO_DEBOUNCE_MS = 250;
const STORAGE_KEY = "esp32_ota_hub_config_v1";
const LOCAL_IP_STORAGE_KEY = "esp32_ota_hub_local_ip_v1";
const DEFAULT_LOCAL_IP = "10.52.153.214";

const KIT_PROFILES = {
  flash_esp8266: {
    kit: "esp8266",
    label: "ESP8266 Target",
    badgeText: "Hoạt động",
    badgeClass: "ok",
    defaultOffset: "0x00000",
    offsetPlaceholder: "0x00000",
    offsetRequired: true,
    isExtension: false,
    wiringTitle: "Sơ đồ nối dây: ESP32 Master ↔ ESP8266 Target",
    targetCol: "ESP8266 Target (3.3V)",
    pins: [
      ["GPIO17 (TX2)", "→", "RX (UART0 RX)", "Truyền dữ liệu & ROM bootloader (115200 bps)"],
      ["GPIO16 (RX2)", "←", "TX (UART0 TX)", "Nhận phản hồi sync / flash"],
      ["GPIO18 (OD)", "→", "RST", "Kéo thấp để reset chip"],
      ["GPIO19 (OD)", "→", "GPIO0 / D3", "Kéo thấp khi reset để vào UART Flash Mode"],
      ["GND", "—", "GND", "Mass chung bắt buộc (logic 3.3V trực tiếp)"]
    ],
    noteLevel: "info",
    noteHtml: "<strong>Lưu ý 3.3V:</strong> ESP8266 dùng logic 3.3V tương thích trực tiếp với ESP32. Cấp nguồn 3.3V ổn định tối thiểu 500mA cho ESP8266 khi nạp flash."
  },
  flash_esp32: {
    kit: "esp32",
    label: "ESP32 Target khác",
    badgeText: "Hoạt động",
    badgeClass: "ok",
    defaultOffset: "0x10000",
    offsetPlaceholder: "0x10000 (App) hoặc 0x00000 (Merged)",
    offsetRequired: true,
    isExtension: false,
    wiringTitle: "Sơ đồ nối dây: ESP32 Master ↔ ESP32 Target",
    targetCol: "ESP32 Target (3.3V)",
    pins: [
      ["GPIO17 (TX2)", "→", "RX0 / GPIO3", "Truyền dữ liệu & ROM bootloader"],
      ["GPIO16 (RX2)", "←", "TX0 / GPIO1", "Nhận phản hồi sync / flash"],
      ["GPIO18 (OD)", "→", "EN", "Kéo thấp để reset ESP32 Target"],
      ["GPIO19 (OD)", "→", "GPIO0 / BOOT", "Kéo thấp khi nhả EN để vào Download Mode"],
      ["GND", "—", "GND", "Mass chung bắt buộc"]
    ],
    noteLevel: "info",
    noteHtml: "<strong>Offset ESP32:</strong> Dùng <code>0x10000</code> cho file App <code>.bin</code> thông thường, hoặc <code>0x00000</code> cho bản full merged binary (bootloader + partitions + app)."
  },
  flash_arduino_avr: {
    kit: "arduino_avr",
    label: "Arduino AVR (Uno / Nano / Mega)",
    badgeText: "Mở rộng STK500",
    badgeClass: "ext",
    defaultOffset: "0x00000",
    offsetPlaceholder: "0x00000 (Optiboot .hex)",
    offsetRequired: false,
    isExtension: true,
    wiringTitle: "Sơ đồ nối dây: ESP32 Master ↔ Arduino AVR (UART2 + Level Shift)",
    targetCol: "Arduino Uno / Nano / Mega (5V)",
    pins: [
      ["GPIO17 (TX2)", "→", "RX (D0)", "ESP32 3.3V TX có thể kích mức HIGH 5V trực tiếp (hoặc qua 220Ω)"],
      ["GPIO16 (RX2)", "←", "TX (D1) [Cầu phân áp]", "BẮT BUỘC hạ áp 5V → 3.3V bằng cầu phân áp 1kΩ + 2kΩ"],
      ["GPIO18 (OD)", "→", "RESET (qua tụ 0.1µF)", "Xung kéo thấp ngắn (~10ms) kích Optiboot bootloader"],
      ["GND", "—", "GND", "Mass chung bắt buộc giữa ESP32 và Arduino"]
    ],
    noteLevel: "warn",
    noteHtml:
      "<strong>Cảnh báo chuyển mức áp 5V ↔ 3.3V:</strong> Chân <code>GPIO16 (RX2)</code> của ESP32 chỉ chịu tối đa <strong>3.3V</strong>! " +
      "Bắt buộc mắc cầu phân áp <strong>1kΩ (từ TX Arduino → GPIO16) + 2kΩ (từ GPIO16 → GND)</strong> để giảm 5V xuống ~3.33V, tránh cháy chân ESP32. " +
      "Nối <code>GPIO18 → RESET</code> qua tụ <code>0.1µF</code> nếu giữ chân reset lâu. " +
      "<em>Trạng thái firmware:</em> Lệnh JSON chuẩn vẫn được gửi lên Firebase, nhưng firmware ESP32 cần tích hợp thêm module <strong>STK500 (.hex parser)</strong> ở bản kế tiếp."
  },
  flash_stm32: {
    kit: "stm32",
    label: "STM32 (UART AN3155)",
    badgeText: "Mở rộng",
    badgeClass: "ext",
    defaultOffset: "0x08000000",
    offsetPlaceholder: "0x08000000",
    offsetRequired: false,
    isExtension: true,
    wiringTitle: "Sơ đồ nối dây: ESP32 Master ↔ STM32 (UART1 System Bootloader)",
    targetCol: "STM32 Target (3.3V)",
    pins: [
      ["GPIO17 (TX2)", "→", "PA10 (USART1_RX)", "Gửi lệnh & dữ liệu AN3155 (8E1 even parity)"],
      ["GPIO16 (RX2)", "←", "PA9 (USART1_TX)", "Nhận ACK 0x79 / NACK 0x1F từ ROM bootloader"],
      ["GPIO18 (OD)", "→", "NRST", "Reset STM32 khi đang giữ BOOT0 = HIGH"],
      ["GPIO19 (OD)", "→", "BOOT0", "Kéo HIGH (3.3V) khi reset để vào System Memory Bootloader"],
      ["GND", "—", "GND", "Mass chung bắt buộc (tương thích 3.3V)"]
    ],
    noteLevel: "warn",
    noteHtml:
      "<strong>Giao thức STM32 AN3155:</strong> UART1 chạy cấu hình <code>8E1</code> (Even Parity), mặc định Flash bắt đầu tại <code>0x08000000</code>. " +
      "Cần kéo <code>BOOT0 = HIGH</code> trước khi xung <code>NRST = LOW</code> để vào bootloader nội. " +
      "<em>Trạng thái firmware:</em> Lệnh JSON chuẩn vẫn được gửi lên Firebase để firmware ESP32 mở rộng module <strong>AN3155</strong> xử lý."
  },
  flash_self: {
    kit: "self",
    label: "ESP32 Master (Self-OTA)",
    badgeText: "Hoạt động",
    badgeClass: "ok",
    defaultOffset: "",
    offsetPlaceholder: "Self-OTA không cần offset",
    offsetRequired: false,
    isExtension: false,
    wiringTitle: "Self-OTA: Tự cập nhật ESP32 Master (Không cần dây UART2)",
    targetCol: "Nội bộ ESP32 Master",
    pins: [
      ["Wi-Fi / HTTPS", "→", "OTA Partition (ota_0 / ota_1)", "Tải trực tiếp file .bin từ GitHub / HTTPS server"],
      ["Bootloader", "↔", "Auto-Rollback Guard", "Tự động quay về bản cũ nếu firmware mới lỗi boot"],
      ["UART2", "—", "Không sử dụng", "Có thể giữ nguyên dây nối tới target khác"]
    ],
    noteLevel: "info",
    noteHtml: "<strong>Self-OTA an toàn:</strong> ESP32 Master ghi vào phân vùng OTA dự phòng và xác nhận thành công sau khi reboot, tự rollback nếu mất kết nối hoặc crash."
  }
};

const kits$ = (selector) => document.querySelector(selector);
const kits$$ = (selector) => Array.from(document.querySelectorAll(selector));

const otaState = {
  currentHub: "home",
  pollingTimer: null,
  isPolling: false,
  hasAutoStarted: false,
  action: "flash_esp8266",
  devices: [],
  releasesAssets: [],
  lastStatusKey: "",
  servoMode: "360",
  spinSpeed: 0,
  spinPendingSend: false,
  spinDebounceTimer: null,
  lastSentSpin: null,
  servoAngle: 90,
  sweepActive: false,
  ledD8Active: false,
  isDraggingServo: false,
  servoPendingSend: false,
  servoDebounceTimer: null,
  lastSentServo: null,
  lastUartReply: ""
};

const otaEls = {
  hubLanding: kits$("#hubLanding"),
  fpgaShell: kits$("#fpgaShell"),
  kitsShell: kits$("#kitsShell"),
  hubTargetBtns: kits$$("[data-hub-target]"),

  statusDot: kits$("#kitsStatusDot"),
  statusText: kits$("#kitsStatusText"),
  statusSubtext: kits$("#kitsStatusSubtext"),
  pollingPill: kits$("#kitsPollingPill"),

  firebaseForm: kits$("#kitsFirebaseForm"),
  rtdbUrl: kits$("#kitsRtdbUrl"),
  basePath: kits$("#kitsBasePath"),
  deviceId: kits$("#kitsDeviceId"),
  authToken: kits$("#kitsAuthToken"),
  connectBtn: kits$("#kitsConnectBtn"),
  stopPollingBtn: kits$("#kitsStopPollingBtn"),
  scanDevicesBtn: kits$("#kitsScanDevicesBtn"),
  scanDevicesInlineBtn: kits$("#kitsScanDevicesInlineBtn"),
  refreshStatusBtn: kits$("#kitsRefreshStatusBtn"),
  deviceChipList: kits$("#kitsDeviceChipList"),
  connectAlert: kits$("#kitsConnectAlert"),

  metricState: kits$("#kitsMetricState"),
  metricMasterFw: kits$("#kitsMetricMasterFw"),
  metricTargetFw: kits$("#kitsMetricTargetFw"),
  metricNet: kits$("#kitsMetricNet"),
  localIpLink: kits$("#kitsLocalIpLink"),

  lastUpdatePill: kits$("#kitsLastUpdatePill"),
  progressPercentText: kits$("#kitsProgressPercentText"),
  progressCmdText: kits$("#kitsProgressCmdText"),
  progressTrack: kits$("#kitsProgressTrack"),
  progressBar: kits$("#kitsProgressBar"),
  progressMessage: kits$("#kitsProgressMessage"),

  servoAnglePill: kits$("#kitsServoAnglePill"),
  localIpInput: kits$("#kitsLocalIpInput"),
  openLocalDirectBtn: kits$("#kitsOpenLocalDirectBtn"),
  servoStopBtn: kits$("#kitsServoStopBtn"),
  servoModeBtns: kits$$("[data-servo-mode]"),
  servo360Box: kits$("#kitsServo360Box"),
  servo180Box: kits$("#kitsServo180Box"),
  spinStatusText: kits$("#kitsSpinStatusText"),
  spinSlider: kits$("#kitsSpinSlider"),
  spinPresetBtns: kits$$("[data-spin-speed]"),
  pulseMs: kits$("#kitsPulseMs"),
  pulseSpeed: kits$("#kitsPulseSpeed"),
  pulseLeftBtn: kits$("#kitsPulseLeftBtn"),
  pulseRightBtn: kits$("#kitsPulseRightBtn"),
  servoArcActive: kits$("#kitsServoArcActive"),
  servoNeedle: kits$("#kitsServoNeedle"),
  servoReadout: kits$("#kitsServoReadout"),
  servoSlider: kits$("#kitsServoSlider"),
  servoPresetBtns: kits$$("[data-servo-angle]"),
  sweepBtn: kits$("#kitsSweepBtn"),
  ledD8Btn: kits$("#kitsLedD8Btn"),
  rawUartInput: kits$("#kitsRawUartInput"),
  sendRawUartBtn: kits$("#kitsSendRawUartBtn"),
  uartReply: kits$("#kitsUartReply"),
  controlAlert: kits$("#kitsControlAlert"),

  targetActionPill: kits$("#kitsTargetActionPill"),
  modeSegments: kits$$("#kits-flash .kit-segment"),
  githubRepo: kits$("#kitsGithubRepo"),
  fetchReleasesBtn: kits$("#kitsFetchReleasesBtn"),
  releaseAssetSelect: kits$("#kitsReleaseAssetSelect"),
  firmwareUrl: kits$("#kitsFirmwareUrl"),
  firmwareVersion: kits$("#kitsFirmwareVersion"),
  flashAddress: kits$("#kitsFlashAddress"),
  quickOffsetBtns: kits$$("[data-kits-offset]"),
  sendFlashBtn: kits$("#kitsSendFlashBtn"),
  resetTargetBtn: kits$("#kitsResetTargetBtn"),
  checkGithubBtn: kits$("#kitsCheckGithubBtn"),
  flashAlert: kits$("#kitsFlashAlert"),

  logConsole: kits$("#kitsLogConsole"),
  clearLogBtn: kits$("#kitsClearLogBtn"),
  navItems: kits$$("#kitsNavList .nav-item"),

  wiringTitle: kits$("#kitsWiringTitle"),
  wiringKitBadge: kits$("#kitsWiringKitBadge"),
  wiringTargetCol: kits$("#kitsWiringTargetCol"),
  wiringBody: kits$("#kitsWiringBody"),
  wiringNote: kits$("#kitsWiringNote")
};

function resolveHubFromHash(rawHash) {
  const hash = (rawHash || "").toLowerCase();
  if (hash === "#fpga" || ["#connection", "#devices", "#io", "#storage", "#logic", "#protocol"].includes(hash)) {
    return "fpga";
  }
  if (hash === "#kits" || hash.startsWith("#kits-")) {
    return "kits";
  }
  return "home";
}

function showHubView(target, updateHash = true) {
  const normalized = target === "fpga" || target === "kits" ? target : "home";
  otaState.currentHub = normalized;

  if (otaEls.hubLanding) otaEls.hubLanding.hidden = normalized !== "home";
  if (otaEls.fpgaShell) otaEls.fpgaShell.hidden = normalized !== "fpga";
  if (otaEls.kitsShell) otaEls.kitsShell.hidden = normalized !== "kits";

  if (updateHash) {
    const desiredHash = `#${normalized}`;
    if (window.location.hash !== desiredHash) {
      history.replaceState(null, "", desiredHash);
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  if (normalized === "kits" && !otaState.hasAutoStarted) {
    otaState.hasAutoStarted = true;
    if (normalizeRtdbUrl(otaEls.rtdbUrl.value)) {
      startPolling();
    }
  }
}

function nowTime() {
  return new Date().toLocaleTimeString("vi-VN", { hour12: false });
}

function appendLog(level, message) {
  if (!otaEls.logConsole) return;
  const line = `[${nowTime()}] [${level}] ${message}`;
  const existing = otaEls.logConsole.textContent ? otaEls.logConsole.textContent.split("\n") : [];
  existing.push(line);
  if (existing.length > 250) {
    existing.splice(0, existing.length - 250);
  }
  otaEls.logConsole.textContent = existing.join("\n");
  otaEls.logConsole.scrollTop = otaEls.logConsole.scrollHeight;
}

function showAlert(el, type, message) {
  if (!el) return;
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
    rtdbUrl: normalizeRtdbUrl(otaEls.rtdbUrl.value),
    basePath: normalizeSegment(otaEls.basePath.value) || DEFAULT_BASE_PATH,
    deviceId: normalizeSegment(otaEls.deviceId.value) || DEFAULT_DEVICE_ID,
    authToken: (otaEls.authToken.value || "").trim(),
    githubRepo: (otaEls.githubRepo.value || "").trim() || DEFAULT_GITHUB_REPO,
    action: otaState.action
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

function normalizeLocalIp(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .trim();
  return cleaned || DEFAULT_LOCAL_IP;
}

function saveLocalIp(ip) {
  try {
    localStorage.setItem(LOCAL_IP_STORAGE_KEY, ip);
  } catch (err) {
    appendLog("WARN", `Không thể lưu IP local vào localStorage: ${err.message}`);
  }
}

function updateLocalModeUI(rawIp, syncInput = true) {
  const ip = normalizeLocalIp(rawIp);
  if (syncInput && otaEls.localIpInput && document.activeElement !== otaEls.localIpInput) {
    otaEls.localIpInput.value = ip;
  }
  if (otaEls.openLocalDirectBtn) {
    otaEls.openLocalDirectBtn.textContent = `⚡ Mở Mode Local (http://${ip}/)`;
  }
  return ip;
}

function loadLocalIp() {
  let saved = "";
  try {
    saved = localStorage.getItem(LOCAL_IP_STORAGE_KEY) || "";
  } catch {
    saved = "";
  }
  const initialIp = normalizeLocalIp(saved || otaEls.localIpInput?.value || DEFAULT_LOCAL_IP);
  updateLocalModeUI(initialIp, true);
}

function handleOpenLocalDirect() {
  const ip = updateLocalModeUI(otaEls.localIpInput?.value || DEFAULT_LOCAL_IP, true);
  saveLocalIp(ip);
  const targetUrl = `http://${ip}/`;
  appendLog("INFO", `Mở Mode Local trực tiếp: ${targetUrl}`);
  const opened = window.open(targetUrl, "_blank", "noopener");
  if (!opened) {
    window.location.href = targetUrl;
  }
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const cfg = JSON.parse(raw);
    if (cfg.rtdbUrl) otaEls.rtdbUrl.value = cfg.rtdbUrl;
    if (cfg.basePath) otaEls.basePath.value = cfg.basePath;
    if (cfg.deviceId) otaEls.deviceId.value = cfg.deviceId;
    if (cfg.authToken) otaEls.authToken.value = cfg.authToken;
    if (cfg.githubRepo) otaEls.githubRepo.value = cfg.githubRepo;
    if (cfg.action && KIT_PROFILES[cfg.action]) {
      setTargetMode(cfg.action, false);
    }
  } catch {
    appendLog("WARN", "Dữ liệu localStorage không hợp lệ, dùng cấu hình mặc định.");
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
  otaEls.statusDot.classList.remove("online", "offline");
  if (mode === "online") {
    otaEls.statusDot.classList.add("online");
  } else if (mode === "offline") {
    otaEls.statusDot.classList.add("offline");
  }
  otaEls.statusText.textContent = title;
  otaEls.statusSubtext.textContent = subtitle;
}

function formatHeap(bytes) {
  if (typeof bytes !== "number" || Number.isNaN(bytes) || bytes <= 0) return null;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatTimestamp(ts) {
  if (!ts) return "Vừa cập nhật";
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
    otaEls.metricState.textContent = "Offline · no data";
    otaEls.metricMasterFw.textContent = "--";
    otaEls.metricTargetFw.textContent = "--";
    otaEls.metricNet.textContent = "--";
    otaEls.localIpLink.hidden = true;
    otaEls.lastUpdatePill.textContent = "Chưa có dữ liệu";
    otaEls.progressPercentText.textContent = "0%";
    otaEls.progressCmdText.textContent = "cmd_id: --";
    otaEls.progressBar.style.width = "0%";
    otaEls.progressBar.className = "ota-progress-bar";
    otaEls.progressTrack.setAttribute("aria-valuenow", "0");
    otaEls.progressMessage.textContent = `Chưa thấy node ${cfg.basePath}/${cfg.deviceId}/status trên Firebase.`;
    if (otaEls.uartReply) {
      otaEls.uartReply.textContent = "Chưa có phản hồi UART từ Target...";
    }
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

  otaEls.metricState.textContent = `${statusLabel} · ${rawState}`;

  const masterFw = data.esp32_version || data.esp32_ver || data.master_fw || data.esp32_fw || data.fw_version || "--";
  otaEls.metricMasterFw.textContent = masterFw;

  const targetFw = data.target_version || data.target_ver || data.target_fw || "--";
  const targetChip = data.target_chip || data.chip || "";
  otaEls.metricTargetFw.textContent = targetChip ? `${targetFw} · ${targetChip}` : targetFw;

  const localIp = data.local_ip || data.ip || "";
  const rssi = data.rssi !== undefined && data.rssi !== null ? `${data.rssi} dBm` : "";
  const heap = formatHeap(data.free_heap ?? data.heap);
  const netParts = [localIp || "--", rssi, heap].filter(Boolean);
  otaEls.metricNet.textContent = netParts.join(" · ");

  if (localIp && /^\d{1,3}(\.\d{1,3}){3}$/.test(localIp)) {
    otaEls.localIpLink.href = `http://${localIp}/`;
    otaEls.localIpLink.textContent = `Mở http://${localIp}/ ↗`;
    otaEls.localIpLink.hidden = false;
    updateLocalModeUI(localIp, true);
    saveLocalIp(localIp);
  } else {
    otaEls.localIpLink.hidden = true;
  }

  const progress = Math.max(0, Math.min(100, Number(data.progress ?? 0) || 0));
  otaEls.progressPercentText.textContent = `${progress}%`;
  otaEls.progressCmdText.textContent = `cmd_id: ${data.cmd_id || "--"}`;
  otaEls.progressBar.style.width = `${progress}%`;
  otaEls.progressTrack.setAttribute("aria-valuenow", String(progress));

  otaEls.progressBar.className = "ota-progress-bar";
  const lowerState = String(rawState).toLowerCase();
  if (lowerState.includes("error") || lowerState.includes("fail")) {
    otaEls.progressBar.classList.add("error");
  } else if (progress >= 100 || lowerState === "done" || lowerState === "success") {
    otaEls.progressBar.classList.add("done");
  }

  otaEls.progressMessage.textContent = data.message || data.msg || `Trạng thái hiện tại: ${rawState}`;
  const uptimeVal = data.uptime_sec ?? data.uptime_s;
  if (data.updated_at || data.ts || data.timestamp) {
    otaEls.lastUpdatePill.textContent = `Cập nhật: ${formatTimestamp(data.updated_at || data.ts || data.timestamp)}`;
  } else if (uptimeVal !== undefined && uptimeVal !== null) {
    otaEls.lastUpdatePill.textContent = `Uptime: ${uptimeVal}s`;
  } else {
    otaEls.lastUpdatePill.textContent = "Cập nhật: Vừa cập nhật";
  }

  const summaryKey = `${onlineFlag}|${rawState}|${progress}|${data.cmd_id || ""}|${data.message || ""}`;
  if (summaryKey !== otaState.lastStatusKey) {
    otaState.lastStatusKey = summaryKey;
    appendLog("STATUS", `${cfg.deviceId} -> ${statusLabel} / ${rawState} (${progress}%) ${data.message ? "- " + data.message : ""}`);
  }

  if (otaEls.uartReply) {
    if (data.uart_reply !== undefined && data.uart_reply !== null && String(data.uart_reply).trim() !== "") {
      const replyStr = String(data.uart_reply);
      otaEls.uartReply.textContent = replyStr;
      if (replyStr !== otaState.lastUartReply) {
        otaState.lastUartReply = replyStr;
        appendLog("UART", `Target phản hồi: ${replyStr}`);
      }
    }
  }

  const remoteServo = data.servo ?? data.servo_angle;
  if (
    remoteServo !== undefined &&
    remoteServo !== null &&
    !Number.isNaN(Number(remoteServo)) &&
    !otaState.isDraggingServo &&
    !otaState.servoPendingSend
  ) {
    updateServoGaugeUI(Number(remoteServo), true);
  }

  if (data.sweep !== undefined && data.sweep !== null) {
    otaState.sweepActive = Boolean(Number(data.sweep));
  }
  if (data.led_d8 !== undefined && data.led_d8 !== null) {
    otaState.ledD8Active = Boolean(Number(data.led_d8));
  }
  updateControlTogglesUI();
}

async function fetchStatusOnce(manual = false) {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(`${cfg.basePath}/${cfg.deviceId}/status`);
  } catch (err) {
    showAlert(otaEls.connectAlert, "error", err.message);
    stopPolling();
    return false;
  }

  try {
    const res = await fetch(url, { method: "GET", cache: "no-store" });
    if (!res.ok) {
      const msg = explainFetchError(null, res, "Đọc status Firebase");
      showAlert(otaEls.connectAlert, "error", msg);
      if (manual) appendLog("ERROR", msg);
      updateSidebarStatus("offline", `Lỗi HTTP ${res.status}`, `Device: ${cfg.deviceId}`);
      return false;
    }
    const data = await res.json();
    showAlert(otaEls.connectAlert, "", "");
    renderStatus(data);
    if (manual) {
      appendLog("INFO", `Đã làm mới trạng thái của ${cfg.deviceId}.`);
    }
    return true;
  } catch (err) {
    const msg = explainFetchError(err, null, "Đọc status Firebase");
    showAlert(otaEls.connectAlert, "error", msg);
    if (manual) appendLog("ERROR", msg);
    updateSidebarStatus("offline", "Lỗi kết nối", `Device: ${cfg.deviceId}`);
    return false;
  }
}

function startPolling() {
  stopPolling(true);
  const cfg = getConfig();
  if (!cfg.rtdbUrl) {
    showAlert(otaEls.connectAlert, "error", "Vui lòng nhập Firebase RTDB URL hợp lệ.");
    return;
  }
  saveConfig();
  otaState.isPolling = true;
  otaEls.pollingPill.textContent = `Đang theo dõi (${POLL_INTERVAL_MS / 1000}s)`;
  appendLog("INFO", `Bắt đầu theo dõi ${cfg.basePath}/${cfg.deviceId}/status trên ${cfg.rtdbUrl}`);

  fetchStatusOnce(false);
  otaState.pollingTimer = setInterval(() => {
    fetchStatusOnce(false);
  }, POLL_INTERVAL_MS);
}

function stopPolling(silent = false) {
  if (otaState.pollingTimer) {
    clearInterval(otaState.pollingTimer);
    otaState.pollingTimer = null;
  }
  otaState.isPolling = false;
  otaEls.pollingPill.textContent = "Đã tạm dừng";
  if (!silent) {
    const cfg = getConfig();
    updateSidebarStatus("", "Tạm dừng theo dõi", `Device: ${cfg.deviceId}`);
    appendLog("INFO", "Đã tạm dừng polling Firebase.");
  }
}

function renderDeviceChips(deviceIds) {
  const cfg = getConfig();
  otaState.devices = deviceIds;
  otaEls.deviceChipList.innerHTML = "";

  if (!deviceIds.length) {
    const empty = document.createElement("span");
    empty.className = "device-chip-empty";
    empty.textContent = `Không tìm thấy thiết bị nào dưới node /${cfg.basePath}.`;
    otaEls.deviceChipList.appendChild(empty);
    return;
  }

  deviceIds.forEach((id) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `device-chip${id === cfg.deviceId ? " active" : ""}`;
    btn.textContent = id;
    btn.addEventListener("click", () => {
      otaEls.deviceId.value = id;
      otaState.lastStatusKey = "";
      saveConfig();
      renderDeviceChips(otaState.devices);
      appendLog("INFO", `Chuyển sang thiết bị: ${id}`);
      startPolling();
    });
    otaEls.deviceChipList.appendChild(btn);
  });
}

async function scanDevices() {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(cfg.basePath, { shallow: "true" });
  } catch (err) {
    showAlert(otaEls.connectAlert, "error", err.message);
    return;
  }

  appendLog("INFO", `Đang quét danh sách thiết bị tại /${cfg.basePath}.json?shallow=true ...`);
  try {
    const res = await fetch(url, { method: "GET", cache: "no-store" });
    if (!res.ok) {
      const msg = explainFetchError(null, res, "Quét thiết bị Firebase");
      showAlert(otaEls.connectAlert, "error", msg);
      appendLog("ERROR", msg);
      return;
    }
    const data = await res.json();
    const ids = data && typeof data === "object" ? Object.keys(data).sort() : [];
    renderDeviceChips(ids);
    showAlert(otaEls.connectAlert, "ok", `Đã phát hiện ${ids.length} thiết bị dưới /${cfg.basePath}.`);
    appendLog("INFO", `Tìm thấy ${ids.length} thiết bị: ${ids.join(", ") || "(trống)"}`);
  } catch (err) {
    const msg = explainFetchError(err, null, "Quét thiết bị Firebase");
    showAlert(otaEls.connectAlert, "error", msg);
    appendLog("ERROR", msg);
  }
}

function renderWiringGuide(action) {
  const profile = KIT_PROFILES[action] || KIT_PROFILES.flash_esp8266;
  otaEls.wiringTitle.textContent = profile.wiringTitle;
  otaEls.wiringTargetCol.textContent = profile.targetCol;
  otaEls.wiringKitBadge.textContent = profile.badgeText;
  otaEls.wiringKitBadge.className = `kit-badge ${profile.badgeClass}`;

  otaEls.wiringBody.innerHTML = profile.pins
    .map(([src, dir, dst, fn]) => `
      <tr>
        <td><code>${src}</code></td>
        <td>${dir}</td>
        <td><code>${dst}</code></td>
        <td>${fn}</td>
      </tr>
    `)
    .join("");

  otaEls.wiringNote.className = `kit-wiring-note ${profile.noteLevel}`;
  otaEls.wiringNote.innerHTML = profile.noteHtml;
}

function setTargetMode(action, updateAddress = true) {
  const safeAction = KIT_PROFILES[action] ? action : "flash_esp8266";
  const profile = KIT_PROFILES[safeAction];
  otaState.action = safeAction;
  otaEls.targetActionPill.textContent = `action: ${safeAction}`;

  otaEls.modeSegments.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.action === safeAction);
  });

  const isSelf = safeAction === "flash_self";
  otaEls.flashAddress.disabled = isSelf;
  otaEls.quickOffsetBtns.forEach((btn) => {
    btn.disabled = isSelf;
  });

  otaEls.flashAddress.placeholder = profile.offsetPlaceholder;
  if (updateAddress) {
    otaEls.flashAddress.value = profile.defaultOffset;
  }

  renderWiringGuide(safeAction);
}

async function fetchGithubReleases() {
  const repo = (otaEls.githubRepo.value || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "");
  if (!repo || !repo.includes("/")) {
    showAlert(otaEls.flashAlert, "error", "Tên GitHub Repo phải có dạng owner/repo (vd: minhkaiyo/esp-ota-firmware).");
    return;
  }

  saveConfig();
  otaEls.fetchReleasesBtn.disabled = true;
  otaEls.fetchReleasesBtn.textContent = "Đang tải...";
  showAlert(otaEls.flashAlert, "info", `Đang lấy danh sách Releases từ github.com/${repo}...`);

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=15`;
    const res = await fetch(apiUrl, {
      headers: { Accept: "application/vnd.github+json" }
    });

    if (!res.ok) {
      let msg = explainFetchError(null, res, "GitHub Releases API");
      if (res.status === 403) {
        msg = "GitHub API bị giới hạn tốc độ (403 Rate Limit). Thử lại sau hoặc dán trực tiếp HTTPS URL .bin / .hex.";
      } else if (res.status === 404) {
        msg = `Không tìm thấy repository "${repo}" hoặc repo đang để chế độ Private (404).`;
      }
      showAlert(otaEls.flashAlert, "error", msg);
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
          const lower = (asset.name || "").toLowerCase();
          if (lower.endsWith(".bin") || lower.endsWith(".hex")) {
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

    otaState.releasesAssets = assets;
    otaEls.releaseAssetSelect.innerHTML = "";

    if (!assets.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "-- Không tìm thấy file .bin / .hex nào trong Releases --";
      otaEls.releaseAssetSelect.appendChild(opt);
      showAlert(otaEls.flashAlert, "error", `Repo ${repo} chưa có release đính kèm file .bin hoặc .hex.`);
      appendLog("WARN", `Repo ${repo} không có asset .bin / .hex.`);
      return;
    }

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = `-- Chọn 1 trong ${assets.length} file firmware --`;
    otaEls.releaseAssetSelect.appendChild(placeholder);

    assets.forEach((item, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = `[${item.tag}] ${item.name} (${item.sizeKb} KB)`;
      otaEls.releaseAssetSelect.appendChild(opt);
    });

    if (!otaEls.firmwareUrl.value.trim()) {
      otaEls.releaseAssetSelect.value = "0";
      applySelectedReleaseAsset(0);
    }

    showAlert(otaEls.flashAlert, "ok", `Đã tải ${assets.length} file firmware từ GitHub Releases.`);
    appendLog("INFO", `GitHub Releases (${repo}): tìm thấy ${assets.length} file firmware.`);
  } catch (err) {
    const msg = explainFetchError(err, null, "GitHub Releases API");
    showAlert(otaEls.flashAlert, "error", msg);
    appendLog("ERROR", msg);
  } finally {
    otaEls.fetchReleasesBtn.disabled = false;
    otaEls.fetchReleasesBtn.textContent = "Tải Releases";
  }
}

function applySelectedReleaseAsset(index) {
  const asset = otaState.releasesAssets[index];
  if (!asset) return;
  otaEls.firmwareUrl.value = asset.url;
  otaEls.firmwareVersion.value = asset.tag;
  appendLog("INFO", `Đã chọn firmware [${asset.tag}] ${asset.name} (${asset.sizeKb} KB)`);
}

async function sendCommandToFirebase(payload, label, extraNote = "") {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(`${cfg.basePath}/${cfg.deviceId}/command`);
  } catch (err) {
    showAlert(otaEls.flashAlert, "error", err.message);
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
      showAlert(otaEls.flashAlert, "error", msg);
      appendLog("ERROR", msg);
      return;
    }

    const baseOkMsg = `Đã gửi lệnh "${label}" (${payload.cmd_id}) lên Firebase thành công.`;
    if (extraNote) {
      showAlert(otaEls.flashAlert, "info", `${baseOkMsg} ${extraNote}`);
      appendLog("WARN", extraNote);
    } else {
      showAlert(otaEls.flashAlert, "ok", baseOkMsg);
    }
    appendLog("OK", `Firebase đã nhận lệnh ${payload.cmd_id} (${payload.action}).`);

    setTimeout(() => fetchStatusOnce(false), 600);
  } catch (err) {
    const msg = explainFetchError(err, null, `Gửi lệnh ${label}`);
    showAlert(otaEls.flashAlert, "error", msg);
    appendLog("ERROR", msg);
  }
}

function handleFlashCommand() {
  const url = (otaEls.firmwareUrl.value || "").trim();
  const version = (otaEls.firmwareVersion.value || "").trim() || "manual";
  const profile = KIT_PROFILES[otaState.action] || KIT_PROFILES.flash_esp8266;
  const address = otaState.action === "flash_self" ? "" : (otaEls.flashAddress.value || "").trim();

  if (!url) {
    showAlert(otaEls.flashAlert, "error", "Vui lòng nhập Firmware HTTPS URL hoặc chọn từ GitHub Releases.");
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    showAlert(otaEls.flashAlert, "error", "Firmware URL phải bắt đầu bằng https:// hoặc http://.");
    return;
  }
  if (profile.offsetRequired && !/^0x[0-9a-f]+$/i.test(address)) {
    showAlert(otaEls.flashAlert, "error", "Flash Offset phải ở dạng hex hợp lệ (ví dụ: 0x00000 hoặc 0x10000).");
    return;
  }
  if (!profile.offsetRequired && otaState.action !== "flash_self" && address && !/^0x[0-9a-f]+$/i.test(address)) {
    showAlert(otaEls.flashAlert, "error", "Flash Offset nếu nhập phải ở dạng hex hợp lệ (ví dụ: 0x00000 hoặc 0x08000000).");
    return;
  }

  const payload = {
    cmd_id: `cmd-${Date.now()}`,
    action: otaState.action,
    target_kit: profile.kit,
    url,
    version,
    address,
    issued_at: new Date().toISOString()
  };

  let extraNote = "";
  if (otaState.action === "flash_arduino_avr") {
    extraNote = "Lưu ý: Firmware ESP32 Master mặc định cần bổ sung module STK500 ở bản kế tiếp để xử lý lệnh flash_arduino_avr (JSON đã gửi chuẩn cho firmware tự phát triển).";
  } else if (otaState.action === "flash_stm32") {
    extraNote = "Lưu ý: Firmware ESP32 Master mặc định cần bổ sung module UART AN3155 ở bản kế tiếp để xử lý lệnh flash_stm32 (JSON đã gửi chuẩn cho firmware tự phát triển).";
  }

  sendCommandToFirebase(payload, otaState.action, extraNote);
}

function formatSpinLabel(speed) {
  if (speed === 0) return "ĐANG DỪNG";
  if (speed < 0) return `Quay Trái ${speed}%`;
  return `Quay Phải +${speed}%`;
}

function updateServoModePill() {
  if (!otaEls.servoAnglePill) return;
  if (otaState.servoMode === "360") {
    otaEls.servoAnglePill.textContent = `Servo 360°: ${formatSpinLabel(otaState.spinSpeed)}`;
  } else {
    otaEls.servoAnglePill.textContent = `Góc hiện tại: ${otaState.servoAngle}°`;
  }
}

function setServoMode(mode) {
  const normalized = mode === "180" ? "180" : "360";
  otaState.servoMode = normalized;

  if (otaEls.servo360Box) otaEls.servo360Box.hidden = normalized !== "360";
  if (otaEls.servo180Box) otaEls.servo180Box.hidden = normalized !== "180";

  otaEls.servoModeBtns.forEach((btn) => {
    const isActive = btn.dataset.servoMode === normalized;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });

  updateServoModePill();
}

function updateSpinUI(speed, syncSlider = true) {
  const clamped = Math.max(-100, Math.min(100, Math.round(Number(speed) || 0)));
  otaState.spinSpeed = clamped;

  if (syncSlider && otaEls.spinSlider) {
    otaEls.spinSlider.value = String(clamped);
  }
  if (otaEls.spinStatusText) {
    otaEls.spinStatusText.textContent = formatSpinLabel(clamped);
    otaEls.spinStatusText.classList.toggle("is-stop", clamped === 0);
    otaEls.spinStatusText.classList.toggle("is-left", clamped < 0);
    otaEls.spinStatusText.classList.toggle("is-right", clamped > 0);
  }
  otaEls.spinPresetBtns.forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.spinSpeed) === clamped);
  });

  updateServoModePill();
}

function updateServoGaugeUI(angle, syncSlider = true) {
  const clamped = Math.max(0, Math.min(180, Math.round(Number(angle) || 0)));
  otaState.servoAngle = clamped;

  if (syncSlider && otaEls.servoSlider) {
    otaEls.servoSlider.value = String(clamped);
  }
  if (otaEls.servoReadout) {
    otaEls.servoReadout.textContent = `${clamped}°`;
  }
  updateServoModePill();
  if (otaEls.servoNeedle) {
    const rotationDeg = clamped - 90;
    otaEls.servoNeedle.style.transform = `rotate(${rotationDeg}deg)`;
  }
  if (otaEls.servoArcActive) {
    const arcLen = 289.03;
    const offset = arcLen * (1 - clamped / 180);
    otaEls.servoArcActive.style.strokeDashoffset = offset.toFixed(2);
  }
  otaEls.servoPresetBtns.forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.servoAngle) === clamped);
  });
}

function updateControlTogglesUI() {
  if (otaEls.sweepBtn) {
    otaEls.sweepBtn.classList.toggle("is-on", otaState.sweepActive);
    otaEls.sweepBtn.setAttribute("aria-pressed", String(otaState.sweepActive));
    otaEls.sweepBtn.textContent = otaState.sweepActive
      ? "Tắt Quét tự động (Sweep: ĐANG BẬT)"
      : "Bật Quét tự động (Sweep 0°↔180°)";
  }
  if (otaEls.ledD8Btn) {
    otaEls.ledD8Btn.classList.toggle("is-on", otaState.ledD8Active);
    otaEls.ledD8Btn.setAttribute("aria-pressed", String(otaState.ledD8Active));
    otaEls.ledD8Btn.textContent = otaState.ledD8Active
      ? "Tắt LED D8 (GPIO15: ĐANG BẬT)"
      : "Bật LED D8 (GPIO15)";
  }
}

async function sendControlCommand(payload, label = "Điều khiển") {
  const cfg = getConfig();
  let url;
  try {
    url = buildFirebaseUrl(`${cfg.basePath}/${cfg.deviceId}/control`);
  } catch (err) {
    showAlert(otaEls.controlAlert, "error", err.message);
    return false;
  }

  const body = {
    cmd_id: `ctrl-${Date.now()}`,
    ...payload
  };

  appendLog("TX", `Gửi control (${label}) tới ${cfg.deviceId}: ${JSON.stringify(body)}`);
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const msg = explainFetchError(null, res, `Gửi lệnh ${label}`);
      showAlert(otaEls.controlAlert, "error", msg);
      appendLog("ERROR", msg);
      return false;
    }

    showAlert(otaEls.controlAlert, "ok", `Đã gửi "${label}" (${body.cmd_id}) lên Firebase control.json.`);
    appendLog("OK", `Firebase control.json đã nhận (${body.cmd_id}).`);
    setTimeout(() => fetchStatusOnce(false), 450);
    return true;
  } catch (err) {
    const msg = explainFetchError(err, null, `Gửi lệnh ${label}`);
    showAlert(otaEls.controlAlert, "error", msg);
    appendLog("ERROR", msg);
    return false;
  }
}

function dispatchServoAngle(angle) {
  const clamped = Math.max(0, Math.min(180, Math.round(Number(angle) || 0)));
  otaState.servoPendingSend = false;
  otaState.lastSentServo = clamped;
  sendControlCommand({ servo: clamped }, `Servo ${clamped}°`);
}

function dispatchSpinSpeed(speed) {
  const clamped = Math.max(-100, Math.min(100, Math.round(Number(speed) || 0)));
  otaState.spinPendingSend = false;
  otaState.lastSentSpin = clamped;
  const rawCmd = clamped === 0 ? "STOP" : `SPIN:${clamped}`;
  const label = clamped === 0 ? "Dừng Servo 360° (STOP)" : `Servo 360° (${rawCmd})`;
  sendControlCommand({ raw_cmd: rawCmd }, label);
}

function handleServoStopAll() {
  clearTimeout(otaState.servoDebounceTimer);
  clearTimeout(otaState.spinDebounceTimer);
  otaState.servoPendingSend = false;
  otaState.spinPendingSend = false;
  otaState.isDraggingServo = false;
  otaState.lastSentSpin = 0;
  otaState.sweepActive = false;
  updateControlTogglesUI();
  updateSpinUI(0, true);
  sendControlCommand({ raw_cmd: "STOP" }, "DỪNG HẲN SERVO (STOP)");
}

function handleServoPulse(dir) {
  const rawMs = Number(otaEls.pulseMs?.value);
  const rawSpeed = Number(otaEls.pulseSpeed?.value);
  const ms = Math.max(50, Math.min(3000, Math.round(Number.isFinite(rawMs) && rawMs > 0 ? rawMs : 250)));
  const speed = Math.max(15, Math.min(100, Math.round(Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 50)));

  if (otaEls.pulseMs) otaEls.pulseMs.value = String(ms);
  if (otaEls.pulseSpeed) otaEls.pulseSpeed.value = String(speed);

  const signedSpeed = (dir < 0 ? -1 : 1) * speed;
  const rawCmd = `PULSE:${signedSpeed}:${ms}`;
  const dirLabel = dir < 0 ? "Nhích Trái" : "Nhích Phải";
  sendControlCommand({ raw_cmd: rawCmd }, `${dirLabel} (${rawCmd})`);
}

function handleRawUartSend() {
  if (!otaEls.rawUartInput) return;
  const cmd = otaEls.rawUartInput.value.trim();
  if (!cmd) {
    showAlert(otaEls.controlAlert, "error", "Vui lòng nhập lệnh UART trước khi gửi.");
    otaEls.rawUartInput.focus();
    return;
  }
  sendControlCommand({ raw_cmd: cmd }, `UART "${cmd}"`);
}

function handleSimpleAction(action, label) {
  const payload = {
    cmd_id: `cmd-${Date.now()}`,
    action,
    target_kit: (KIT_PROFILES[otaState.action] || KIT_PROFILES.flash_esp8266).kit,
    issued_at: new Date().toISOString()
  };
  sendCommandToFirebase(payload, label);
}

function bindEvents() {
  otaEls.hubTargetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      showHubView(btn.dataset.hubTarget, true);
    });
  });

  window.addEventListener("hashchange", () => {
    showHubView(resolveHubFromHash(window.location.hash), false);
  });

  otaEls.firebaseForm.addEventListener("submit", (e) => {
    e.preventDefault();
    otaState.lastStatusKey = "";
    startPolling();
  });

  otaEls.stopPollingBtn.addEventListener("click", () => stopPolling(false));
  otaEls.scanDevicesBtn.addEventListener("click", scanDevices);
  otaEls.scanDevicesInlineBtn.addEventListener("click", scanDevices);
  otaEls.refreshStatusBtn.addEventListener("click", () => fetchStatusOnce(true));

  otaEls.modeSegments.forEach((btn) => {
    btn.addEventListener("click", () => {
      setTargetMode(btn.dataset.action, true);
      saveConfig();
    });
  });

  otaEls.quickOffsetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (otaState.action === "flash_self") return;
      otaEls.flashAddress.value = btn.dataset.kitsOffset;
    });
  });

  otaEls.fetchReleasesBtn.addEventListener("click", fetchGithubReleases);

  otaEls.releaseAssetSelect.addEventListener("change", (e) => {
    const idx = Number(e.target.value);
    if (e.target.value !== "" && !Number.isNaN(idx)) {
      applySelectedReleaseAsset(idx);
    }
  });

  otaEls.sendFlashBtn.addEventListener("click", handleFlashCommand);
  otaEls.resetTargetBtn.addEventListener("click", () => handleSimpleAction("reset_target", "Reset Target (UART2)"));
  otaEls.checkGithubBtn.addEventListener("click", () => handleSimpleAction("check_github", "Ép check GitHub Manifest"));

  otaEls.clearLogBtn.addEventListener("click", () => {
    otaEls.logConsole.textContent = "";
    appendLog("INFO", "Đã xóa nhật ký.");
  });

  otaEls.navItems.forEach((item) => {
    item.addEventListener("click", () => {
      otaEls.navItems.forEach((n) => n.classList.remove("active"));
      item.classList.add("active");
    });
  });

  if (otaEls.localIpInput) {
    otaEls.localIpInput.addEventListener("input", () => {
      const raw = otaEls.localIpInput.value.trim();
      if (raw) {
        const cleaned = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim();
        if (cleaned) {
          saveLocalIp(cleaned);
          updateLocalModeUI(cleaned, false);
        }
      } else if (otaEls.openLocalDirectBtn) {
        otaEls.openLocalDirectBtn.textContent = `⚡ Mở Mode Local (http://${DEFAULT_LOCAL_IP}/)`;
      }
    });

    otaEls.localIpInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleOpenLocalDirect();
      }
    });
  }

  if (otaEls.openLocalDirectBtn) {
    otaEls.openLocalDirectBtn.addEventListener("click", handleOpenLocalDirect);
  }

  if (otaEls.servoStopBtn) {
    otaEls.servoStopBtn.addEventListener("click", handleServoStopAll);
  }

  otaEls.servoModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      setServoMode(btn.dataset.servoMode);
    });
  });

  if (otaEls.spinSlider) {
    otaEls.spinSlider.addEventListener("input", (e) => {
      const speed = Number(e.target.value);
      updateSpinUI(speed, false);
      otaState.spinPendingSend = true;
      clearTimeout(otaState.spinDebounceTimer);
      otaState.spinDebounceTimer = setTimeout(() => {
        dispatchSpinSpeed(speed);
      }, SERVO_DEBOUNCE_MS);
    });

    otaEls.spinSlider.addEventListener("change", (e) => {
      const speed = Number(e.target.value);
      updateSpinUI(speed, false);
      if (otaState.spinPendingSend || otaState.lastSentSpin !== speed) {
        clearTimeout(otaState.spinDebounceTimer);
        dispatchSpinSpeed(speed);
      }
    });
  }

  otaEls.spinPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const speed = Number(btn.dataset.spinSpeed);
      clearTimeout(otaState.spinDebounceTimer);
      updateSpinUI(speed, true);
      dispatchSpinSpeed(speed);
    });
  });

  if (otaEls.pulseLeftBtn) {
    otaEls.pulseLeftBtn.addEventListener("click", () => handleServoPulse(-1));
  }

  if (otaEls.pulseRightBtn) {
    otaEls.pulseRightBtn.addEventListener("click", () => handleServoPulse(1));
  }

  if (otaEls.servoSlider) {
    const markDragging = () => {
      otaState.isDraggingServo = true;
    };
    const clearDragging = () => {
      otaState.isDraggingServo = false;
    };

    otaEls.servoSlider.addEventListener("pointerdown", markDragging);
    otaEls.servoSlider.addEventListener("mousedown", markDragging);
    otaEls.servoSlider.addEventListener("touchstart", markDragging, { passive: true });
    otaEls.servoSlider.addEventListener("pointerup", clearDragging);
    otaEls.servoSlider.addEventListener("mouseup", clearDragging);
    otaEls.servoSlider.addEventListener("touchend", clearDragging);
    otaEls.servoSlider.addEventListener("pointercancel", clearDragging);

    otaEls.servoSlider.addEventListener("input", (e) => {
      const angle = Number(e.target.value);
      updateServoGaugeUI(angle, false);
      otaState.servoPendingSend = true;
      clearTimeout(otaState.servoDebounceTimer);
      otaState.servoDebounceTimer = setTimeout(() => {
        dispatchServoAngle(angle);
      }, SERVO_DEBOUNCE_MS);
    });

    otaEls.servoSlider.addEventListener("change", (e) => {
      otaState.isDraggingServo = false;
      const angle = Number(e.target.value);
      updateServoGaugeUI(angle, false);
      if (otaState.servoPendingSend || otaState.lastSentServo !== angle) {
        clearTimeout(otaState.servoDebounceTimer);
        dispatchServoAngle(angle);
      }
    });
  }

  otaEls.servoPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const angle = Number(btn.dataset.servoAngle);
      otaState.isDraggingServo = false;
      clearTimeout(otaState.servoDebounceTimer);
      updateServoGaugeUI(angle, true);
      dispatchServoAngle(angle);
    });
  });

  if (otaEls.sweepBtn) {
    otaEls.sweepBtn.addEventListener("click", () => {
      otaState.sweepActive = !otaState.sweepActive;
      updateControlTogglesUI();
      sendControlCommand(
        { sweep: otaState.sweepActive ? 1 : 0 },
        otaState.sweepActive ? "Bật Sweep 0°↔180°" : "Tắt Sweep"
      );
    });
  }

  if (otaEls.ledD8Btn) {
    otaEls.ledD8Btn.addEventListener("click", () => {
      otaState.ledD8Active = !otaState.ledD8Active;
      updateControlTogglesUI();
      sendControlCommand(
        { led_d8: otaState.ledD8Active ? 1 : 0 },
        otaState.ledD8Active ? "Bật LED D8" : "Tắt LED D8"
      );
    });
  }

  if (otaEls.sendRawUartBtn) {
    otaEls.sendRawUartBtn.addEventListener("click", handleRawUartSend);
  }

  if (otaEls.rawUartInput) {
    otaEls.rawUartInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleRawUartSend();
      }
    });
  }
}

function initOtaHub() {
  if (!otaEls.rtdbUrl.value) otaEls.rtdbUrl.value = DEFAULT_RTDB_URL;
  if (!otaEls.basePath.value) otaEls.basePath.value = DEFAULT_BASE_PATH;
  if (!otaEls.deviceId.value) otaEls.deviceId.value = DEFAULT_DEVICE_ID;
  if (!otaEls.githubRepo.value) otaEls.githubRepo.value = DEFAULT_GITHUB_REPO;

  loadConfig();
  loadLocalIp();
  setTargetMode(otaState.action, false);
  setServoMode("360");
  updateSpinUI(0, true);
  updateServoGaugeUI(otaState.servoAngle, true);
  updateControlTogglesUI();
  bindEvents();

  appendLog("INFO", "Sẵn sàng ESP32 Multi-Kit Gateway & OTA Hub.");

  const initialHub = resolveHubFromHash(window.location.hash);
  showHubView(initialHub, false);
}

document.addEventListener("DOMContentLoaded", initOtaHub);
