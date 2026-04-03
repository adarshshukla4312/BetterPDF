// BetterPDF | Logic Controller
const pdfjsLib = window['pdfjs-dist/build/pdf'];
pdfjsLib.GlobalWorkerOptions.workerSrc = '../lib/pdf.worker.min.js';

let pdfDoc = null;
let pageNum = 1;
let scale = 1.25;
let pageData = [];


// Zoom engine instance (initialized in initViewer)
let zoomEngine = null;

// Cache selectors
const ui = {
    renderArea: document.getElementById('pdf-render-area'),
    container: document.getElementById('viewer-container'),
    primarySurface: document.querySelector('.primary-surface'),
    currentPageText: document.getElementById('current-page-text'),
    totalPages: document.getElementById('total-pages'),
    zoomText: document.getElementById('zoom-text'),
    docName: document.getElementById('document-name'),
    sidebar: document.getElementById('sidebar'),
    toggleSidebar: document.getElementById('toggle-sidebar'),
    closeSidebar: document.getElementById('close-sidebar'),
    thumbnailContainer: document.getElementById('thumbnail-container'),
    tocContainer: document.getElementById('toc-container'),
    modeThumbnails: document.getElementById('mode-thumbnails'),
    modeToc: document.getElementById('mode-toc'),
    searchToggle: document.getElementById('search-toggle'),
    searchBar: document.getElementById('search-bar'),
    searchInput: document.getElementById('search-input'),
    closeSearch: document.getElementById('close-search'),
    fitView: document.getElementById('fit-view'),
    fillView: document.getElementById('fill-view'),
    conversionOverlay: document.getElementById('conversion-overlay'),
    notchContainer: document.querySelector('.notch-container'),
    immersiveToggle: document.getElementById('immersive-toggle'),
    immersiveHoverZone: document.getElementById('immersive-hover-zone')
};

function bind(id, event, handler) {
    const el = document.getElementById(id) || ui[id];
    if (el) el.addEventListener(event, handler);
}

