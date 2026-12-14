/**
 * @file popup.js
 * @description Core logic for the getcomics.info downloader interface.
 */

// DOM Elements
const seriesList = document.getElementById("series-list");
const addSeriesButton = document.getElementById("add-series");
const seriesInput = document.getElementById("comic-series");
const dateInput = document.getElementById("comic-series-date");
const seriesSearchInput = document.getElementById("series-search");
const getRecentButton = document.getElementById("get-recent");
const getRecentLabel = document.getElementById("get-recent-label");
const pauseResumeButton = document.getElementById("pause-resume");
const cancelBatchButton = document.getElementById("cancel-batch");
const dismissRunButton = document.getElementById("dismiss-run");
const runDock = document.getElementById("run-dock");
const logSection = document.getElementById("log-section");
const logTopSlot = document.getElementById("log-top-slot");
const logBottomSlot = document.getElementById("log-bottom-slot");
const terminal = document.getElementById("terminal");
const verboseCheckbox = document.getElementById("verboseCheckbox");
const selectAllCheckbox = document.getElementById("selectAllCheckbox");
const progressBar = document.getElementById("progress-bar");
const seriesProgressBar = document.getElementById("series-progress-bar");
const seriesProgressText = document.getElementById("series-progress-text");
const statusText = document.getElementById("status-text");
const imageContainer = document.getElementById("imageContainer");
const currentComicImg = document.getElementById("current-comic-img");
const downloadingTitle = document.getElementById("downloadingTitle");
const emptyState = document.getElementById("empty-state");
const emptyStateTitle = document.getElementById("empty-state-title");
const emptyStateSubtitle = document.getElementById("empty-state-subtitle");
const clearLogsButton = document.getElementById("clear-logs");
const darkModeToggle = document.getElementById("dark-mode-toggle");

// Data Management Elements
const exportButton = document.getElementById("export-data");
const importButton = document.getElementById("import-data");
const importFileInput = document.getElementById("import-file-input");

// File Progress Elements
const fileProgressDetails = document.getElementById("file-progress-details");
const currentFileName = document.getElementById("current-file-name");
const currentFileSpeed = document.getElementById("current-file-speed");
const fileProgressBar = document.getElementById("file-progress-bar");
const currentFileSize = document.getElementById("current-file-size");
const currentFilePercent = document.getElementById("current-file-percent");
const skipFileButton = document.getElementById("skip-file");

const DEFAULT_TITLE = "getcomics.info downloader";
const MAX_LOG_LINES = 500;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// In-Memory State (single source of truth)
let seriesData = [];
let seriesStats = {};
const selectedKeys = new Set();
const expandedSeries = new Set();
const cardStatuses = new Map();

// Run Control State
let isProcessing = false;
let isPaused = false;
let isCancelled = false;
let isSkipping = false;
let currentDownloadId = null;
let batchAbortController = null;
let pauseWaiters = [];
const runTotals = { downloaded: 0, failed: 0 };

// ============================================================================
// Helpers & Utilities
// ============================================================================

