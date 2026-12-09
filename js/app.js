import * as Data from './data.js';
import * as UI from './ui.js';
import * as Storage from './storage.js';
import * as Achievements from './achievements.js';
import * as API from './api.js';

import * as Env from './env.js';
import { Feedback } from './feedback.js';
import { Analytics } from './analytics.js';
import * as Share from './share.js';
import * as BAC from './bac.js';
import * as Wrapped from './wrapped.js';
import { EventSystem } from './event-system.js';
import { i18n } from './i18n.js';
import { updateWidgetData } from './widget-bridge.js';
import * as GlyphMatrix from './glyph-matrix.js';
import * as CrashLogger from './crashLogger.js';
import * as Deduplicator from './deduplicator.js';
import * as Theme from './theme.js';
import * as NavPill from './nav-pill.js';
import * as Utils from './utils.js';
import { Recommendation } from './recommendation.js';

window.Recommendation = Recommendation;
window.Share = Share;
window.Wrapped = Wrapped;
window.UI = UI;
window.showToast = UI.showToast;

// Session-based animation tracking (persists through normal refresh)
try {
    const savedAnims = sessionStorage.getItem('beerdex_played_anims');
    window.__playedAnims = new Set(savedAnims ? JSON.parse(savedAnims) : []);
} catch (e) {
    window.__playedAnims = new Set();
}

// Coalesced: cards call this once per animated card, so serialize at most once per frame burst.
let _playedAnimsTimer = null;
window.savePlayedAnims = () => {
    if (_playedAnimsTimer !== null) return;
    _playedAnimsTimer = setTimeout(() => {
        _playedAnimsTimer = null;
        try {
            sessionStorage.setItem('beerdex_played_anims', JSON.stringify([...window.__playedAnims]));
        } catch {}
    }, 250);
};

// Init crash logger FIRST so it catches all errors from boot
CrashLogger.init();

// Schedule non-critical work for idle time. `timeout` is a hard upper bound so
// deferred work still happens on devices that never go idle.
function runWhenIdle(fn, timeout = 2000) {
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => fn(), { timeout });
    } else {
        setTimeout(fn, Math.min(timeout, 1000));
    }
}

// App State
const state = {
    beers: [],
    beerMap: new Map(), // O(1) lookup by ID
    filteredBeers: [], // Cache for filtered results
    filter: '',
    activeFilters: {},
    view: 'home', // home, drunk, stats
    viewMode: Storage.getPreference('viewMode', 'grid'), // grid or list
    pagination: {
        page: 1,
        itemsPerPage: 24,
        loadedCount: 0,
        hasMore: true
    },
    observer: null, // Store observer to disconnect if needed
    initialView: 'home', // Track the view at app launch for back navigation
    migrationPrompts: [], // Deduplicator results
    activeBrewery: null // Store brewery name for brewery view
};

function rebuildBeerMap() {
    state.beerMap.clear();
    for (let i = 0; i < state.beers.length; i++) {
        const b = state.beers[i];
        if (b && b.id !== undefined) state.beerMap.set(String(b.id), b);
    }
    window.allBeers = state.beers;
    window.beerMap = state.beerMap;
}

export function resetMainScroll() {
    const mc = document.getElementById('main-content');
    if (mc) mc.scrollTop = 0;
    window.scrollTo(0, 0);
}

let _lowEndCache = null;

export function detectLowEndDevice() {
    if (_lowEndCache !== null) return _lowEndCache;
    let result = false;
    try {
        const mq = (q) => typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
        const cores = navigator.hardwareConcurrency;
        const mem = navigator.deviceMemory;
        const conn = navigator.connection;
        if (mq('(prefers-reduced-motion: reduce)')) result = true;
        else if (conn && (conn.saveData === true || /(^|-)2g$/.test(conn.effectiveType || ''))) result = true;
        else if (typeof mem === 'number' && mem > 0 && mem <= 4) result = true;
        else if (typeof cores === 'number' && cores > 0 && cores <= 4) result = true;
        else if (mq('(hover: none) and (pointer: coarse)') && window.innerWidth <= 480 && (typeof cores !== 'number' || cores <= 6)) result = true;
    } catch (_) {}
    _lowEndCache = result;
    return result;
}

export function applyPerformanceMode() {
    const pref = Storage.getPreference('perf_mode', 'auto');
    const isLowEnd = pref === 'low' || (pref === 'auto' && detectLowEndDevice());
    document.body.classList.toggle('perf-low-end', isLowEnd);
    return isLowEnd;
}
window.applyPerformanceMode = applyPerformanceMode;
window.detectLowEndDevice = detectLowEndDevice;

// The optional Rust/WASM engine used to replace #app with its own pre-rendered
// shell, which left the freshly-rendered DOM without any listeners (dead
// buttons). Current engines only expose compute helpers, but an older wasm may
// still be cached on some devices, so clean up its leftovers and rebind when
// the shell actually changed.
let _appHeaderRef = null;
let _globalHandlersBound = false;

window.addEventListener('beerdex:rust-ready', () => {
    document.getElementById('beerdex-native-styles')?.remove();
    document.querySelectorAll('#app #modal-container').forEach(el => el.remove());

    const shell = document.querySelector('.app-header');
    if (!_appHeaderRef || !shell || shell === _appHeaderRef) return;
    _appHeaderRef = shell;
    setupEventListeners();
    NavPill.initNavPill();
    UI.initHeaderParty();
    if (state.beers.length) renderCurrentView();
});

// Initialize Wrapped
Wrapped.init(() => state.beers);