async function initViewer() {
    const urlParams = new URLSearchParams(window.location.search);
    let originalUrl = urlParams.get('file');
    const isPptx = urlParams.get('type') === 'pptx' || originalUrl?.toLowerCase().endsWith('.pptx');

    if (!originalUrl) originalUrl = 'https://raw.githubusercontent.com/mozilla/pdf.js/ba2edeae/web/compressed.tracemonkey-pldi-09.pdf';

    let pdfUrl = originalUrl;

    try {
        if (isPptx) {
            ui.conversionOverlay?.classList.remove('hidden');
            try {
                pdfUrl = await convertPptxToPdf(originalUrl);
            } catch (convError) {
                console.error('PPTX Conversion Failed:', convError);
                alert('BetterPDF: Failed to convert presentation. Opening original file.');
                ui.conversionOverlay?.classList.add('hidden');
                window.location.href = originalUrl;
                return;
            }
            ui.conversionOverlay?.classList.add('hidden');
        }

        const docName = (originalUrl || '').split('/').pop().split('?')[0];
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
            if (ui.zoomText) ui.zoomText.textContent = `${Math.round(scale * 100)}%`;
            document.documentElement.style.setProperty('--scale-factor', scale);

            // --- Initialize ZoomEngine ---
            zoomEngine = new ZoomEngine({
                container: ui.container,
                renderArea: ui.renderArea,
                initialScale: scale,
                minScale: 0.1,
                maxScale: 15,
                stiffness: 350,
                damping: 32,
            });

            // Every animation frame: apply GPU-composited CSS transform
            zoomEngine.onUpdate((currentScale, targetScale, animating) => {
                scale = currentScale;
                if (ui.zoomText) ui.zoomText.textContent = `${Math.round(currentScale * 100)}%`;
                document.documentElement.style.setProperty('--scale-factor', currentScale.toString());

                // GPU-composited transform relative to last DOM render
                const rel = zoomEngine.relativeScale;
                ui.renderArea.style.transform = `scale(${rel}) translateZ(0)`;
                document.documentElement.style.setProperty('--zoom-scale', rel.toString());
            });

            // When spring settles: finalize DOM layout + re-render
            zoomEngine.onSettle((finalScale) => {
                scale = finalScale;
                finalizeZoom();
            });

            // Gesture lifecycle: suppress hover effects during zoom
            zoomEngine.onGestureStart(() => {
                ui.renderArea.classList.add('zooming');
            });
            zoomEngine.onGestureEnd(() => {
                // Don't remove zooming class until settle
            });
        }

        setupPageContainers();
        await renderVisiblePages();

        // Defer background tasks to keep UI responsive
        const defer = window.requestIdleCallback || ((cb) => setTimeout(cb, 1000));
        defer(() => {
            renderRemainingPages();
            generateThumbnails();
            generateOutline();
        });

        if (ui.container) {
            ui.container.addEventListener('scroll', handleScroll, { passive: true });

            // Ctrl + Mousewheel / Touchpad Pinch Zoom → ZoomEngine
            ui.container.addEventListener('wheel', (e) => {
                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    if (zoomEngine) {
                        zoomEngine.handleWheel(e);
                        clearFitStates();
                    }
                }
            }, { passive: false });

            // Clear fit states on canvas click
            ui.container.addEventListener('click', (e) => {
                if (e.target.tagName === 'CANVAS' || e.target.classList.contains('pdf-page-container') || e.target.classList.contains('textLayer')) {
                    clearFitStates();
                }
            });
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
    if (data.renderedScale === scale) return;

    if (data.isRendering) {
        data.needsUpdate = true;
        return;
    }

    data.isRendering = true;
    data.needsUpdate = false;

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

    try {
        // Render Canvas (Primary priority)
        await data.page.render({
            canvasContext: context,
            viewport: viewport
        }).promise;

        // Display Canvas with Crossfade (Avoid stutter/white screen)
        requestAnimationFrame(() => {
            const currentCanvases = Array.from(wrapper.querySelectorAll('canvas'));

            // Mark existing canvases as stale (blurred) instead of removing them
            currentCanvases.forEach(c => {
                c.classList.add('stale');
                c.classList.remove('sharpened');
            });

            wrapper.appendChild(canvas);

            // Trigger reflow for transition
            void canvas.offsetWidth;
            canvas.classList.add('sharpened');
            canvas.classList.remove('rendering');

            // Cleanup stale canvases ONLY after the new one has likely faded in
            setTimeout(() => {
                currentCanvases.forEach(c => {
                    if (c.parentNode === wrapper) {
                        wrapper.removeChild(c);
                    }
                });
            }, 300);
        });

        // Layer 2: Metadata (Text & Links)
        try {
            // Clear existing metadata layers
            const existingText = wrapper.querySelectorAll('.textLayer');
            const existingAnnot = wrapper.querySelectorAll('.annotationLayer');

            // Create New Layers
            const textLayerDiv = document.createElement('div');
            textLayerDiv.className = 'textLayer';
            textLayerDiv.style.width = `${data.width * scale}px`;
            textLayerDiv.style.height = `${data.height * scale}px`;
            textLayerDiv.style.setProperty('--scale-factor', scale.toString());
            wrapper.appendChild(textLayerDiv);

            const textContent = await data.page.getTextContent();
            await pdfjsLib.renderTextLayer({
                textContentSource: textContent,
                container: textLayerDiv,
                viewport: data.page.getViewport({ scale: scale })
            }).promise;

            const annotations = await data.page.getAnnotations();

            // Manual Link Rendering (AnnotationLayer not available in this build)
            if (annotations && annotations.length > 0) {
                const linkLayerDiv = document.createElement('div');
                linkLayerDiv.className = 'annotationLayer';
                linkLayerDiv.style.width = `${data.width * scale}px`;
                linkLayerDiv.style.height = `${data.height * scale}px`;
                wrapper.appendChild(linkLayerDiv);

                const viewport = data.page.getViewport({ scale: scale });

                for (const annot of annotations) {
                    // Only process Link annotations (subtype 'Link' or annotationType 2)
                    if (annot.subtype !== 'Link' && annot.annotationType !== 2) continue;

                    // Get the URL - can be in different places depending on PDF
                    let url = null;
                    if (annot.url) {
                        url = annot.url;
                    } else if (annot.unsafeUrl) {
                        url = annot.unsafeUrl;
                    } else if (annot.dest) {
                        // Internal link - skip for now (could implement page jumping later)
                        continue;
                    }

                    if (!url) continue;

                    // Transform the annotation rectangle to viewport coordinates
                    const rect = viewport.convertToViewportRectangle(annot.rect);
                    const [x1, y1, x2, y2] = [
                        Math.min(rect[0], rect[2]),
                        Math.min(rect[1], rect[3]),
                        Math.max(rect[0], rect[2]),
                        Math.max(rect[1], rect[3])
                    ];

                    // Create the link element
                    const link = document.createElement('a');
                    link.href = url;
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer nofollow';
                    link.className = 'pdfLink';
                    link.style.cssText = `
                        position: absolute;
                        left: ${x1}px;
                        top: ${y1}px;
                        width: ${x2 - x1}px;
                        height: ${y2 - y1}px;
                        cursor: pointer;
                    `;

                    linkLayerDiv.appendChild(link);
                }
            }

            // Cleanup old layers only AFTER new ones are inserted
            existingText.forEach(l => { if (l.parentNode === wrapper) wrapper.removeChild(l); });
            existingAnnot.forEach(l => { if (l.parentNode === wrapper) wrapper.removeChild(l); });

        } catch (e) {
            console.warn('Metadata layer rendering failed (Page ' + num + '):', e);
        }

    } catch (e) {
        console.error('Canvas rendering failed (Page ' + num + '):', e);
    } finally {
        data.renderedScale = scale;
        data.isRendering = false;

        // Re-trigger if scale changed during active render, 
        // but only if we AREN'T currently in the middle of a zoom gesture
        if (data.needsUpdate && !(zoomEngine && zoomEngine.isAnimating)) {
            data.needsUpdate = false;
            renderPage(num);
        }
    }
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

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const item = entry.target;
                const pageNum = parseInt(item.dataset.page);
                const canvas = item.querySelector('canvas');
                if (canvas && !canvas.dataset.loaded) {
                    renderThumbnail(pageNum, canvas);
                    observer.unobserve(item);
                }
            }
        });
    }, { root: ui.sidebar, rootMargin: '200px' });

    for (let i = 1; i <= pdfDoc.numPages; i++) {
        const data = pageData[i];
        if (!data) continue;
        const thumbScale = 0.35;
        const viewport = data.page.getViewport({ scale: thumbScale });

        const item = document.createElement('div');
        item.className = `thumbnail-item ${i === 1 ? 'active' : ''}`;
        item.id = `thumb-${i}`;
        item.dataset.page = i;

        const dpr = window.devicePixelRatio || 1;
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width * dpr;
        canvas.height = viewport.height * dpr;
        canvas.style.width = viewport.width + 'px';
        canvas.style.height = viewport.height + 'px';

        item.appendChild(canvas);
        item.addEventListener('click', () => scrollToPage(i));
        ui.thumbnailContainer.appendChild(item);

        observer.observe(item);
    }
}

