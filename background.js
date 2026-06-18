const CLAUDE_API_URL = "https://api.anthropic.com/v1/messages";
// Current balanced production model (June 2026). Update here if Anthropic
// releases a newer one; verify valid IDs via GET https://api.anthropic.com/v1/models.
const CLAUDE_MODEL = "claude-sonnet-4-6";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "TRANSLATE") {
    handleTranslation(message.lyrics, message.targetLanguage)
      .then((translated) => sendResponse({ success: true, translated }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_SETTINGS") {
    chrome.storage.sync.get(["apiKey", "targetLanguage", "autoTranslate"], (result) => {
      sendResponse(result);
    });
    return true;
  }
});

async function handleTranslation(lyrics, targetLanguage) {
  const { apiKey } = await chrome.storage.sync.get("apiKey");

  if (!apiKey) {
    throw new Error("NO_API_KEY");
  }

  const response = await fetch(CLAUDE_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      // Required by Anthropic to allow direct browser-context requests (the MV3
      // service worker is treated as a browser origin and is subject to CORS).
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 4096,
      system: `You are an expert song-lyrics translator. Translate the following lyrics into ${targetLanguage}.

The input may be in any language and may be written in a non-native script (for example, Hindi or other Indian-language lyrics transliterated into the Latin/Roman alphabet). First infer the actual source language from the words (not just the script), then translate the meaning faithfully into ${targetLanguage}.

Rules:
- Output exactly one translated line for each input line, in the same order. Preserve all line breaks and blank lines.
- Translate the meaning and keep the poetic feel; do not translate word-for-word literally.
- If a line is already in ${targetLanguage}, leave it as-is.
- Do NOT transliterate back; produce real ${targetLanguage} text.
- Output only the translated lyrics — no notes, headers, or explanations.`,
      messages: [
        {
          role: "user",
          content: lyrics
        }
      ]
    })
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    if (response.status === 429) {
      throw new Error("RATE_LIMIT");
    }
    throw new Error(errBody?.error?.message || `API error ${response.status}`);
  }

  const data = await response.json();
  return data.content?.[0]?.text ?? "";
}