function svgIcon(id, cls = "icon") {
    return `<svg class="${cls}" aria-hidden="true"><use href="#${id}"></use></svg>`;
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function seriesKey(name) {
    return name.toLowerCase();
}

function findSeries(name) {
    const key = seriesKey(name);
    return seriesData.find(s => seriesKey(s.name) === key);
}

function getStats(name) {
    const entry = seriesStats[seriesKey(name)];
    if (!entry) return { downloaded: 0, failed: 0, failures: [] };
    return {
        downloaded: entry.downloaded || 0,
        failed: entry.failed || 0,
        failures: Array.isArray(entry.failures) ? entry.failures : []
    };
}

function getCardElement(name) {
    return seriesList.querySelector(`.series-card[data-name="${CSS.escape(name)}"]`);
}

function sorted(list) {
    return [...list].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

function parseDate(dateString) {
    const [y, m, d] = dateString.split("-").map(n => parseInt(n, 10));
    return new Date(y, m - 1, d);
}

function parseComicTime(dtString) {
    if (!dtString) return null;
    const trimmed = dtString.trim();
    if (DATE_REGEX.test(trimmed)) {
        return parseDate(trimmed);
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getCurrentDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getCurrentTime() {
    return new Date().toTimeString().split(" ")[0];
}

function formatBytes(bytes, decimals = 2) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1) return "< 1 B";
    const k = 1024;
    const dm = Math.max(0, decimals);
    const sizes = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

function isValidHttpUrl(url) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
        return false;
    }
}

function validateRegexInput(inputEl) {
    const pattern = inputEl.value;
    if (!pattern) {
        inputEl.classList.remove("invalid");
        inputEl.title = "";
        return true;
    }
    try {
        new RegExp(pattern, "i");
        inputEl.classList.remove("invalid");
        inputEl.title = "";
        return true;
    } catch (err) {
        inputEl.classList.add("invalid");
        inputEl.title = `Invalid regex: ${err.message}`;
        return false;
    }
}

// ============================================================================
// Storage Layer
// ============================================================================

async function saveSeriesSync() {
    const payload = seriesData.map(s => {
        const entry = {
            name: s.name,
            date: s.date,
            filters: Array.isArray(s.filters) ? s.filters : []
        };
        if (s.lastCheckedAt) entry.lastCheckedAt = s.lastCheckedAt;
        return entry;
    });

    try {
        await chrome.storage.sync.set({ comicSeries: payload });
    } catch (err) {
        log(`Failed to sync series list (${err.message}). If you have many series, consider exporting a backup.`, false, "error");
    }
}

async function saveStatsLocal() {
    try {
        await chrome.storage.local.set({ seriesStats });
    } catch (err) {
        log(`Failed to save download stats: ${err.message}`, true, "warning");
    }
}

async function loadInitialData() {
    const [syncData, localData] = await Promise.all([
        chrome.storage.sync.get(["comicSeries", "getcomics_checkboxStatus", "darkMode"]),
        chrome.storage.local.get("seriesStats")
    ]);

    seriesStats = {};
    for (const [k, v] of Object.entries(localData.seriesStats || {})) {
        if (!v || typeof v !== "object") continue;
        seriesStats[k] = {
            downloaded: v.downloaded || 0,
            failed: v.failed || 0,
            failures: Array.isArray(v.failures) ? v.failures : []
        };
    }
    const rawSeries = Array.isArray(syncData.comicSeries) ? syncData.comicSeries : [];

    let migratedStats = false;
    seriesData = rawSeries.map(item => {
        const key = seriesKey(item.name);
        if (typeof item.downloaded === "number" || typeof item.failed === "number") {
            const existing = seriesStats[key] || { downloaded: 0, failed: 0, failures: [] };
            seriesStats[key] = {
                downloaded: Math.max(existing.downloaded || 0, item.downloaded || 0),
                failed: Math.max(existing.failed || 0, item.failed || 0),
                failures: Array.isArray(existing.failures) ? existing.failures : []
            };
            migratedStats = true;
        }
        return {
            name: item.name,
            date: item.date || getCurrentDate(),
            filters: Array.isArray(item.filters) ? item.filters : [],
            ...(item.lastCheckedAt ? { lastCheckedAt: item.lastCheckedAt } : {})
        };
    });

    if (migratedStats) {
        saveStatsLocal();
        saveSeriesSync();
    }

    if (syncData.getcomics_checkboxStatus) {
        verboseCheckbox.checked = true;
    }

    if (syncData.darkMode === "enabled" || syncData.darkMode === "disabled") {
        applyTheme(syncData.darkMode === "enabled", false);
    } else {
        syncDarkModeButtonIcon();
    }

    displaySeries();
}

// ============================================================================
// Theme & Terminal Logging
// ============================================================================

function syncDarkModeButtonIcon() {
    const isDark = document.documentElement.classList.contains("dark-mode");
    darkModeToggle.innerHTML = svgIcon(isDark ? "icon-sun" : "icon-moon");
}

function applyTheme(isDark, persist = true) {
    document.documentElement.classList.toggle("dark-mode", isDark);
    const val = isDark ? "enabled" : "disabled";
    localStorage.setItem("darkMode", val);
    if (persist) {
        chrome.storage.sync.set({ darkMode: val }).catch(() => {});
    }
    syncDarkModeButtonIcon();
}

function appendTerminalLine(lineEl) {
    const wasNearBottom = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 40;
    terminal.appendChild(lineEl);
    while (terminal.childElementCount > MAX_LOG_LINES) {
        terminal.firstElementChild.remove();
    }
    if (wasNearBottom) {
        terminal.scrollTop = terminal.scrollHeight;
    }
}

function log(text, isVerbose = false, type = "info") {
    if (isVerbose && !verboseCheckbox.checked) return;

    const line = document.createElement("div");
    line.className = "terminal-line";

    const timeSpan = document.createElement("span");
    timeSpan.className = "log-time";
    timeSpan.textContent = `[${getCurrentTime()}]`;

    const contentSpan = document.createElement("span");
    contentSpan.className = `log-${type}`;
    contentSpan.textContent = ` ${text}`;

    line.append(timeSpan, contentSpan);
    appendTerminalLine(line);
}

function logManualDownloadLink(url) {
    if (!isValidHttpUrl(url)) return;

    const line = document.createElement("div");
    line.className = "terminal-line";

    const timeSpan = document.createElement("span");
    timeSpan.className = "log-time";
    timeSpan.textContent = `[${getCurrentTime()}]`;

    const msgSpan = document.createElement("span");
    msgSpan.className = "log-error";
    msgSpan.append(" ➜ Manual Download: ");

    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.className = "manual-link";
    anchor.textContent = url;

    msgSpan.appendChild(anchor);
    line.append(timeSpan, msgSpan);
    appendTerminalLine(line);
}

// ============================================================================
// Run Control & Top Dock Management
// ============================================================================

function wakePauseWaiters() {
    const waiters = pauseWaiters;
    pauseWaiters = [];
    waiters.forEach(resolve => resolve());
}

async function checkControlState() {
    if (isCancelled) throw new Error("CANCELLED_BY_USER");
    while (isPaused) {
        await new Promise(resolve => pauseWaiters.push(resolve));
        if (isCancelled) throw new Error("CANCELLED_BY_USER");
    }
}

function abortableSleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted || isCancelled) {
            return reject(new Error("CANCELLED_BY_USER"));
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("CANCELLED_BY_USER"));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function dockRunAtTop() {
    if (logSection.parentElement !== logTopSlot) {
        logTopSlot.appendChild(logSection);
    }
    runDock.classList.remove("hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetProgressVisuals() {
    imageContainer.classList.add("hidden");
    fileProgressDetails.classList.add("hidden");
    currentComicImg.removeAttribute("src");
    downloadingTitle.textContent = "";
    progressBar.style.width = "0%";
    progressBar.classList.remove("paused");
    seriesProgressBar.style.width = "0%";
    seriesProgressText.textContent = "";
    statusText.textContent = "";
    resetFileProgressUI();
}

function resetFileProgressUI() {
    fileProgressBar.style.width = "0%";
    currentFilePercent.textContent = "0%";
    currentFileSize.textContent = "";
    currentFileSpeed.textContent = "";
    currentFileName.textContent = "Starting...";
}

function dismissRunDock() {
    if (isProcessing) return;
    runDock.classList.add("hidden");
    if (logSection.parentElement !== logBottomSlot) {
        logBottomSlot.appendChild(logSection);
    }
    resetProgressVisuals();
}

function setEditingLocked(locked) {
    seriesInput.disabled = locked;
    dateInput.disabled = locked;
    importButton.disabled = locked;
    addSeriesButton.disabled = locked || seriesInput.value.trim() === "";

    seriesList.querySelectorAll(".remove-btn, .editable-date, .add-filter-btn, .filter-input, .filter-type, .filter-remove, .series-checkbox, .clear-failures-btn, .failure-remove")
        .forEach(el => { el.disabled = locked; });
    selectAllCheckbox.disabled = locked;
}

function setCardStatus(name, state, badgeText) {
    const key = seriesKey(name);
    cardStatuses.set(key, { state, badgeText });
    const card = getCardElement(name);
    if (!card) return;

    card.classList.remove("processing", "completed");
    if (state === "processing") card.classList.add("processing");
    if (state === "completed") card.classList.add("completed");

    const badge = card.querySelector(".status-badge");
    if (badge) {
        badge.textContent = badgeText;
        badge.className = "status-badge";
        if (state === "processing") badge.classList.add("status-active");
        else if (state === "error") badge.classList.add("status-error");
        else badge.classList.add("status-idle");
    }
}

function finishProcessUI(wasCancelled) {
    isProcessing = false;
    isPaused = false;
    isCancelled = false;
    isSkipping = false;
    currentDownloadId = null;
    batchAbortController = null;
    wakePauseWaiters();

    // Clear any cards left in processing state (e.g., on cancel)
    for (const [key, info] of cardStatuses.entries()) {
        if (info.state === "processing") {
            const s = seriesData.find(obj => seriesKey(obj.name) === key);
            if (s) setCardStatus(s.name, "idle", wasCancelled ? "Cancelled" : "Idle");
        }
    }

    pauseResumeButton.classList.add("hidden");
    cancelBatchButton.classList.add("hidden");
    dismissRunButton.classList.remove("hidden");
    progressBar.classList.remove("paused");
    document.title = DEFAULT_TITLE;

    setEditingLocked(false);
    updateSelectionUI();
}

// ============================================================================
// Cover Zoom Overlay
// ============================================================================

function openCoverOverlay() {
    const src = currentComicImg.getAttribute("src");
    if (!src) return;

    const overlay = document.createElement("div");
    overlay.className = "cover-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Comic cover preview");

    const big = document.createElement("img");
    big.src = src;
    big.alt = currentComicImg.alt || "Comic Cover";
    overlay.appendChild(big);

    const close = () => {
        overlay.remove();
        document.removeEventListener("keydown", onKeyDown);
    };
    const onKeyDown = (e) => {
        if (e.key === "Escape") close();
    };

    overlay.addEventListener("click", close);
    document.addEventListener("keydown", onKeyDown);
    document.body.appendChild(overlay);
}

// ============================================================================
// Series List Rendering & Selection UI
// ============================================================================

function getVisibleSeries() {
    const query = seriesSearchInput.value.trim().toLowerCase();
    const list = sorted(seriesData);
    if (!query) return list;
    return list.filter(s => s.name.toLowerCase().includes(query));
}

function updateSelectionUI() {
    const visible = getVisibleSeries();
    const visibleSelectedCount = visible.filter(s => selectedKeys.has(seriesKey(s.name))).length;
    const totalSelectedCount = seriesData.filter(s => selectedKeys.has(seriesKey(s.name))).length;

    if (visible.length === 0) {
        selectAllCheckbox.checked = false;
        selectAllCheckbox.indeterminate = false;
    } else if (visibleSelectedCount === 0) {
        selectAllCheckbox.checked = false;
        selectAllCheckbox.indeterminate = false;
    } else if (visibleSelectedCount === visible.length) {
        selectAllCheckbox.checked = true;
        selectAllCheckbox.indeterminate = false;
    } else {
        selectAllCheckbox.checked = false;
        selectAllCheckbox.indeterminate = true;
    }

    getRecentButton.disabled = isProcessing || totalSelectedCount === 0;
    getRecentLabel.textContent = totalSelectedCount > 0 ? `Get Recent (${totalSelectedCount})` : "Get Recent";
}

