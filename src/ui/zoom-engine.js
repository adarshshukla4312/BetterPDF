/**
 * BetterPDF ZoomEngine — Physics-based zoom controller
 * 
 * Architecture:
 *   Input → Spring Physics → CSS Transform (GPU) → Settle → Re-render
 *
 * Features:
 *   • Spring dynamics with tuned damping for natural, lively feel
 *   • Pointer-origin zoom (content under cursor stays fixed)
 *   • Touchpad vs mouse-wheel auto-detection with adaptive sensitivity
 *   • Per-frame scroll compensation during spring animation
 *   • GPU-composited transforms (translateZ(0), will-change)
 *   • Logarithmic sensitivity scaling at extreme zoom levels
 *   • Fully offline — zero external dependencies
 */

class ZoomEngine {
    constructor(options = {}) {
        // --- Scale bounds ---
        this.minScale = options.minScale ?? 0.1;
        this.maxScale = options.maxScale ?? 15;

        // --- Spring state ---
        this.scale = options.initialScale ?? 1;       // Current animated scale
        this.targetScale = this.scale;                 // Where the spring is heading
        this.velocity = 0;                             // Current spring velocity

        // --- Spring parameters (tuned for zoom feel) ---
        // ζ ≈ 0.85 → slightly underdamped: snappy with ~0.5% overshoot (barely visible, feels alive)
        this.stiffness = options.stiffness ?? 350;
        this.damping = options.damping ?? 32;
        this.mass = options.mass ?? 1;

        // --- Pointer-origin tracking ---
        this.anchorX = 0;       // Content-space X under cursor
        this.anchorY = 0;       // Content-space Y under cursor
        this.mouseRelX = 0;     // Cursor X relative to container viewport
        this.mouseRelY = 0;     // Cursor Y relative to container viewport
        this.hasAnchor = false;  // Whether we have a valid anchor point

        // --- Gesture detection ---
        this._lastWheelDelta = 0;
        this._lastWheelTime = 0;
        this._gestureActive = false;
        this._gestureEndTimer = null;

        // --- Animation ---
        this._animating = false;
        this._frameId = null;
        this._lastFrameTime = 0;

        // --- Settle detection ---
        this._settleEpsilon = 0.0003;     // Scale precision threshold
        this._velocityEpsilon = 0.0008;   // Velocity threshold

        // --- DOM References ---
        this.container = options.container ?? null;     // Scrollable viewport
        this.renderArea = options.renderArea ?? null;    // Transformed content area

        // --- Render tracking ---
        this.lastRenderedScale = this.scale;  // Scale at which DOM containers were last sized

        // --- Callbacks ---
        this._onUpdate = null;    // Called every animation frame: (scale, targetScale, isAnimating)
        this._onSettle = null;    // Called when spring comes to rest: (scale)
        this._onGestureStart = null;
        this._onGestureEnd = null;
    }

    // --- Public API: Callbacks ---
    onUpdate(fn) { this._onUpdate = fn; return this; }
    onSettle(fn) { this._onSettle = fn; return this; }
    onGestureStart(fn) { this._onGestureStart = fn; return this; }
    onGestureEnd(fn) { this._onGestureEnd = fn; return this; }

    // --- Public API: Properties ---
    get isAnimating() { return this._animating; }
    get isGestureActive() { return this._gestureActive; }