// Initialize Application
async function init() {
    try {
        await Storage.initStorage();
        applyPerformanceMode();

        // --- NETWORK & EDITION SETUP ---
        setupNetworkListeners();
        const edition = await Env.getEdition();
        document.body.dataset.edition = edition;

        Analytics.track('app_open', { isStandalone: window.matchMedia('(display-mode: standalone)').matches, edition });
        Analytics.retroactiveSync();

        // --- EVENT SYSTEM INIT ---
        await EventSystem.init();

        // --- I18N INIT ---
        await i18n.init();

        // Re-check network status after translation to ensure badge text is correct and visible
        if (window.handleStatusChange) window.handleStatusChange();

        // Apply Theme (Theme Engine + Museum)
        Theme.init();
        applyTheme();

        // Apply custom default start view (home / drunk / stats)
        const desiredStart = Storage.getPreference('pref_start_view', 'home');
        const hideBus = Storage.getPreference('pref_hide_bus', false) || Storage.getPreference('discoveryMode', false);
        const startView = (desiredStart === 'drunk' && hideBus) ? 'home' : (['home', 'drunk', 'stats'].includes(desiredStart) ? desiredStart : 'home');
        if (startView !== state.view) {
            state.view = startView;
            state.initialView = startView;
            document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === startView));
        }
        Theme.applyNavCustomization();
        NavPill.initNavPill();

        // Show skeleton loading immediately
        showSkeletonLoading(document.getElementById('main-content'));

        // Lazy-loading: Load Core Beers first for fast render
        const coreFiles = ['data/newbeer.json', 'data/belgiumbeer.json', 'data/saison.json'];
        const staticBeers = await Data.fetchAllBeers(coreFiles);
        const customBeers = Storage.getCustomBeers().map(b => Data.enrichBeerMetadata(b));
        state.beers = [...customBeers, ...staticBeers];
        rebuildBeerMap();

        if (window.Recommendation) {
            window.Recommendation.init(state.beers);
            if (Storage.getPreference('feat_brewbrother_enabled', true) && Storage.getPreference('card_brewbrother_pct', false)) {
                try { await window.Recommendation.getUserTasteProfile(state.beers); } catch(e) {}
            }
        }

        // Initial Render
        renderCurrentView();

        // Lazy-load the rest of the database during idle time so the first paint
        // and first interaction are never delayed by ~1000 extra beers + parsing.
        const loadDeferredData = async () => {
            const restFiles = [
                'data/deutchbeer.json',
                'data/frenchbeer.json',
                'data/nlbeer.json',
                'data/usbeer.json',
                'data/cobeer.json',
                'data/krbeer.json',
                'data/jpbeer.json',
                'data/cnbeer.json'
            ];
            const moreBeers = await Data.fetchAllBeers(restFiles);
            const newBeersToAdd = moreBeers.filter(b => !state.beerMap.has(String(b.id)));
            
            if (newBeersToAdd.length > 0) {
                state.beers = [...state.beers, ...newBeersToAdd];
                rebuildBeerMap();
                if (window.Recommendation) window.Recommendation.init(state.beers);
            }

            // Thanos: Apply historical ID alias migrations (retroactive data safety)
            Storage.applyHistoricalAliases(state.beers).catch(err => console.warn('[Thanos] Alias migration error:', err));

            // Cleanup orphaned user data — ONLY if we loaded a meaningful number of beers.
            // Guard against network failures that would leave us with a partial set,
            // which would cause false orphan detection and data loss on Capacitor.
            const MIN_BEERS_FOR_CLEANUP = 200;
            if (state.beers.length >= MIN_BEERS_FOR_CLEANUP) {
                Storage.cleanupOrphanedUserData(state.beers);
            } else {
                console.warn(`[App] Skipped orphan cleanup: only ${state.beers.length} beers loaded (min: ${MIN_BEERS_FOR_CLEANUP})`);
            }

            // Check for Achievements on Load (Syncs import/offline data with full database)
            Achievements.checkAchievements(state.beers);

            // Run the (expensive) deduplicator in the background, after the app is
            // fully usable.
            runWhenIdle(() => {
                state.migrationPrompts = Deduplicator.runCheck(state.beers);
                // If there are matches, re-render to show them
                if (state.migrationPrompts.length > 0 && (state.view === 'home' || state.view === 'drunk')) {
                    renderCurrentView();
                }
            }, 6000);
        };
        runWhenIdle(loadDeferredData, 2500);

        // Setup Event Listeners
        setupEventListeners();
        _appHeaderRef = document.querySelector('.app-header');

        // Initialize Header Party Widget
        UI.initHeaderParty();

        // Check Consent -> which checks Welcome
        UI.checkAndShowConsent();

        // Check Auto Backup
        UI.checkAutoBackup();

        // Check for new patchnotes
        UI.checkPatchnotes();

        // Setup Keyboard safe area fixes natively for edge-to-edge
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Keyboard) {
            window.Capacitor.Plugins.Keyboard.addListener('keyboardWillShow', () => {
                document.body.classList.add('keyboard-open');
            });
            window.Capacitor.Plugins.Keyboard.addListener('keyboardWillHide', () => {
                document.body.classList.remove('keyboard-open');
            });
        }

        // Setup Back Button Navigation (Universal)
        const handleBackNavigation = () => {
            // 1. If modals are open via modalStack
            if (UI.modalStack && UI.modalStack.length > 0) {
                const topModalClose = UI.modalStack.pop();
                if (topModalClose) topModalClose(true);
                return true;
            }

            // 1b. If modal-container is open / visible
            const modalContainer = document.getElementById('modal-container');
            if (modalContainer && !modalContainer.classList.contains('hidden') && modalContainer.innerHTML.trim() !== '') {
                UI.closeModal(true);
                return true;
            }

            // 2. If search bar is open
            const searchBar = document.getElementById('search-bar');
            if (searchBar && !searchBar.classList.contains('hidden')) {
                searchBar.classList.add('hidden');
                const searchInput = document.getElementById('search-input');
                if (searchInput) searchInput.value = '';
                state.filter = '';
                renderCurrentView();
                return true;
            }

            // 3. If current view is not 'home' -> return to home view!
            if (state.view && state.view !== 'home') {
                state.view = 'home';
                document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
                const homeBtn = document.querySelector('.nav-item[data-view="home"]');
                if (homeBtn) homeBtn.classList.add('active');
                renderCurrentView();
                resetMainScroll();
                return true;
            }

            // 4. If history has previous state that is not initial
            if (window.history.state && !window.history.state.isInitial && window.history.length > 1) {
                window.history.back();
                return true;
            }

            return false;
        };

        // Strategy 1: Capacitor @capacitor/app plugin (if installed)
        const CapApp = (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) || (window.Capacitor && window.Capacitor.App);
        if (CapApp && typeof CapApp.addListener === 'function') {
            CapApp.addListener('backButton', ({ canGoBack }) => {
                const handled = handleBackNavigation();
                if (!handled) {
                    if (canGoBack && window.history.length > 1) {
                        window.history.back();
                    } else if (typeof CapApp.minimizeApp === 'function') {
                        CapApp.minimizeApp();
                    } else if (typeof CapApp.exitApp === 'function') {
                        CapApp.exitApp();
                    }
                }
            });
        }
        // Strategy 2: Document 'backbutton' event (Android WebView / Cordova-style fallback)
        document.addEventListener('backbutton', (e) => {
            e.preventDefault();
            const handled = handleBackNavigation();
            if (!handled) {
                if (navigator.app && navigator.app.exitApp) {
                    navigator.app.exitApp();
                } else if (CapApp && typeof CapApp.minimizeApp === 'function') {
                    CapApp.minimizeApp();
                }
            }
        }, false);

        // Set initial history state so we know when we're back at the start
        window.history.replaceState({ view: state.view, isInitial: true }, '');

        // Listen for back-navigation view changes from popstate handler
        window.addEventListener('beerdex-navigate-back', (e) => {
            const targetView = e.detail.view;
            if (targetView && targetView !== state.view) {
                state.view = targetView;
                renderCurrentView();
            }
        });

        // --- NATIVE WIDGET INITIAL SYNC ---
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' || document.visibilityState === 'hidden') {
                updateWidgetData();
        GlyphMatrix.init().catch(() => {});
            }
        });
        window.addEventListener('pagehide', () => updateWidgetData());
        let widgetThemeSyncTimer = null;
        window.addEventListener('beerdex-theme-changed', () => {
            if (widgetThemeSyncTimer) clearTimeout(widgetThemeSyncTimer);
            widgetThemeSyncTimer = setTimeout(() => {
                widgetThemeSyncTimer = null;
                updateWidgetData();
        GlyphMatrix.init().catch(() => {});
            }, 250);
        });
        let widgetBacSyncTimer = null;
        window.addEventListener('beerdex-bac-changed', () => {
            if (widgetBacSyncTimer) clearTimeout(widgetBacSyncTimer);
            widgetBacSyncTimer = setTimeout(() => {
                widgetBacSyncTimer = null;
                updateWidgetData();
        GlyphMatrix.init().catch(() => {});
            }, 150);
        });
        setInterval(() => {
            if (document.visibilityState === 'visible' && Storage.getPreference('bac_enabled', true) && BAC.getCurrentBAC() > 0) {
                updateWidgetData();
        GlyphMatrix.init().catch(() => {});
            }
        }, 60000);
        updateWidgetData();
        GlyphMatrix.init().catch(() => {});

        // --- API AUTO-ACTION CHECK ---
        API.start(() => state.beers);

    } catch (error) {
        console.error("Failed to initialize Beerdex:", error);
        UI.showToast(i18n.t('error_load_data'));
    }
}

/**
 * Setup Network listeners to update UI and service state
 */
function setupNetworkListeners() {
    const handleStatusChange = () => {
        const isOnline = navigator.onLine;
        
        // Update Body class for CSS targeting
        if (isOnline) {
            document.body.classList.remove('is-offline');
        } else {
            document.body.classList.add('is-offline');
        }

        // Notify specific modules
        if (isOnline) {
            Analytics.flush();
        }
    };

    window.addEventListener('online', handleStatusChange);
    window.addEventListener('offline', handleStatusChange);

    // Make it globally accessible for re-checks during init
    window.handleStatusChange = handleStatusChange;
    
    // Initial check
    handleStatusChange();
}


/**
 * Apply the current theme based on user preferences.
 * Centralized here to be callable from UI or Event system.
 */
export function applyTheme() {
    const museumThemeEnabled = Storage.getPreference('museumThemeEnabled', false);
    
    // Always default to dark
    document.documentElement.removeAttribute('data-theme');

    // Apply custom theme colors from Theme Engine (before museum overrides)
    if (!museumThemeEnabled) {
        Theme.init();
    }

    // Toggle Stylesheet
    const museumLink = document.getElementById('css-museum');
    if (museumLink) {
        museumLink.disabled = !museumThemeEnabled;
    }

    // Toggle Body Classes
    if (museumThemeEnabled) {
        document.body.classList.add('theme-museum');
        if (!document.getElementById('font-playfair-museum')) {
            const link = document.createElement('link');
            link.id = 'font-playfair-museum';
            link.rel = 'stylesheet';
            link.href = 'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700;900&display=swap';
            document.head.appendChild(link);
        }
    } else {
        document.body.classList.remove('theme-museum');
    }

    // Update Meta Theme Color using active theme accent
    const activeColors = Theme.getActiveColors();
    let themeColor = museumThemeEnabled ? '#C9A84C' : (activeColors['--accent-gold'] || '#FFC000');
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor);

    // Handle Curtain Animation (only if actually playing)
    const curtainOverlay = document.getElementById('curtain-overlay');
    if (museumThemeEnabled && curtainOverlay && !window.__curtainPlayed) {
        window.__curtainPlayed = true;
        curtainOverlay.style.display = 'flex';
        setTimeout(() => {
            if(curtainOverlay) curtainOverlay.style.display = 'none';
        }, 3500);
    } else if (curtainOverlay) {
        curtainOverlay.style.display = 'none';
    }
    updateWidgetData();
}

