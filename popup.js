const apiKeyInput = document.getElementById("apiKey");
const targetLanguageSelect = document.getElementById("targetLanguage");
const autoTranslateToggle = document.getElementById("autoTranslate");
const saveBtn = document.getElementById("saveBtn");
const statusDot = document.getElementById("statusDot");
const statusText = document.getElementById("statusText");
const toggleVisibility = document.getElementById("toggleVisibility");

function setStatus(type, message) {
  statusDot.className = "status-dot" + (type ? " " + type : "");
  statusText.className = "status-text" + (type ? " " + type : "");
  statusText.textContent = message;
}

chrome.storage.sync.get(["apiKey", "targetLanguage", "autoTranslate"], (result) => {
  if (result.apiKey) {
    apiKeyInput.value = result.apiKey;
    setStatus("saved", "API key saved ✓");
  } else {
    setStatus("", "No key saved");
  }

  if (result.targetLanguage) {
    targetLanguageSelect.value = result.targetLanguage;
  }

  if (result.autoTranslate) {
    autoTranslateToggle.checked = true;
  }
});

toggleVisibility.addEventListener("click", () => {
  if (apiKeyInput.type === "password") {
    apiKeyInput.type = "text";
    toggleVisibility.textContent = "🙈";
  } else {
    apiKeyInput.type = "password";
    toggleVisibility.textContent = "👁";
  }
});

saveBtn.addEventListener("click", () => {
  const apiKey = apiKeyInput.value.trim();
  const targetLanguage = targetLanguageSelect.value;
  const autoTranslate = autoTranslateToggle.checked;

  if (!apiKey) {
    setStatus("error", "Please enter an API key");
    return;
  }

  if (!apiKey.startsWith("sk-ant-")) {
    setStatus("error", "Key should start with sk-ant-…");
    return;
  }

  chrome.storage.sync.set({ apiKey, targetLanguage, autoTranslate }, () => {
    saveBtn.textContent = "Saved!";
    setStatus("saved", "Settings saved ✓");
    setTimeout(() => {
      saveBtn.textContent = "Save Settings";
    }, 2000);
  });
});

apiKeyInput.addEventListener("input", () => {
  const val = apiKeyInput.value.trim();
  if (!val) {
    setStatus("", "No key saved");
  } else {
    setStatus("", "Unsaved changes");
  }
});