    /**
     * Handle a wheel/pinch event.
     * Detects touchpad vs mouse, applies adaptive sensitivity,
     * and feeds the spring with a new target.
     */
    handleWheel(event) {
        if (!this.container) return;

        const now = performance.now();
        const absDelta = Math.abs(event.deltaY);

        // --- Gesture lifecycle ---
        if (!this._gestureActive) {
            this._gestureActive = true;
            if (this._onGestureStart) this._onGestureStart();
        }
        clearTimeout(this._gestureEndTimer);
        this._gestureEndTimer = setTimeout(() => {
            this._gestureActive = false;
            if (this._onGestureEnd) this._onGestureEnd();
        }, 200);

        // --- Input type detection ---
        // Touchpad pinch: deltaMode 0, small/fractional deltas
        // Mouse wheel: deltaMode 0 or 1, deltas in multiples of ~100/120
        const isTouchpad = event.deltaMode === 0 && absDelta > 0 && (
            absDelta < 50 || (absDelta % 120 !== 0 && absDelta % 100 !== 0)
        );

        // --- Capture pointer origin ---
        const containerRect = this.container.getBoundingClientRect();
        this.mouseRelX = event.clientX - containerRect.left;
        this.mouseRelY = event.clientY - containerRect.top;

        // Anchor in content-space (accounts for current scroll)
        this.anchorX = this.container.scrollLeft + this.mouseRelX;
        this.anchorY = this.container.scrollTop + this.mouseRelY;
        this.hasAnchor = true;

        // --- Adaptive sensitivity ---
        // Logarithmic: sensitivity decreases at extreme zoom levels
        // Prevents tiny objects from zooming wildly, and huge zoom from being sluggish
        const logScale = Math.log2(Math.max(this.targetScale, 0.01));
        const adaptiveFactor = 1 / (1 + Math.abs(logScale) * 0.15);

        // --- Compute zoom factor ---
        let zoomDelta;
        if (isTouchpad) {
            // Touchpad: continuous proportional control
            // Sensitivity: ~0.8% zoom per pixel of delta, scaled adaptively
            zoomDelta = -event.deltaY * 0.008 * adaptiveFactor;
        } else {
            // Mouse wheel: discrete steps
            // Each detent: ~10% zoom, scaled adaptively
            const steps = -event.deltaY / 100;
            zoomDelta = steps * 0.1 * adaptiveFactor;
        }

        // Apply to target with clamping
        const newTarget = this.targetScale * (1 + zoomDelta);
        this.targetScale = this._clamp(newTarget);

        this._lastWheelDelta = event.deltaY;
        this._lastWheelTime = now;

        // Start the animation loop if not running
        if (!this._animating) {
            this._startLoop();
        }
    }

    /**
     * Programmatic zoom to a specific scale.
     * Used by buttons, fit/fill, keyboard shortcuts.
     * @param {number} targetScale - Target zoom level
     * @param {boolean} animated - Whether to spring-animate (true) or snap instantly (false)
     * @param {number|null} originX - Viewport-relative X origin (null = center)
     * @param {number|null} originY - Viewport-relative Y origin (null = center)
     */
    zoomTo(targetScale, animated = true, originX = null, originY = null) {
        this.targetScale = this._clamp(targetScale);

        if (this.container) {
            if (originX !== null && originY !== null) {
                this.mouseRelX = originX;
                this.mouseRelY = originY;
            } else {
                // Default: center of viewport
                const rect = this.container.getBoundingClientRect();
                this.mouseRelX = rect.width / 2;
                this.mouseRelY = rect.height / 2;
            }
            this.anchorX = this.container.scrollLeft + this.mouseRelX;
            this.anchorY = this.container.scrollTop + this.mouseRelY;
            this.hasAnchor = true;
        }

        if (!animated) {
            const prevScale = this.scale;
            this.scale = this.targetScale;
            this.velocity = 0;
            this._compensateScroll(prevScale);
            if (this._onUpdate) this._onUpdate(this.scale, this.targetScale, false);
            if (this._onSettle) this._onSettle(this.scale);
            return;
        }

        if (!this._animating) {
            this._startLoop();
        }
    }

    /**
     * Zoom by discrete ±10% steps (for +/- buttons).
     * Steps snap to clean 10% boundaries.
     */
    zoomByStep(direction) {
        const currentPercent = Math.round(this.targetScale * 100);
        let targetPercent;
        if (direction > 0) {
            targetPercent = (Math.floor(currentPercent / 10) + 1) * 10;
        } else {
            targetPercent = (Math.ceil(currentPercent / 10) - 1) * 10;
        }
        this.zoomTo(Math.max(this.minScale, targetPercent / 100));
    }