// Attach to window for global access from UI components if needed
window.applyTheme = applyTheme;

function loadMoreBeers(container, isAppend = false, isDiscoveryMode = false, showCreatePrompt = false) {
    const batchSize = (UI && typeof UI.computeOptimalBatchSize === 'function')
        ? UI.computeOptimalBatchSize(container, state.viewMode)
        : state.pagination.itemsPerPage;
    state.pagination.itemsPerPage = batchSize;

    const start = isAppend ? (state.pagination.loadedCount || 0) : 0;
    const end = Math.min(state.filteredBeers.length, start + batchSize);

    // Slice data
    const batch = state.filteredBeers.slice(start, end);
    state.pagination.loadedCount = end;
    state.pagination.hasMore = end < state.filteredBeers.length;

    // Don't render empty batch in append mode — all items already displayed
    if (isAppend && batch.length === 0) return;

    // Call UI Render
    const uiFilterCtx = state.filter ? { ...state.activeFilters, query: state.filter } : state.activeFilters;
    UI.renderBeerList(batch, container, uiFilterCtx, showCreatePrompt, () => {
        // Handle "Create" click from empty state
        UI.renderAddBeerForm((newBeer) => {
            Storage.saveCustomBeer(newBeer);
            GlyphMatrix.playBeerPour({ isFirstTime: true }).catch(() => {});
            const enriched = Data.enrichBeerMetadata(newBeer);
            state.beers.unshift(enriched);
            rebuildBeerMap();
            Achievements.checkAchievements(state.beers);
            state.filter = ''; // Reset filter after add
            renderCurrentView();
            UI.closeModal();
            UI.showToast(i18n.t('toast_beer_added'));
        }, state.filter);
    }, isAppend);

    // Setup Sentinel for IntersectionObserver if there is more data
    if (state.pagination.hasMore) {
        setupInfiniteScroll(container);
    }
}

function setupInfiniteScroll(container) {
    // We need to ensure the sentinel is AFTER the beer-grid.
    // If container == main-content, and it contains .beer-grid, we append sentinel to main-content.

    let sentinel = document.getElementById('scroll-sentinel');
    if (!sentinel) {
        sentinel = document.createElement('div');
        sentinel.id = 'scroll-sentinel';
        // Make it invisible but present
        sentinel.style.height = '20px';
        sentinel.style.width = '100%';
        sentinel.style.clear = 'both'; // Ensure it drops below floated elements if any
        container.appendChild(sentinel);
    } else {
        // Move to very end
        container.appendChild(sentinel);
    }

    if (!state.observer) {
        state.observer = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && state.pagination.hasMore) {
                // Debounce slightly to prevent rapid firing
                if (state.isLoadingMore) return;
                state.isLoadingMore = true;

                state.pagination.page++;
                const isDiscovery = Storage.getPreference('discoveryMode', false);

                // Small delay to smooth out UI
                const scheduledToken = state.renderToken;
                setTimeout(() => {
                    if (scheduledToken === state.renderToken) {
                        loadMoreBeers(container, true, isDiscovery, false);
                    }
                    state.isLoadingMore = false;
                }, 100);
            }
        }, { rootMargin: '400px' });
    }

    state.observer.observe(sentinel);

    requestAnimationFrame(() => {
        if (!state.pagination.hasMore || state.isLoadingMore || !sentinel.isConnected) return;
        const rect = sentinel.getBoundingClientRect();
        if (rect.top <= window.innerHeight + 300) {
            state.isLoadingMore = true;
            state.pagination.page++;
            const isDiscovery = Storage.getPreference('discoveryMode', false);
            loadMoreBeers(container, true, isDiscovery, false);
            state.isLoadingMore = false;
        }
    });
}

function searchBeers(beers, query) {
    return Utils.fuzzyMatchBeers(beers, query);
}
function showSkeletonLoading(container) {
    const isListView = state.viewMode === 'list';
    const gridClass = isListView ? 'beer-grid view-list' : 'beer-grid';
    const count = isListView ? 8 : 6;

    let skeletons = '';
    for (let i = 0; i < count; i++) {
        skeletons += `
            <div class="skeleton-card">
                <div class="skeleton-img"></div>
                <div class="skeleton-title"></div>
                <div class="skeleton-subtitle"></div>
                <div class="skeleton-badges">
                    <div class="skeleton-badge"></div>
                    <div class="skeleton-badge"></div>
                </div>
            </div>`;
    }
    container.innerHTML = `<div class="${gridClass}" style="padding: var(--spacing-md);">${skeletons}</div>`;
}

function updateViewToggleIcon() {
    const icon = document.getElementById('view-toggle-icon');
    if (!icon) return;

    if (state.viewMode === 'list') {
        // Show grid icon (to switch back to grid)
        icon.innerHTML = `
            <rect x="3" y="3" width="7" height="7"></rect>
            <rect x="14" y="3" width="7" height="7"></rect>
            <rect x="3" y="14" width="7" height="7"></rect>
            <rect x="14" y="14" width="7" height="7"></rect>`;
    } else {
        // Show list icon (to switch to list)
        icon.innerHTML = `
            <line x1="8" y1="6" x2="21" y2="6"></line>
            <line x1="8" y1="12" x2="21" y2="12"></line>
            <line x1="8" y1="18" x2="21" y2="18"></line>
            <line x1="3" y1="6" x2="3.01" y2="6"></line>
            <line x1="3" y1="12" x2="3.01" y2="12"></line>
            <line x1="3" y1="18" x2="3.01" y2="18"></line>`;
    }
}

