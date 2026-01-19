// BetterPDF | Logic Controller
const pdfjsLib = window['pdfjs-dist/build/pdf'];
pdfjsLib.GlobalWorkerOptions.workerSrc = '../lib/pdf.worker.min.js';

let pdfDoc = null;
let pageNum = 1;
let scale = 1.25;
let pageData = [];

// Accelerated Zoom Tracking
let lastZoomClickTime = 0;
let zoomClickCount = 0;

// Cache selectors
const ui = {
    renderArea: document.getElementById('pdf-render-area'),
    container: document.getElementById('viewer-container'),
    currentPageText: document.getElementById('current-page-text'),
    totalPages: document.getElementById('total-pages'),
    zoomText: document.getElementById('zoom-text'),
    docName: document.getElementById('document-name'),
    sidebar: document.getElementById('sidebar'),
    toggleSidebar: document.getElementById('toggle-sidebar'),
    closeSidebar: document.getElementById('close-sidebar'),
    thumbnailContainer: document.getElementById('thumbnail-container'),
    searchToggle: document.getElementById('search-toggle'),
    searchBar: document.getElementById('search-bar'),
    searchInput: document.getElementById('search-input'),
    closeSearch: document.getElementById('close-search'),
    fitView: document.getElementById('fit-view'),
    fillView: document.getElementById('fill-view')
};

function bind(id, event, handler) {
    const el = document.getElementById(id) || ui[id];
    if (el) el.addEventListener(event, handler);
}

async function initViewer() {
    const urlParams = new URLSearchParams(window.location.search);
    let pdfUrl = urlParams.get('file');
    if (!pdfUrl) pdfUrl = 'https://raw.githubusercontent.com/mozilla/pdf.js/ba2edeae/web/compressed.tracemonkey-pldi-09.pdf';

    try {
        const docName = pdfUrl.split('/').pop().split('?')[0];
        const decodedName = decodeURIComponent(docName);
        if (ui.docName) ui.docName.textContent = decodedName;
        document.title = decodedName + " - BetterPDF";

        // Theme Persistence
        const savedTheme = localStorage.getItem('betterpdf-theme');
        if (savedTheme) {
            if (savedTheme === 'dark') document.body.classList.add('dark');
            else document.body.classList.remove('dark');
        } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
            document.body.classList.add('dark');
        }

        const loadingTask = pdfjsLib.getDocument({ url: pdfUrl });
        pdfDoc = await loadingTask.promise;
        if (ui.totalPages) ui.totalPages.textContent = pdfDoc.numPages;

        for (let i = 1; i <= pdfDoc.numPages; i++) {
            const page = await pdfDoc.getPage(i);
            const viewport = page.getViewport({ scale: 1.0 });
            pageData[i] = { width: viewport.width, height: viewport.height, page };
        }

        // Adaptive Initial Scale: 62% of viewport width
        if (ui.container && pageData[1]) {
            scale = (ui.container.clientWidth * 0.62) / pageData[1].width;
            lastStableScale = scale;
            if (ui.zoomText) ui.zoomText.textContent = `${Math.round(scale * 100)}%`;
            document.documentElement.style.setProperty('--scale-factor', scale);
        }

        setupPageContainers();
        await renderVisiblePages();
        renderRemainingPages();
        await generateThumbnails();

        if (ui.container) {
            ui.container.addEventListener('scroll', handleScroll, { passive: true });

            // Ctrl + Mousewheel Zoom
            ui.container.addEventListener('wheel', (e) => {
                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    const delta = e.deltaY > 0 ? -0.1 : 0.1;
                    applyZoom(scale + delta, true);
                }
            }, { passive: false });

            // Clear fit states on canvas click
            ui.container.addEventListener('click', (e) => {
                if (e.target.tagName === 'CANVAS' || e.target.classList.contains('pdf-page-container') || e.target.classList.contains('textLayer')) {
                    clearFitStates();
                }
            });
        }

        if (ui.renderArea) {
            ui.renderArea.addEventListener('transitionend', (e) => {
                if (e.propertyName === 'transform') finalizeZoomSwap();
            }, { passive: true });
        }
    } catch (error) {
        console.error('BetterPDF Init Error:', error);
    }
}