function buildFilterItemHtml(filter, index, locked) {
    const disabledAttr = locked ? "disabled" : "";
    return `
        <div class="filter-item" data-index="${index}">
            <select class="filter-type" aria-label="Filter type" title="Match: comic title must match this pattern. Exclude: skip titles matching this pattern." ${disabledAttr}>
                <option value="positive" ${!filter.isNegative ? "selected" : ""}>Match</option>
                <option value="negative" ${filter.isNegative ? "selected" : ""}>Exclude</option>
            </select>
            <input type="text" class="filter-input" placeholder="Regex pattern" value="${escapeHtml(filter.pattern || "")}" aria-label="Regex pattern" ${disabledAttr}>
            <button type="button" class="filter-remove" title="Remove filter" aria-label="Remove filter" ${disabledAttr}>
                ${svgIcon("icon-close", "icon icon-xs")}
            </button>
        </div>
    `;
}

function renderCardFilters(card, seriesObj) {
    const filters = seriesObj.filters || [];
    const listEl = card.querySelector(".filters-list");
    listEl.innerHTML = filters.map((f, i) => buildFilterItemHtml(f, i, isProcessing)).join("");
    listEl.querySelectorAll(".filter-input").forEach(validateRegexInput);

    const activeCount = filters.filter(f => f.pattern && f.pattern.trim() !== "").length;
    const badgeEl = card.querySelector(".filter-count-badge");
    if (badgeEl) {
        badgeEl.textContent = activeCount > 0 ? String(activeCount) : "";
        badgeEl.classList.toggle("hidden", activeCount === 0);
    }
}

function buildFailuresContentHtml(stats, locked) {
    const disabledAttr = locked ? "disabled" : "";
    const failures = stats.failures || [];
    const legacyCount = Math.max(0, (stats.failed || 0) - failures.length);

    const itemsHtml = failures.map((f, i) => {
        const safeTitle = escapeHtml(f.title || "Unknown issue");
        const titleEl = f.url && isValidHttpUrl(f.url)
            ? `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener noreferrer" class="failure-title">${safeTitle}</a>`
            : `<span class="failure-title">${safeTitle}</span>`;
        const metaParts = [f.reason || "Failed", f.date].filter(Boolean).join(" • ");
        return `
            <li class="failure-item" data-index="${i}">
                <div class="failure-info">
                    ${titleEl}
                    <span class="failure-reason">${escapeHtml(metaParts)}</span>
                </div>
                <button type="button" class="filter-remove failure-remove" title="Dismiss failure" aria-label="Dismiss failure" ${disabledAttr}>
                    ${svgIcon("icon-close", "icon icon-xs")}
                </button>
            </li>
        `;
    }).join("");

    const legacyNoteHtml = legacyCount > 0
        ? `<p class="failure-note">${legacyCount} earlier failure${legacyCount === 1 ? "" : "s"} recorded before detail tracking was added.</p>`
        : "";

    return `
        <div class="details-subhead">
            <span class="details-label details-label-danger">Failures (${stats.failed || failures.length})</span>
            <button type="button" class="clear-failures-btn" ${disabledAttr}>Clear all</button>
        </div>
        ${failures.length > 0 ? `<ul class="failures-list">${itemsHtml}</ul>` : ""}
        ${legacyNoteHtml}
    `;
}

function updateCardFailureUI(card, seriesName) {
    if (!card) return;
    const stats = getStats(seriesName);
    const hasFailures = stats.failed > 0 || stats.failures.length > 0;

    const failWrap = card.querySelector(".fail-count");
    const failVal = card.querySelector(".fail-count-value");
    if (failVal) failVal.textContent = String(stats.failed);
    if (failWrap) failWrap.classList.toggle("hidden", !hasFailures);

    const failuresSection = card.querySelector(".failures-section");
    if (failuresSection) {
        failuresSection.classList.toggle("hidden", !hasFailures);
        failuresSection.innerHTML = hasFailures ? buildFailuresContentHtml(stats, isProcessing) : "";
    }
}

function buildSeriesCard(seriesObj) {
    const { name, date, filters = [] } = seriesObj;
    const key = seriesKey(name);
    const stats = getStats(name);
    const hasFailures = stats.failed > 0 || stats.failures.length > 0;
    const isExpanded = expandedSeries.has(key);
    const isSelected = selectedKeys.has(key);
    const status = cardStatuses.get(key) || { state: "idle", badgeText: "Idle" };
    const activeFilterCount = filters.filter(f => f.pattern && f.pattern.trim() !== "").length;
    const disabledAttr = isProcessing ? "disabled" : "";

    const card = document.createElement("li");
    card.className = "series-card";
    if (isSelected) card.classList.add("selected");
    if (status.state === "processing") card.classList.add("processing");
    if (status.state === "completed") card.classList.add("completed");
    card.dataset.name = name;

    const badgeClass =
        status.state === "processing" ? "status-active" :
        status.state === "error" ? "status-error" : "status-idle";

    card.innerHTML = `
        <div class="card-header">
            <div class="series-info">
                <span class="series-name">${escapeHtml(name)}</span>
                <div class="series-meta">
                    ${svgIcon("icon-calendar", "icon icon-xs")}
                    <button type="button" class="editable-date" title="Click to edit last-checked date" ${disabledAttr}>${escapeHtml(date)}</button>
                </div>
                <div class="series-meta download-count" title="Total issues downloaded across all runs">
                    ${svgIcon("icon-download", "icon icon-xs")}
                    <span class="download-count-value">${stats.downloaded || 0}</span> downloaded
                </div>
                <div class="series-meta series-meta-danger fail-count ${hasFailures ? "" : "hidden"}">
                    <button type="button" class="fail-count-btn" title="Click to view or clear failure details">
                        ${svgIcon("icon-warning", "icon icon-xs")}
                        <span><span class="fail-count-value">${stats.failed || 0}</span> failed</span>
                    </button>
                </div>
            </div>
            <input type="checkbox" class="series-checkbox" aria-label="Select ${escapeHtml(name)}" ${isSelected ? "checked" : ""} ${disabledAttr}>
        </div>
        <div class="card-actions">
            <button type="button" class="details-toggle" title="Show failure details and regex filters" aria-expanded="${isExpanded}">
                ${svgIcon(isExpanded ? "icon-chevron-down" : "icon-chevron-right", "icon icon-xs")}
                <span>Details</span>
                <span class="filter-count-badge ${activeFilterCount > 0 ? "" : "hidden"}">${activeFilterCount || ""}</span>
            </button>
            <div class="card-spacer"></div>
            <button type="button" class="btn btn-outline btn-icon btn-icon-danger remove-btn" title="Remove Series" aria-label="Remove ${escapeHtml(name)}" ${disabledAttr}>
                ${svgIcon("icon-trash", "icon icon-sm")}
            </button>
            <span class="status-badge ${badgeClass}">${escapeHtml(status.badgeText)}</span>
        </div>
        <div class="details-content ${isExpanded ? "" : "hidden"}">
            <div class="failures-section ${hasFailures ? "" : "hidden"}">
                ${hasFailures ? buildFailuresContentHtml(stats, isProcessing) : ""}
            </div>
            <div class="details-subhead">
                <span class="details-label">Regex Filters (AND)</span>
            </div>
            <div class="filters-list">
                ${filters.map((f, i) => buildFilterItemHtml(f, i, isProcessing)).join("")}
            </div>
            <button type="button" class="add-filter-btn" title="Add a case-insensitive regex filter tested against comic titles. Use 'Match' to require a pattern or 'Exclude' to skip it (e.g. Exclude 'TPB|Annual'). All filters must pass (AND logic)." ${disabledAttr}>
                ${svgIcon("icon-plus", "icon icon-xs")}
                <span>Add Filter</span>
            </button>
        </div>
    `;

    card.querySelectorAll(".filter-input").forEach(validateRegexInput);
    return card;
}