function setupEventListeners() {
    const bindGlobals = !_globalHandlersBound;
    if (bindGlobals) _globalHandlersBound = true;

    // Navigation
    document.querySelectorAll('.nav-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const targetView = e.currentTarget.dataset.view;

            // Special handling for Beerpedia in Median app
            if (targetView === 'beerpedia') {
                const isMedian = typeof window.median !== 'undefined' ||
                    typeof window.gonative !== 'undefined' ||
                    navigator.userAgent.includes('median') ||
                    navigator.userAgent.includes('gonative');

                if (isMedian) {
                    // Open in browser AND continue to show interstitial view
                    // (don't return early so nav bar stays active and accessible)
                    window.open('https://beerpedia.beerdex.be', '_blank');
                }
            }

            document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
            e.currentTarget.classList.add('active');

            // Push view change to history for back navigation
            if (state.view !== targetView) {
                window.history.pushState({ view: targetView }, '');
            }

            state.view = targetView;
            resetMainScroll(); // Reset scroll to top
            window.dispatchEvent(new CustomEvent('beerdex-close-search', { detail: { silent: true } })); // Hide search bar without double-render
            renderCurrentView();
        });
    });


    // Search Toggle
    const searchToggle = document.getElementById('search-toggle');
    const searchBar = document.getElementById('search-bar');
    const searchInput = document.getElementById('search-input');
    const searchClose = document.getElementById('search-close');
    const btnUniversalScan = document.getElementById('btn-universal-scan');

    if (btnUniversalScan) {
        btnUniversalScan.addEventListener('click', () => {
            if (window.UI && window.UI.openUniversalScanner) {
                // Close search bar if open
                if (!searchBar.classList.contains('hidden')) {
                    searchBar.classList.add('hidden');
                }
                window.UI.openUniversalScanner();
            }
        });
    }


    searchToggle.addEventListener('click', () => {
        const isOpening = searchBar.classList.contains('hidden');
        searchBar.classList.toggle('hidden');
        if (isOpening) {
            searchInput.focus();
            // Push history state so back button can close it
            window.history.pushState({ isSearch: true }, '');
        }
    });

    searchClose.addEventListener('click', () => {
        searchBar.classList.add('hidden');
        searchInput.value = '';
        state.filter = '';
        renderCurrentView();
        // Pop the search history state
        if (window.history.state && window.history.state.isSearch) {
            window.history.back();
        }
    });

    // Handle back button closing search bar
    if (bindGlobals) window.addEventListener('beerdex-close-search', (e) => {
        const bar = document.getElementById('search-bar');
        const input = document.getElementById('search-input');
        const hadFilter = Boolean(state.filter);
        if (bar) bar.classList.add('hidden');
        if (input) input.value = '';
        state.filter = '';
        if (!e?.detail?.silent && hadFilter) {
            renderCurrentView();
        }
    });

    let searchDebounceTimer = null;
    searchInput.addEventListener('input', (e) => {
        state.filter = e.target.value;
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
            if (state.view === 'settings') {
                if (UI && typeof UI.filterSettings === 'function') {
                    UI.filterSettings(state.filter);
                }
            } else {
                renderCurrentView();
            }
        }, 200);
    });

    // Filter Toggle
    document.getElementById('filter-toggle').addEventListener('click', () => {
        UI.renderFilterModal(state.beers, state.activeFilters || {}, (filters) => {
            state.activeFilters = filters;

            // Visual feedback
            const btn = document.getElementById('filter-toggle');
            const hasFilters = Object.keys(filters).length > 0;
            btn.style.color = hasFilters ? 'var(--accent-gold)' : 'inherit';

            // IMPORTANT: Filtering needs to happen BEFORE pagination in real app logic.
            // My current refactor does: renderCurrentView -> searchBeers -> cache state.filteredBeers -> loadMore
            // BUT UI.renderBeerList also does filtering! 
            // Wait, UI.renderBeerList doing filtering on a BATCH is wrong. It should filter ALL then paginate.
            // FIX: We need to move filtering upstream to `renderCurrentView` or `prepareBeers`.

            // Re-render and Apply Filtering Logic Upstream (handled below)
            renderCurrentView();
            if (hasFilters) UI.showToast(i18n.t('toast_preference_saved'));
        });
    });

    // View Toggle (Grid / List)
    document.getElementById('view-toggle')?.addEventListener('click', () => {
        state.viewMode = state.viewMode === 'grid' ? 'list' : 'grid';
        Storage.savePreference('viewMode', state.viewMode);
        updateViewToggleIcon();
        Feedback.impactLight?.() || Feedback.impactMedium?.();
        renderCurrentView();
    });

    // Set initial icon state
    updateViewToggleIcon();

    // Add Manually Toggle (New ID: btn-add-header)
    document.getElementById('btn-add-header')?.addEventListener('click', () => {
        UI.renderAddBeerForm((newBeer) => {
            Storage.saveCustomBeer(newBeer);
            GlyphMatrix.playBeerPour({ isFirstTime: true }).catch(() => {});
            const enriched = Data.enrichBeerMetadata(newBeer);
            state.beers.unshift(enriched); // Add to top
            rebuildBeerMap();
            Achievements.checkAchievements(state.beers);
            renderCurrentView();
            UI.closeModal();
            Feedback.playSuccess();
            Feedback.impactMedium();

            UI.showToast(i18n.t('toast_beer_added'));
        });
    });

    // Delegated Events for Beer Cards & BrewBrother quick votes
    document.getElementById('main-content').addEventListener('click', (e) => {
        const voteBtn = e.target.closest('.bb-vote-btn[data-bb-vote]');
        if (voteBtn) {
            e.stopPropagation();
            const beerId = voteBtn.dataset.beerId;
            const vote = voteBtn.dataset.bbVote;
            if (beerId && typeof Storage.setBrewBrotherBeerFeedback === 'function') {
                const nextVote = Storage.setBrewBrotherBeerFeedback(beerId, vote);
                if (window.Recommendation && window.Recommendation.invalidateProfile) {
                    window.Recommendation.invalidateProfile();
                }
                const row = voteBtn.closest('.bb-card-vote-row');
                if (row) {
                    row.querySelector('[data-bb-vote="like"]')?.classList.toggle('is-liked', nextVote === 'like');
                    row.querySelector('[data-bb-vote="dislike"]')?.classList.toggle('is-disliked', nextVote === 'dislike');
                }
                UI.showToast(nextVote === 'like' ? '👍 Recommandation validée' : (nextVote === 'dislike' ? '👎 Exclue des recommandations' : 'Vote retiré'));
                if (nextVote === 'dislike' && state.activeFilters.useBrewBrother) {
                    setTimeout(() => renderCurrentView(), 220);
                }
            }
            return;
        }

        const card = e.target.closest('.beer-card');
        if (card) {
            const beerId = card.dataset.id;
            const beer = state.beerMap.get(String(beerId)) || state.beers.find(b => b.id === beerId);
            if (beer) {
                const oldRating = Storage.getBeerRating(beer.id);
                UI.renderBeerDetail(beer, (ratingData) => {
                    Storage.saveBeerRating(beer.id, ratingData);
                    if (ratingData?.score != null && ratingData.score !== '') {
                        GlyphMatrix.playRating(Number(ratingData.score)).catch(() => {});
                    }
                    Achievements.checkAchievements(state.beers);

                    const oldCount = oldRating ? (parseInt(oldRating.count) || 0) : 0;
                    const newRating = Storage.getBeerRating(beer.id);
                    const newCount = newRating ? (parseInt(newRating.count) || 0) : 0;
                    Utils.syncBACFromCountDiff(beer, oldCount, newCount);

                    if (ratingData) card.classList.add('drunk');

                    UI.showToast(i18n.t('toast_rating_saved'));
                    updateWidgetData();
        GlyphMatrix.init().catch(() => {});
                });
            }
        }
    });

    // Magical Search Bar: auto open on keypress (PC)
    if (bindGlobals) window.addEventListener('keydown', (e) => {
        if (!e.key || e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

        const modalContainer = document.getElementById('modal-container');
        if (modalContainer && !modalContainer.classList.contains('hidden')) return;

        const searchBar = document.getElementById('search-bar');
        const searchInput = document.getElementById('search-input');
        if (searchBar && searchBar.classList.contains('hidden')) {
            searchBar.classList.remove('hidden');
        }
        if (searchInput) searchInput.focus();
    });

    // Easter egg: Ferris Rust crab click jokes + 5-click Crab Rave
    const rustCrab = document.getElementById('rust-wasm-indicator');
    if (bindGlobals && rustCrab) {
        let _crabClicks = [];
        let _crabIdx = 0;
        let _crabRaveActive = false;
        const CRAB_JOKES_FR = [
            '🦀 Ferris vérifie que ton verre est bien memory-safe !',
            '🦀 Zero-cost abstraction : 0% de mousse gaspillée.',
            '🦀 Borrow Checker : interdiction d’emprunter la pinte du voisin !',
            '🦀 unsafe { boire_sans_moderation(); } // Erreur de compilation',
            '🦀 panic!("Verre vide ! Recharge requise.");',
            '🦀 Compilé avec cargo brew --release --extra-hops ⚡'
        ];
        const CRAB_JOKES_EN = [
            '🦀 Ferris ensures your pint is 100% memory-safe!',
            '🦀 Zero-cost abstraction: 0% wasted foam.',
            '🦀 Borrow Checker: cannot borrow neighbor\'s beer as mutable!',
            '🦀 unsafe { drink_without_limits(); } // Rejected by compiler',
            '🦀 panic!("Empty glass! Refill required.");',
            '🦀 Built with cargo brew --release --extra-hops ⚡'
        ];

        rustCrab.addEventListener('click', () => {
            rustCrab.classList.remove('rust-crab-wiggle');
            void rustCrab.offsetWidth;
            rustCrab.classList.add('rust-crab-wiggle');
            setTimeout(() => rustCrab.classList.remove('rust-crab-wiggle'), 480);

            const rect = rustCrab.getBoundingClientRect();
            const emojis = ['🦀', '🍺', '⚡', '✨'];
            emojis.forEach((em, idx) => {
                const sp = document.createElement('span');
                sp.className = 'ferris-spark';
                sp.textContent = em;
                const angle = (-120 + idx * 45) * (Math.PI / 180);
                sp.style.left = `${rect.left + rect.width / 2}px`;
                sp.style.top = `${rect.top + rect.height / 2}px`;
                sp.style.setProperty('--spark-dx', `${Math.round(Math.cos(angle) * 44)}px`);
                sp.style.setProperty('--spark-dy', `${Math.round(Math.sin(angle) * 34 - 18)}px`);
                document.body.appendChild(sp);
                setTimeout(() => sp.remove(), 850);
            });

            const now = Date.now();
            _crabClicks = _crabClicks.filter(t => now - t < 4000);
            _crabClicks.push(now);

            const isEn = i18n.getLanguage() === 'en';
            if (_crabClicks.length >= 5 && !_crabRaveActive) {
                _crabClicks = [];
                _crabRaveActive = true;
                const logoTitle = document.querySelector('.logo h1');
                const origTitle = logoTitle ? logoTitle.textContent : 'Beerdex';
                if (logoTitle) logoTitle.textContent = 'Rustdex 🦀';

                UI.showToast(isEn
                    ? '🦀🪩 CRAB RAVE! Ferris took over Rustdex (100% Memory Safe)!'
                    : '🦀🪩 CRAB RAVE ! Ferris prend le contrôle du Rustdex (100% Memory Safe) !');

                const layer = document.createElement('div');
                layer.className = 'ferris-parade-layer';
                for (let i = 0; i < 7; i++) {
                    const runner = document.createElement('div');
                    runner.className = `ferris-runner ${i % 2 === 0 ? 'from-left' : 'from-right'}`;
                    runner.style.animationDelay = `${i * 0.35}s`;
                    runner.style.bottom = `${10 + (i % 3) * 18}px`;
                    runner.innerHTML = `<img src="icons/rust.png" alt="Ferris"><span>🍺</span>`;
                    layer.appendChild(runner);
                }
                document.body.appendChild(layer);

                setTimeout(() => {
                    layer.remove();
                    if (logoTitle) logoTitle.textContent = origTitle;
                    _crabRaveActive = false;
                }, 6200);
                return;
            }

            const jokes = isEn ? CRAB_JOKES_EN : CRAB_JOKES_FR;
            UI.showToast(jokes[_crabIdx % jokes.length]);
            _crabIdx++;
        });
    }
}

