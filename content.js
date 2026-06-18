(function () {
  "use strict";

  let translateBtn = null;
  let translationPanel = null;
  let currentLyrics = null;
  let currentSongTitle = null;
  let translateDebounceTimer = null;
  let isTranslating = false;
  let lyricsObserver = null;
  let songObserver = null;
  let songPollInterval = null;

  // Per-translation line model: [{ el, rowEl, original, translated }]. `el` is the
  // live Spotify lyric-line element (used to follow playback), `rowEl` is the
  // paired row we render in our panel.
  let currentLineData = [];
  // Live "now playing" sync state.
  let lineSyncObserver = null;
  let lineSyncInterval = null;
  let activeRowEl = null;

  // Lightweight, prefixed logger so the extension's output is easy to spot/filter
  // in the Spotify page console (filter by "SLT").
  const DEBUG = true;
  function log(...args) {
    if (DEBUG) console.log("[SLT]", ...args);
  }
  function warn(...args) {
    if (DEBUG) console.warn("[SLT]", ...args);
  }
  function errorLog(...args) {
    console.error("[SLT]", ...args);
  }

  /**
   * Returns true while this content script is still connected to a live
   * extension instance.
   *
   * When the extension is reloaded/updated/disabled, any content script that was
   * injected by the *previous* instance becomes "orphaned": its `chrome.runtime`
   * bridge is severed and the very next `chrome.runtime.sendMessage` call throws
   * a synchronous "Extension context invalidated." error. Accessing
   * `chrome.runtime.id` is the cheapest reliable way to detect that state — it
   * becomes `undefined` once the context is gone.
   */
  function isExtensionContextValid() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      // Touching chrome.runtime can itself throw in an invalidated context.
      return false;
    }
  }

  /**
   * Safe wrapper around chrome.runtime.sendMessage.
   *
   * Resolves with `{ ok, data, error }` instead of throwing, so callers never
   * have to deal with the synchronous "Extension context invalidated." throw or
   * with `chrome.runtime.lastError`. When the context is gone we tear down our
   * observers so the orphaned script stops mutating the page.
   */
  function safeSendMessage(payload) {
    return new Promise((resolve) => {
      if (!isExtensionContextValid()) {
        warn("Extension context is invalid; skipping message:", payload?.type);
        handleInvalidatedContext();
        resolve({ ok: false, error: "CONTEXT_INVALIDATED" });
        return;
      }

      try {
        chrome.runtime.sendMessage(payload, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            // A severed bridge usually surfaces here as a lastError too.
            const msg = lastError.message || String(lastError);
            warn("sendMessage lastError:", msg);
            if (/context invalidated|message port closed|receiving end/i.test(msg)) {
              handleInvalidatedContext();
              resolve({ ok: false, error: "CONTEXT_INVALIDATED" });
            } else {
              resolve({ ok: false, error: msg });
            }
            return;
          }
          resolve({ ok: true, data: response });
        });
      } catch (e) {
        // Synchronous throw path ("Extension context invalidated.").
        errorLog("sendMessage threw:", e?.message || e);
        if (/context invalidated/i.test(e?.message || "")) {
          handleInvalidatedContext();
          resolve({ ok: false, error: "CONTEXT_INVALIDATED" });
        } else {
          resolve({ ok: false, error: e?.message || "SEND_FAILED" });
        }
      }
    });
  }

  // Ensure we only show the "please refresh" notice once and stop observing.
  let contextInvalidated = false;
  function handleInvalidatedContext() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    warn("Extension context invalidated — tearing down observers. Refresh the page to reconnect.");

    try {
      if (lyricsObserver) lyricsObserver.disconnect();
      if (songObserver) songObserver.disconnect();
      stopLineSync();
      if (songPollInterval) {
        clearInterval(songPollInterval);
        songPollInterval = null;
      }
      if (translateDebounceTimer) {
        clearTimeout(translateDebounceTimer);
        translateDebounceTimer = null;
      }
    } catch (e) {
      /* no-op: observers/timers may already be dead */
    }

    // Show a dedicated notice with a one-click refresh, since a page reload is
    // the only way to re-inject a content script connected to the live extension.
    const panel = createTranslationPanel();
    panel.classList.add("slt-visible");
    const statusEl = panel.querySelector("#slt-status");
    if (statusEl) {
      statusEl.style.display = "block";
      statusEl.innerHTML = `
        <p class="slt-error-text">⚠️ The extension was reloaded or updated.</p>
        <p class="slt-loading-text">Refresh this Spotify tab to keep translating.</p>
        <button class="slt-retry-btn" id="slt-refresh-btn">↻ Refresh page</button>
      `;
      document.getElementById("slt-refresh-btn")?.addEventListener("click", () => {
        location.reload();
      });
    }
  }

  // Final safety net: if anything still slips through (e.g. an orphaned async
  // callback from before teardown), swallow the specific "Extension context
  // invalidated." rejection so it never surfaces as an uncaught error, and run
  // teardown once. Any other error is left untouched for normal debugging.
  window.addEventListener("unhandledrejection", (event) => {
    const msg = event?.reason?.message || String(event?.reason || "");
    if (/Extension context invalidated/i.test(msg)) {
      event.preventDefault();
      warn("Swallowed orphaned-context rejection:", msg);
      handleInvalidatedContext();
    }
  });

  // Container-level selectors (the scrollable lyrics area).
  const LYRICS_SELECTORS = [
    '[data-testid="lyrics-container"]',
    ".lyrics-lyrics-container",
    '[class*="LyricsContainer"]',
    '[class*="lyrics"]'
  ];

  // Line-level selectors. Spotify renders each lyric line as
  // `div[data-testid="fullscreen-lyric"]` whose text lives in a NESTED child
  // (for word-by-word highlighting), so we must read innerText of the line
  // element itself rather than only leaf nodes.
  const LYRICS_LINE_SELECTORS = [
    '[data-testid="fullscreen-lyric"]',
    '[data-testid="lyrics-line"]',
    ".lyrics-lyrics-line",
    '[class*="LyricsLine"]',
    '[class*="lyric-line"]'
  ];

  const SONG_TITLE_SELECTORS = [
    '[data-testid="now-playing-widget"] [data-testid="context-item-link"]',
    '[data-testid="track-info-name"]',
    ".now-playing-bar__track-name",
    '[class*="track-name"]'
  ];

  /**
   * Returns the NodeList of lyric-line elements (and the selector that matched),
   * trying each line selector in priority order.
   */
  function getLyricsLineEls() {
    for (const sel of LYRICS_LINE_SELECTORS) {
      const els = document.querySelectorAll(sel);
      if (els && els.length > 0) {
        return { els, sel };
      }
    }
    return { els: [], sel: null };
  }

  function getLyricsContainer() {
    // Prefer the common parent of detected lyric lines — that's the real,
    // currently-rendered lyrics area regardless of obfuscated class names.
    const { els } = getLyricsLineEls();
    if (els.length > 0 && els[0].parentElement) {
      return els[0].parentElement;
    }

    // Fallback to container-level selectors.
    for (const sel of LYRICS_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function getSongTitleEl() {
    for (const sel of SONG_TITLE_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  /**
   * Returns an array of { el, text } in document order. `el` is the live Spotify
   * lyric-line element (or null for the text-only fallback path). Keeping the
   * element reference is what lets us highlight the currently-playing line.
   */
  function extractLyricLines(container) {
    // 1) Preferred path: explicit lyric-line elements. Each line's text may be
    //    wrapped in nested spans, so read innerText of the line element itself
    //    (do NOT require it to be a leaf node — that was the original bug).
    const { els, sel } = getLyricsLineEls();
    if (els.length > 0) {
      const out = [];
      els.forEach((el) => {
        const text = (el.innerText || el.textContent || "").trim();
        if (text.length > 0) out.push({ el, text });
      });
      log(`extractLyricLines: ${out.length} line(s) via "${sel}"`);
      if (out.length > 0) return out;
    }

    // 2) Fallback: read the container's text directly and drop obvious UI noise.
    //    No element references here, so live sync will be unavailable.
    if (container) {
      const raw = (container.innerText || "").trim();
      const out = raw
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !/^lyrics$/i.test(l) && !/musixmatch|provided by/i.test(l))
        .map((text) => ({ el: null, text }));
      log(`extractLyricLines: fallback container.innerText -> ${out.length} line(s)`);
      return out;
    }

    warn("extractLyricLines: no lyric lines and no container text found");
    return [];
  }

  // Convenience string form, kept for callers that only need the raw text
  // (e.g. auto-translate change detection).
  function extractLyrics(container) {
    return extractLyricLines(container)
      .map((l) => l.text)
      .join("\n");
  }

  function injectTranslateButton(lyricsContainer) {
    if (translateBtn && document.contains(translateBtn)) return;

    translateBtn = document.createElement("button");
    translateBtn.id = "slt-translate-btn";
    translateBtn.innerHTML = "🌐 Translate";
    translateBtn.title = "Translate lyrics";

    translateBtn.addEventListener("click", () => {
      triggerTranslation(lyricsContainer);
    });

    lyricsContainer.insertAdjacentElement("afterend", translateBtn);
  }

  function createTranslationPanel() {
    if (translationPanel && document.contains(translationPanel)) return translationPanel;

    translationPanel = document.createElement("div");
    translationPanel.id = "slt-panel";
    translationPanel.innerHTML = `
      <div class="slt-panel-header">
        <span class="slt-panel-title">🌐 Translation</span>
        <button class="slt-close-btn" title="Close translation">✕</button>
      </div>
      <div class="slt-panel-body">
        <div class="slt-status" id="slt-status"></div>
        <div class="slt-lines" id="slt-lines"></div>
      </div>
    `;

    translationPanel.querySelector(".slt-close-btn").addEventListener("click", () => {
      closePanel();
    });

    document.body.appendChild(translationPanel);
    return translationPanel;
  }

  // Set the small status area (spinner / error / notices) above the lyrics list.
  function setStatus(html) {
    const panel = createTranslationPanel();
    const statusEl = panel.querySelector("#slt-status");
    if (statusEl) {
      statusEl.innerHTML = html || "";
      statusEl.style.display = html ? "block" : "none";
    }
    return panel;
  }

  function showLoadingState() {
    const panel = setStatus(
      `<div class="slt-spinner"></div><p class="slt-loading-text">Translating…</p>`
    );
    panel.classList.add("slt-visible");
  }

  function showError(message, showRetry = false) {
    const panel = createTranslationPanel();
    panel.classList.add("slt-visible");

    let html = `<p class="slt-error-text">⚠️ ${escapeHtml(message)}</p>`;
    if (showRetry) {
      html += `<button class="slt-retry-btn" id="slt-retry-btn">↩ Retry</button>`;
    }
    setStatus(html);

    if (showRetry) {
      document.getElementById("slt-retry-btn")?.addEventListener("click", () => {
        const lyricsContainer = getLyricsContainer();
        if (lyricsContainer) triggerTranslation(lyricsContainer, true);
      });
    }
  }

  /**
   * Renders the paired rows. `lineData` is an array of { el, original } and
   * `translatedLines` is the array of translated strings (aligned by index).
   * Stores rowEl back onto each lineData entry so live sync can highlight rows.
   */
  function renderLines(lineData, translatedLines) {
    const panel = createTranslationPanel();
    panel.classList.add("slt-visible");
    const linesEl = panel.querySelector("#slt-lines");
    if (!linesEl) return;

    linesEl.innerHTML = "";
    activeRowEl = null;

    lineData.forEach((entry, i) => {
      const translated = translatedLines ? translatedLines[i] ?? "" : "";

      const row = document.createElement("div");
      row.className = "slt-row";
      row.dataset.idx = String(i);
      row.innerHTML = `
        <p class="slt-row-original">${escapeHtml(entry.original) || "&nbsp;"}</p>
        <p class="slt-row-translated">${escapeHtml(translated) || (translatedLines ? "&nbsp;" : "…")}</p>
      `;

      // Clicking a row scrolls the real Spotify lyric line into view. Resolve the
      // live element by index at click time so a stale reference doesn't matter.
      if (entry.el) {
        row.classList.add("slt-row-clickable");
        row.addEventListener("click", () => {
          try {
            const { els } = getLyricsLineEls();
            const target = els && els.length === lineData.length ? els[i] : entry.el;
            target?.scrollIntoView({ block: "center", behavior: "smooth" });
          } catch (e) {
            /* no-op */
          }
        });
      }

      entry.rowEl = row;
      linesEl.appendChild(row);
    });
  }

  function displayTranslation(lineData, translatedText) {
    const translatedLines = translatedText.split("\n");

    // Align counts defensively: pad short translations, keep extras out of the
    // way. The original line count (from Spotify) is the source of truth.
    if (translatedLines.length !== lineData.length) {
      warn(
        `Line count mismatch: ${lineData.length} original vs ${translatedLines.length} translated. Aligning by index.`
      );
    }

    renderLines(lineData, translatedLines);
    setStatus(""); // clear spinner/notice now that content is shown

    // Begin following the currently-playing line (best effort).
    startLineSync();
  }

  function closePanel() {
    stopLineSync();
    if (translationPanel) {
      translationPanel.classList.remove("slt-visible");
    }
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  // ---------------------------------------------------------------------------
  // Live "now playing" line sync
  // ---------------------------------------------------------------------------

  /**
   * Determines which line index Spotify is currently playing.
   *
   * Spotify doesn't expose a stable "active" class (names are hashed), so we use
   * layered, defensive signals:
   *   1) aria-current on the line (or an ancestor), if present.
   *   2) Opacity boundary: Spotify dims upcoming lines and brightens the
   *      current/sung lines. The current line is the LAST of the brightest set.
   * Returns -1 when it can't tell (e.g. before playback highlights anything),
   * in which case we simply leave the previous highlight untouched.
   */
  function detectActiveIndex() {
    if (!currentLineData.length) return -1;

    // Re-query the live line elements; if their count matches our rows, use them
    // (keeps detection working even when Spotify re-creates the line nodes as it
    // scrolls). Otherwise fall back to the references captured at render time.
    const { els } = getLyricsLineEls();
    const liveEls =
      els && els.length === currentLineData.length
        ? Array.from(els)
        : currentLineData.map((d) => d.el);

    // Signal 1: explicit aria-current.
    for (let i = 0; i < liveEls.length; i++) {
      const el = liveEls[i];
      if (!el) continue;
      try {
        if (el.getAttribute("aria-current") === "true" || el.closest('[aria-current="true"]')) {
          return i;
        }
      } catch (e) {
        /* no-op */
      }
    }

    // Signal 2: opacity boundary.
    const opacities = liveEls.map((el) => {
      if (!el) return 1;
      const o = parseFloat(getComputedStyle(el).opacity || "1");
      return Number.isFinite(o) ? o : 1;
    });
    const max = Math.max(...opacities);
    const min = Math.min(...opacities);

    // Only trust opacity if there's meaningful variation (i.e. Spotify is
    // actively dimming upcoming lines).
    if (max - min > 0.12) {
      let activeIdx = -1;
      for (let i = 0; i < opacities.length; i++) {
        if (opacities[i] >= max - 0.02) activeIdx = i; // last among the brightest
      }
      return activeIdx;
    }

    return -1;
  }

  function setActiveRow(idx) {
    if (idx < 0 || idx >= currentLineData.length) return;
    const row = currentLineData[idx].rowEl;
    if (!row || row === activeRowEl) return;

    if (activeRowEl) activeRowEl.classList.remove("slt-row-active");
    row.classList.add("slt-row-active");
    activeRowEl = row;

    // Scroll ONLY our panel's list (not the whole page) to center the row.
    const linesEl = document.getElementById("slt-lines");
    if (linesEl) {
      try {
        const cRect = linesEl.getBoundingClientRect();
        const rRect = row.getBoundingClientRect();
        const delta = rRect.top - cRect.top - (linesEl.clientHeight / 2 - row.clientHeight / 2);
        linesEl.scrollTo({ top: linesEl.scrollTop + delta, behavior: "smooth" });
      } catch (e) {
        /* no-op */
      }
    }
  }

  function updateActiveLine() {
    if (contextInvalidated) return;
    const idx = detectActiveIndex();
    if (idx >= 0) setActiveRow(idx);
  }

  function startLineSync() {
    stopLineSync();

    const hasElements = currentLineData.some((d) => d.el);
    if (!hasElements) {
      log("Line sync unavailable (no element references for this song).");
      return;
    }

    const container = getLyricsContainer() || document.body;

    // React to Spotify's class/opacity/aria changes as the song progresses.
    try {
      lineSyncObserver = new MutationObserver(() => updateActiveLine());
      lineSyncObserver.observe(container, {
        attributes: true,
        subtree: true,
        attributeFilter: ["class", "style", "aria-current"]
      });
    } catch (e) {
      warn("Could not attach line-sync observer:", e?.message || e);
    }

    // Polling fallback (covers signal changes the observer might miss).
    lineSyncInterval = setInterval(updateActiveLine, 350);

    log("Line sync started.");
    updateActiveLine();
  }

  function stopLineSync() {
    if (lineSyncObserver) {
      lineSyncObserver.disconnect();
      lineSyncObserver = null;
    }
    if (lineSyncInterval) {
      clearInterval(lineSyncInterval);
      lineSyncInterval = null;
    }
    activeRowEl = null;
  }

  async function triggerTranslation(lyricsContainer, force = false) {
    if (isTranslating && !force) return;

    clearTimeout(translateDebounceTimer);
    translateDebounceTimer = setTimeout(async () => {
      const lineData = extractLyricLines(lyricsContainer);
      const lyrics = lineData.map((l) => l.text).join("\n");

      if (!lyrics || lyrics.trim().length < 5) {
        // Diagnostic dump: report which selectors matched so we can adapt if
        // Spotify changes its DOM again.
        const diag = LYRICS_LINE_SELECTORS.map(
          (s) => `${s} -> ${document.querySelectorAll(s).length}`
        ).join(" | ");
        warn("No lyrics extracted. Line-selector matches:", diag);
        warn("Container innerText sample:", (lyricsContainer?.innerText || "").slice(0, 120));
        showError(
          "No lyrics detected. Open the lyrics view (the mic/quotes icon) so the words are visible, then try again.",
          true
        );
        return;
      }

      currentLyrics = lyrics;
      // Track each line as { el, original } for pairing + live sync.
      currentLineData = lineData.map((l) => ({ el: l.el, original: l.text, rowEl: null }));

      const settings = await getSettings();
      const targetLanguage = settings.targetLanguage || "English";

      isTranslating = true;
      stopLineSync();
      showLoadingState();

      // Render the original lines immediately as placeholder rows (translations
      // fill in once the response arrives), so the user sees structure right away.
      renderLines(currentLineData, null);

      log(`Requesting translation -> ${targetLanguage} (${currentLineData.length} lines)`);

      const result = await safeSendMessage({ type: "TRANSLATE", lyrics, targetLanguage });
      isTranslating = false;

      // Messaging-layer failure (severed bridge, port closed, etc.).
      if (!result.ok) {
        if (result.error === "CONTEXT_INVALIDATED") {
          // handleInvalidatedContext() already showed the refresh notice.
          return;
        }
        warn("Translation request failed at messaging layer:", result.error);
        showError("Translation failed. Try again.", true);
        return;
      }

      // Application-layer failure reported by the background service worker.
      const response = result.data;
      if (!response?.success) {
        const errMsg = response?.error;
        warn("Translation failed:", errMsg);
        if (errMsg === "NO_API_KEY") {
          showError("Add your Anthropic API key in the extension settings.", false);
        } else if (errMsg === "RATE_LIMIT") {
          showError("Rate limited. Please wait a moment and try again.", true);
        } else {
          showError(errMsg ? `Translation failed: ${errMsg}` : "Translation failed. Try again.", true);
        }
        return;
      }

      log("Translation received successfully.");
      displayTranslation(currentLineData, response.translated);
    }, 1000);
  }

  async function getSettings() {
    const result = await safeSendMessage({ type: "GET_SETTINGS" });
    if (!result.ok) {
      // Context invalidated or messaging failed — fall back to empty settings
      // so callers can still default sensibly (e.g. targetLanguage -> English).
      warn("getSettings failed:", result.error);
      return {};
    }
    return result.data || {};
  }

  function clearTranslation() {
    stopLineSync();
    if (translationPanel) {
      translationPanel.classList.remove("slt-visible");
      const linesEl = translationPanel.querySelector("#slt-lines");
      const statusEl = translationPanel.querySelector("#slt-status");
      if (linesEl) linesEl.innerHTML = "";
      if (statusEl) statusEl.innerHTML = "";
    }
    currentLyrics = null;
    currentLineData = [];
  }

  function watchForSongChanges() {
    if (songObserver) songObserver.disconnect();

    const checkAndObserve = () => {
      const titleEl = getSongTitleEl();
      if (!titleEl) return;

      currentSongTitle = titleEl.innerText?.trim();

      songObserver = new MutationObserver(() => {
        const newTitle = getSongTitleEl()?.innerText?.trim();
        if (newTitle && newTitle !== currentSongTitle) {
          currentSongTitle = newTitle;
          clearTranslation();

          if (translateBtn) {
            translateBtn.innerHTML = "🌐 Translate";
          }

          getSettings().then((settings) => {
            if (settings.autoTranslate) {
              setTimeout(() => {
                const lyricsContainer = getLyricsContainer();
                if (lyricsContainer) triggerTranslation(lyricsContainer);
              }, 1500);
            }
          });
        }
      });

      songObserver.observe(titleEl.parentElement || document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
    };

    checkAndObserve();
  }

  function init() {
    if (lyricsObserver) lyricsObserver.disconnect();

    lyricsObserver = new MutationObserver(async () => {
      const lyricsContainer = getLyricsContainer();
      if (lyricsContainer) {
        injectTranslateButton(lyricsContainer);

        const settings = await getSettings();
        if (settings.autoTranslate && !isTranslating) {
          const lyrics = extractLyrics(lyricsContainer);
          if (lyrics && lyrics !== currentLyrics) {
            triggerTranslation(lyricsContainer);
          }
        }
      }
    });

    lyricsObserver.observe(document.body, {
      childList: true,
      subtree: true
    });

    const existing = getLyricsContainer();
    if (existing) {
      injectTranslateButton(existing);
    }

    watchForSongChanges();

    // Re-attach the song-change observer periodically because Spotify is an SPA
    // and frequently swaps out the now-playing DOM. Stored so it can be stopped
    // if the extension context is invalidated.
    if (songPollInterval) clearInterval(songPollInterval);
    songPollInterval = setInterval(() => {
      if (contextInvalidated) {
        clearInterval(songPollInterval);
        songPollInterval = null;
        return;
      }
      watchForSongChanges();
    }, 5000);
  }

  // Startup banner: prints once per content-script injection so we can confirm a
  // FRESH script is running and whether it booted with a live extension context.
  // If "context valid at startup" is false here, the page is older than the
  // current extension load and MUST be refreshed (after the extension reload).
  log(
    `content script injected @ ${new Date().toLocaleTimeString()} | url=${location.pathname} | context valid at startup: ${isExtensionContextValid()}`
  );

  function bootstrap() {
    if (!isExtensionContextValid()) {
      // Booted orphaned: don't bother wiring observers, just tell the user.
      handleInvalidatedContext();
      return;
    }
    init();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