function displaySeries() {
    const visible = getVisibleSeries();
    seriesList.innerHTML = "";

    if (seriesData.length === 0) {
        emptyStateTitle.textContent = "No comic series added yet.";
        emptyStateSubtitle.textContent = "Add your first series above to get started.";
        emptyState.classList.remove("hidden");
        updateSelectionUI();
        return;
    }

    if (visible.length === 0) {
        emptyStateTitle.textContent = "No matching series.";
        emptyStateSubtitle.textContent = "Try a different filter term.";
        emptyState.classList.remove("hidden");
        updateSelectionUI();
        return;
    }

    emptyState.classList.add("hidden");
    const fragment = document.createDocumentFragment();
    for (const s of visible) {
        fragment.appendChild(buildSeriesCard(s));
    }
    seriesList.appendChild(fragment);
    updateSelectionUI();
}

// ============================================================================
// Series & Filter Mutations
// ============================================================================

async function addSeries() {
    if (isProcessing) return;

    const name = seriesInput.value.trim().replace(/"/g, "'");
    const rawDate = dateInput.value.trim();

    if (!name) return;
    if (rawDate && !DATE_REGEX.test(rawDate)) {
        log("Invalid date format. Please use YYYY-MM-DD.", false, "error");
        return;
    }

    const date = rawDate || getCurrentDate();
    const existing = findSeries(name);

    if (existing) {
        existing.date = date;
        delete existing.lastCheckedAt;
        log(`Updated date for ${existing.name} to ${date}.`);
    } else {
        seriesData.push({ name, date, filters: [] });
        log(`Added series: ${name}.`, false, "success");
    }

    await saveSeriesSync();
    seriesInput.value = "";
    dateInput.value = "";
    addSeriesButton.disabled = true;
    displaySeries();
}

async function removeSeries(name) {
    if (isProcessing) return;

    const key = seriesKey(name);
    seriesData = seriesData.filter(s => seriesKey(s.name) !== key);
    delete seriesStats[key];
    selectedKeys.delete(key);
    expandedSeries.delete(key);
    cardStatuses.delete(key);

    await Promise.all([saveSeriesSync(), saveStatsLocal()]);
    displaySeries();
    log(`Removed ${name}.`, false, "info");
}

function openInlineDateEditor(card, dateButton, seriesObj) {
    if (isProcessing) return;

    const input = document.createElement("input");
    input.type = "date";
    input.className = "inline-date-input";
    input.value = DATE_REGEX.test(seriesObj.date) ? seriesObj.date : getCurrentDate();
    input.setAttribute("aria-label", `Edit date for ${seriesObj.name}`);

    let finalized = false;
    const finish = async (save) => {
        if (finalized) return;
        finalized = true;

        const nextDate = input.value.trim();
        if (save && DATE_REGEX.test(nextDate) && nextDate !== seriesObj.date) {
            seriesObj.date = nextDate;
            delete seriesObj.lastCheckedAt;
            dateButton.textContent = nextDate;
            await saveSeriesSync();
            log(`Updated date for ${seriesObj.name} to ${nextDate}.`);
        }
        input.replaceWith(dateButton);
    };

    input.addEventListener("change", () => finish(true));
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            finish(true);
        } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
        }
    });

    dateButton.replaceWith(input);
    input.focus();
}

async function addFilter(card, seriesObj) {
    if (isProcessing) return;
    if (!Array.isArray(seriesObj.filters)) seriesObj.filters = [];
    seriesObj.filters.push({ pattern: "", isNegative: false });

    await saveSeriesSync();
    renderCardFilters(card, seriesObj);

    const inputs = card.querySelectorAll(".filter-input");
    if (inputs.length > 0) inputs[inputs.length - 1].focus();
}

async function updateFilter(card, seriesObj, index, updates) {
    if (isProcessing || !seriesObj.filters?.[index]) return;
    Object.assign(seriesObj.filters[index], updates);
    await saveSeriesSync();

    const activeCount = seriesObj.filters.filter(f => f.pattern && f.pattern.trim() !== "").length;
    const badgeEl = card.querySelector(".filter-count-badge");
    if (badgeEl) {
        badgeEl.textContent = activeCount > 0 ? String(activeCount) : "";
        badgeEl.classList.toggle("hidden", activeCount === 0);
    }
}

async function removeFilter(card, seriesObj, index) {
    if (isProcessing || !seriesObj.filters) return;
    seriesObj.filters.splice(index, 1);
    await saveSeriesSync();
    renderCardFilters(card, seriesObj);
}

async function bumpSeriesCount(seriesName, field, detail = null) {
    const key = seriesKey(seriesName);
    if (!seriesStats[key]) {
        seriesStats[key] = { downloaded: 0, failed: 0, failures: [] };
    }
    const stats = seriesStats[key];
    if (!Array.isArray(stats.failures)) stats.failures = [];

    runTotals[field]++;

    if (field === "downloaded") {
        stats.downloaded = (stats.downloaded || 0) + 1;
        // If this issue previously failed, clear it from the failure list automatically
        if (detail?.url) {
            const prevIdx = stats.failures.findIndex(f => f.url === detail.url);
            if (prevIdx !== -1) {
                stats.failures.splice(prevIdx, 1);
                stats.failed = Math.max(stats.failures.length, (stats.failed || 0) - 1);
            }
        }
    } else if (field === "failed") {
        if (detail) {
            const entry = {
                title: detail.title || "Unknown issue",
                url: detail.url || "",
                reason: detail.reason || "Failed",
                date: getCurrentDate()
            };
            const existingIdx = entry.url ? stats.failures.findIndex(f => f.url === entry.url) : -1;
            if (existingIdx !== -1) {
                stats.failures[existingIdx] = entry;
            } else {
                stats.failures.unshift(entry);
                if (stats.failures.length > 25) stats.failures.pop();
                stats.failed = (stats.failed || 0) + 1;
            }
        } else {
            stats.failed = (stats.failed || 0) + 1;
        }
    }

    const card = getCardElement(seriesName);
    if (card) {
        const dlVal = card.querySelector(".download-count-value");
        if (dlVal) dlVal.textContent = String(stats.downloaded || 0);
        updateCardFailureUI(card, seriesName);
    }

    await saveStatsLocal();
}

async function clearSeriesFailures(card, seriesName) {
    if (isProcessing) return;
    const key = seriesKey(seriesName);
    if (seriesStats[key]) {
        seriesStats[key].failed = 0;
        seriesStats[key].failures = [];
        await saveStatsLocal();
    }
    updateCardFailureUI(card, seriesName);
}

async function dismissSeriesFailure(card, seriesName, index) {
    if (isProcessing) return;
    const key = seriesKey(seriesName);
    const stats = seriesStats[key];
    if (!stats || !Array.isArray(stats.failures) || !stats.failures[index]) return;

    stats.failures.splice(index, 1);
    stats.failed = Math.max(stats.failures.length, (stats.failed || 0) - 1);
    await saveStatsLocal();
    updateCardFailureUI(card, seriesName);
}

// ============================================================================
// Network, Scraping & Downloading
// ============================================================================