// Logic fix for Filtering:
// We need headers 'UI' to expose filtering logic or move it here. 
// Currently UI.renderBeerList handles filters, but that breaks pagination 
// because we pass a small batch to it. 
// I must move the filtering logic OUT of UI.renderBeerList into a helper function here.
// But I cannot see UI.js fully here to copy it.
// I will rely on the fact that I can edit UI.js later or now.
// Actually, I should update UI.js to exporting `filterBeers(beers, filters)` and use it here.
// For now, I will modify `renderBeerList` call in `loadMoreBeers` to NOT pass filters,
// and instead apply filters to `state.filteredBeers` inside `renderCurrentView`.

// Wait, I need to fix `renderCurrentView` to apply filters logic *before* slicing.
// I'll add `applyFilters` function here that mimics UI.renderBeerList logic.

function applyFilters(beers, filters) {
    if (!filters || Object.keys(filters).length === 0) return beers;

    let result = [...beers];

    // Exact copy of UI.js filtering logic would be best.
    // For brevity and correctness, I should probably ask UI.js to do it aka refactor UI.js.
    // But for this turn, I will implement a robust filter function here.

    // --- Helper (memoised: the sort comparator calls these O(n log n) times) ---
    const alcMemo = new Map();
    const volMemo = new Map();
    const getAlc = (b) => {
        let v = alcMemo.get(b);
        if (v === undefined) { v = Utils.parseDegree(b.alcohol); alcMemo.set(b, v); }
        return v;
    };
    const getVol = (b) => {
        let v = volMemo.get(b);
        if (v === undefined) { v = Utils.parseVolumeToMl(b.volume); volMemo.set(b, v); }
        return v;
    };
    const userDataMap = Storage.getAllUserData();
    const isFavoriteBeer = (b) => Boolean(userDataMap[b.id] && userDataMap[b.id].favorite === true);

    // Type & Brewery (Category-aware)
    if (filters.type && filters.type.length > 0 && !filters.type.includes('All')) {
        result = result.filter(b => {
            const cat = Utils.categorizeBeerType ? Utils.categorizeBeerType(b.type) : b.type;
            return filters.type.includes(cat) || filters.type.includes(b.type);
        });
    } else if (typeof filters.type === 'string' && filters.type !== 'All') {
        result = result.filter(b => {
            const cat = Utils.categorizeBeerType ? Utils.categorizeBeerType(b.type) : b.type;
            return cat === filters.type || b.type === filters.type;
        });
    }
    if (filters.brewery && filters.brewery !== 'All') result = result.filter(b => b.brewery === filters.brewery);
    if (filters.country && filters.country !== 'All') result = result.filter(b => b.searchCountry === filters.country);
    if (filters.region && filters.region !== 'All') result = result.filter(b => b.searchRegion === filters.region);

    // Alcohol
    if (filters.alcMode) {
        const max = parseFloat(filters.alcMax);
        const min = parseFloat(filters.alcMin);
        const exact = parseFloat(filters.alcExact);
        if (filters.alcMode === 'max' && !isNaN(max)) result = result.filter(b => getAlc(b) <= max);
        else if (filters.alcMode === 'range') {
            if (!isNaN(min)) result = result.filter(b => getAlc(b) >= min);
            if (!isNaN(max)) result = result.filter(b => getAlc(b) <= max);
        } else if (filters.alcMode === 'exact' && !isNaN(exact)) result = result.filter(b => Math.abs(getAlc(b) - exact) < 0.1);
    }

    // Volume
    if (filters.volMode && filters.volMode !== 'any') {
        const min = parseFloat(filters.volMin);
        const max = parseFloat(filters.volMax);
        const exact = parseFloat(filters.volExact);
        if (filters.volMode === 'range') {
            if (!isNaN(min)) result = result.filter(b => getVol(b) >= min);
            if (!isNaN(max)) result = result.filter(b => getVol(b) <= max);
        } else if (filters.volMode === 'exact' && !isNaN(exact)) result = result.filter(b => Math.abs(getVol(b) - exact) < 5);
    }

    // Min Rating
    if (filters.minRating && parseInt(filters.minRating) > 0) {
        const minR = parseInt(filters.minRating);
        result = result.filter(b => {
            const r = Storage.getBeerRating(b.id);
            return r && r.score >= minR;
        });
    }

    // --- NEW FILTERS ---
    // Production Volume
    if (filters.production_volume && filters.production_volume !== 'All') {
        result = result.filter(b => b.production_volume === filters.production_volume);
    }

    // Distribution
    if (filters.distribution && filters.distribution !== 'All') {
        result = result.filter(b => b.distribution === filters.distribution);
    }

    // Barrel Aged
    if (filters.barrel_aged) {
        result = result.filter(b => b.barrel_aged === true);
    }

    // Community Rating
    if (filters.community_rating !== undefined && filters.community_rating !== '') {
        const minCommR = parseFloat(filters.community_rating);
        result = result.filter(b => (b.community_rating || 0) >= minCommR);
    }

    // Ingredients
    if (filters.ingredients) {
        const kw = filters.ingredients.toLowerCase();
        result = result.filter(b => (b.ingredients || '').toLowerCase().includes(kw));
    }

    // Rarity
    if (filters.rarity && filters.rarity.length > 0) {
        result = result.filter(b => {
            const r = b.rarity || 'base';
            return filters.rarity.includes(r);
        });
    }

    // Custom
    if (filters.onlyCustom) result = result.filter(b => String(b.id).startsWith('CUSTOM_'));
    if (filters.onlyFavorites) result = result.filter(isFavoriteBeer);

    // Sorting
    result.sort((a, b) => {
        // ALWAYS Pin Favorites to Top (unless ignored)
        if (!filters.ignoreFavorites) {
            const favA = isFavoriteBeer(a) ? 1 : 0;
            const favB = isFavoriteBeer(b) ? 1 : 0;
            if (favA !== favB) return favB - favA;
        }

        // Secondary Sort
        let valA, valB;
        if (filters.sortBy === 'brewery') { valA = (a.brewery || '').toLowerCase(); valB = (b.brewery || '').toLowerCase(); }
        else if (filters.sortBy === 'alcohol') { valA = getAlc(a); valB = getAlc(b); }
        else if (filters.sortBy === 'volume') { valA = getVol(a); valB = getVol(b); }
        else if (filters.sortBy === 'rarity') {
            const ranks = { 'base': 0, 'commun': 1, 'rare': 2, 'super_rare': 3, 'epique': 4, 'mythique': 5, 'legendaire': 6, 'ultra_legendaire': 7, 'fondateur': 8 };
            valA = ranks[a.rarity || 'base'] || 0;
            valB = ranks[b.rarity || 'base'] || 0;
        } else if (filters.sortBy === 'community_rating') {
            valA = a.community_rating || 0;
            valB = b.community_rating || 0;
        } else if (filters.sortBy === 'my_rating') {
            const rA = Storage.getBeerRating(a.id);
            const rB = Storage.getBeerRating(b.id);
            valA = rA ? rA.score : 0;
            valB = rB ? rB.score : 0;
        } else if (filters.sortBy === 'brewbrother') {
            valA = a._brewBrotherMatch ? a._brewBrotherMatch.total : (a.matchPercentage !== undefined ? a.matchPercentage : 0);
            valB = b._brewBrotherMatch ? b._brewBrotherMatch.total : (b.matchPercentage !== undefined ? b.matchPercentage : 0);
        } else {
            valA = (a.title || '').toLowerCase();
            valB = (b.title || '').toLowerCase();
        }

        // Default to descending for ratings, brewbrother match, and rarity unless explicitly specified
        let isDesc = filters.sortOrder === 'desc';
        if (!filters.sortOrder && (filters.sortBy === 'brewbrother' || filters.sortBy === 'my_rating' || filters.sortBy === 'community_rating' || filters.sortBy === 'rarity')) {
            isDesc = true;
        }

        if (valA < valB) return isDesc ? 1 : -1;
        if (valA > valB) return isDesc ? -1 : 1;
        return 0;
    });

    return result;
}