function setupPageContainers() {
    if (!ui.renderArea || !pdfDoc) return;
    ui.renderArea.innerHTML = '';
    for (let i = 1; i <= pdfDoc.numPages; i++) {
        const wrapper = document.createElement('div');
        wrapper.className = 'pdf-page-container';
        wrapper.id = `page-container-${i}`;
        const data = pageData[i];
        if (data) {
            wrapper.style.width = `${data.width * scale}px`;
            wrapper.style.height = `${data.height * scale}px`;
        }
        ui.renderArea.appendChild(wrapper);
    }
}

async function renderPage(num) {
    const wrapper = document.getElementById(`page-container-${num}`);
    if (!wrapper || !pageData[num]) return;
    const data = pageData[num];

    // SKIP if already rendered at this scale
    if (data.renderedScale === scale || data.isRendering) return;
    data.isRendering = true;

    const outputScale = window.devicePixelRatio || 1;
    const viewport = data.page.getViewport({ scale: scale * outputScale });

    // Cleanup existing renderings
    const stray = wrapper.querySelector('canvas.rendering');
    if (stray) wrapper.removeChild(stray);

    const canvas = document.createElement('canvas');
    canvas.className = 'rendering';
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    canvas.style.width = `${data.width * scale}px`;
    canvas.style.height = `${data.height * scale}px`;

    const context = canvas.getContext('2d', { alpha: false });
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';

    // Render Canvas
    await data.page.render({
        canvasContext: context,
        viewport: viewport
    }).promise;

    // Render Text Layer for Selection
    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'textLayer';
    textLayerDiv.style.width = `${data.width * scale}px`;
    textLayerDiv.style.height = `${data.height * scale}px`;
    textLayerDiv.style.setProperty('--scale-factor', scale.toString()); // Critical for font alignment
    wrapper.appendChild(textLayerDiv);

    const textContent = await data.page.getTextContent();
    pdfjsLib.renderTextLayer({
        textContent: textContent,
        container: textLayerDiv,
        viewport: data.page.getViewport({ scale: scale }),
        textDivs: []
    });

    requestAnimationFrame(() => {
        const oldCanvas = wrapper.querySelector('canvas:not(.rendering)');
        const oldTextLayers = wrapper.querySelectorAll('.textLayer:not(:last-child)');

        wrapper.appendChild(canvas);

        void canvas.offsetWidth;
        canvas.classList.add('sharpened');
        canvas.classList.remove('rendering');

        data.renderedScale = scale;
        data.isRendering = false;

        if (oldCanvas) {
            setTimeout(() => {
                if (oldCanvas.parentNode === wrapper) wrapper.removeChild(oldCanvas);
                oldTextLayers.forEach(layer => {
                    if (layer.parentNode === wrapper) wrapper.removeChild(layer);
                });
            }, 500);
        }
    });
}

let scrollRenderTimeout = null;

async function renderVisiblePages() {
    if (!pdfDoc) return;
    const tasks = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) {
        const wrapper = document.getElementById(`page-container-${i}`);
        if (!wrapper) continue;
        const rect = wrapper.getBoundingClientRect();
        if (rect.top < window.innerHeight + 800 && rect.bottom > -800) {
            tasks.push(renderPage(i));
        }
    }
    await Promise.all(tasks);
}

async function renderRemainingPages() {
    if (!pdfDoc) return;
    for (let i = 1; i <= pdfDoc.numPages; i++) {
        const wrapper = document.getElementById(`page-container-${i}`);
        if (wrapper && !wrapper.querySelector('canvas')) await renderPage(i);
    }
}

async function generateThumbnails() {
    if (!ui.thumbnailContainer || !pdfDoc) return;
    ui.thumbnailContainer.innerHTML = '';
    for (let i = 1; i <= pdfDoc.numPages; i++) {
        const data = pageData[i];
        if (!data) continue;
        const viewport = data.page.getViewport({ scale: 0.15 });
        const item = document.createElement('div');
        item.className = `thumbnail-item ${i === 1 ? 'active' : ''}`;
        item.id = `thumb-${i}`;
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        item.appendChild(canvas);
        item.addEventListener('click', () => scrollToPage(i));
        ui.thumbnailContainer.appendChild(item);
        await data.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }
}

let scrollUpdateTimeout = null;