async function fetchWithTimeout(url, options = {}, timeout = 15000) {
    if (isCancelled) throw new Error("CANCELLED_BY_USER");

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeout);

    const signals = [timeoutController.signal];
    if (batchAbortController) signals.push(batchAbortController.signal);

    let combinedSignal;
    let manualCleanup = null;
    if (typeof AbortSignal.any === "function") {
        combinedSignal = AbortSignal.any(signals);
    } else {
        const fallback = new AbortController();
        const abortFallback = () => fallback.abort();
        signals.forEach(sig => sig.addEventListener("abort", abortFallback, { once: true }));
        combinedSignal = fallback.signal;
        manualCleanup = () => signals.forEach(sig => sig.removeEventListener("abort", abortFallback));
    }

    try {
        const response = await fetch(url, { ...options, signal: combinedSignal });
        return response;
    } catch (error) {
        if (isCancelled || batchAbortController?.signal.aborted) {
            throw new Error("CANCELLED_BY_USER");
        }
        if (error.name === "AbortError") {
            throw new Error(`Request timed out after ${timeout / 1000}s`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
        if (manualCleanup) manualCleanup();
    }
}

async function withRetry(fn, retries = 3, delay = 2000) {
    try {
        return await fn();
    } catch (error) {
        if (error.message === "CANCELLED_BY_USER" || isCancelled) {
            throw new Error("CANCELLED_BY_USER");
        }
        if (error.nonRetryable || retries <= 0) {
            throw error;
        }
        await abortableSleep(delay, batchAbortController?.signal);
        return withRetry(fn, retries - 1, Math.round(delay * 1.5));
    }
}

async function fetchHtmlPage(url, { allow404 = false } = {}) {
    return withRetry(async () => {
        const response = await fetchWithTimeout(url);
        if (allow404 && response.status === 404) {
            return { notFound: true, html: "" };
        }
        if (!response.ok) {
            const err = new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim());
            // Retry 408, 429, and 5xx; fail fast on permanent 4xx
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                err.nonRetryable = true;
            }
            throw err;
        }
        return { notFound: false, html: await response.text() };
    });
}

function getComicDetails(doc, cutoffDate) {
    const articles = doc.querySelectorAll("article");
    const pages = [];
    let sawOlder = false;

    for (const article of articles) {
        const titleTag = article.querySelector("h1.post-title, h1, h2.post-title, h2, h3, .post-title");
        const timeTag = article.querySelector("time");
        if (!titleTag || !timeTag) continue;

        const comicDate = parseComicTime(timeTag.dateTime || timeTag.getAttribute("datetime"));
        if (!comicDate) continue;

        if (cutoffDate && comicDate <= cutoffDate) {
            sawOlder = true;
            continue;
        }

        const linkTag = titleTag.tagName.toLowerCase() === "a" ? titleTag : titleTag.querySelector("a");
        if (!linkTag || !linkTag.href) continue;

        const imgTag = article.querySelector("img");
        pages.push({
            title: titleTag.textContent.trim(),
            url: linkTag.href,
            time: comicDate,
            image: imgTag ? imgTag.src : ""
        });
    }

    return {
        pages,
        hasMore: !sawOlder && pages.length > 0
    };
}

function compileSeriesFilters(seriesObj) {
    const compiled = [];
    for (const f of seriesObj.filters || []) {
        const pattern = (f.pattern || "").trim();
        if (!pattern) continue;
        try {
            compiled.push({
                pattern,
                isNegative: Boolean(f.isNegative),
                regex: new RegExp(pattern, "i")
            });
        } catch {
            log(`Invalid regex pattern for ${seriesObj.name}: "${pattern}" (skipped).`, false, "error");
        }
    }
    return compiled;
}

function extractDownloadLinks(doc) {
    const contentRoot = doc.querySelector(".post-contents, .entry-content, article") || doc;
    const raw = [
        ...contentRoot.querySelectorAll("a[title*='DOWNLOAD' i]"),
        ...[...contentRoot.querySelectorAll("a")].filter(a => {
            const text = a.textContent.trim().toLowerCase();
            return text.includes("main server") || text.includes("download now") || text.includes("direct download");
        })
    ].filter(a => a.href && isValidHttpUrl(a.href));

    return [...new Map(raw.map(a => [a.href, a])).values()];
}

function downloadFile(url) {
    return new Promise((resolve, reject) => {
        if (isCancelled) return reject(new Error("CANCELLED_BY_USER"));

        let targetId = null;
        let settled = false;
        let monitorInterval = null;
        let lastBytesReceived = 0;
        let lastCheckTime = Date.now();

        const cleanup = () => {
            if (monitorInterval !== null) {
                clearInterval(monitorInterval);
                monitorInterval = null;
            }
            chrome.downloads.onChanged.removeListener(onChanged);
            if (currentDownloadId === targetId) {
                currentDownloadId = null;
            }
        };

        const handleTerminalState = (state, errorReason) => {
            if (settled) return;
            settled = true;
            cleanup();

            if (state === "complete") {
                fileProgressBar.style.width = "100%";
                currentFilePercent.textContent = "100%";
                resolve("COMPLETE");
            } else if (state === "interrupted") {
                if (isCancelled) {
                    reject(new Error("CANCELLED_BY_USER"));
                } else if (isSkipping) {
                    isSkipping = false;
                    resolve("SKIPPED");
                } else {
                    const reason = errorReason ? ` (${errorReason})` : "";
                    reject(new Error(`Download interrupted${reason}`));
                }
            }
        };

        const onChanged = (delta) => {
            if (targetId === null || delta.id !== targetId) return;
            const nextState = delta.state?.current;
            if (nextState === "complete" || nextState === "interrupted") {
                handleTerminalState(nextState, delta.error?.current);
            }
        };

        // Attach listener BEFORE starting download to avoid missing fast transitions
        chrome.downloads.onChanged.addListener(onChanged);

        chrome.downloads.download({ url }, (downloadId) => {
            if (chrome.runtime.lastError || typeof downloadId !== "number") {
                cleanup();
                return reject(new Error(chrome.runtime.lastError?.message || "Failed to start download"));
            }

            targetId = downloadId;
            currentDownloadId = downloadId;

            // Check immediately in case download finished/failed before callback ran
            chrome.downloads.search({ id: downloadId }, (items) => {
                const item = items?.[0];
                if (item && (item.state === "complete" || item.state === "interrupted")) {
                    handleTerminalState(item.state, item.error);
                }
            });

            if (settled) return;

            monitorInterval = setInterval(() => {
                if (settled) return;
                chrome.downloads.search({ id: downloadId }, (items) => {
                    const item = items?.[0];
                    if (!item || settled) return;

                    if (item.state === "complete" || item.state === "interrupted") {
                        handleTerminalState(item.state, item.error);
                        return;
                    }

                    const now = Date.now();
                    const duration = (now - lastCheckTime) / 1000;
                    const bytesReceived = Math.max(0, item.bytesReceived || 0);
                    const totalBytes = item.totalBytes || 0;

                    if (duration > 0) {
                        const speed = Math.max(0, (bytesReceived - lastBytesReceived) / duration);
                        currentFileSpeed.textContent = `${formatBytes(speed)}/s`;
                    }

                    if (totalBytes > 0) {
                        const percent = Math.min(100, (bytesReceived / totalBytes) * 100);
                        fileProgressBar.style.width = `${percent}%`;
                        currentFilePercent.textContent = `${Math.round(percent)}%`;
                        currentFileSize.textContent = `${formatBytes(bytesReceived)} / ${formatBytes(totalBytes)}`;
                    } else {
                        currentFileSize.textContent = `${formatBytes(bytesReceived)} / Unknown`;
                        currentFilePercent.textContent = "...";
                    }

                    currentFileName.textContent = item.filename
                        ? item.filename.split(/[\\/]/).pop()
                        : "Starting...";

                    lastBytesReceived = bytesReceived;
                    lastCheckTime = now;
                });
            }, 1000);
        });
    });
}