// NOTE: I need to update renderCurrentView to USE applyFilters
// I will rewrite renderCurrentView below to include it.

// Re-declaring renderCurrentView with filter logic included
/* 
    ... (the function defined above needs this logic injected before caching filteredBeers) 
    I will merge them in the final output.
*/

// Initialize
if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// Global event listener for actions triggering achievements
window.addEventListener('beerdex-action', () => {
    // Re-sync custom beers into state.beers if one was just added or updated
    const customBeers = Storage.getCustomBeers();
    let changed = false;
    customBeers.forEach(cb => {
        if (!state.beerMap.has(String(cb.id))) {
            state.beers.unshift(Data.enrichBeerMetadata(cb));
            changed = true;
        }
    });
    if (changed) rebuildBeerMap();

    Achievements.checkAchievements(state.beers);
});

// Listen for Brewery page navigation from Beer Modal
window.addEventListener('beerdex-open-brewery', (e) => {
    const breweryName = e.detail?.brewery;
    if (breweryName) {
        state.activeBrewery = breweryName;
        // Push view change to history
        if (state.view !== 'brewery') {
            window.history.pushState({ view: 'brewery' }, '');
        }
        
        // Ensure nav items don't look active if they shouldn't
        document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
        
        state.view = 'brewery';
        resetMainScroll();
        window.dispatchEvent(new CustomEvent('beerdex-close-search', { detail: { silent: true } }));
        renderCurrentView();
    }
});

// Register Service Worker for PWA (Only in Web Mode)
if ('serviceWorker' in navigator && !window.Capacitor) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swRefreshing = false;

    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js')
            .then(registration => {
                console.log('ServiceWorker registration successful with scope: ', registration.scope);

                if (registration.waiting) {
                    registration.waiting.postMessage({ type: 'SKIP_WAITING' });
                }

                registration.addEventListener('updatefound', () => {
                    const newWorker = registration.installing;
                    newWorker.addEventListener('statechange', () => {
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            newWorker.postMessage({ type: 'SKIP_WAITING' });
                        }
                    });
                });
            })
            .catch(err => {
                console.log('ServiceWorker registration failed: ', err);
            });
    });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !swRefreshing) {
            swRefreshing = true;
            window.location.reload();
        }
    });
}



function renderActiveFiltersBar(container, filters, onRemove, onClearAll) {
    if (!filters || Object.keys(filters).length === 0) return;

    const chips = [];

    // Type chips
    if (Array.isArray(filters.type)) {
        filters.type.forEach(t => {
            chips.push({ label: `Style: ${t}`, key: 'type', value: t });
        });
    }

    // Rarity chips
    if (Array.isArray(filters.rarity)) {
        filters.rarity.forEach(r => {
            chips.push({ label: `Rareté: ${i18n.t('rarity_' + r) || r}`, key: 'rarity', value: r });
        });
    }

    // Brewery
    if (filters.brewery && filters.brewery !== 'All') {
        chips.push({ label: `🏭 ${filters.brewery}`, key: 'brewery' });
    }

    // Country
    if (filters.country && filters.country !== 'All') {
        chips.push({ label: `🌍 ${filters.country}`, key: 'country' });
    }

    // Region
    if (filters.region && filters.region !== 'All') {
        chips.push({ label: `📍 ${filters.region}`, key: 'region' });
    }

    // Favorites
    if (filters.onlyFavorites) {
        chips.push({ label: `⭐ Favoris`, key: 'onlyFavorites' });
    }

    // Custom
    if (filters.onlyCustom) {
        chips.push({ label: `✨ Mes créations`, key: 'onlyCustom' });
    }

    // Ratings
    if (filters.minRating && parseInt(filters.minRating) > 0) {
        chips.push({ label: `Note: ≥${filters.minRating}/20`, key: 'minRating' });
    }
    if (filters.community_rating && parseFloat(filters.community_rating) > 0) {
        chips.push({ label: `Note comm: ≥${filters.community_rating}/5`, key: 'community_rating' });
    }

    // Alcohol
    if (filters.alcMode === 'max' && parseFloat(filters.alcMax) < 15) {
        chips.push({ label: `Alcool: ≤${filters.alcMax}%`, key: 'alcMode' });
    } else if (filters.alcMode === 'range' && (filters.alcMin || filters.alcMax)) {
        chips.push({ label: `Alcool: ${filters.alcMin || 0}% - ${filters.alcMax || 15}%`, key: 'alcMode' });
    } else if (filters.alcMode === 'exact' && filters.alcExact) {
        chips.push({ label: `Alcool: ${filters.alcExact}%`, key: 'alcMode' });
    }

    // Volume
    if (filters.volMode === 'range' && (filters.volMin || filters.volMax)) {
        chips.push({ label: `Vol: ${filters.volMin || 0} - ${filters.volMax || 1000} ml`, key: 'volMode' });
    } else if (filters.volMode === 'exact' && filters.volExact) {
        chips.push({ label: `Vol: ${filters.volExact} ml`, key: 'volMode' });
    }

    // Barrel aged
    if (filters.barrel_aged) {
        chips.push({ label: `🪵 Vieillie en fût`, key: 'barrel_aged' });
    }

    // Ingredients
    if (filters.ingredients) {
        chips.push({ label: `Ingrédient: ${filters.ingredients}`, key: 'ingredients' });
    }

    if (chips.length === 0) return;

    const bar = document.createElement('div');
    bar.className = 'active-filters-bar';
    
    let html = `<span class="active-filters-label">${i18n.t('filter_active_title') || 'Filtres'}:</span>`;
    chips.forEach((c, idx) => {
        html += `<span class="filter-chip active" data-idx="${idx}">
            ${c.label} <span class="filter-chip-close">✕</span>
        </span>`;
    });
    html += `<button type="button" id="btn-clear-all-chips" class="active-filters-clear">${i18n.t('filter_clear_all') || 'Tout effacer'}</button>`;
    
    bar.innerHTML = html;
    container.prepend(bar);

    bar.querySelectorAll('.filter-chip').forEach(el => {
        el.onclick = () => {
            const idx = parseInt(el.getAttribute('data-idx'), 10);
            const chip = chips[idx];
            if (chip && onRemove) onRemove(chip.key, chip.value);
        };
    });

    const btnClear = bar.querySelector('#btn-clear-all-chips');
    if (btnClear && onClearAll) {
        btnClear.onclick = onClearAll;
    }
}

function buildHomeBacWidgetHtml() {
    const bacStatus = BAC.getBACStatus();
    const bacValue = BAC.getCurrentBAC().toFixed(2);
    const breathValue = (BAC.getCurrentBAC() * 0.44).toFixed(2);

    return `
        <div class="bac-widget-home" style="--bac-color: ${bacStatus.color};">
            <div class="bac-widget-home-info">
                <div class="bac-widget-home-eyebrow">${i18n.t('bac_speculative_title')}</div>
                <div class="bac-widget-home-title">
                    ${bacStatus.title} <span class="bac-widget-home-val">(${bacValue} g/l)</span>
                </div>
                <div class="bac-widget-home-sub">
                    ${i18n.t('bac_air_expired')}: <span class="bac-widget-home-breath">${breathValue}</span> mg/l
                </div>
            </div>
            <div class="bac-widget-home-icon">
                <span>🩸</span>
            </div>
        </div>
    `;
}

