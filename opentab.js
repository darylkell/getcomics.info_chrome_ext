/**
 * @file opentab.js
 * @description Opens the extension interface (popup.html) in a full browser tab,
 * or focuses the existing tab and its window if already open.
 */
const targetUrl = chrome.runtime.getURL("popup.html");

chrome.tabs.query({ url: targetUrl }, (tabs) => {
    if (tabs.length > 0) {
        const existing = tabs[0];
        chrome.windows.update(existing.windowId, { focused: true }, () => {
            chrome.tabs.update(existing.id, { active: true }, () => window.close());
        });
    } else {
        chrome.tabs.create({ url: targetUrl }, () => window.close());
    }
});