async function searchAndDownloadSeries(seriesObj) {
    const seriesName = seriesObj.name;
    const parser = new DOMParser();

    setCardStatus(seriesName, "processing", "Searching");
    document.title = `[Searching] ${seriesName}`;

    // Use exact lastCheckedAt timestamp when available to prevent same-day re-downloads
    const cutoffDate = seriesObj.lastCheckedAt
        ? new Date(seriesObj.lastCheckedAt)
        : (seriesObj.date && DATE_REGEX.test(seriesObj.date) ? parseDate(seriesObj.date) : null);

    let pagesFoundWithoutDownloadButtons = [];
    let comicLinks = [];
    let page = 0;
    let searchSucceeded = true;

    while (true) {
        await checkControlState();

        page++;
        const searchUrl = `https://getcomics.info/page/${page}?s=${encodeURIComponent(seriesName).replace(/%20/g, "+")}`;

        try {
            const { notFound, html } = await fetchHtmlPage(searchUrl, { allow404: true });
            if (notFound) break;

            const doc = parser.parseFromString(html, "text/html");
            const { pages, hasMore } = getComicDetails(doc, cutoffDate);
            if (pages.length > 0) {
                comicLinks = comicLinks.concat(pages);
            }
            if (!hasMore) break;
        } catch (error) {
            if (error.message === "CANCELLED_BY_USER") throw error;
            searchSucceeded = false;
            log(`Network error searching ${seriesName} (Page ${page}): ${error.message}`, false, "error");
            await bumpSeriesCount(seriesName, "failed", {
                title: `Search failed (Page ${page})`,
                url: searchUrl,
                reason: error.message
            });
            break;
        }
    }

    log(`${seriesName}: Found ${comicLinks.length} new issue${comicLinks.length === 1 ? "" : "s"}.`, false, comicLinks.length > 0 ? "success" : "info");

    // Pre-compile regex filters once per series
    const compiledFilters = compileSeriesFilters(seriesObj);
    let filteredComicLinks = comicLinks;

    if (compiledFilters.length > 0) {
        filteredComicLinks = comicLinks.filter(link =>
            compiledFilters.every(f => {
                const matches = f.regex.test(link.title);
                const passed = f.isNegative ? !matches : matches;
                if (!passed) {
                    log(`Filtering out: "${link.title}" (failed ${f.isNegative ? "exclude" : "match"} filter: ${f.pattern})`, true, "warning");
                }
                return passed;
            })
        );

        if (filteredComicLinks.length !== comicLinks.length) {
            log(`${seriesName}: ${filteredComicLinks.length} issue${filteredComicLinks.length === 1 ? "" : "s"} remaining after filtering.`, false, "info");
        }
    }

    let seriesDownloaded = 0;
    let seriesFailed = 0;

    for (let i = 0; i < filteredComicLinks.length; i++) {
        await checkControlState();

        const comicLink = filteredComicLinks[i];
        setCardStatus(seriesName, "processing", `Downloading ${i + 1}/${filteredComicLinks.length}`);
        seriesProgressText.textContent = `${i + 1} / ${filteredComicLinks.length}`;
        seriesProgressBar.style.width = `${((i + 1) / filteredComicLinks.length) * 100}%`;
        document.title = `[Downloading ${i + 1}/${filteredComicLinks.length}] ${seriesName}`;

        let downloadLinks = [];
        try {
            const { html } = await fetchHtmlPage(comicLink.url);
            const doc = parser.parseFromString(html, "text/html");
            downloadLinks = extractDownloadLinks(doc);
        } catch (error) {
            if (error.message === "CANCELLED_BY_USER") throw error;
            log(`Network error fetching details for ${comicLink.title}: ${error.message}`, false, "error");
            logManualDownloadLink(comicLink.url);
            seriesFailed++;
            await bumpSeriesCount(seriesName, "failed", {
                title: comicLink.title,
                url: comicLink.url,
                reason: error.message
            });
            continue;
        }

        if (downloadLinks.length === 0) {
            log(`Failed '${comicLink.title}': No download link found`, false, "error");
            logManualDownloadLink(comicLink.url);
            pagesFoundWithoutDownloadButtons.push(comicLink);
            seriesFailed++;
            await bumpSeriesCount(seriesName, "failed", {
                title: comicLink.title,
                url: comicLink.url,
                reason: "No download link found"
            });
            continue;
        }

        if (comicLink.image) {
            currentComicImg.src = comicLink.image;
            imageContainer.classList.remove("hidden");
        } else {
            currentComicImg.removeAttribute("src");
            imageContainer.classList.add("hidden");
        }
        downloadingTitle.textContent = `Downloading: ${comicLink.title}`;
        fileProgressDetails.classList.remove("hidden");

        let completedParts = 0;
        let hadError = false;
        let lastErrorMessage = "";

        for (let j = 0; j < downloadLinks.length; j++) {
            await checkControlState();
            isSkipping = false;
            resetFileProgressUI();

            const link = downloadLinks[j];
            log(`Downloading issue ${i + 1}/${filteredComicLinks.length} part ${j + 1}/${downloadLinks.length}`, true);
            try {
                const result = await downloadFile(link.href);
                if (result === "SKIPPED") {
                    log(`Skipped part ${j + 1} of '${comicLink.title}'`, false, "warning");
                    continue;
                }
                completedParts++;
            } catch (error) {
                if (error.message === "CANCELLED_BY_USER") throw error;
                log(`Failed to download '${comicLink.title}': ${error.message}`, false, "error");
                logManualDownloadLink(comicLink.url);
                hadError = true;
                lastErrorMessage = error.message;
            }
        }

        if (completedParts > 0 && !hadError) {
            seriesDownloaded++;
            await bumpSeriesCount(seriesName, "downloaded", { url: comicLink.url });
        } else if (completedParts > 0 && hadError) {
            seriesDownloaded++;
            seriesFailed++;
            await bumpSeriesCount(seriesName, "downloaded");
            await bumpSeriesCount(seriesName, "failed", {
                title: comicLink.title,
                url: comicLink.url,
                reason: `Partial failure: ${lastErrorMessage || "Some parts failed"}`
            });
        } else if (hadError) {
            seriesFailed++;
            await bumpSeriesCount(seriesName, "failed", {
                title: comicLink.title,
                url: comicLink.url,
                reason: lastErrorMessage || "Download failed"
            });
        }
    }

    await checkControlState();

    // Only advance the last-checked date if search succeeded and didn't fail 100% of issues
    const shouldAdvanceDate = searchSucceeded && (seriesFailed === 0 || seriesDownloaded > 0);
    if (shouldAdvanceDate) {
        const today = getCurrentDate();
        seriesObj.date = today;
        seriesObj.lastCheckedAt = new Date().toISOString();
        await saveSeriesSync();

        const card = getCardElement(seriesName);
        const dateBtn = card?.querySelector(".editable-date");
        if (dateBtn) dateBtn.textContent = today;
    } else if (!searchSucceeded) {
        log(`${seriesName}: Kept last-checked date (${seriesObj.date}) due to search error.`, false, "warning");
    } else {
        log(`${seriesName}: Kept last-checked date (${seriesObj.date}) because all issues failed.`, false, "warning");
    }

    return {
        pagesFoundWithoutDownloadButtons,
        hadSearchError: !searchSucceeded
    };
}