function attachActiveFiltersBar(mainContent) {
    renderActiveFiltersBar(mainContent, state.activeFilters, (key, value) => {
        if (key === 'type') {
            state.activeFilters.type = (state.activeFilters.type || []).filter(t => t !== value);
            if (state.activeFilters.type.length === 0) delete state.activeFilters.type;
        } else if (key === 'rarity') {
            state.activeFilters.rarity = (state.activeFilters.rarity || []).filter(r => r !== value);
            if (state.activeFilters.rarity.length === 0) delete state.activeFilters.rarity;
        } else {
            delete state.activeFilters[key];
        }
        const btn = document.getElementById('filter-toggle');
        if (btn) btn.style.color = Object.keys(state.activeFilters).length > 0 ? 'var(--accent-gold)' : 'inherit';
        renderCurrentView();
    }, () => {
        state.activeFilters = {};
        const btn = document.getElementById('filter-toggle');
        if (btn) btn.style.color = 'inherit';
        renderCurrentView();
    });
}

function renderCurrentView() {
    const mainContent = document.getElementById('main-content');
    const appHeader = document.querySelector('.app-header');

    Analytics.track('view_change', { view: state.view });

    // Monotonic token: async branches (BrewBrother) and deferred pagination ignore stale renders.
    const renderToken = state.renderToken = (state.renderToken || 0) + 1;
    state.isLoadingMore = false;
    // Ensure scroll is reset on the real scroll container (#main-content) and window
    resetMainScroll();

    // Reset padding for non-beerpedia views
    mainContent.style.padding = '';
    mainContent.style.margin = '';
    mainContent.style.paddingBottom = '';
    mainContent.style.overscrollBehavior = '';

    // Show header by default
    if (appHeader) appHeader.style.display = '';

    // Reset body overscroll
    document.body.style.overscrollBehavior = '';

    if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
    }

    if (state.view === 'home') {
        const isDiscovery = Storage.getPreference('discoveryMode', false);

        // 1. Check BrewBrother Recommendations Mode
        if (state.activeFilters.useBrewBrother && window.Recommendation) {
            mainContent.innerHTML = '';
            showSkeletonLoading(mainContent);
            
            window.Recommendation.getRecommendedBeers(state.beers, {
                mode: state.activeFilters.recMode,
                mood: state.activeFilters.recMood || 'auto',
                seed: state.activeFilters.recSeed || 0,
                explorationLevel: state.activeFilters.recExploration,
                diversityLevel: state.activeFilters.recDiversity,
                country: state.activeFilters.recCountry,
                region: state.activeFilters.recRegion,
                manualPrefs: {
                     types: state.activeFilters.recTypes,
                     flavors: state.activeFilters.recFlavors,
                     idealAbv: parseFloat(state.activeFilters.recAbv)
                }
            }).then(results => {
                if (renderToken !== state.renderToken) return;
                let finalBeers = Array.isArray(results) ? [...results] : [];
                
                // If text query is active, filter within recommendations
                if (state.filter) {
                    finalBeers = searchBeers(finalBeers, state.filter);
                }
                
                // Apply any other active filters (types, alcohol, brewery...)
                const subFilters = { ...state.activeFilters, useBrewBrother: false };
                finalBeers = applyFilters(finalBeers, subFilters);

                state.filteredBeers = finalBeers;
                state.pagination.page = 1;
                state.pagination.hasMore = false;
                
                const busTab = document.querySelector('.nav-item[data-view="drunk"]');
                if (busTab) busTab.style.display = (isDiscovery || Storage.getPreference('pref_hide_bus', false)) ? 'none' : 'flex';

                mainContent.innerHTML = '';

                loadMoreBeers(mainContent, false, isDiscovery, false);

                // BrewBrother Banner with Mood Chips & Renew button
                const activeMood = state.activeFilters.recMood || 'auto';
                const moods = Object.values(window.Recommendation.MOOD_PRESETS || {});
                const moodHtml = moods.map(m => {
                    const lbl = i18n.getLanguage() === 'en' ? m.labelEn : m.labelFr;
                    return `<button type="button" class="bb-mood-chip ${activeMood === m.id ? 'is-active' : ''}" data-bb-mood="${m.id}">${m.icon} ${lbl}</button>`;
                }).join('');

                const banner = document.createElement('div');
                banner.className = 'brewbrother-active-banner';
                banner.innerHTML = `
                    <div class="bb-banner-top">
                        <div style="display:flex; align-items:center; gap:10px;">
                            <span style="font-size:1.6rem;">🤖</span>
                            <div>
                                <div style="font-weight:bold; color:var(--accent-gold); font-size:0.95rem;">${i18n.t('brewbrother_banner_title') || 'Recommandations BrewBrother'}</div>
                                <div style="font-size:0.8rem; color:var(--text-secondary);">${finalBeers.length} bières recommandées · 👍/👎 pour affiner</div>
                            </div>
                        </div>
                        <div style="display:flex; gap:8px; flex-wrap:wrap;">
                            <button type="button" id="btn-renew-bb-banner" class="bb-banner-btn" title="Renouveler la sélection">🔄 Renouveler</button>
                            <button type="button" id="btn-disable-bb-banner" class="bb-banner-btn">✕ ${i18n.t('filter_clear_all') || 'Tout afficher'}</button>
                        </div>
                    </div>
                    ${moodHtml ? `<div class="bb-mood-chips">${moodHtml}</div>` : ''}
                `;
                mainContent.insertAdjacentElement('afterbegin', banner);
                banner.querySelector('#btn-disable-bb-banner').onclick = () => {
                    state.activeFilters.useBrewBrother = false;
                    renderCurrentView();
                };
                banner.querySelector('#btn-renew-bb-banner').onclick = () => {
                    state.activeFilters.recSeed = (state.activeFilters.recSeed || 0) + 1;
                    renderCurrentView();
                };
                banner.querySelectorAll('[data-bb-mood]').forEach(btn => {
                    btn.onclick = () => {
                        state.activeFilters.recMood = btn.dataset.bbMood;
                        renderCurrentView();
                    };
                });
            }).catch(err => {
                if (renderToken !== state.renderToken) return;
                console.error("BrewBrother recommendation error:", err);
                mainContent.innerHTML = '';
                state.filteredBeers = state.beers;
                loadMoreBeers(mainContent, false, isDiscovery, false);
            });
            return;
        }

        // 1.5. Async Pre-scoring if sorting by BrewBrother but not in strict mode
        if (state.activeFilters.sortBy === 'brewbrother' && window.Recommendation && !state.activeFilters.useBrewBrother) {
            mainContent.innerHTML = '';
            showSkeletonLoading(mainContent);
            
            window.Recommendation.getRecommendedBeers(state.beers, { noLimit: true }).then(scoredBeers => {
                if (renderToken !== state.renderToken) return;
                let filtered = searchBeers(scoredBeers, state.filter);
                if (isDiscovery && !state.filter) {
                    const consumedIds = Storage.getAllConsumedBeerIdSet();
                    filtered = filtered.filter(b => consumedIds.has(b.id));
                }
                filtered = applyFilters(filtered, state.activeFilters);
                
                state.filteredBeers = filtered;
                state.pagination.page = 1;
                state.pagination.hasMore = true;
                
                const busTab = document.querySelector('.nav-item[data-view="drunk"]');
                if (busTab) busTab.style.display = isDiscovery ? 'none' : 'flex';

                mainContent.innerHTML = '';
                loadMoreBeers(mainContent, false, isDiscovery, isDiscovery && state.filter);
                
                // BAC Widget on Home page
                if (Storage.getPreference('bac_enabled', true) && Storage.getPreference('bac_show_home', true)) {
                    mainContent.insertAdjacentHTML('afterbegin', buildHomeBacWidgetHtml());
                }
                
                if (typeof updateWidgetData === 'function') updateWidgetData();
            }).catch(err => {
                if (renderToken !== state.renderToken) return;
                console.error("BrewBrother scoring error:", err);
                mainContent.innerHTML = '';
                state.filteredBeers = state.beers;
                loadMoreBeers(mainContent, false, isDiscovery, false);
            });
            return;
        }

        // 2. Search
        let filtered = searchBeers(state.beers, state.filter);

        // 2. Discovery Logic
        if (isDiscovery && !state.filter) {
            const consumedIds = Storage.getAllConsumedBeerIdSet();
            filtered = state.beers.filter(b => consumedIds.has(b.id));
        }

        // 3. Apply Filters (Moved from UI to logic)
        filtered = applyFilters(filtered, state.activeFilters);

        state.filteredBeers = filtered;
        state.pagination.page = 1;
        state.pagination.hasMore = true;

        const busTab = document.querySelector('.nav-item[data-view="drunk"]');
        if (busTab) busTab.style.display = isDiscovery ? 'none' : 'flex';

        // Render first batch first (renderBeerList clears container on non-append)
        loadMoreBeers(mainContent, false, isDiscovery, isDiscovery && state.filter);

        // Insert Active Filter Chips Summary AFTER loadMoreBeers so it isn't wiped
        attachActiveFiltersBar(mainContent);

        // BAC Widget on Home page (Must be after loadMoreBeers & chips so it sits at top)
        if (Storage.getPreference('bac_enabled', true)) {

            if (Storage.getPreference('bac_show_home', true)) {
                mainContent.insertAdjacentHTML('afterbegin', buildHomeBacWidgetHtml());
            }

            // Sync data to native home screen widget
            updateWidgetData();
        GlyphMatrix.init().catch(() => {});
        }

        if (isDiscovery) {
            if (Storage.getPreference('feat_reminders_enabled', true)) {
                UI.renderUnratedBanner(state.beers, mainContent, state.migrationPrompts);
            }
        }

    } else if (state.view === 'drunk') {
        const consumedIds = Storage.getAllConsumedBeerIdSet();
        let drunkBeers = state.beers.filter(b => consumedIds.has(b.id));

        // Apply search query in Bus view as well
        if (state.filter) {
            drunkBeers = searchBeers(drunkBeers, state.filter);
        }

        // Apply filters to drunk view
        drunkBeers = applyFilters(drunkBeers, state.activeFilters);

        state.filteredBeers = drunkBeers;
        state.pagination.page = 1;
        state.pagination.hasMore = true;

        loadMoreBeers(mainContent, false, false, false);
        attachActiveFiltersBar(mainContent);

        // Unrated banner on drunk view
        if (Storage.getPreference('feat_reminders_enabled', true)) {
            UI.renderUnratedBanner(state.beers, mainContent, state.migrationPrompts);
        }

    } else if (state.view === 'stats') {
        const isDiscovery = Storage.getPreference('discoveryMode', false);
        UI.renderStats(state.beers, Storage.getAllUserData(), mainContent, isDiscovery);
        GlyphMatrix.playLiveDashboard().catch(() => {});
    } else if (state.view === 'beerpedia') {
        // --- IMMERSIVE MODE ---
        // Hide header for fullscreen experience
        if (appHeader) appHeader.style.display = 'none';

        // Disable pull-to-refresh on mobile
        mainContent.style.overscrollBehavior = 'none';
        document.body.style.overscrollBehavior = 'none';

        // Detect if we're in Median.co native app
        const isMedian = typeof window.median !== 'undefined' ||
            typeof window.gonative !== 'undefined' ||
            navigator.userAgent.includes('median') ||
            navigator.userAgent.includes('gonative');

        if (isMedian) {
            // In Median app: open in internal browser or external browser
            mainContent.style.padding = 'calc(env(safe-area-inset-top) + var(--spacing-md)) var(--spacing-md) env(safe-area-inset-bottom) var(--spacing-md)';
            mainContent.innerHTML = `
                <div style="
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    height: calc(100dvh - var(--nav-height) - env(safe-area-inset-top) - env(safe-area-inset-bottom));
                    gap: 20px;
                    text-align: center;
                    padding: 20px;
                ">
                    <svg width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="var(--accent-gold)" stroke-width="1.5">
                        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
                        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
                    </svg>
                    <h2 style="color: var(--accent-gold); font-family: 'Russo One', sans-serif;">Beerpedia</h2>
                    <p style="color: var(--text-secondary); max-width: 280px;">
                        ${i18n.t('beerpedia_desc')}
                    </p>
                    <button onclick="window.open('https://beerpedia.beerdex.be', '_blank')" class="btn-primary" style="
                        width: auto;
                        padding: 14px 30px;
                        display: flex;
                        align-items: center;
                        gap: 10px;
                        font-size: 1rem;
                    ">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                            <polyline points="15 3 21 3 21 9"></polyline>
                            <line x1="10" y1="14" x2="21" y2="3"></line>
                        </svg>
                        ${i18n.t('beerpedia_btn_open')}
                    </button>
                </div>
            `;
        } else {
            // In browser: use iframe
            mainContent.style.padding = 'env(safe-area-inset-top) 0 env(safe-area-inset-bottom) 0';
            mainContent.style.margin = '0';
            mainContent.style.paddingBottom = '0';
            mainContent.innerHTML = `
                <div id="beerpedia-loader" style="
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    transform: translate(-50%, -50%);
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 15px;
                    z-index: 5;
                ">
                    <div class="spinner" style="width: 50px; height: 50px;"></div>
                    <span style="color: var(--text-secondary); font-size: 0.9rem;">${i18n.t('beerpedia_loading')}</span>
                </div>
                <iframe 
                    id="beerpedia-frame"
                    src="https://beerpedia.beerdex.be?lang=${i18n.currentLang}" 
                    style="
                        width: 100%;
                        height: calc(100dvh - var(--nav-height) - env(safe-area-inset-top) - env(safe-area-inset-bottom));
                        border: none;
                        display: block;
                        background: #0d0d0d;
                        position: relative;
                        z-index: 10;
                        opacity: 0;
                        transition: opacity 0.3s ease;
                    "
                    title="Beerpedia - L'encyclopédie de la bière"
                    allow="fullscreen"
                    onload="this.style.opacity='1'; document.getElementById('beerpedia-loader')?.remove();"
                ></iframe>
            `;
        }
    } else if (state.view === 'settings') {
        const isDiscovery = Storage.getPreference('discoveryMode', false);
        UI.renderSettings(state.beers, Storage.getAllUserData(), mainContent, isDiscovery, (newVal) => {
            Storage.savePreference('discoveryMode', newVal);
            // Optional: Reload logic if needed, or just stay on settings
        });
    } else if (state.view === 'brewery') {
        mainContent.style.padding = '0';
        mainContent.style.margin = '0';
        // Find all beers matching this brewery (case-insensitive)
        const activeBreweryLower = state.activeBrewery.toLowerCase();
        const breweryBeers = state.beers.filter(b => b.brewery && b.brewery.toLowerCase() === activeBreweryLower);
        UI.renderBreweryView(state.activeBrewery, breweryBeers, mainContent, state.activeFilters, () => {
            // Callback when back button is pressed: go back in history or fallback to home
            if (window.history.length > 1) {
                window.history.back();
            } else {
                document.querySelector('.nav-item[data-view="home"]')?.click();
            }
        });
    }
}