function handleScroll() {
    if (!pdfDoc) return;

    // 1. Expensive Rendering - Debounced heavily
    clearTimeout(scrollRenderTimeout);
    scrollRenderTimeout = setTimeout(() => {
        renderVisiblePages();
    }, 300);

    // 2. Fast Page Tracking - Optimized
    const currentScroll = ui.container.scrollTop;
    const viewHeight = ui.container.clientHeight;

    // Find page by intersection or simple arithmetic since pages are stacked
    // For BetterPDF, we'll keep the rect-based check but optimize the loop
    const pages = ui.renderArea.children;
    let current = pageNum;

    for (let i = 0; i < pages.length; i++) {
        const rect = pages[i].getBoundingClientRect();
        if (rect.top < viewHeight / 2 && rect.bottom > viewHeight / 2) {
            current = i + 1;
            break;
        }
    }

    if (current !== pageNum) {
        pageNum = current;
        if (ui.currentPageText) ui.currentPageText.textContent = pageNum;

        // Throttled Thumbnail Update
        clearTimeout(scrollUpdateTimeout);
        scrollUpdateTimeout = setTimeout(() => {
            updateActiveThumbnail(pageNum);
        }, 50);
    }
}

function scrollToPage(num) {
    if (!pdfDoc) return;
    const target = document.getElementById(`page-container-${num}`);
    if (target) target.scrollIntoView({ behavior: 'smooth' });
}