async function renderThumbnail(num, canvas) {
    const data = pageData[num];
    if (!data) return;
    const thumbScale = 0.35;
    const dpr = window.devicePixelRatio || 1;
    const viewport = data.page.getViewport({ scale: thumbScale });
    canvas.dataset.loaded = 'true';

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    await data.page.render({
        canvasContext: ctx,
        viewport
    }).promise;
}

async function generateOutline() {
    if (!ui.tocContainer || !pdfDoc) return;
    ui.tocContainer.innerHTML = '';
    const outline = await pdfDoc.getOutline();

    if (!outline || outline.length === 0) {
        ui.tocContainer.innerHTML = '<div class="sidebar-empty">No table of contents available</div>';
        return;
    }

    const fragment = document.createDocumentFragment();
    renderOutlineItems(outline, fragment);
    ui.tocContainer.appendChild(fragment);
}

function renderOutlineItems(items, container) {
    const list = document.createElement('ul');
    list.className = 'toc-list';

    items.forEach(item => {
        const li = document.createElement('li');
        li.className = 'toc-item';

        const link = document.createElement('a');
        link.textContent = item.title;
        link.href = '#';
        link.addEventListener('click', async (e) => {
            e.preventDefault();
            if (item.dest) {
                const dest = await pdfDoc.getDestination(typeof item.dest === 'string' ? item.dest : item.dest[0]);
                const pageNum = await pdfDoc.getPageIndex(dest[0]) + 1;
                scrollToPage(pageNum);
            }
        });

        li.appendChild(link);

        if (item.items && item.items.length > 0) {
            renderOutlineItems(item.items, li);
        }

        list.appendChild(li);
    });

    container.appendChild(list);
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

let sharpenTimeout = null;

/**
 * Finalize zoom: resize DOM containers to match current scale,
 * reset CSS transform, and trigger quality re-renders.
 * Called by ZoomEngine.onSettle.
 */
function finalizeZoom() {
    if (!ui.renderArea || !pdfDoc) return;

    requestAnimationFrame(() => {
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

        // Resize visible containers to match final scale
        visibleIndices.forEach(i => updateContainerLayout(containers[i], i + 1));

        // Reset GPU transform — containers are now correctly sized, no visual change
        ui.renderArea.style.transform = 'scale(1) translateZ(0)';

        // Tell engine this is the new DOM baseline
        if (zoomEngine) zoomEngine.markRendered();

        // Reset CSS compensation
        document.documentElement.style.setProperty('--zoom-scale', '1');
        ui.renderArea.classList.remove('zooming');

        // Defer off-screen container updates
        updateRemainingLayouts(containers, hiddenIndices);

        // Re-render at full quality
        clearTimeout(sharpenTimeout);
        sharpenTimeout = setTimeout(() => {
            renderVisiblePages();
            renderRemainingPages();
        }, 100);
    });
}

function updateContainerLayout(container, pageIndex) {
    const data = pageData[pageIndex];
    if (!data) return;
    const w = `${data.width * scale}px`;
    const h = `${data.height * scale}px`;
    container.style.width = w;
    container.style.height = h;
    const textLayer = container.querySelector('.textLayer');
    if (textLayer) {
        textLayer.style.width = w;
        textLayer.style.height = h;
        textLayer.style.setProperty('--scale-factor', scale.toString());
    }
    const annotationLayer = container.querySelector('.annotationLayer');
    if (annotationLayer) {
        annotationLayer.style.width = w;
        annotationLayer.style.height = h;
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

// Button click zoom: ZoomEngine spring-animated 10% steps
bind('zoom-in', 'click', () => {
    if (zoomEngine) { zoomEngine.zoomByStep(1); clearFitStates(); }
});

bind('zoom-out', 'click', () => {
    if (zoomEngine) { zoomEngine.zoomByStep(-1); clearFitStates(); }
});

bind('toggle-sidebar', 'click', () => {
    if (ui.sidebar) {
        ui.sidebar.classList.toggle('collapsed');
        // Recalculate canvas width after transition
        setTimeout(() => {
            updateCanvasWidth();
        }, 450);
    }
});

bind('close-sidebar', 'click', () => {
    if (ui.sidebar) {
        ui.sidebar.classList.add('collapsed');
        setTimeout(() => {
            updateCanvasWidth();
        }, 450);
    }
});

// Sidebar Mode Switching
bind('mode-thumbnails', 'click', () => {
    if (ui.modeThumbnails) ui.modeThumbnails.classList.add('active');
    if (ui.modeToc) ui.modeToc.classList.remove('active');
    if (ui.thumbnailContainer) ui.thumbnailContainer.classList.remove('hidden');
    if (ui.tocContainer) ui.tocContainer.classList.add('hidden');
});

bind('mode-toc', 'click', () => {
    if (ui.modeToc) ui.modeToc.classList.add('active');
    if (ui.modeThumbnails) ui.modeThumbnails.classList.remove('active');
    if (ui.tocContainer) ui.tocContainer.classList.remove('hidden');
    if (ui.thumbnailContainer) ui.thumbnailContainer.classList.add('hidden');
});

function updateCanvasWidth() {
    if (!ui.container || !ui.primarySurface) return;
    const sidebarOpen = ui.sidebar && !ui.sidebar.classList.contains('collapsed');
    // Adjust canvas width percentage based on sidebar state
    const widthPercent = sidebarOpen ? 55 : 62;
    document.documentElement.style.setProperty('--canvas-width-percent', widthPercent);
}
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
    if (!pdfDoc || !ui.container || !zoomEngine) return;
    const page = pageData[pageNum] || pageData[1];
    const padding = 80;
    const availableWidth = ui.container.clientWidth - padding;
    const newScale = availableWidth / page.width;
    zoomEngine.zoomTo(newScale);
    if (ui.fitView) ui.fitView.classList.add('active');
    if (ui.fillView) ui.fillView.classList.remove('active');
});

bind('fill-view', 'click', () => {
    if (!pdfDoc || !ui.container || !zoomEngine) return;
    const page = pageData[pageNum] || pageData[1];
    const padding = 120;
    const availableWidth = ui.container.clientWidth - padding;
    const availableHeight = ui.container.clientHeight - padding;
    const newScale = Math.min(availableWidth / page.width, availableHeight / page.height);
    zoomEngine.zoomTo(newScale);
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

    // Immersive mode shortcut: F11
    if (e.key === 'F11') {
        e.preventDefault();
        toggleImmersiveMode();
    }
});

function clearFitStates() {
    if (ui.fitView) ui.fitView.classList.remove('active');
    if (ui.fillView) ui.fillView.classList.remove('active');
}

// --- IMMERSIVE MODE ---
let immersiveMode = false;
let immersiveHideTimer = null;

function toggleImmersiveMode() {
    immersiveMode = !immersiveMode;
    const notch = ui.notchContainer;
    const zone = ui.immersiveHoverZone;
    const toggle = ui.immersiveToggle;

    if (immersiveMode) {
        notch.classList.add('immersive');
        zone.classList.add('active');
        ui.container.classList.add('immersive-padding');
        if (toggle) {
            const icon = toggle.querySelector('i');
            if (icon) { icon.className = 'fas fa-compress'; }
        }
    } else {
        notch.classList.remove('immersive', 'peek');
        zone.classList.remove('active');
        ui.container.classList.remove('immersive-padding');
        clearTimeout(immersiveHideTimer);
        if (toggle) {
            const icon = toggle.querySelector('i');
            if (icon) { icon.className = 'fas fa-up-down-left-right'; }
        }
    }
}

bind('immersive-toggle', 'click', toggleImmersiveMode);

// Hover zone: show notch when mouse enters top area
if (ui.immersiveHoverZone) {
    ui.immersiveHoverZone.addEventListener('mouseenter', () => {
        if (!immersiveMode) return;
        clearTimeout(immersiveHideTimer);
        ui.notchContainer.classList.add('peek');
    });
}

// Also keep notch visible when hovering on the notch itself
if (ui.notchContainer) {
    ui.notchContainer.addEventListener('mouseenter', () => {
        if (!immersiveMode) return;
        clearTimeout(immersiveHideTimer);
        ui.notchContainer.classList.add('peek');
    });

    ui.notchContainer.addEventListener('mouseleave', () => {
        if (!immersiveMode) return;
        immersiveHideTimer = setTimeout(() => {
            ui.notchContainer.classList.remove('peek');
        }, 1200);
    });
}

/**
 * PPTX to PDF Conversion Controller
 * Leverages Cloudmersive API (Free Tier) for high-fidelity conversion
 */
async function convertPptxToPdf(url) {
    // Cloudmersive API Key (Placeholders for user flexibility)
    // For Production, this would ideally be managed via extension options or a proxy
    const API_KEY = 'YOUR_API_KEY_HERE'; // User or extension-specific key

    // Fallback/Demo Mock: In a real extension, we'd use a service for this
    // Since I can't provide a live key, I'll implement the fetch logic but with a fail-over

    try {
        // Fetch the local/remote PPTX file blob
        const response = await fetch(url);
        const blob = await response.blob();

        const formData = new FormData();
        formData.append('inputFile', blob, 'presentation.pptx');

        // Note: Using Cloudmersive as it's reliable for OOXML to PDF
        // In a real-world scenario, you'd call a backend or a high-perf WASM module
        const convResponse = await fetch('https://api.cloudmersive.com/convert/pptx/to/pdf', {
            method: 'POST',
            headers: { 'Apikey': API_KEY },
            body: formData
        });

        if (!convResponse.ok) throw new Error('Conversion service unavailable');

        const pdfBlob = await convResponse.blob();
        return URL.createObjectURL(pdfBlob);
    } catch (e) {
        // If no API key or fetch fails, we attempt a graceful fallback or demo error
        if (API_KEY === 'YOUR_API_KEY_HERE') {
            console.warn('BetterPDF: No Cloudmersive API Key found. Using demo fallback.');
            // For demo purposes, we'll wait a bit to show the UI then throw to show the flow
            await new Promise(r => setTimeout(r, 2000));
            throw new Error('API Key Required for PPTX conversion');
        }
        throw e;
    }
}

initViewer();