window.renderCurrentView = renderCurrentView;
window.renderCatalog = () => renderCurrentView();
window.activateBrewBrotherHome = (mood = 'auto') => {
    state.activeFilters.useBrewBrother = true;
    state.activeFilters.recMood = mood;
    state.view = 'home';
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === 'home'));
    renderCurrentView();
};

window.addImportedCustomBeers = (newBeers) => {
    if (!newBeers) return;
    const list = Array.isArray(newBeers) ? newBeers : [newBeers];
    if (list.length === 0) return;

    list.forEach(b => {
        if (!String(b.id).startsWith('CUSTOM_')) b.id = 'CUSTOM_' + b.id;
        const enriched = Data.enrichBeerMetadata(b);
        const existingIdx = state.beers.findIndex(x => String(x.id) === String(b.id));
        if (existingIdx >= 0) {
            state.beers[existingIdx] = enriched;
        } else {
            state.beers.unshift(enriched);
        }
    });

    rebuildBeerMap();
    Achievements.checkAchievements(state.beers);
    if (window.Recommendation) {
        window.Recommendation.init(state.beers);
    }
    renderCurrentView();
};

window.removeBeerFromState = (beerId) => {
    const idStr = String(beerId);
    const idx = state.beers.findIndex(b => String(b.id) === idStr);
    if (idx !== -1) {
        state.beers.splice(idx, 1);
        rebuildBeerMap();
        if (window.Recommendation) window.Recommendation.init(state.beers);
    }
};

window.updateBeerInState = (updatedBeer) => {
    if (!updatedBeer) return;
    const enriched = Data.enrichBeerMetadata(updatedBeer);
    const idStr = String(enriched.id);
    const idx = state.beers.findIndex(b => String(b.id) === idStr);
    if (idx !== -1) {
        state.beers[idx] = enriched;
    } else {
        state.beers.unshift(enriched);
    }
    rebuildBeerMap();
    if (window.Recommendation) window.Recommendation.init(state.beers);
};