function updateActiveThumbnail(num) {
    document.querySelectorAll('.thumbnail-item').forEach(el => el.classList.remove('active'));
    const activeThumb = document.getElementById(`thumb-${num}`);
    if (activeThumb) {
        activeThumb.classList.add('active');
        activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

let lastStableScale = 1.25;
let isMoving = false;
let sharpenTimeout = null;

function applyZoom(newScale, isManual = false) {
    if (isMoving || !ui.renderArea || !pdfDoc) return;

    if (isManual) {
        clearFitStates();
    }

    isMoving = true;
    const relativeScale = newScale / lastStableScale;
    scale = newScale;
    if (ui.zoomText) ui.zoomText.textContent = `${Math.round(scale * 100)}%`;
    document.documentElement.style.setProperty('--scale-factor', scale);

    ui.renderArea.style.transform = `scale(${relativeScale})`;
}

function finalizeZoomSwap() {
    if (!ui.renderArea || !pdfDoc) return;
    requestAnimationFrame(() => {
        ui.renderArea.style.transition = 'none';

        const containers = Array.from(document.querySelectorAll('.pdf-page-container'));
        const visibleIndices = [];
        const hiddenIndices = [];

        containers.forEach((container, i) => {
            const rect = container.getBoundingClientRect();
            if (rect.top < window.innerHeight + 1000 && rect.bottom > -1000) {
                visibleIndices.push(i);
            } else {
                hiddenIndices.push(i);
            }
        });

        visibleIndices.forEach(i => updateContainerLayout(containers[i], i + 1));

        ui.renderArea.style.transform = 'scale(1)';
        lastStableScale = scale;
        void ui.renderArea.offsetHeight;

        updateRemainingLayouts(containers, hiddenIndices);

        requestAnimationFrame(() => {
            if (ui.renderArea) ui.renderArea.style.transition = 'transform 0.4s cubic-bezier(0.16, 1, 0.3, 1)';
            isMoving = false;

            clearTimeout(sharpenTimeout);
            sharpenTimeout = setTimeout(() => {
                renderVisiblePages();
                renderRemainingPages();
            }, 150);
        });
    });
}

function updateContainerLayout(container, pageIndex) {
    const data = pageData[pageIndex];
    if (!data) return;
    container.style.width = `${data.width * scale}px`;
    container.style.height = `${data.height * scale}px`;
    const canvases = container.querySelectorAll('canvas');
    canvases.forEach(canvas => {
        canvas.style.width = `${data.width * scale}px`;
        canvas.style.height = `${data.height * scale}px`;
    });
    const textLayer = container.querySelector('.textLayer');
    if (textLayer) {
        textLayer.style.width = `${data.width * scale}px`;
        textLayer.style.height = `${data.height * scale}px`;
        textLayer.style.setProperty('--scale-factor', scale.toString());
    }
}

async function updateRemainingLayouts(containers, indices) {
    const chunkSize = 5;
    for (let i = 0; i < indices.length; i += chunkSize) {
        await new Promise(r => requestAnimationFrame(r));
        const chunk = indices.slice(i, i + chunkSize);
        chunk.forEach(idx => updateContainerLayout(containers[idx], idx + 1));
    }
}

function getAcceleratedDelta() {
    const now = Date.now();
    if (now - lastZoomClickTime < 700) {
        zoomClickCount++;
    } else {
        zoomClickCount = 1;
    }
    lastZoomClickTime = now;
    return zoomClickCount >= 2 ? 20 : 10;
}

// Bulletproof Event Binding
bind('zoom-in', 'click', () => {
    const delta = getAcceleratedDelta();
    const currentPercent = Math.round(scale * 100);
    const nextMultiple = (Math.floor(currentPercent / 10) + 1) * 10;
    // If delta is 20, we jump further
    const targetScale = (delta === 20) ? (nextMultiple + 10) : nextMultiple;
    applyZoom(targetScale / 100, true);
});

bind('zoom-out', 'click', () => {
    const delta = getAcceleratedDelta();
    const currentPercent = Math.round(scale * 100);
    const prevMultiple = (Math.ceil(currentPercent / 10) - 1) * 10;
    const targetScale = (delta === 20) ? (prevMultiple - 10) : prevMultiple;
    const newScale = Math.max(0.2, targetScale / 100);
    applyZoom(newScale, true);
});

bind('toggle-sidebar', 'click', () => ui.sidebar && ui.sidebar.classList.toggle('collapsed'));
bind('close-sidebar', 'click', () => ui.sidebar && ui.sidebar.classList.add('collapsed'));
bind('theme-toggle', 'click', () => {
    document.body.classList.toggle('dark');
    const isDark = document.body.classList.contains('dark');
    localStorage.setItem('betterpdf-theme', isDark ? 'dark' : 'light');
});
bind('prev-page', 'click', () => { if (pageNum > 1) scrollToPage(pageNum - 1); });
bind('next-page', 'click', () => { if (pdfDoc && pageNum < pdfDoc.numPages) scrollToPage(pageNum + 1); });

bind('search-toggle', 'click', () => {
    if (ui.searchToggle) ui.searchToggle.classList.add('hidden');
    if (ui.searchBar) {
        ui.searchBar.classList.add('active');
        if (ui.searchInput) ui.searchInput.focus();
    }
});

bind('close-search', 'click', () => {
    if (ui.searchBar) ui.searchBar.classList.remove('active');
    if (ui.searchToggle) ui.searchToggle.classList.remove('hidden');
});

bind('fit-view', 'click', () => {
    if (!pdfDoc || !ui.container) return;
    const page = pageData[pageNum] || pageData[1];
    const padding = 80;
    const availableWidth = ui.container.clientWidth - padding;
    const newScale = availableWidth / page.width;
    applyZoom(newScale);
    if (ui.fitView) ui.fitView.classList.add('active');
    if (ui.fillView) ui.fillView.classList.remove('active');
});

bind('fill-view', 'click', () => {
    if (!pdfDoc || !ui.container) return;
    const page = pageData[pageNum] || pageData[1];
    const padding = 120;
    const availableWidth = ui.container.clientWidth - padding;
    const availableHeight = ui.container.clientHeight - padding;
    const newScale = Math.min(availableWidth / page.width, availableHeight / page.height);
    applyZoom(newScale);
    if (ui.fillView) ui.fillView.classList.add('active');
    if (ui.fitView) ui.fitView.classList.remove('active');
});

window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        const searchBtn = document.getElementById('search-toggle');
        if (searchBtn) searchBtn.click();
    }

    // Arrow Key Navigation
    if (e.key === 'ArrowUp') {
        if (ui.container) ui.container.scrollTop -= 50;
    } else if (e.key === 'ArrowDown') {
        if (ui.container) ui.container.scrollTop += 50;
    } else if (e.key === 'ArrowLeft') {
        if (pageNum > 1) scrollToPage(pageNum - 1);
    } else if (e.key === 'ArrowRight') {
        if (pdfDoc && pageNum < pdfDoc.numPages) scrollToPage(pageNum + 1);
    }
});

function clearFitStates() {
    if (ui.fitView) ui.fitView.classList.remove('active');
    if (ui.fillView) ui.fillView.classList.remove('active');
}

initViewer();