async function downloadAllSelected() {
    runTotals.downloaded = 0;
    runTotals.failed = 0;

    const selectedSeries = sorted(seriesData).filter(s => selectedKeys.has(seriesKey(s.name)));
    if (selectedSeries.length === 0) return;

    // Reset previous run badges
    for (const s of seriesData) {
        setCardStatus(s.name, "idle", "Idle");
    }

    log(`Starting download for ${selectedSeries.length} series...`, false, "info");
    progressBar.style.width = "0%";

    let processedCount = 0;
    let pagesFoundWithoutDownloadButtons = [];

    for (const s of selectedSeries) {
        await checkControlState();

        statusText.textContent = `Processing: ${s.name}...`;
        imageContainer.classList.add("hidden");
        fileProgressDetails.classList.add("hidden");
        currentComicImg.removeAttribute("src");
        downloadingTitle.textContent = "";
        seriesProgressBar.style.width = "0%";
        seriesProgressText.textContent = "";

        try {
            const { pagesFoundWithoutDownloadButtons: missingLinks, hadSearchError } = await searchAndDownloadSeries(s);
            pagesFoundWithoutDownloadButtons = pagesFoundWithoutDownloadButtons.concat(missingLinks);
            setCardStatus(s.name, hadSearchError ? "error" : "completed", hadSearchError ? "Error" : "Done");
        } catch (error) {
            if (error.message === "CANCELLED_BY_USER") throw error;
            log(`Error processing ${s.name}: ${error.message}`, false, "error");
            await bumpSeriesCount(s.name, "failed", {
                title: "Series processing error",
                url: "",
                reason: error.message
            });
            setCardStatus(s.name, "error", "Error");
        }

        processedCount++;
        progressBar.style.width = `${(processedCount / selectedSeries.length) * 100}%`;
    }

    const summaryType = runTotals.failed > 0 ? "warning" : "success";
    log(`All selected series processed: ${runTotals.downloaded} downloaded, ${runTotals.failed} failed.`, false, summaryType);
    statusText.textContent = `Finished: ${runTotals.downloaded} downloaded, ${runTotals.failed} failed.`;
    imageContainer.classList.add("hidden");
    fileProgressDetails.classList.add("hidden");

    if (pagesFoundWithoutDownloadButtons.length > 0) {
        log(`${pagesFoundWithoutDownloadButtons.length} issue(s) skipped due to missing download buttons.`, false, "warning");
    }
}

// ============================================================================
// Import / Export
// ============================================================================

function exportSeries() {
    try {
        const exportPayload = sorted(seriesData).map(s => {
            const stats = getStats(s.name);
            return {
                name: s.name,
                date: s.date,
                filters: s.filters || [],
                downloaded: stats.downloaded || 0,
                failed: stats.failed || 0,
                ...(stats.failures.length > 0 ? { failures: stats.failures } : {}),
                ...(s.lastCheckedAt ? { lastCheckedAt: s.lastCheckedAt } : {})
            };
        });

        const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const timestamp = getCurrentDate();

        chrome.downloads.download({
            url,
            filename: `getcomics-series-${timestamp}.json`,
            saveAs: true
        }, () => {
            if (chrome.runtime.lastError) {
                log(`Export failed: ${chrome.runtime.lastError.message}`, false, "error");
                URL.revokeObjectURL(url);
                return;
            }
            // Revoke after Chrome has captured the blob URL
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            log(`Exported ${exportPayload.length} series.`, false, "success");
        });
    } catch (err) {
        log(`Export failed: ${err.message}`, false, "error");
    }
}

function importSeries(file) {
    if (isProcessing) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const parsed = JSON.parse(e.target.result);
            if (!Array.isArray(parsed)) {
                throw new Error("File format is not an array.");
            }

            const seen = new Set();
            const normalizedSeries = [];
            const nextStats = {};

            for (let i = 0; i < parsed.length; i++) {
                const entry = parsed[i];
                if (!entry || typeof entry.name !== "string" || !entry.name.trim()) {
                    throw new Error(`Invalid entry at index ${i}: missing series name.`);
                }
                if (typeof entry.date !== "string" || !DATE_REGEX.test(entry.date.trim())) {
                    throw new Error(`Invalid date for "${entry.name}": expected YYYY-MM-DD.`);
                }

                const cleanName = entry.name.trim().replace(/"/g, "'");
                const key = seriesKey(cleanName);
                if (seen.has(key)) continue;
                seen.add(key);

                const filters = Array.isArray(entry.filters)
                    ? entry.filters
                        .filter(f => f && typeof f.pattern === "string")
                        .map(f => ({ pattern: f.pattern, isNegative: Boolean(f.isNegative) }))
                    : [];

                normalizedSeries.push({
                    name: cleanName,
                    date: entry.date.trim(),
                    filters,
                    ...(typeof entry.lastCheckedAt === "string" ? { lastCheckedAt: entry.lastCheckedAt } : {})
                });

                if (typeof entry.downloaded === "number" || typeof entry.failed === "number" || Array.isArray(entry.failures)) {
                    const failures = Array.isArray(entry.failures)
                        ? entry.failures
                            .filter(f => f && typeof f.title === "string")
                            .map(f => ({
                                title: f.title,
                                url: typeof f.url === "string" ? f.url : "",
                                reason: typeof f.reason === "string" ? f.reason : "Failed",
                                date: typeof f.date === "string" ? f.date : ""
                            }))
                        : [];
                    nextStats[key] = {
                        downloaded: Math.max(0, Math.floor(entry.downloaded || 0)),
                        failed: Math.max(failures.length, Math.floor(entry.failed || 0)),
                        failures
                    };
                }
            }

            if (confirm(`Import ${normalizedSeries.length} series? This will REPLACE your current list.`)) {
                seriesData = normalizedSeries;
                seriesStats = nextStats;
                selectedKeys.clear();
                expandedSeries.clear();
                cardStatuses.clear();

                await Promise.all([saveSeriesSync(), saveStatsLocal()]);
                displaySeries();
                log(`Successfully imported ${normalizedSeries.length} series.`, false, "success");
            }
        } catch (err) {
            log(`Import failed: ${err.message}`, false, "error");
        }
    };
    reader.onerror = () => log("Error reading file.", false, "error");
    reader.readAsText(file);
}

// ============================================================================
// Event Binding & Initialization
// ============================================================================

