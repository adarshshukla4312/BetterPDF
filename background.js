// BetterPDF Service Worker
console.log("BetterPDF Background Script Loaded");

// Context Menu Setup
chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: "openInBetterPDF",
            title: "Open in BetterPDF",
            contexts: ["link"]
        }, () => {
            if (chrome.runtime.lastError) { /* ignore */ }
        });
    });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === "openInBetterPDF") {
        const pdfUrl = info.linkUrl;
        chrome.tabs.create({
            url: chrome.runtime.getURL(`src/ui/viewer.html?file=${encodeURIComponent(pdfUrl)}`)
        });
    }
});

// Robust Redirection Logic
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId !== 0) return;
    const url = details.url.toLowerCase();
    const isPdf = url.endsWith('.pdf') || url.includes('.pdf?');
    const isOurViewer = url.includes(chrome.runtime.id);
    if (isPdf && !isOurViewer) {
        chrome.tabs.update(details.tabId, {
            url: chrome.runtime.getURL(`src/ui/viewer.html?file=${encodeURIComponent(details.url)}`)
        });
    }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url) {
        const url = changeInfo.url.toLowerCase();
        if (url.endsWith('.pdf') && !url.includes(chrome.runtime.id)) {
            chrome.tabs.update(tabId, {
                url: chrome.runtime.getURL(`src/ui/viewer.html?file=${encodeURIComponent(changeInfo.url)}`)
            });
        }
    }
});