    /**
     * Force-set scale without animation (used during initialization).
     */
    setScale(newScale) {
        this.scale = this._clamp(newScale);
        this.targetScale = this.scale;
        this.lastRenderedScale = this.scale;
        this.velocity = 0;
    }

    /**
     * Update the rendered scale reference (call after DOM finalization).
     */
    markRendered() {
        this.lastRenderedScale = this.scale;
    }

    /**
     * Get the CSS transform scale relative to last DOM render.
     * This is the value to apply as transform: scale(x).
     */
    get relativeScale() {
        return this.scale / this.lastRenderedScale;
    }

    /**
     * Clean up animation loop.
     */
    destroy() {
        if (this._frameId) {
            cancelAnimationFrame(this._frameId);
            this._frameId = null;
        }
        clearTimeout(this._gestureEndTimer);
        this._animating = false;
    }

    // ─── Internal ────────────────────────────────────────────────

    _clamp(value) {
        return Math.max(this.minScale, Math.min(this.maxScale, value));
    }

    _startLoop() {
        this._animating = true;
        this._lastFrameTime = performance.now();
        this._tick();
    }

    _tick() {
        const now = performance.now();
        // Cap dt to prevent spiral-of-death on tab-switch or debugger pause
        const dt = Math.min((now - this._lastFrameTime) / 1000, 0.05);
        this._lastFrameTime = now;

        const prevScale = this.scale;

        // --- Spring physics (Hooke's law + viscous damping) ---
        const displacement = this.scale - this.targetScale;
        const springForce = -this.stiffness * displacement;
        const dampingForce = -this.damping * this.velocity;
        const acceleration = (springForce + dampingForce) / this.mass;

        this.velocity += acceleration * dt;
        this.scale += this.velocity * dt;

        // Clamp scale
        this.scale = this._clamp(this.scale);

        // If we hit bounds, kill velocity to prevent bouncing off limits
        if (this.scale === this.minScale || this.scale === this.maxScale) {
            if ((this.scale === this.minScale && this.velocity < 0) ||
                (this.scale === this.maxScale && this.velocity > 0)) {
                this.velocity = 0;
            }
        }

        // --- Pointer-origin scroll compensation ---
        if (prevScale !== this.scale) {
            this._compensateScroll(prevScale);
        }

        // --- Notify listener ---
        if (this._onUpdate) {
            this._onUpdate(this.scale, this.targetScale, true);
        }

        // --- Settle detection ---
        const scaleError = Math.abs(this.scale - this.targetScale);
        const velocityMag = Math.abs(this.velocity);

        if (scaleError < this._settleEpsilon && velocityMag < this._velocityEpsilon) {
            // Snap to exact target
            this.scale = this.targetScale;
            this.velocity = 0;
            this._animating = false;
            this._frameId = null;

            if (this._onUpdate) this._onUpdate(this.scale, this.targetScale, false);
            if (this._onSettle) this._onSettle(this.scale);
            return;
        }

        this._frameId = requestAnimationFrame(() => this._tick());
    }

    /**
     * Adjust scroll position so the content point under the cursor
     * remains visually stable during zoom.
     */
    _compensateScroll(prevScale) {
        if (!this.container || !this.hasAnchor) return;

        const ratio = this.scale / prevScale;

        // New scroll positions to keep anchor point under cursor
        const newScrollLeft = this.anchorX * ratio - this.mouseRelX;
        const newScrollTop = this.anchorY * ratio - this.mouseRelY;

        this.container.scrollLeft = newScrollLeft;
        this.container.scrollTop = newScrollTop;

        // Update anchor for next frame (content point in new scale's coordinate system)
        this.anchorX = newScrollLeft + this.mouseRelX;
        this.anchorY = newScrollTop + this.mouseRelY;
    }
}