document.addEventListener("DOMContentLoaded", () => {
    log("System initialized. Ready to download.", false, "info");
    loadInitialData();

    currentComicImg.addEventListener("click", openCoverOverlay);

    // Add series controls
    addSeriesButton.addEventListener("click", addSeries);

    seriesInput.addEventListener("input", () => {
        addSeriesButton.disabled = isProcessing || seriesInput.value.trim() === "";
    });

    seriesInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !addSeriesButton.disabled) addSeries();
    });

    dateInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !addSeriesButton.disabled) addSeries();
    });

    // Quick series filter
    seriesSearchInput.addEventListener("input", displaySeries);

    // Select All (operates on currently visible series)
    selectAllCheckbox.addEventListener("change", () => {
        if (isProcessing) return;
        const visible = getVisibleSeries();
        for (const s of visible) {
            const key = seriesKey(s.name);
            if (selectAllCheckbox.checked) selectedKeys.add(key);
            else selectedKeys.delete(key);
        }
        seriesList.querySelectorAll(".series-card").forEach(card => {
            const checked = selectedKeys.has(seriesKey(card.dataset.name));
            const cb = card.querySelector(".series-checkbox");
            if (cb) cb.checked = checked;
            card.classList.toggle("selected", checked);
        });
        updateSelectionUI();
    });

    // Event delegation for series cards
    seriesList.addEventListener("click", (e) => {
        const card = e.target.closest(".series-card");
        if (!card) return;
        const seriesObj = findSeries(card.dataset.name);
        if (!seriesObj) return;

        if (e.target.closest(".remove-btn")) {
            if (!isProcessing && confirm(`Remove "${seriesObj.name}" from your list?`)) {
                removeSeries(seriesObj.name);
            }
            return;
        }

        const dateBtn = e.target.closest(".editable-date");
        if (dateBtn) {
            openInlineDateEditor(card, dateBtn, seriesObj);
            return;
        }

        const detailsBtn = e.target.closest(".details-toggle");
        if (detailsBtn) {
            const detailsContent = card.querySelector(".details-content");
            const isHidden = detailsContent.classList.toggle("hidden");
            const key = seriesKey(seriesObj.name);
            if (isHidden) expandedSeries.delete(key);
            else expandedSeries.add(key);

            detailsBtn.setAttribute("aria-expanded", String(!isHidden));
            const useEl = detailsBtn.querySelector("use");
            if (useEl) useEl.setAttribute("href", isHidden ? "#icon-chevron-right" : "#icon-chevron-down");
            return;
        }

        if (e.target.closest(".fail-count-btn")) {
            const detailsContent = card.querySelector(".details-content");
            const toggleBtn = card.querySelector(".details-toggle");
            if (detailsContent.classList.contains("hidden")) {
                detailsContent.classList.remove("hidden");
                expandedSeries.add(seriesKey(seriesObj.name));
                toggleBtn?.setAttribute("aria-expanded", "true");
                toggleBtn?.querySelector("use")?.setAttribute("href", "#icon-chevron-down");
            }
            card.querySelector(".failures-section")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            return;
        }

        if (e.target.closest(".clear-failures-btn")) {
            clearSeriesFailures(card, seriesObj.name);
            return;
        }

        const removeFailureBtn = e.target.closest(".failure-remove");
        if (removeFailureBtn) {
            const item = removeFailureBtn.closest(".failure-item");
            if (item) dismissSeriesFailure(card, seriesObj.name, parseInt(item.dataset.index, 10));
            return;
        }

        if (e.target.closest(".add-filter-btn")) {
            addFilter(card, seriesObj);
            return;
        }

        const removeFilterBtn = e.target.closest(".filter-remove");
        if (removeFilterBtn) {
            const item = removeFilterBtn.closest(".filter-item");
            if (item) removeFilter(card, seriesObj, parseInt(item.dataset.index, 10));
            return;
        }

        if (e.target.closest(".series-name") && !isProcessing) {
            const cb = card.querySelector(".series-checkbox");
            if (cb) {
                cb.checked = !cb.checked;
                cb.dispatchEvent(new Event("change", { bubbles: true }));
            }
        }
    });

    seriesList.addEventListener("change", (e) => {
        const card = e.target.closest(".series-card");
        if (!card) return;
        const seriesObj = findSeries(card.dataset.name);
        if (!seriesObj) return;

        if (e.target.classList.contains("series-checkbox")) {
            const key = seriesKey(seriesObj.name);
            if (e.target.checked) selectedKeys.add(key);
            else selectedKeys.delete(key);
            card.classList.toggle("selected", e.target.checked);
            updateSelectionUI();
            return;
        }

        const filterItem = e.target.closest(".filter-item");
        if (!filterItem) return;
        const index = parseInt(filterItem.dataset.index, 10);

        if (e.target.classList.contains("filter-type")) {
            updateFilter(card, seriesObj, index, { isNegative: e.target.value === "negative" });
        } else if (e.target.classList.contains("filter-input")) {
            updateFilter(card, seriesObj, index, { pattern: e.target.value });
        }
    });

    seriesList.addEventListener("input", (e) => {
        if (e.target.classList.contains("filter-input")) {
            validateRegexInput(e.target);
        }
    });

    // Trigger download batch
    getRecentButton.addEventListener("click", () => {
        if (isProcessing) return;

        isProcessing = true;
        isPaused = false;
        isCancelled = false;
        isSkipping = false;
        batchAbortController = new AbortController();

        setEditingLocked(true);
        resetProgressVisuals();
        dockRunAtTop();

        pauseResumeButton.classList.remove("hidden");
        cancelBatchButton.classList.remove("hidden");
        dismissRunButton.classList.add("hidden");
        pauseResumeButton.innerHTML = `${svgIcon("icon-pause", "icon icon-sm")}<span>Pause</span>`;

        let wasCancelled = false;
        downloadAllSelected()
            .catch(err => {
                if (err.message === "CANCELLED_BY_USER") {
                    wasCancelled = true;
                    log("Batch cancelled by user.", false, "warning");
                    statusText.textContent = "Cancelled.";
                } else {
                    log(`Unexpected error: ${err.message}`, false, "error");
                    statusText.textContent = `Error: ${err.message}`;
                }
            })
            .finally(() => {
                finishProcessUI(wasCancelled);
            });
    });

    // Pause / Resume
    pauseResumeButton.addEventListener("click", () => {
        if (!isProcessing) return;
        isPaused = !isPaused;
        if (isPaused) {
            pauseResumeButton.innerHTML = `${svgIcon("icon-play", "icon icon-sm")}<span>Resume</span>`;
            statusText.textContent = "Paused...";
            progressBar.classList.add("paused");
            log("Batch paused.", false, "warning");
            if (currentDownloadId !== null) {
                chrome.downloads.pause(currentDownloadId, () => void chrome.runtime.lastError);
            }
        } else {
            pauseResumeButton.innerHTML = `${svgIcon("icon-pause", "icon icon-sm")}<span>Pause</span>`;
            progressBar.classList.remove("paused");
            log("Batch resumed.", false, "success");
            if (currentDownloadId !== null) {
                chrome.downloads.resume(currentDownloadId, () => void chrome.runtime.lastError);
            }
            wakePauseWaiters();
        }
    });

    // Cancel batch
    cancelBatchButton.addEventListener("click", () => {
        if (!isProcessing) return;
        if (confirm("Are you sure you want to cancel the current batch?")) {
            isCancelled = true;
            isPaused = false;
            batchAbortController?.abort();
            wakePauseWaiters();
            if (currentDownloadId !== null) {
                chrome.downloads.cancel(currentDownloadId, () => void chrome.runtime.lastError);
            }
        }
    });

    // Dismiss docked progress panel after completion/cancellation
    dismissRunButton.addEventListener("click", dismissRunDock);

    // Skip current file
    skipFileButton.addEventListener("click", () => {
        if (currentDownloadId !== null) {
            isSkipping = true;
            chrome.downloads.cancel(currentDownloadId, () => void chrome.runtime.lastError);
            log("Skipping current file...", false, "warning");
        }
    });

    // Data Management
    exportButton.addEventListener("click", exportSeries);
    importButton.addEventListener("click", () => {
        if (!isProcessing) importFileInput.click();
    });
    importFileInput.addEventListener("change", (e) => {
        if (e.target.files.length > 0) {
            importSeries(e.target.files[0]);
            e.target.value = "";
        }
    });

    // Verbose toggle
    verboseCheckbox.addEventListener("change", () => {
        chrome.storage.sync.set({ getcomics_checkboxStatus: verboseCheckbox.checked }).catch(() => {});
        log(`Verbose logging ${verboseCheckbox.checked ? "enabled" : "disabled"}.`, false, "info");
    });

    // Theme toggle
    darkModeToggle.addEventListener("click", () => {
        const nextIsDark = !document.documentElement.classList.contains("dark-mode");
        applyTheme(nextIsDark, true);
    });

    // Clear logs
    clearLogsButton.addEventListener("click", () => {
        terminal.innerHTML = "";
        log("Logs cleared.", false, "info");
    });

    // Warn before closing tab mid-batch
    window.addEventListener("beforeunload", (e) => {
        if (isProcessing) {
            e.preventDefault();
            e.returnValue = "";
        }
    });
});
