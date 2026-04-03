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
        const fileUrl = info.linkUrl;
        const type = fileUrl.toLowerCase().endsWith('.pptx') ? 'pptx' : 'pdf';
        chrome.tabs.create({
            url: chrome.runtime.getURL(`src/ui/viewer.html?file=${encodeURIComponent(fileUrl)}&type=${type}`)
        });
    }
});

// Robust Redirection Logic
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId !== 0) return;
    const url = details.url.toLowerCase();
    const isPdf = url.endsWith('.pdf') || url.includes('.pdf?');
    const isPptx = url.endsWith('.pptx') || url.includes('.pptx?');
    const isOurViewer = url.includes(chrome.runtime.id);

    if ((isPdf || isPptx) && !isOurViewer) {
        const type = isPptx ? 'pptx' : 'pdf';
        chrome.tabs.update(details.tabId, {
            url: chrome.runtime.getURL(`src/ui/viewer.html?file=${encodeURIComponent(details.url)}&type=${type}`)
        });
    }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url) {
        const url = changeInfo.url.toLowerCase();
        const isPdf = url.endsWith('.pdf');
        const isPptx = url.endsWith('.pptx');
        if ((isPdf || isPptx) && !url.includes(chrome.runtime.id)) {
            const type = isPptx ? 'pptx' : 'pdf';
            chrome.tabs.update(tabId, {
                url: chrome.runtime.getURL(`src/ui/viewer.html?file=${encodeURIComponent(changeInfo.url)}&type=${type}`)
            });
        }
    }
});

// Intercept headers to prevent forced downloads for PPTX/PDF
chrome.declarativeNetRequest.updateDynamicRules({
    addRules: [
        {
            id: 1,
            priority: 1,
            action: {
                type: 'modifyHeaders',
                responseHeaders: [
                    { header: 'content-disposition', operation: 'remove' }
                ]
            },
            condition: {
                urlFilter: '*',
                resourceTypes: ['main_frame', 'sub_frame']
            }
        }
    ],
    removeRuleIds: [1]
});
