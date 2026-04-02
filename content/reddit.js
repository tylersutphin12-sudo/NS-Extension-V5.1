// NoScroll - Reddit
// Intentional friction for media + Focus Mode
(function () {
  let isEnabled     = true;
  let focusMode     = false;
  let delaySeconds  = 1;
  let customMessage = "Take a moment — is this worth your time?";
  let lastUrl       = window.location.href;
  let ownUsername   = null;
  let platformEnabled = true;
  let showFocusIndicator = true;
  let isPro = false;

  const revealed    = new WeakSet();
  const blocked     = new WeakSet();
  const gamesFeatureBlocked = new WeakSet();
  const gamesFeatureRevealed = new WeakSet();
  const gamesSidebarSectionRevealed = new WeakSet();
  const gamesSidebarBlockEventSent = new WeakSet();
  const compactTopRowBlockEventSent = new WeakSet();
  const redditCustomGamePostsRevealed = new WeakSet();
  const redditCustomGamePostsHandled = new WeakSet();
  const redditCustomGameBlockEventSent = new WeakSet();
  const redditExternalVideoLinkPostsRevealed = new WeakSet();
  const redditExternalVideoLinkPostsHandled = new WeakSet();
  const redditExternalVideoLinkBlockEventSent = new WeakSet();

  chrome.storage.local.get(['enabled', 'customMessage', 'focusMode', 'delaySeconds', 'platformEnabled', 'showFocusModeIndicator', 'isPro'], (data) => {
    isEnabled     = data.enabled !== false;
    focusMode     = !!data.focusMode;
    isPro         = !!data.isPro;
    delaySeconds  = Math.min(10, Math.max(1, data.delaySeconds ?? 2));
    customMessage = (data.customMessage || '').trim() || "Take a moment — is this worth your time?";
    platformEnabled = data.platformEnabled?.reddit !== false;
    showFocusIndicator = data.showFocusModeIndicator !== false;
    /* Free mode: Reddit does nothing. Only Pro + platform enabled runs. */
    if (!isPro || !platformEnabled) return;
    detectOwnUsername();
    if (isEnabled) start();
    if (isEnabled && focusMode) enableFocusMode();
    onNav();
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.enabled) {
      isEnabled = changes.enabled.newValue !== false;
      if (!isEnabled || !platformEnabled || !isPro) { disableFocusMode(); removeAllOverlays(); }
      else { start(); if (focusMode) enableFocusMode(); onNav(); }
    }
    if (changes.customMessage) {
      customMessage = (changes.customMessage.newValue || '').trim() || "Take a moment — is this worth your time?";
    }
    if (changes.focusMode) {
      focusMode = !!changes.focusMode.newValue;
      if (focusMode && isEnabled && platformEnabled && isPro) {
        enableFocusMode();
        reapplyFocusModeForCurrentPage();
      } else disableFocusMode();
    }
    if (changes.showFocusModeIndicator) {
      showFocusIndicator = changes.showFocusModeIndicator.newValue !== false;
      if (focusMode && isEnabled && platformEnabled && isPro) updateFocusIndicator();
    }
    if (changes.delaySeconds) {
      delaySeconds = Math.min(10, Math.max(1, changes.delaySeconds.newValue ?? 1));
    }
    if (changes.platformEnabled) {
      platformEnabled = changes.platformEnabled.newValue?.reddit !== false;
      if (!platformEnabled) { disableFocusMode(); removeAllOverlays(); }
      else if (isEnabled && isPro) { start(); if (focusMode) enableFocusMode(); onNav(); }
    }
    if (changes.isPro) {
      isPro = !!changes.isPro.newValue;
      if (!isPro) { disableFocusMode(); removeAllOverlays(); }
      else if (isEnabled && platformEnabled) { start(); if (focusMode) enableFocusMode(); onNav(); }
    }
  });

  // ── Detect own username ──────────────────────────────────────────────────────
  function detectOwnUsername() {
    // Find from user dropdown/menu
    const userLink = document.querySelector('a[href^="/user/me"], a[data-click-id="user"]');
    if (userLink?.href) {
      const match = userLink.href.match(/\/user\/([^\/\?]+)/);
      if (match && match[1] !== 'me') ownUsername = match[1];
    }
    
    // Fallback: check the header profile button
    if (!ownUsername) {
      const profileEl = document.querySelector('#header-subreddit-dropdown-a, [id*="header"] a[href*="/user/"]');
      if (profileEl?.href) {
        const match = profileEl.href.match(/\/user\/([^\/\?]+)/);
        if (match && match[1] !== 'me') ownUsername = match[1];
      }
    }
    
    // Fallback: any /user/ link in header/nav (works on comments page)
    if (!ownUsername) {
      const navLinks = document.querySelectorAll('header a[href*="/user/"], [role="banner"] a[href*="/user/"], nav a[href*="/user/"]');
      for (const el of navLinks) {
        const match = (el.href || '').match(/\/user\/([^\/\?]+)/);
        if (match && match[1] !== 'me') {
          ownUsername = match[1];
          break;
        }
      }
    }
    
    // Fallback: current URL if on own profile
    if (!ownUsername && window.location.pathname.startsWith('/user/')) {
      const pathUser = window.location.pathname.split('/user/')[1]?.split('/')[0];
      if (pathUser && pathUser !== 'me') ownUsername = pathUser;
    }
  }

  // ── Check if viewing own content ────────────────────────────────────────────
  function isOwnContent() {
    const path = window.location.pathname;
    
    // On own profile page
    if (ownUsername && path.startsWith('/user/' + ownUsername)) {
      return true;
    }
    
    // On settings/submit
    if (path.startsWith('/settings') || path.startsWith('/submit')) {
      return true;
    }
    
    // On comments page – allow if viewing comments for own post
    if (isCommentsPage(path) && isViewingOwnPostComments()) {
      return true;
    }
    
    return false;
  }

  // ── Comments page: /r/subreddit/comments/postid/... ────────────────────────
  function isCommentsPage(path) {
    return /^\/r\/[^/]+\/comments\/[^/]+/.test(path);
  }

  // ── Query selector including shadow DOM (for Reddit web components) ───────────
  function queryAllIncludingShadow(root, selector) {
    const results = [];
    try {
      root.querySelectorAll(selector).forEach(el => results.push(el));
      root.querySelectorAll('*').forEach(host => {
        if (host.shadowRoot) {
          queryAllIncludingShadow(host.shadowRoot, selector).forEach(el => results.push(el));
        }
      });
    } catch (_) {}
    return results;
  }

  /**
   * Fragile area: Reddit has multiple video container variants (native video, shreddit-player, mux-player, shadow roots)
   * Fragile area: keep video target narrow and media-specific
   * Videos inside shadow DOM do not match document.querySelectorAll('video'); use queryAllIncludingShadow.
   * Inner <video>.closest(...) does not cross shadow boundaries; use the host (e.g. mux-player) for media/post context.
   */
  function getRedditVideoLightDomContext(el) {
    if (!el || el.nodeType !== 1) return el;
    if (el.tagName === 'VIDEO') {
      const rn = el.getRootNode();
      if (rn && rn.nodeType === 11 && rn.host) return rn.host;
    }
    return el;
  }

  function findRedditNestedVideoElement(playerOrVideo) {
    if (!playerOrVideo || playerOrVideo.nodeType !== 1) return null;
    if (playerOrVideo.tagName === 'VIDEO') return playerOrVideo;
    const inShadow = queryAllIncludingShadow(playerOrVideo, 'video');
    return inShadow[0] || playerOrVideo.querySelector?.('video') || null;
  }

  // ── Check if post is by own user (includes shadow DOM) ───────────────────────
  function isOwnPost(container) {
    if (!ownUsername) return false;
    const authorLinks = queryAllIncludingShadow(container, 'a[href*="/user/"], a[href*="/u/"]');
    for (const link of authorLinks) {
      const href = (link.getAttribute('href') || link.href || '');
      const user = href.match(/\/(?:user|u)\/([^\/\?&#]+)/)?.[1];
      if (user && (user === ownUsername || decodeURIComponent(user) === ownUsername)) return true;
    }
    return false;
  }

  /** Signed-in user's profile routes only — not /user/otherperson */
  function isOwnRedditProfilePage() {
    if (!ownUsername) return false;
    const path = window.location.pathname;
    if (/^\/user\/me(\/|$)/i.test(path)) return true;
    const m = path.match(/^\/user\/([^\/]+)/i);
    if (!m) return false;
    try {
      const seg = decodeURIComponent(m[1]);
      if (seg === 'me') return true;
      return seg.toLowerCase() === ownUsername.toLowerCase();
    } catch (_) {
      return false;
    }
  }

  /**
   * Fragile area: own-profile exception must stay narrow — only the signed-in user's posts on their own profile page.
   * Uses same author detection as isOwnPost; resolves host for <video> in shadow (mux-player).
   */
  function isOwnProfilePostContext(element) {
    if (!element || element.nodeType !== 1) return false;
    const ctx = element.tagName === 'VIDEO' ? getRedditVideoLightDomContext(element) : element;
    const post =
      ctx.closest('shreddit-post') ||
      ctx.closest('[id^="post-"]') ||
      ctx.closest('[id^="t3_"]') ||
      ctx.closest('[data-testid="post-container"]') ||
      null;
    if (!post) return false;
    return isOwnPost(post);
  }

  // ── Check if the post on this comments page belongs to the signed-in user ─────
  function isViewingOwnPostComments() {
    if (!ownUsername) return false;
    // Multiple selectors for Reddit's varying DOM structure; prefer main post area
    const containers = [
      document.querySelector('shreddit-post'),
      document.querySelector('[id^="t3_"]'),
      document.querySelector('[id^="post-"]'),
      document.querySelector('[data-testid="post-container"]'),
      document.querySelector('article[data-testid]'),
      document.querySelector('article.Post'),
      document.querySelector('.Post'),
      document.querySelector('[slot="post"]')?.parentElement,
      document.querySelector('main')?.querySelector('article, [id^="t3_"], shreddit-post')
    ].filter(Boolean);
    for (const container of containers) {
      if (container && isOwnPost(container)) return true;
    }
    // Fallback: first post-like block in main (before comments) – search including shadow DOM
    const main = document.querySelector('main, [role="main"], #main-content');
    if (main) {
      const firstPost = main.querySelector('shreddit-post, article, [id^="t3_"]');
      if (firstPost && isOwnPost(firstPost)) return true;
    }
    return false;
  }

  // ── Get profile URL (FIXED: no more loops) ──────────────────────────────────
  function getProfileUrl() {
    // Always return a direct URL, not /user/me which can cause loops
    if (ownUsername) {
      return `https://www.reddit.com/user/${ownUsername}`;
    }
    // Fallback to settings page which always works and is allowed
    return 'https://www.reddit.com/settings';
  }

  // ── Navigation handling ─────────────────────────────────────────────────────
  const origPush = history.pushState.bind(history);
  history.pushState = (...a) => { origPush(...a); onNav(); };
  window.addEventListener('popstate', onNav);
  setInterval(() => { if (window.location.href !== lastUrl) { lastUrl = window.location.href; onNav(); } }, 500);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { onNav(); });
  } else {
    onNav();
  }

  function onNav() {
    if (!isPro || !platformEnabled) return;
    lastUrl = window.location.href;
    detectOwnUsername();
    if (!isEnabled) return;

    applyGamesRouteGuardOverlay();
    scheduleLeftSidebarGamesOverlay();
    applySafeZone();
  }

  /** Fragile area: direct Games route guard must remain Reddit-Games-specific */
  function isRedditGamesPagePath(pathname) {
    const p = pathname != null ? pathname : window.location.pathname;
    return p === '/games' || p.startsWith('/games/');
  }

  /** Fragile area: Reddit Games is a feature/route and should be blocked via entry/route handling, not generic media detection */
  function isRedditGamesNavigationHref(href) {
    if (!href || typeof href !== 'string') return false;
    const h = href.trim();
    if (h.startsWith('javascript:') || h.startsWith('#')) return false;
    try {
      const u = new URL(h, location.href);
      const hn = u.hostname.replace(/^www\./, '');
      const loc = location.hostname.replace(/^www\./, '');
      if (hn !== 'reddit.com' && hn !== loc) return false;
      const p = u.pathname;
      return p === '/games' || p.startsWith('/games/');
    } catch (_) {
      return false;
    }
  }

  /** Fragile area: pending Games navigation must only resume after explicit continue/unblock */
  let pendingGamesNav = null;

  function clearPendingGamesNavigation() {
    pendingGamesNav = null;
    document.getElementById('ns-reddit-games-pending-overlay')?.remove();
  }

  /**
   * Fragile area: Reddit Games is intercepted at click time instead of relying on media-style blocking
   * Reuses ns-item-* styles from injectStyles (same friction pattern as media overlays).
   */
  function showGamesClickInterceptOverlay(absoluteHref) {
    injectStyles();
    pendingGamesNav = { href: absoluteHref };
    document.getElementById('ns-reddit-games-pending-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'ns-reddit-games-pending-overlay';
    overlay.style.cssText =
      'position:fixed;inset:0;background:rgba(5,5,5,0.98);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);z-index:2147483644;display:flex;align-items:center;justify-content:center;font-family:\'Outfit\',-apple-system,sans-serif;';
    const effectiveMessage = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveMessage(customMessage, isPro) : customMessage;
    const previewText = NS_SHARED.formatTimePreviewWithWillAndPlus(15);
    overlay.innerHTML = `
      <div class="ns-item-inner">
        <span class="ns-item-logo">NoScroll</span>
        <p class="ns-item-msg">${effectiveMessage}</p>
        <p class="ns-item-preview">${previewText}</p>
        <p class="ns-item-msg" style="font-size:12px;color:#9CA3AF;margin-top:-4px">Reddit Games — continue or go back.</p>
        <button type="button" class="ns-item-btn" data-ns-games-continue>Continue to Games</button>
        <button type="button" class="ns-item-btn" data-ns-games-skip style="margin-top:10px;background:#111;color:#A1A1AA;border:1px solid #222">Go back</button>
      </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('[data-ns-games-continue]')?.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const url = pendingGamesNav && pendingGamesNav.href;
      clearPendingGamesNavigation();
      if (url) window.location.assign(url);
    });
    overlay.querySelector('[data-ns-games-skip]')?.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      clearPendingGamesNavigation();
    });
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) clearPendingGamesNavigation();
    });
  }

  /**
   * Full-page guard when user lands on /games (separate id from Focus Mode overlay).
   * Fragile area: Reddit Games route signals stay explicit (/games only)
   */
  function applyGamesRouteGuardOverlay() {
    if (!isPro || !platformEnabled || !isEnabled) {
      document.getElementById('ns-reddit-games-guard-overlay')?.remove();
      return;
    }
    if (!isRedditGamesPagePath()) {
      document.getElementById('ns-reddit-games-guard-overlay')?.remove();
      return;
    }
    if (document.getElementById('ns-reddit-games-guard-overlay')) return;

    NS_SHARED.removeFocusModeOverlay();

    const overlay = document.createElement('div');
    overlay.id = 'ns-reddit-games-guard-overlay';
    overlay.style.cssText =
      'position:fixed;inset:0;background:#050505;z-index:2147483645;display:flex;align-items:center;justify-content:center;font-family:\'Outfit\',-apple-system,sans-serif;';
    overlay.innerHTML = `
      <div style="text-align:center;max-width:400px;padding:40px;">
        <div style="font-size:11px;font-weight:700;color:#3B82F6;letter-spacing:0.25em;text-transform:uppercase;margin-bottom:24px;">NoScroll</div>
        <p style="font-size:18px;color:#EDEDED;line-height:1.5;margin-bottom:24px;">Reddit Games is blocked.</p>
        <button type="button" id="ns-reddit-games-guard-home" style="background:#3B82F6;color:#fff;border:none;padding:12px 28px;border-radius:99px;font-size:14px;font-weight:600;cursor:pointer;">Go to feed</button>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#ns-reddit-games-guard-home')?.addEventListener('click', () => {
      window.location.href = 'https://www.reddit.com/';
    });
  }

  /**
   * Fragile area: Reddit Focus Mode must re-evaluate current page immediately on OFF -> ON toggle
   * Fragile area: Focus overlay must take precedence over existing non-Focus blocked state
   * Fragile area: user should not remain in blocked Reddit areas after Focus Mode activates
   */
  function reapplyFocusModeForCurrentPage() {
    if (!isPro || !platformEnabled || !isEnabled || !focusMode) return;
    clearPendingGamesNavigation();
    document.querySelectorAll('.ns-overlay-item').forEach((o) => o.remove());
    detectOwnUsername();
    applySafeZone();
  }

  function applySafeZone() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    const path = window.location.pathname;
    const isBlockedPath = path === '/' || path.startsWith('/r/') || path.startsWith('/search');
    const allowed = isAllowedPage() || isOwnContent();

    document.body?.classList.toggle('ns-allowed-page', focusMode && allowed);

    if (focusMode && isBlockedPath) {
      // Comments page: post DOM loads async – retry before showing overlay
      if (isCommentsPage(path)) {
        const retryDelays = [0, 350, 750, 1200, 2000];
        retryDelays.forEach((delay) => {
          setTimeout(() => {
            if (!isPro || !platformEnabled || !isEnabled) return;
            detectOwnUsername();
            const allowedNow = isAllowedPage() || isOwnContent();
            document.body?.classList.toggle('ns-allowed-page', focusMode && allowedNow);
            if (allowedNow) {
              NS_SHARED.removeFocusModeOverlay();
            } else if (delay === retryDelays[retryDelays.length - 1]) {
              NS_SHARED.showFocusModeOverlay(getProfileUrl(), 'Return to profile');
            }
          }, delay);
        });
      } else {
        NS_SHARED.showFocusModeOverlay(getProfileUrl(), 'Return to profile');
      }
      return;
    }

    if (allowed || !isBlockedPath) {
      NS_SHARED.removeFocusModeOverlay();
    }
  }

  // ── Check if image is a post image ──────────────────────────────────────────
  function isRedditPostImage(img) {
    const src = img.src || '';
    return src.includes('i.redd.it') || 
           src.includes('preview.redd.it') || 
           src.includes('external-preview.redd.it');
  }

  /** True if node is (or wraps) Reddit top banner / search — never attach block overlay here. */
  function isRedditTopChromeOrSearchRegion(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.closest?.('[role="banner"]')) return true;
    if (node.closest?.('reddit-header, shreddit-header, #reddit-header, header[class*="reddit"]')) return true;
    if (node.closest?.('reddit-search-input, [data-testid="reddit-search"], faceplate-search-input')) return true;
    return false;
  }

  /**
   * Fragile area: Reddit comment UI must not be treated as blockable media
   * Fragile area: badges and metadata share containers with posts in some layouts
   */
  function shouldSkipMediaBlockForRedditUi(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest?.('faceplate-hovercard')) return true;

    const isVideo = el.tagName === 'VIDEO' || el.tagName === 'SHREDDIT-PLAYER';
    const isImg = el.tagName === 'IMG';

    const inMediaShell =
      !!el.closest('[slot="media"]') ||
      !!el.closest('shreddit-aspect-ratio') ||
      !!el.closest('[data-testid="post-media"]') ||
      !!el.closest('[data-testid="post-media-container"]') ||
      !!el.closest('shreddit-gallery') ||
      !!el.closest('shreddit-player') ||
      !!el.closest('mux-player') ||
      !!el.closest('faceplate-img');

    if (isImg) {
      const w = el.naturalWidth || el.width || 0;
      const h = el.naturalHeight || el.height || 0;
      if (!inMediaShell && w > 0 && h > 0 && w < 56 && h < 56) return true;
    }

    if (!inMediaShell && el.closest?.('[data-testid="post-header"]')) return true;
    if (!inMediaShell && el.closest?.('[data-testid="post-meta"]')) return true;

    const commentRoot = el.closest(
      'shreddit-comment, [data-testid="comment-tree"], [data-testid="comment"], [id^="comment-"]'
    );
    if (!commentRoot) return false;
    if (isVideo) return false;
    if (isImg && isRedditPostImage(el)) {
      const w = el.naturalWidth || el.width || 0;
      const h = el.naturalHeight || el.height || 0;
      if (w > 0 && h > 0 && w < 56 && h < 56) return true;
      return false;
    }
    return !inMediaShell;
  }

  /** When media is inside a comment thread, overlay target must sit inside that thread (not whole post). */
  function isMediaBlockContainerValidForElement(container, el) {
    if (!container || !el) return false;
    const commentRoot = el.closest(
      'shreddit-comment, [data-testid="comment-tree"], [data-testid="comment"], [id^="comment-"]'
    );
    if (!commentRoot) return true;
    if (container === commentRoot) return false;
    return commentRoot.contains(container);
  }

  /**
   * Protected Reddit search-bar / top-chrome zone (bottom Y in viewport px).
   * Uses banner/header plus search-specific hosts when present so bounds track the real search UI.
   * Fragile area: Reddit search bar zone is protected and blocked squares must never overlap it
   */
  function getRedditSearchChromeBottomPx() {
    let maxBottom = 0;
    const bump = (el) => {
      if (!el || el.nodeType !== 1) return;
      try {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        maxBottom = Math.max(maxBottom, r.bottom);
      } catch (_) {}
    };
    bump(document.querySelector('[role="banner"]'));
    bump(document.querySelector('reddit-header'));
    bump(document.querySelector('shreddit-header'));
    bump(document.querySelector('[data-testid="reddit-search"]'));
    bump(document.querySelector('reddit-search-input'));
    bump(document.querySelector('faceplate-search-input'));
    bump(document.querySelector('faceplate-search-input-host'));
    try {
      document.querySelectorAll('reddit-search-input, faceplate-search-input').forEach((el) => bump(el));
    } catch (_) {}
    if (maxBottom <= 0) bump(document.querySelector('header'));
    return maxBottom > 0 ? maxBottom + 8 : 72;
  }

  /** True if rect overlaps the sticky header/search vertical band (blocked overlay must not sit here). */
  function rectOverlapsSearchOrHeaderBand(rect) {
    const bottom = getRedditSearchChromeBottomPx();
    return rect.top < bottom && rect.bottom > 0;
  }

  /**
   * Final guard: no blocked square/card may render into the protected search-bar band.
   * Fragile area: if a blocked square overlaps the search zone, it should be suppressed or clipped instead of allowed to render there
   * @returns {{ allow: true, clipTopPx?: number } | { allow: false, suppress: true }}
   */
  function resolveRedditSearchBarOverlaySafety(container) {
    if (!container) return { allow: false, suppress: true };
    let r;
    try {
      r = container.getBoundingClientRect();
    } catch (_) {
      return { allow: false, suppress: true };
    }
    if (r.width < 2 || r.height < 2) return { allow: true };
    const chromeB = getRedditSearchChromeBottomPx();
    if (r.top >= chromeB - 0.5) return { allow: true };
    const overlapTop = Math.max(0, r.top);
    const overlapBottom = Math.min(r.bottom, chromeB);
    if (overlapBottom <= overlapTop) return { allow: true };
    const smallCard = r.height <= 140 && r.width <= 300;
    if (smallCard) return { allow: false, suppress: true };
    const clipTopPx = Math.ceil(Math.max(0, chromeB - r.top));
    const visibleH = r.height - clipTopPx;
    if (visibleH < 20) return { allow: false, suppress: true };
    return { allow: true, clipTopPx };
  }

  function applyRedditSearchBarClipToContainer(container, clipTopPx) {
    if (!container || clipTopPx == null || clipTopPx <= 0) return;
    try {
      container.setAttribute('data-ns-search-bar-clip', '1');
      container.style.clipPath = `inset(${clipTopPx}px 0 0 0)`;
    } catch (_) {}
  }

  function clearRedditSearchBarClipFromContainer(container) {
    if (!container) return;
    try {
      container.removeAttribute('data-ns-search-bar-clip');
      container.style?.removeProperty?.('clip-path');
    } catch (_) {}
  }

  function suppressRedditBlockedSurfaceForSearchBar(container) {
    if (!container) return;
    try {
      container.setAttribute('data-ns-search-bar-suppressed', '1');
      container.style.setProperty('display', 'none', 'important');
    } catch (_) {}
  }

  /**
   * Fragile area: compact top-row Reddit image cards are hidden instead of overlay-blocked to avoid search-dropdown layering issues
   * Same narrow variant as small thumbnails just below sticky header (not all small images site-wide).
   */
  function isCompactRedditFeedThumbnail(img) {
    if (!img || img.tagName !== 'IMG' || !isRedditPostImage(img)) return false;
    const ir = img.getBoundingClientRect();
    if (ir.width <= 0 || ir.height <= 0) return false;
    if (ir.width > 220 || ir.height > 220) return false;
    const chromeB = getRedditSearchChromeBottomPx();
    if (ir.top < chromeB - 8) return false;
    if (ir.top > chromeB + 260) return false;
    return true;
  }

  /** Smallest practical shell for a compact top-row card — not whole posts or page sections. */
  function resolveTightRedditThumbnailShell(img) {
    if (!img) return null;
    const tight =
      img.closest('faceplate-img') ||
      img.closest('shreddit-aspect-ratio') ||
      img.closest('a[href*="redd.it"]');
    if (!tight || isRedditTopChromeOrSearchRegion(tight)) return null;
    const ir = img.getBoundingClientRect();
    const tr = tight.getBoundingClientRect();
    if (tr.width > ir.width * 1.65 || tr.height > ir.height * 1.65) return null;
    return tight;
  }

  /**
   * Fragile area: this should remain narrow to the compact-card variant only — hide card chrome, not overlay-block
   */
  function hideCompactTopRowImageCard(img) {
    if (!img || img.tagName !== 'IMG' || !isRedditPostImage(img) || !isCompactRedditFeedThumbnail(img)) return;
    let target = resolveTightRedditThumbnailShell(img);
    if (!target) {
      const raw = resolveRedditImageBlockContainer(img);
      target = finalizeRedditImageOverlayContainer(img, raw) || raw;
    }
    if (!target || isRedditTopChromeOrSearchRegion(target)) return;
    const safetyCompact = resolveRedditSearchBarOverlaySafety(target);
    if (!safetyCompact.allow || safetyCompact.clipTopPx) {
      try {
        target.setAttribute('data-ns-compact-top-row-hidden', '1');
        suppressRedditBlockedSurfaceForSearchBar(target);
      } catch (_) {
        return;
      }
      blocked.add(img);
      if (!compactTopRowBlockEventSent.has(img)) {
        compactTopRowBlockEventSent.add(img);
        NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });
      }
      return;
    }
    try {
      if (target.getAttribute('data-ns-compact-top-row-hidden') === '1') {
        const cs = getComputedStyle(target);
        if (cs.display === 'none') {
          blocked.add(img);
          return;
        }
      }
      target.setAttribute('data-ns-compact-top-row-hidden', '1');
      target.style.setProperty('display', 'none', 'important');
    } catch (_) {
      return;
    }
    blocked.add(img);
    if (!compactTopRowBlockEventSent.has(img)) {
      compactTopRowBlockEventSent.add(img);
      NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });
    }
  }

  function scanCompactTopRowCardsHidden() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    document.querySelectorAll('img').forEach((img) => {
      if (!isRedditPostImage(img) || !isCompactRedditFeedThumbnail(img)) return;
      if (revealed.has(img)) return;
      if (shouldSkipMediaBlockForRedditUi(img)) return;
      const postContainer =
        img.closest('shreddit-post') ||
        img.closest('[id^="post-"]') ||
        img.closest('[id^="t3_"]') ||
        img.closest('article[class*="Post"]') ||
        img.closest('.Post');
      if (postContainer && isOwnPost(postContainer)) return;
      if (isOwnContent()) return;
      hideCompactTopRowImageCard(img);
    });
  }

  /**
   * Fragile area: compact Reddit strip/card surfaces are removed instead of overlay-blocked to avoid search-layer and Games inconsistencies
   * Fragile area: normal full posts should remain on the existing block path — only strip hosts and feed/left-nav games rails are targeted here
   */
  function hideRedditStripStyleContainers() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isRedditGamesPagePath()) return;

    const tryHideStrip = (el) => {
      if (!el || el.nodeType !== 1) return;
      if (isRedditTopChromeOrSearchRegion(el)) return;
      if (el.getAttribute('data-ns-strip-removed') === '1') return;
      try {
        if (getComputedStyle(el).display === 'none') return;
      } catch (_) {}
      try {
        el.setAttribute('data-ns-strip-removed', '1');
        el.style.setProperty('display', 'none', 'important');
      } catch (_) {}
    };

    try {
      document.querySelectorAll('[data-testid="reddit-games"]').forEach((el) => {
        if (isRedditTopChromeOrSearchRegion(el)) return;
        if (isInRedditFeedColumn(el)) {
          tryHideStrip(el);
          return;
        }
        if (el.closest?.('[data-testid="left-nav-container"], reddit-sidebar-nav')) {
          tryHideStrip(el);
        }
      });
    } catch (_) {}

    try {
      queryAllIncludingShadow(document, '[data-testid="reddit-games"]').forEach((el) => {
        if (isRedditTopChromeOrSearchRegion(el)) return;
        if (isInRedditFeedColumn(el)) tryHideStrip(el);
        else if (el.closest?.('[data-testid="left-nav-container"], reddit-sidebar-nav')) tryHideStrip(el);
      });
    } catch (_) {}
  }

  /**
   * Fragile area: Reddit custom game posts use post-type="customPost" and should not be treated like normal media
   * Fragile area: custom post media area should be blocked directly without affecting search/top UI
   */
  function isRedditCustomGamePost(post) {
    if (!post || post.nodeType !== 1) return false;
    if ((post.tagName || '').toUpperCase() !== 'SHREDDIT-POST') return false;
    const pt = (post.getAttribute('post-type') || post.getAttribute('data-post-type') || '').toLowerCase();
    return pt === 'custompost';
  }

  function getRedditCustomGameMediaContainer(post) {
    if (!isRedditCustomGamePost(post)) return null;
    let c =
      post.querySelector('[slot="post-media-container"]') ||
      (queryAllIncludingShadow(post, '[slot="post-media-container"]')[0] ?? null);
    if (c && !isRedditTopChromeOrSearchRegion(c)) return c;
    c =
      post.querySelector('[data-testid="post-media-container"]') ||
      post.querySelector('shreddit-aspect-ratio') ||
      null;
    if (c && !isRedditTopChromeOrSearchRegion(c)) return c;
    return null;
  }

  function applyRedditCustomGamePostBlock(post) {
    if (!post || !isRedditCustomGamePost(post)) return;
    if (redditCustomGamePostsRevealed.has(post)) return;
    if (redditCustomGamePostsHandled.has(post) && post.querySelector('[data-ns-custom-game-post] .ns-overlay-item')) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isOwnPost(post)) {
      redditCustomGamePostsRevealed.add(post);
      return;
    }
    if (isOwnContent()) {
      redditCustomGamePostsRevealed.add(post);
      return;
    }

    const container = getRedditCustomGameMediaContainer(post);
    if (!container) return;
    if (isRedditTopChromeOrSearchRegion(container)) return;
    if (container.querySelector('.ns-overlay-item')) return;

    const safetyCg = resolveRedditSearchBarOverlaySafety(container);
    if (!safetyCg.allow && safetyCg.suppress) {
      suppressRedditBlockedSurfaceForSearchBar(container);
      redditCustomGamePostsRevealed.add(post);
      return;
    }
    if (!safetyCg.allow) {
      redditCustomGamePostsRevealed.add(post);
      return;
    }

    const secs = 15;
    const previewText = NS_SHARED.formatTimePreviewWithWillAndPlus(secs);
    try {
      queryAllIncludingShadow(container, 'video').forEach((v) => {
        NS_SHARED.safePauseVideo(v);
        v.style.pointerEvents = 'none';
      });
    } catch (_) {}

    container.setAttribute('data-ns-overlay-clip-host', '1');
    container.setAttribute('data-ns-custom-game-post', '1');
    container.style.position = 'relative';
    container.style.overflow = 'hidden';
    if (safetyCg.clipTopPx) applyRedditSearchBarClipToContainer(container, safetyCg.clipTopPx);

    NS_SHARED.observeScrollPast(container, {
      el: post,
      duration: secs,
      platform: 'reddit',
      isRevealed: () => redditCustomGamePostsRevealed.has(post)
    });

    injectStyles();

    redditCustomGamePostsHandled.add(post);
    if (!redditCustomGameBlockEventSent.has(post)) {
      redditCustomGameBlockEventSent.add(post);
      NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });
    }

    const overlay = document.createElement('div');
    overlay.className = 'ns-overlay-item';
    const effectiveMessage = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveMessage(customMessage, isPro) : customMessage;
    const effectiveDelay = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveDelaySeconds(delaySeconds, isPro) : delaySeconds;
    overlay.innerHTML = buildOverlayHTML('Unblock Game', previewText, effectiveMessage);
    container.prepend(overlay);

    overlay.querySelector('[data-ns-reveal]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const btn = e.currentTarget;
      NS_SHARED.createRevealCountdown(btn, effectiveDelay, () => {
        redditCustomGamePostsRevealed.add(post);
        overlay.remove();
        try {
          queryAllIncludingShadow(container, 'video').forEach((v) => {
            v.style.pointerEvents = '';
            NS_SHARED.safePlayVideo(v);
          });
        } catch (_) {}
        container.removeAttribute('data-ns-overlay-clip-host');
        container.removeAttribute('data-ns-custom-game-post');
        clearRedditSearchBarClipFromContainer(container);
        container.style.position = '';
        container.style.overflow = '';
      });
    });
  }

  function scanRedditCustomGamePosts() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isRedditGamesPagePath()) return;

    const run = (post) => {
      if (!isRedditCustomGamePost(post)) return;
      applyRedditCustomGamePostBlock(post);
    };

    try {
      document.querySelectorAll('shreddit-post[post-type="customPost"], shreddit-post[post-type="custompost"]').forEach(run);
    } catch (_) {}

    try {
      queryAllIncludingShadow(document, 'shreddit-post').forEach((post) => run(post));
    } catch (_) {}
  }

  /**
   * Fragile area: some Reddit external video link posts (e.g. YouTube) are post-type="link" and may escape native media detection
   * Fragile area: keep this fallback narrow to external video/link-media variants only (YouTube hosts only — not all outbound links)
   */
  function isRedditExternalVideoLinkHref(href) {
    if (!href || typeof href !== 'string') return false;
    try {
      const u = new URL(href, location.href);
      const host = u.hostname.replace(/^www\./, '').toLowerCase();
      return host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com';
    } catch (_) {
      return false;
    }
  }

  function redditPostHasYoutubeOutboundTarget(post) {
    if (!post || post.nodeType !== 1) return false;
    const check = (a) => {
      if (!a || a.nodeType !== 1) return false;
      if (isRedditTopChromeOrSearchRegion(a)) return false;
      return isRedditExternalVideoLinkHref(a.getAttribute('href'));
    };
    try {
      const list = post.querySelectorAll('a[href]');
      for (let i = 0; i < list.length; i++) {
        if (check(list[i])) return true;
      }
    } catch (_) {}
    try {
      const arr = queryAllIncludingShadow(post, 'a[href]');
      for (let i = 0; i < arr.length; i++) {
        if (check(arr[i])) return true;
      }
    } catch (_) {}
    return false;
  }

  function getRedditExternalVideoMediaContainer(post) {
    if (!post || post.nodeType !== 1) return null;
    if ((post.tagName || '').toUpperCase() !== 'SHREDDIT-POST') return null;
    if (isRedditCustomGamePost(post)) return null;
    const pt = (post.getAttribute('post-type') || post.getAttribute('data-post-type') || '').toLowerCase();
    if (pt !== 'link') return null;
    if (!redditPostHasYoutubeOutboundTarget(post)) return null;

    let c =
      post.querySelector('[slot="post-media-container"]') ||
      (queryAllIncludingShadow(post, '[slot="post-media-container"]')[0] ?? null);
    if (c && !isRedditTopChromeOrSearchRegion(c)) return c;
    c =
      post.querySelector('[data-testid="post-media-container"]') ||
      post.querySelector('[data-testid="post-media"]') ||
      post.querySelector('shreddit-aspect-ratio') ||
      post.querySelector('faceplate-img') ||
      null;
    if (c && !isRedditTopChromeOrSearchRegion(c)) return c;
    return null;
  }

  function isRedditExternalVideoLinkPost(post) {
    return !!getRedditExternalVideoMediaContainer(post);
  }

  function applyRedditExternalVideoLinkPostBlock(post) {
    if (!post || !isRedditExternalVideoLinkPost(post)) return;
    if (redditExternalVideoLinkPostsRevealed.has(post)) return;
    if (
      redditExternalVideoLinkPostsHandled.has(post) &&
      post.querySelector('[data-ns-external-video-link-post] .ns-overlay-item')
    ) {
      return;
    }
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isOwnPost(post)) {
      redditExternalVideoLinkPostsRevealed.add(post);
      return;
    }
    if (isOwnContent()) {
      redditExternalVideoLinkPostsRevealed.add(post);
      return;
    }

    const container = getRedditExternalVideoMediaContainer(post);
    if (!container) return;
    if (isRedditTopChromeOrSearchRegion(container)) return;
    if (container.querySelector('.ns-overlay-item')) return;

    const safetyEv = resolveRedditSearchBarOverlaySafety(container);
    if (!safetyEv.allow && safetyEv.suppress) {
      suppressRedditBlockedSurfaceForSearchBar(container);
      redditExternalVideoLinkPostsRevealed.add(post);
      return;
    }
    if (!safetyEv.allow) {
      redditExternalVideoLinkPostsRevealed.add(post);
      return;
    }

    const secs = 15;
    const previewText = NS_SHARED.formatTimePreviewWithWillAndPlus(secs);
    try {
      queryAllIncludingShadow(container, 'video').forEach((v) => {
        NS_SHARED.safePauseVideo(v);
        v.style.pointerEvents = 'none';
      });
    } catch (_) {}

    container.setAttribute('data-ns-overlay-clip-host', '1');
    container.setAttribute('data-ns-external-video-link-post', '1');
    container.style.position = 'relative';
    container.style.overflow = 'hidden';
    if (safetyEv.clipTopPx) applyRedditSearchBarClipToContainer(container, safetyEv.clipTopPx);

    NS_SHARED.observeScrollPast(container, {
      el: post,
      duration: secs,
      platform: 'reddit',
      isRevealed: () => redditExternalVideoLinkPostsRevealed.has(post)
    });

    injectStyles();

    redditExternalVideoLinkPostsHandled.add(post);
    if (!redditExternalVideoLinkBlockEventSent.has(post)) {
      redditExternalVideoLinkBlockEventSent.add(post);
      NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });
    }

    const overlay = document.createElement('div');
    overlay.className = 'ns-overlay-item';
    const effectiveMessage = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveMessage(customMessage, isPro) : customMessage;
    const effectiveDelay = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveDelaySeconds(delaySeconds, isPro) : delaySeconds;
    overlay.innerHTML = buildOverlayHTML('Unblock Video', previewText, effectiveMessage);
    container.prepend(overlay);

    overlay.querySelector('[data-ns-reveal]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const btn = e.currentTarget;
      NS_SHARED.createRevealCountdown(btn, effectiveDelay, () => {
        redditExternalVideoLinkPostsRevealed.add(post);
        overlay.remove();
        try {
          queryAllIncludingShadow(container, 'video').forEach((v) => {
            v.style.pointerEvents = '';
            NS_SHARED.safePlayVideo(v);
          });
        } catch (_) {}
        container.removeAttribute('data-ns-overlay-clip-host');
        container.removeAttribute('data-ns-external-video-link-post');
        clearRedditSearchBarClipFromContainer(container);
        container.style.position = '';
        container.style.overflow = '';
      });
    });
  }

  function scanRedditExternalVideoLinkPosts() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isRedditGamesPagePath()) return;

    const run = (post) => {
      if (!isRedditExternalVideoLinkPost(post)) return;
      applyRedditExternalVideoLinkPostBlock(post);
    };

    try {
      document.querySelectorAll('shreddit-post[post-type="link"], shreddit-post[post-type="Link"]').forEach(run);
    } catch (_) {}

    try {
      queryAllIncludingShadow(document, 'shreddit-post').forEach((post) => run(post));
    } catch (_) {}
  }

  /**
   * Image-only: prefer tight media shells — never whole shreddit-post / broad post wrappers.
   * Fragile area: image media containers differ from video containers and should not reuse unsafe broad parents
   */
  function resolveRedditImageBlockContainer(img) {
    if (!img || img.tagName !== 'IMG') return null;

    const mediaFirst =
      img.closest('shreddit-aspect-ratio') ||
      img.closest('[slot="media"]') ||
      img.closest('faceplate-img') ||
      img.closest('shreddit-gallery') ||
      img.closest('[data-testid="post-media"]') ||
      img.closest('[data-testid="post-media-container"]') ||
      img.closest('figure');

    if (mediaFirst && !isRedditTopChromeOrSearchRegion(mediaFirst)) return mediaFirst;

    const link = img.closest('a[href*="redd.it"]');
    if (link && !isRedditTopChromeOrSearchRegion(link)) return link;

    const ir = img.getBoundingClientRect();
    let p = img.parentElement;
    for (let i = 0; i < 8 && p && p !== document.body; i++) {
      const tag = (p.tagName || '').toLowerCase();
      if (tag === 'shreddit-post' || tag === 'article' || (tag === 'div' && p.classList?.contains?.('Post'))) {
        break;
      }
      if (isRedditTopChromeOrSearchRegion(p)) {
        p = p.parentElement;
        continue;
      }
      const pr = p.getBoundingClientRect();
      if (pr.height <= ir.height * 1.3 && pr.width >= ir.width * 0.85 && pr.top >= ir.top - 6) return p;
      p = p.parentElement;
    }

    p = img.parentElement;
    if (p && !isRedditTopChromeOrSearchRegion(p)) {
      const pr = p.getBoundingClientRect();
      if (pr.height <= ir.height * 1.45) return p;
    }
    return null;
  }

  /**
   * Reject image overlay targets that are too tall or overlap sticky search/header — fall back to tighter media box.
   * Fragile area: Reddit image overlay must stay inside image media bounds
   */
  function finalizeRedditImageOverlayContainer(img, candidate) {
    if (!candidate || !img) return null;
    if (isRedditTopChromeOrSearchRegion(candidate)) return null;

    const ir = img.getBoundingClientRect();
    const chromeB = getRedditSearchChromeBottomPx();
    const maxH = Math.min(window.innerHeight * 0.58, 720);

    const score = (node) => {
      if (!node?.getBoundingClientRect) return null;
      const r = node.getBoundingClientRect();
      return { node, r };
    };

    const isUnsafe = (r) =>
      r.height > maxH ||
      r.height > ir.height * 1.42 ||
      r.top < ir.top - 12 ||
      (rectOverlapsSearchOrHeaderBand(r) && r.top < chromeB - 4);

    let s = score(candidate);
    if (!s) return null;
    if (!isUnsafe(s.r) && s.r.top >= chromeB - 6) return candidate;

    const tighter =
      img.closest('shreddit-aspect-ratio') ||
      img.closest('[slot="media"]') ||
      img.closest('faceplate-img') ||
      img.closest('shreddit-gallery') ||
      img.closest('[data-testid="post-media"]') ||
      img.closest('[data-testid="post-media-container"]') ||
      img.closest('figure') ||
      img.parentElement;

    if (tighter && tighter !== candidate && candidate.contains(tighter) && !isRedditTopChromeOrSearchRegion(tighter)) {
      const t = score(tighter);
      if (t && !isUnsafe(t.r) && t.r.top >= chromeB - 6) return tighter;
    }

    let p = img.parentElement;
    for (let i = 0; i < 6 && p; i++) {
      if ((p.tagName || '').toLowerCase() === 'shreddit-post') break;
      if (!isRedditTopChromeOrSearchRegion(p)) {
        const u = score(p);
        if (u && !isUnsafe(u.r) && u.r.top >= chromeB - 6) return p;
      }
      p = p.parentElement;
    }
    return null;
  }

  /**
   * Video path + legacy shared helpers — unchanged for video; images use resolveRedditImageBlockContainer instead.
   * Fragile area: Reddit blocked media layer must not cover top navigation/search UI
   */
  function resolveRedditMediaBlockContainer(el, isImg) {
    const mediaFirst =
      el.closest('shreddit-aspect-ratio') ||
      el.closest('[slot="media"]') ||
      el.closest('faceplate-img') ||
      el.closest('shreddit-gallery') ||
      el.closest('[data-testid="post-media"]') ||
      el.closest('[data-testid="post-media-container"]') ||
      (!isImg ? el.closest('shreddit-player') : null) ||
      (!isImg ? el.closest('mux-player') : null) ||
      (isImg ? el.closest('figure') : null);

    if (mediaFirst && !isRedditTopChromeOrSearchRegion(mediaFirst)) return mediaFirst;

    const postScoped =
      el.closest('shreddit-post') ||
      el.closest('[id^="post-"]') ||
      el.closest('[id^="t3_"]') ||
      el.closest('article[class*="Post"]') ||
      el.closest('.Post');

    if (postScoped && !isRedditTopChromeOrSearchRegion(postScoped)) {
      const inMultiPostArticle = postScoped.tagName === 'ARTICLE' &&
        postScoped.querySelectorAll('shreddit-post, [id^="t3_"]').length > 1;
      if (!inMultiPostArticle) return postScoped;
    }

    if (isImg) {
      const link = el.closest('a[href*="redd.it"]');
      if (link && !isRedditTopChromeOrSearchRegion(link)) return link;
    }

    let p = el.parentElement;
    for (let i = 0; i < 4 && p && p !== document.body; i++) {
      if (!isRedditTopChromeOrSearchRegion(p)) return p;
      p = p.parentElement;
    }
    return el.parentElement;
  }

  /**
   * Prefer the tightest media shell inside `container` so overflow clipping cannot be bypassed by a broad wrapper.
   * Fragile area: Reddit blocked overlays must be clipped inside their owning media/post container
   * Fragile area: do not apply overflow clipping to broad layout containers or top chrome/search wrappers
   */
  function resolveRedditOverlayClipContainer(container, el, isImg, mediaContextEl) {
    if (!container || !el) return container;
    const mediaEl = isImg ? el : mediaContextEl;
    if (!mediaEl) return container;
    const candidates = [];
    const push = (n) => {
      if (n && candidates.indexOf(n) === -1) candidates.push(n);
    };
    if (isImg) push(el.closest('faceplate-img'));
    push(mediaEl.closest('faceplate-img'));
    push(mediaEl.closest('shreddit-aspect-ratio'));
    push(mediaEl.closest('[slot="media"]'));
    push(mediaEl.closest('shreddit-gallery'));
    push(mediaEl.closest('[data-testid="post-media"]'));
    push(mediaEl.closest('[data-testid="post-media-container"]'));
    if (isImg) push(mediaEl.closest('figure'));
    if (!isImg) {
      push(mediaEl.closest('shreddit-player'));
      push(mediaEl.closest('mux-player'));
    }
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c || !container.contains(c)) continue;
      if (isRedditTopChromeOrSearchRegion(c)) continue;
      return c;
    }
    return container;
  }

  /** Fragile area: Games click interception must stay narrow and not catch unrelated links */
  let gamesNavClickBound = false;
  function onGamesNavigationClickCapture(e) {
    if (!isPro || !platformEnabled || !isEnabled) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    for (let i = 0; i < path.length; i++) {
      const n = path[i];
      if (!n || n.nodeType !== 1) continue;
      if (n.tagName === 'A' && n.hasAttribute('href')) {
        const href = n.getAttribute('href') || n.href || '';
        if (isRedditGamesNavigationHref(href)) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          try {
            const abs = new URL(href, location.href).href;
            showGamesClickInterceptOverlay(abs);
          } catch (_) {
            clearPendingGamesNavigation();
          }
          return;
        }
      }
    }
  }

  /**
   * Fragile area: target the left sidebar Games section wrapper only (overlay mask, not other sidebar sections)
   */
  const GAMES_ON_REDDIT_HEADING_TEXT = 'Games on Reddit';

  function isGamesOnRedditHeadingTextMatch(text) {
    return (text || '').replace(/\s+/g, ' ').trim().toLowerCase() === 'games on reddit';
  }

  function isLikelyGameSubredditSlug(slug) {
    const s = (slug || '').toLowerCase();
    if (!s || s === 'gaming' || s === 'games' || s === 'game' || s === 'videogames') return false;
    const ioGameSuffixExclude = new Set([
      'ratio',
      'audio',
      'radio',
      'studio',
      'curio',
      'folio',
      'trio',
      'ohio',
      'idaho',
      'mexico',
      'ontario'
    ]);
    if (/^[a-z0-9]{5,22}io$/i.test(s) && !ioGameSuffixExclude.has(s)) return true;
    return /kraw|donut|stack|stacks|loom|clicker|idle|merge|trivia|riddle|bingo|chess|pool|pinball|breakout|pong|blast|game|puzzle|tile|tiles|serpen|petpost|bunny|arcade|quiz|play|wordle|sudoku|solitaire|colorpuzzle|pet|serpent|trials|grid|strands|strand|dailygrid|word|crossword|spelling|bee|snake|quest|arena|battle|royale|tycoon|simulator|sim\b|nowio|stickbug|pokepie|gamesonreddit|honk/i.test(
      s
    );
  }

  function isLikelyGameSubredditHref(href) {
    if (!href || typeof href !== 'string') return false;
    try {
      const m = href.match(/\/r\/([^/?#]+)/i);
      if (!m) return false;
      return isLikelyGameSubredditSlug(decodeURIComponent(m[1]));
    } catch (_) {
      return false;
    }
  }

  function isRedditLeftSidebarOnlyContext(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest?.('main, [role="main"], #main-content, [data-testid="post-container"], shreddit-post')) return false;
    return !!el.closest?.('aside, [data-testid="left-nav-container"], shreddit-sidebar, reddit-sidebar-nav');
  }

  /** Right rail widgets (Recent posts, etc.) — not the center feed column */
  function isRedditRightSidebarOnlyContext(el) {
    if (!el || el.nodeType !== 1) return false;
    return !!el.closest?.(
      '[data-testid="right-sidebar-container"], [data-testid="right-sidebar"], [data-testid="frontpage-sidebar"]'
    );
  }

  function matchesLeftSidebarGamesOnRedditHeading(el) {
    if (!isRedditLeftSidebarOnlyContext(el)) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (!['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'p', 'div', 'button'].includes(tag)) return false;
    const t = el.textContent.replace(/\s+/g, ' ').trim();
    const al = (el.getAttribute?.('aria-label') || '').trim();
    if (isGamesOnRedditHeadingTextMatch(t)) return true;
    if (isGamesOnRedditHeadingTextMatch(al)) return true;
    return false;
  }

  function findLeftSidebarGamesOnRedditHeadingElements() {
    const found = [];
    document.querySelectorAll('aside, [data-testid="left-nav-container"], shreddit-sidebar, reddit-sidebar-nav').forEach((root) => {
      if (root.closest?.('main, [role="main"], #main-content')) return;
      root.querySelectorAll('h1,h2,h3,h4,h5,h6,span,p,div,button').forEach((el) => {
        if (matchesLeftSidebarGamesOnRedditHeading(el)) found.push(el);
      });
    });
    queryAllIncludingShadow(document, '[aria-label="Games on Reddit"]').forEach((el) => {
      if (el.nodeType === 1 && isRedditLeftSidebarOnlyContext(el)) found.push(el);
    });
    return found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
  }

  /** Shadow DOM: parentElement is null when parent is ShadowRoot; contains() is false for shadow descendants. */
  function getComposedParentElement(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.parentElement) return el.parentElement;
    const rn = el.getRootNode();
    if (rn && rn.nodeType === 11 && rn.host) return rn.host;
    return null;
  }

  function elementIsUnderContainer(container, node) {
    if (!container || !node) return false;
    let x = node;
    for (let i = 0; i < 48 && x; i++) {
      if (x === container) return true;
      x = getComposedParentElement(x);
    }
    return false;
  }

  function lowestCommonAncestorTwo(a, b) {
    if (!a || !b) return null;
    const chain = new Set();
    let x = a;
    while (x) {
      chain.add(x);
      x = getComposedParentElement(x);
    }
    x = b;
    while (x) {
      if (chain.has(x)) return x;
      x = getComposedParentElement(x);
    }
    return null;
  }

  function lowestCommonAncestorMany(nodes) {
    const list = nodes.filter(Boolean);
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    return list.reduce((acc, n) => lowestCommonAncestorTwo(acc, n));
  }

  function collectDiscoverMoreLikeInGamesBand(shell, hTop, customFeedsTop, seen, out) {
    const considerDiscover = (el) => {
      if (!el || el.nodeType !== 1 || seen.has(el)) return;
      if (!isRedditLeftSidebarOnlyContext(el)) return;
      const r = el.getBoundingClientRect();
      if (r.top < hTop - 12) return;
      if (Number.isFinite(customFeedsTop) && r.top >= customFeedsTop - 4) return;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const al = (el.getAttribute?.('aria-label') || '').trim().toLowerCase();
      const match =
        t === 'discover more' ||
        t.startsWith('discover more') ||
        /\bdiscover\s+more\b/.test(t) ||
        al.includes('discover more') ||
        /\bdiscover\s+more\b/.test(al);
      if (!match) return;
      seen.add(el);
      out.push(el);
    };
    try {
      shell.querySelectorAll('a, button, [role="button"]').forEach(considerDiscover);
      queryAllIncludingShadow(shell, 'a, button, [role="button"]').forEach(considerDiscover);
    } catch (_) {}
  }

  /** Game rows + footer CTAs like "Discover more" (often not [data-testid="left-nav-games"]). */
  function collectLeftSidebarGamesBlockElements(headingEl) {
    const shell = headingEl.closest('aside, [data-testid="left-nav-container"], shreddit-sidebar, reddit-sidebar-nav');
    if (!shell) return [];
    const hTop = headingEl.getBoundingClientRect().top;
    let customFeedsTop = Infinity;
    try {
      shell.querySelectorAll('span, h2, h3, h4, p, div').forEach((el) => {
        if (!isRedditLeftSidebarOnlyContext(el)) return;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (t === 'custom feeds' || t.startsWith('custom feeds')) {
          customFeedsTop = Math.min(customFeedsTop, el.getBoundingClientRect().top);
        }
      });
    } catch (_) {}

    const seen = new Set();
    const nodes = [];
    const consider = (el) => {
      if (!el || el.nodeType !== 1 || seen.has(el)) return;
      if (!isRedditLeftSidebarOnlyContext(el)) return;
      const r = el.getBoundingClientRect();
      if (r.top < hTop - 12) return;
      if (Number.isFinite(customFeedsTop) && r.top >= customFeedsTop - 4) return;
      seen.add(el);
      nodes.push(el);
    };

    try {
      shell.querySelectorAll('[data-testid="left-nav-games"]').forEach(consider);
      queryAllIncludingShadow(shell, '[data-testid="left-nav-games"]').forEach(consider);
    } catch (_) {}

    collectDiscoverMoreLikeInGamesBand(shell, hTop, customFeedsTop, seen, nodes);

    return nodes;
  }

  /** Same vertical extent sources as the resolver, scoped to an already-chosen overlay container. */
  function gatherSidebarGamesExtentNodes(container) {
    const rows = [];
    try {
      container.querySelectorAll('[data-testid="left-nav-games"]').forEach((row) => rows.push(row));
      queryAllIncludingShadow(container, '[data-testid="left-nav-games"]').forEach((row) => {
        if (!rows.includes(row)) rows.push(row);
      });
    } catch (_) {}
    const seen = new Set(rows);
    collectDiscoverMoreLikeInGamesBand(container, -Infinity, Infinity, seen, rows);
    return rows;
  }

  function resolveLeftSidebarGamesSectionWrapper(headingEl) {
    if (!headingEl) return null;

    const blockNodes = collectLeftSidebarGamesBlockElements(headingEl);
    if (blockNodes.length > 0) {
      const nodes = [headingEl, ...blockNodes];
      let lca = lowestCommonAncestorMany(nodes);
      if (lca && isRedditLeftSidebarOnlyContext(lca)) {
        let cur = lca;
        for (let i = 0; i < 4 && cur && getComposedParentElement(cur); i++) {
          const p = getComposedParentElement(cur);
          if (!p || !isRedditLeftSidebarOnlyContext(p)) break;
          if (p.tagName === 'ASIDE' || p.getAttribute?.('data-testid') === 'left-nav-container') break;
          const txt = p.textContent.replace(/\s+/g, ' ');
          const txtLower = txt.toLowerCase();
          if (/custom feeds/i.test(txt) && txtLower.includes('games on reddit') && txt.length > 4000) break;
          const containsAll = nodes.every((n) => elementIsUnderContainer(p, n));
          if (!containsAll) break;
          const ph = p.getBoundingClientRect().height;
          const ch = cur.getBoundingClientRect().height;
          if (ph > ch + 8 && txt.length < 15000) {
            cur = p;
          } else {
            break;
          }
        }
        return cur;
      }
    }

    let best = null;
    let bestH = -1;
    let node = getComposedParentElement(headingEl);
    for (let i = 0; i < 16 && node && node !== document.body; i++) {
      if (!isRedditLeftSidebarOnlyContext(node)) break;

      const txt = node.textContent.replace(/\s+/g, ' ');
      const txtLower = txt.toLowerCase();
      const hasHeading = txtLower.includes('games on reddit');
      const hasGamesChild =
        !!node.querySelector('a[href*="/games"]') ||
        !!node.querySelector('[data-testid="left-nav-games"]');
      const looksLikeWholeNavColumn =
        /custom feeds/i.test(txt) &&
        txtLower.includes('games on reddit') &&
        txt.length > 4000;

      if (
        hasHeading &&
        hasGamesChild &&
        !looksLikeWholeNavColumn &&
        node.tagName !== 'ASIDE' &&
        node.getAttribute?.('data-testid') !== 'left-nav-container' &&
        txt.length < 15000
      ) {
        const h = node.getBoundingClientRect().height;
        if (h > bestH) {
          bestH = h;
          best = node;
        }
      }

      if (node.tagName === 'ASIDE' || node.getAttribute?.('data-testid') === 'left-nav-container') {
        break;
      }
      node = getComposedParentElement(node);
    }
    return best || headingEl.parentElement;
  }

  /**
   * TEMPORARY DEBUG ONLY — remove before shipping stable builds.
   * Inspects the visible left-sidebar “Games on Reddit” block; does not remove, hide, or intercept anything.
   */
  function debugAuditRedditGamesSidebar() {
    const trimHtml = (html, max = 2000) => {
      if (!html || typeof html !== 'string') return '';
      return html.length > max ? `${html.slice(0, max)}… [trimmed ${html.length - max} chars]` : html;
    };

    const describe = (el) => {
      if (!el || el.nodeType !== 1) return null;
      return {
        tag: el.tagName,
        id: el.id || null,
        className: el.className != null ? String(el.className).slice(0, 400) : null,
        dataTestid: el.getAttribute?.('data-testid') || null,
        role: el.getAttribute?.('role') || null,
        ariaLabel: el.getAttribute?.('aria-label') || null,
        slot: el.getAttribute?.('slot') || null,
        name: el.getAttribute?.('name') || null
      };
    };

    const domPath = (el) => {
      const parts = [];
      let cur = el;
      for (let i = 0; i < 16 && cur && cur.nodeType === 1; i++) {
        let bit = (cur.tagName || '?').toLowerCase();
        if (cur.id) {
          try {
            bit += `#${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(cur.id) : cur.id}`;
          } catch (_) {
            bit += `#${cur.id}`;
          }
        }
        const dt = cur.getAttribute?.('data-testid');
        if (dt) bit += `[data-testid="${dt}"]`;
        parts.unshift(bit);
        cur = cur.parentElement;
      }
      return parts.join(' › ');
    };

    const collectChildHrefs = (root) => {
      const out = [];
      if (!root || !root.querySelectorAll) return out;
      root.querySelectorAll('a[href], [role="link"][href]').forEach((a) => {
        const h = a.getAttribute('href') || a.href || '';
        if (h) out.push(h.slice(0, 300));
      });
      return [...new Set(out)].slice(0, 40);
    };

    const sidebarContainer = (el) => {
      if (!el) return null;
      return (
        el.closest('aside') ||
        el.closest('[data-testid="left-nav-container"]') ||
        el.closest('shreddit-sidebar') ||
        el.closest('reddit-sidebar-nav') ||
        null
      );
    };

    let headings = findLeftSidebarGamesOnRedditHeadingElements();

    if (headings.length === 0) {
      const loose = [];
      document.querySelectorAll('aside, [data-testid="left-nav-container"], shreddit-sidebar, reddit-sidebar-nav').forEach((root) => {
        if (root.closest?.('main, [role="main"], #main-content')) return;
        root.querySelectorAll('span, h1, h2, h3, h4, div, p, button').forEach((el) => {
          if (!isRedditLeftSidebarOnlyContext(el)) return;
          if (el.querySelectorAll('*').length > 40) return;
          const t = el.textContent.replace(/\s+/g, ' ').trim();
          if (isGamesOnRedditHeadingTextMatch(t)) loose.push(el);
        });
      });
      queryAllIncludingShadow(document, '[aria-label="Games on Reddit"]').forEach((el) => {
        if (el.nodeType === 1 && isRedditLeftSidebarOnlyContext(el)) loose.push(el);
      });
      headings = loose.filter((el) => !loose.some((o) => o !== el && o.contains(el)));
    }

    console.group('%c[NoScroll] Reddit Games sidebar — DEBUG AUDIT', 'color:#3B82F6;font-weight:bold');
    if (headings.length === 0) {
      console.warn('No “Games on Reddit” heading found in left sidebar (checked text + aria-label + loose match).');
      console.groupEnd();
      return {
        found: false,
        message: 'No heading match — section may be in shadow-only tree, iframe, or different copy.'
      };
    }

    const heading = headings[0];
    const headingText = heading.textContent.replace(/\s+/g, ' ').trim();
    const resolved = resolveLeftSidebarGamesSectionWrapper(heading);

    console.log('— Short summary —');
    console.log('Heading text:', headingText);
    console.log('Heading tag:', heading.tagName, '| data-testid:', heading.getAttribute?.('data-testid') || '(none)');
    console.log('Inside nav/aside/sidebar:', {
      aside: !!heading.closest('aside'),
      leftNavContainer: !!heading.closest('[data-testid="left-nav-container"]'),
      shredditSidebar: !!heading.closest('shreddit-sidebar'),
      redditSidebarNav: !!heading.closest('reddit-sidebar-nav'),
      nav: !!heading.closest('nav')
    });
    console.log('Best programmatic wrapper (same as resolveLeftSidebarGamesSectionWrapper):', describe(resolved), domPath(resolved));

    const wrapperCandidates = [];
    let w = heading;
    for (let d = 0; d < 8 && w; d++) {
      wrapperCandidates.push({
        depth: d,
        node: w,
        summary: describe(w),
        path: domPath(w),
        textLen: (w.textContent || '').length,
        childLinkCount: w.querySelectorAll?.('a[href]').length || 0
      });
      w = w.parentElement;
      if (!w || w === document.body) break;
    }

    console.log('— Heading node (outerHTML trimmed) —');
    console.log(trimHtml(heading.outerHTML));

    console.log('— Parent wrappers (inner → outer, 8 levels) —');
    wrapperCandidates.forEach((c) => {
      console.log(`depth ${c.depth}`, c.summary, '| path:', c.path);
    });

    console.log('— Child link hrefs under resolved wrapper (if any) —');
    if (resolved) {
      console.log(collectChildHrefs(resolved));
    }

    console.log('— Wrapper candidates smallest → safer larger (3 levels) —');
    console.log('1 smallest:', describe(wrapperCandidates[0]?.node), wrapperCandidates[0]?.path);
    console.log('2 medium:', describe(wrapperCandidates[Math.min(2, wrapperCandidates.length - 1)]?.node), wrapperCandidates[Math.min(2, wrapperCandidates.length - 1)]?.path);
    console.log('3 larger:', describe(wrapperCandidates[Math.min(4, wrapperCandidates.length - 1)]?.node), wrapperCandidates[Math.min(4, wrapperCandidates.length - 1)]?.path);

    const payload = {
      found: true,
      headingText,
      heading: describe(heading),
      headingOuterHTMLTrimmed: trimHtml(heading.outerHTML),
      headingDomPath: domPath(heading),
      sidebarContainerTag: describe(sidebarContainer(heading)),
      recommendedRemovalTarget: describe(resolved),
      recommendedRemovalPath: resolved ? domPath(resolved) : null,
      wrapperCandidates: wrapperCandidates.map((c) => ({
        depth: c.depth,
        ...c.summary,
        path: c.path,
        textLen: c.textLen,
        childLinkCount: c.childLinkCount
      })),
      childHrefsUnderRecommended: resolved ? collectChildHrefs(resolved) : []
    };

    console.log('— Full JSON (copy for REDDIT_GAMES_SIDEBAR_AUDIT.md) —');
    console.log(JSON.stringify(payload, null, 2));

    console.groupEnd();

    return payload;
  }

  try {
    window.__NS_DEBUG_REDDIT_GAMES_SIDEBAR__ = debugAuditRedditGamesSidebar;
  } catch (_) {}

  function ensureSidebarGamesContainerCoversContent(container) {
    const measure = () => {
      try {
        const cr = container.getBoundingClientRect();
        let maxBottom = cr.bottom;
        const extentNodes = gatherSidebarGamesExtentNodes(container);
        for (const node of extentNodes) {
          if (!elementIsUnderContainer(container, node)) continue;
          maxBottom = Math.max(maxBottom, node.getBoundingClientRect().bottom);
        }
        const neededH = Math.ceil(maxBottom - cr.top + 8);
        const sh = container.scrollHeight;
        const minH = Math.max(Math.ceil(sh), Math.ceil(cr.height), neededH);
        if (minH > 0) container.style.minHeight = `${minH}px`;
      } catch (_) {}
    };
    measure();
    requestAnimationFrame(measure);
    requestAnimationFrame(() => requestAnimationFrame(measure));
  }

  /**
   * Fragile area: Games surfaces (feed, sidebars) share a black mask + standard unblock overlay
   */
  function attachGamesFrictionOverlay(container, revealTarget, revealWeakSet, options) {
    if (!container || !revealTarget) return;
    if (revealWeakSet.has(revealTarget)) return;
    if (container.querySelector('[data-ns-games-black-overlay="1"]')) return;

    const sidebarGames = !!(options && options.sidebarGames);
    const recentRail = !!(options && options.recentRail);
    const narrowRail = sidebarGames || recentRail;

    injectStyles();

    const secs = 15;
    const effectiveMessage = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveMessage(customMessage, isPro) : customMessage;
    const effectiveDelay = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveDelaySeconds(delaySeconds, isPro) : delaySeconds;

    container.style.position = 'relative';
    container.style.overflow = recentRail ? 'visible' : 'hidden';
    if (recentRail) container.style.isolation = 'isolate';

    NS_SHARED.observeScrollPast(container, {
      el: revealTarget,
      duration: secs,
      platform: 'reddit',
      isRevealed: () => revealWeakSet.has(revealTarget)
    });

    const stack = document.createElement('div');
    stack.className = 'ns-games-black-stack';
    stack.setAttribute('data-ns-games-black-overlay', '1');
    if (narrowRail) {
      stack.classList.add('ns-sidebar-games-stack');
      stack.classList.add('ns-narrow-rail-games-mask');
    }
    stack.style.cssText = recentRail
      ? 'position:absolute;left:0;right:0;top:0;bottom:0;width:100%;min-width:100%;box-sizing:border-box;z-index:99999;display:flex;align-items:center;justify-content:center;pointer-events:auto;border-radius:inherit;overflow:hidden;isolation:isolate;'
      : 'position:absolute;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;pointer-events:auto;border-radius:inherit;overflow:hidden;isolation:isolate;';
    if (narrowRail) {
      stack.style.background = '#000';
      stack.style.mixBlendMode = 'normal';
      stack.style.contain = 'paint';
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'ns-games-black-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.style.cssText =
      'position:absolute;inset:0;background:#000;z-index:0;pointer-events:none;opacity:1;mix-blend-mode:normal;';
    if (narrowRail) backdrop.style.boxShadow = '0 0 0 2px #000';

    const overlay = document.createElement('div');
    overlay.className = 'ns-overlay-item';
    overlay.setAttribute('data-ns-games-feature', '1');
    const overlayBase =
      'position:absolute;inset:0;z-index:1;overflow:hidden;contain:layout paint;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;';
    overlay.style.cssText = narrowRail
      ? `${overlayBase}background:#000 !important;mix-blend-mode:normal;`
      : `${overlayBase}background:transparent !important;`;
    if (narrowRail) overlay.classList.add('ns-sidebar-games-overlay-pane');
    overlay.innerHTML = buildGamesFrictionOverlayHTML('Unblock Games', effectiveMessage);

    stack.appendChild(backdrop);
    stack.appendChild(overlay);
    container.prepend(stack);

    overlay.querySelector('[data-ns-reveal]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const btn = e.currentTarget;
      NS_SHARED.createRevealCountdown(btn, effectiveDelay, () => {
        revealWeakSet.add(revealTarget);
        stack.remove();
        container.style.position = '';
        container.style.overflow = '';
        if (recentRail) container.style.isolation = '';
        if (sidebarGames) container.style.minHeight = '';
      });
    });
  }

  function attachLeftSidebarGamesOverlay(container) {
    if (!container || container.nodeType !== 1) return;
    if (!isRedditLeftSidebarOnlyContext(container)) return;
    if (gamesSidebarSectionRevealed.has(container)) return;
    if (container.querySelector('[data-ns-games-black-overlay="1"]')) return;

    injectStyles();

    if (!gamesSidebarBlockEventSent.has(container)) {
      gamesSidebarBlockEventSent.add(container);
      NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });
    }

    ensureSidebarGamesContainerCoversContent(container);
    attachGamesFrictionOverlay(container, container, gamesSidebarSectionRevealed, { sidebarGames: true });
  }

  let leftSidebarGamesOverlayTimer = null;
  function scheduleLeftSidebarGamesOverlay() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    clearTimeout(leftSidebarGamesOverlayTimer);
    leftSidebarGamesOverlayTimer = setTimeout(() => {
      applyLeftSidebarGamesOverlay();
    }, 80);
  }

  function applyLeftSidebarGamesOverlay() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;

    const hosts = new Set();

    findLeftSidebarGamesOnRedditHeadingElements().forEach((headingEl) => {
      const wrap = resolveLeftSidebarGamesSectionWrapper(headingEl);
      if (wrap && isRedditLeftSidebarOnlyContext(wrap) && wrap.getAttribute('data-ns-strip-removed') !== '1') {
        hosts.add(wrap);
      }
    });

    queryAllIncludingShadow(document, '[data-testid="reddit-games"]').forEach((el) => {
      if (!isRedditLeftSidebarOnlyContext(el)) return;
      if (el.getAttribute('data-ns-strip-removed') === '1') return;
      hosts.add(el);
    });

    const hostList = [...hosts];
    const outermost = hostList.filter((h) => !hostList.some((o) => o !== h && o.contains(h)));
    outermost.forEach((host) => attachLeftSidebarGamesOverlay(host));
  }

  let gamesFeatureScanTimer = null;
  function scheduleGamesFeatureScan() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    clearTimeout(gamesFeatureScanTimer);
    gamesFeatureScanTimer = setTimeout(() => {
      if (focusMode && (isAllowedPage() || isOwnContent())) return;
      if (isRedditGamesPagePath()) return;
      scanGamesFeatureContainers();
    }, 70);
  }

  function resolveGamesFeatureOverlayTarget(el) {
    if (!el) return null;
    if (el.tagName === 'SHREDDIT-POST') {
      const gameEmbed =
        el.querySelector(
          'reddit-game, [slot="reddit-game"], reddit-game-embed, faceplate-game, [data-testid="reddit-game"]'
        ) ||
        queryAllIncludingShadow(el, 'reddit-game, reddit-game-embed, faceplate-game')[0] ||
        null;
      if (gameEmbed) {
        const wrap =
          gameEmbed.closest('shreddit-aspect-ratio') ||
          gameEmbed.closest('[data-testid="post-media"]') ||
          gameEmbed.closest('[data-testid="post-media-container"]') ||
          gameEmbed.closest('[slot="media"]') ||
          gameEmbed.closest('shreddit-post');
        const target = wrap && wrap !== el ? wrap : gameEmbed;
        if (target && !isRedditTopChromeOrSearchRegion(target)) return target;
      }
      const inner =
        el.querySelector('[slot="media"]') ||
        el.querySelector('[data-testid="post-media"]') ||
        el.querySelector('[data-testid="post-media-container"]') ||
        el.querySelector('shreddit-aspect-ratio') ||
        el.querySelector('shreddit-post-media') ||
        el.querySelector('[data-testid="shreddit-post-media"]') ||
        el.querySelector('faceplate-batch') ||
        queryAllIncludingShadow(el, '[slot="media"], [data-testid="post-media"], shreddit-aspect-ratio')[0] ||
        null;
      if (inner && !isRedditTopChromeOrSearchRegion(inner)) return inner;
      if (!isRedditTopChromeOrSearchRegion(el)) return el;
      return null;
    }
    if (!isRedditTopChromeOrSearchRegion(el)) return el;
    return null;
  }

  function blockGamesFeatureElement(el) {
    if (!isPro || !platformEnabled) return;
    if (gamesFeatureBlocked.has(el) || gamesFeatureRevealed.has(el)) return;
    if (isRedditGamesPagePath()) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;

    if (el.getAttribute?.('data-ns-strip-removed') === '1') return;
    if (el.closest?.('[data-ns-strip-removed="1"]')) return;

    const post = el.tagName === 'SHREDDIT-POST' ? el : el.closest('shreddit-post');
    if (post && isOwnPost(post)) {
      gamesFeatureRevealed.add(el);
      return;
    }
    if (isOwnContent()) {
      gamesFeatureRevealed.add(el);
      return;
    }

    const container = resolveGamesFeatureOverlayTarget(el);
    if (!container) return;
    try {
      if (queryAllIncludingShadow(container, '[data-ns-games-black-overlay="1"]').length > 0) return;
    } catch (_) {
      if (container.querySelector('[data-ns-games-black-overlay="1"]')) return;
    }

    gamesFeatureBlocked.add(el);
    NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });

    attachGamesFrictionOverlay(container, el, gamesFeatureRevealed);
  }

  function postMatchesSelectorInLightOrShadow(post, selector) {
    if (!post || post.nodeType !== 1) return false;
    try {
      if (post.querySelector?.(selector)) return true;
      return queryAllIncludingShadow(post, selector).length > 0;
    } catch (_) {
      return false;
    }
  }

  function collectPostSubredditLinks(post) {
    const out = [];
    const seen = new Set();
    const push = (a) => {
      if (!a || a.nodeType !== 1 || seen.has(a)) return;
      seen.add(a);
      out.push(a);
    };
    try {
      post.querySelectorAll('a[href^="/r/"], a[href*="reddit.com/r/"]').forEach(push);
      queryAllIncludingShadow(post, 'a[href^="/r/"]').forEach(push);
      queryAllIncludingShadow(post, 'a[href*="reddit.com/r/"]').forEach(push);
    } catch (_) {}
    return out;
  }

  /** shreddit-post often exposes subreddit via attributes before all /r/ links are hydrated */
  function postHasGameSubredditFromHostMetadata(post) {
    if (!post || post.nodeType !== 1) return false;
    try {
      const raw =
        post.getAttribute?.('subreddit') ||
        post.getAttribute?.('data-subreddit') ||
        post.getAttribute?.('data-subreddit-name') ||
        '';
      const slug = raw.replace(/^r\//i, '').trim();
      if (slug && isLikelyGameSubredditSlug(slug)) return true;
      const perma = post.getAttribute?.('permalink') || post.getAttribute?.('href') || '';
      if (perma && isLikelyGameSubredditHref(perma)) return true;
    } catch (_) {}
    return false;
  }

  function postHasAnyGameSubredditLink(post) {
    for (const a of collectPostSubredditLinks(post)) {
      const href = a.getAttribute('href') || a.href || '';
      if (isLikelyGameSubredditHref(href)) return true;
    }
    return postHasGameSubredditFromHostMetadata(post);
  }

  /** Reddit game promos often use YouTube embeds — no <video>, so media blocking never runs */
  function postHasYoutubeEmbed(post) {
    if (!post) return false;
    if (
      postMatchesSelectorInLightOrShadow(
        post,
        'iframe[src*="youtube.com"], iframe[src*="youtube-nocookie"], iframe[src*="youtu.be"]'
      )
    ) {
      return true;
    }
    return postMatchesSelectorInLightOrShadow(post, 'faceplate-youtube');
  }

  /** Home / Popular sometimes omit <main>; posts mount under AppRouter shell or faceplate-only trees */
  function isInRedditFeedColumn(el) {
    if (!el || !el.closest) return false;
    if (isRedditTopChromeOrSearchRegion(el)) return false;
    if (isRedditLeftSidebarOnlyContext(el)) return false;
    if (isRedditRightSidebarOnlyContext(el)) return false;
    if (
      el.closest(
        'main, [role="main"], #main-content, #AppRouter-main, [data-testid="feed-container"], shreddit-feed, [data-testid="post-feed"], [page-view-context="feed"], [data-testid="post-container"]'
      )
    ) {
      return true;
    }
    // Last resort: center-column shreddit-post (home often lacks main/shreddit-feed until hydrated)
    if ((el.tagName || '').toUpperCase() === 'SHREDDIT-POST' && el.isConnected) return true;
    return false;
  }

  function postHasGameLikeIframe(post) {
    const iframes = [];
    const push = (f) => {
      if (!f || f.nodeType !== 1 || iframes.includes(f)) return;
      iframes.push(f);
    };
    try {
      post.querySelectorAll('iframe').forEach(push);
      queryAllIncludingShadow(post, 'iframe').forEach(push);
    } catch (_) {}
    for (const f of iframes) {
      const src = (f.getAttribute('src') || f.getAttribute('data-src') || '').toLowerCase();
      if (!src) continue;
      if (
        src.includes('/games') ||
        src.includes('reddit.com/games') ||
        src.includes('reddit.com/media') ||
        (src.includes('reddit.com') && (src.includes('/play') || src.includes('game') || src.includes('embed'))) ||
        (src.includes('redditstatic.com') && (src.includes('game') || src.includes('play')))
      ) {
        return true;
      }
    }
    return false;
  }

  function postTitleMatchesKnownGameFeedPattern(post) {
    const title =
      post.querySelector?.('[slot="title"], [data-testid="post-title"], h1, h2, shreddit-post h1')?.textContent || '';
    const t = title.slice(0, 320).toLowerCase();
    if (!t.trim()) return false;
    return /\b(wordle|connections|strands|serpent|bunny trials|pet\s*post|color puzzle|daily grid|dailygrid|donut|donut stacks|sudoku|solitaire|minesweeper|2048|crossword|spelling bee|mini crossword|mini\s+crossword|tiles|tap\s+to|level\s+\d|play\s+now|high score|new record)\b/i.test(
      t
    );
  }

  function postHasInteractiveMediaSignals(post) {
    return (
      postMatchesSelectorInLightOrShadow(post, 'canvas') ||
      postHasYoutubeEmbed(post) ||
      postMatchesSelectorInLightOrShadow(post, 'iframe') ||
      postMatchesSelectorInLightOrShadow(post, 'faceplate-video') ||
      postMatchesSelectorInLightOrShadow(post, 'embed[src]') ||
      postMatchesSelectorInLightOrShadow(post, 'object[data]') ||
      postMatchesSelectorInLightOrShadow(post, 'mux-player, shreddit-player')
    );
  }

  /** Reddit-hosted mini-game promos: "1234 PLAYS", PLAY button, "Made by u/…" (e.g. r/honk) — often no data-post-type=game */
  function postHasRedditGamePromoSignals(post) {
    if (!post) return false;
    const raw = post.textContent || '';
    const t = raw.replace(/\s+/g, ' ').toLowerCase();
    const hasPlaysCounter =
      /\b\d{1,7}\s+plays\b/.test(t) ||
      /\b\d{1,3},\d{3}\s+plays\b/.test(t) ||
      /\b\d{1,2}\.?\d*k\s+plays\b/i.test(t);
    if (!hasPlaysCounter) return false;
    if (/\bmade by u\//i.test(raw)) return true;
    return (
      postMatchesSelectorInLightOrShadow(post, 'iframe, canvas') ||
      postMatchesSelectorInLightOrShadow(post, 'button, a[role="button"], faceplate-clickable')
    );
  }

  function isGameFeedPostCandidate(post) {
    if (!post || post.nodeType !== 1) return false;
    if ((post.tagName || '').toUpperCase() !== 'SHREDDIT-POST') return false;
    const pt = (
      post.getAttribute?.('data-post-type') ||
      post.getAttribute?.('post-type') ||
      post.getAttribute?.('posttype') ||
      ''
    )
      .trim()
      .toLowerCase();
    if (pt === 'game' || pt === 'poll' || pt === 'predictions' || pt === 'prediction') return true;
    if (
      postMatchesSelectorInLightOrShadow(
        post,
        '[slot="reddit-game"], reddit-game, [data-testid="reddit-game"], reddit-game-embed, faceplate-game'
      )
    ) {
      return true;
    }
    if (
      postMatchesSelectorInLightOrShadow(
        post,
        'shreddit-predictions, shreddit-poll, faceplate-poll, [data-testid="poll-post"], [data-testid="prediction-post"], predictions-post'
      )
    ) {
      return true;
    }
    if (postMatchesSelectorInLightOrShadow(post, 'iframe[src*="/games"], iframe[src*="reddit.com/games"]')) return true;
    if (postHasRedditGamePromoSignals(post)) return true;
    if (postHasGameLikeIframe(post)) return true;
    if (
      postMatchesSelectorInLightOrShadow(
        post,
        'a[href*="/r/ColorPuzzleGame"], a[href*="/r/SerpenTiles"], a[href*="/r/PetPost"], a[href*="/r/BunnyTrials"], a[href*="/r/DailyGrid"], a[href*="/r/Strands"], a[href*="/r/kraw"]'
      )
    ) {
      return true;
    }
    if (postMatchesSelectorInLightOrShadow(post, 'a[href*="/games"], a[href*="reddit.com/games"]')) return true;
    if (postHasAnyGameSubredditLink(post)) return true;
    if (postMatchesSelectorInLightOrShadow(post, 'canvas')) {
      const t = (post.textContent || '').replace(/\s+/g, ' ').toLowerCase();
      if (/\b(level|play|score|game|puzzle|tap|mission)\b/.test(t) && t.length < 800) return true;
    }
    if (postTitleMatchesKnownGameFeedPattern(post)) return true;
    if (postHasInteractiveMediaSignals(post)) {
      const title =
        post.querySelector?.('[slot="title"], [data-testid="post-title"], h1')?.textContent?.toLowerCase() || '';
      const titleSlice = title.slice(0, 220);
      const bodyHint = (post.textContent || '').replace(/\s+/g, ' ').toLowerCase().slice(0, 560);
      const kwTitle =
        /\b(game|games|gaming|play|played|playing|puzzle|level|score|scores|tap|idle|merge|tower|defense|quest|battle|arena|plays|round|rounds|mission|missions|wordle|2048|sudoku|crossword|tile|tiles)\b/;
      if (kwTitle.test(titleSlice)) return true;
      const kwBody =
        /\b(puzzle|level|score|scores|tap|idle|merge|tower|defense|quest|battle|arena|plays|round|rounds|mission|missions|wordle|2048|sudoku|crossword|tile|tiles)\b/;
      if (kwBody.test(bodyHint)) return true;
      const promo =
        /\b(high score|new record|play now|tap to play|game over|submit score|best score|fullscreen|try again|made by u\/|tap to|swipe)\b/;
      if (
        promo.test(bodyHint) &&
        (postHasGameLikeIframe(post) ||
          postMatchesSelectorInLightOrShadow(post, 'canvas') ||
          postHasYoutubeEmbed(post))
      ) {
        return true;
      }
    }
    return false;
  }

  function collectGameFeedPosts() {
    const seen = new Set();
    const add = (n) => {
      if (!n || n.nodeType !== 1) return;
      if (seen.has(n)) return;
      if (!isInRedditFeedColumn(n)) return;
      seen.add(n);
    };

    ['shreddit-post[data-post-type="game"]', 'shreddit-post[post-type="game"]'].forEach((sel) => {
      try {
        document.querySelectorAll(sel).forEach(add);
        queryAllIncludingShadow(document, sel).forEach(add);
      } catch (_) {}
    });

    const feedRootSelector =
      'main, [role="main"], #main-content, #AppRouter-main, [data-testid="feed-container"], shreddit-feed, [data-testid="post-feed"], [page-view-context="feed"]';
    try {
      document.querySelectorAll(feedRootSelector).forEach((feedRoot) => {
        queryAllIncludingShadow(feedRoot, 'shreddit-post').forEach((post) => {
          if (isGameFeedPostCandidate(post)) add(post);
        });
      });
    } catch (_) {}

    try {
      queryAllIncludingShadow(document, 'shreddit-post').forEach((post) => {
        if (!isInRedditFeedColumn(post)) return;
        if (isGameFeedPostCandidate(post)) add(post);
      });
    } catch (_) {}

    try {
      document.querySelectorAll('[data-testid="reddit-games"]').forEach((el) => {
        if (isRedditLeftSidebarOnlyContext(el)) return;
        if (isInRedditFeedColumn(el)) add(el);
      });
    } catch (_) {}

    return [...seen];
  }

  function resolveRecentRailGameRowContainer(anchor) {
    if (!anchor || anchor.nodeType !== 1) return anchor;
    let el = anchor;
    let best = anchor;
    let bestW = 0;
    for (let i = 0; i < 14 && el; i++) {
      if (el.closest?.('main, [role="main"], #main-content')) break;
      if (isRedditLeftSidebarOnlyContext(el)) break;
      const r = el.getBoundingClientRect();
      if (r.width >= 120 && r.width >= bestW) {
        bestW = r.width;
        best = el;
      }
      el = getComposedParentElement(el);
    }
    return best;
  }

  function collectRecentSidebarGameRows() {
    const rows = new Set();
    const considerLink = (a) => {
      if (!a || a.nodeType !== 1) return;
      if (!isLikelyGameSubredditHref(a.getAttribute('href') || a.href || '')) return;
      if (a.closest('main, [role="main"], #main-content, shreddit-post')) return;
      if (isRedditLeftSidebarOnlyContext(a)) return;
      const row = resolveRecentRailGameRowContainer(a);
      if (row && !isRedditTopChromeOrSearchRegion(row)) rows.add(row);
    };
    try {
      document.querySelectorAll('aside a[href*="/r/"][href*="/comments/"], [data-testid="recent-posts"] a[href*="/r/"]').forEach(considerLink);
      queryAllIncludingShadow(document, '[data-testid="recent-posts"] a[href*="/r/"]').forEach(considerLink);
      queryAllIncludingShadow(document, 'aside a[href*="/r/"][href*="/comments/"]').forEach(considerLink);
    } catch (_) {}
    return [...rows];
  }

  function blockRecentSidebarGameRow(row) {
    if (!isPro || !platformEnabled) return;
    if (gamesFeatureBlocked.has(row) || gamesFeatureRevealed.has(row)) return;
    if (row.querySelector('[data-ns-games-black-overlay="1"]')) return;
    if (isRedditTopChromeOrSearchRegion(row)) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;

    gamesFeatureBlocked.add(row);
    NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });
    attachGamesFrictionOverlay(row, row, gamesFeatureRevealed, { recentRail: true });
  }

  function scanGamesFeatureContainers() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isRedditGamesPagePath()) return;

    hideRedditStripStyleContainers();

    const selectors = ['shreddit-post[data-post-type="game"]', '[data-testid="reddit-games"]'];
    selectors.forEach((sel) => {
      try {
        document.querySelectorAll(sel).forEach((node) => {
          if (gamesFeatureBlocked.has(node) || gamesFeatureRevealed.has(node)) return;
          blockGamesFeatureElement(node);
        });
      } catch (_) {}
    });

    collectGameFeedPosts().forEach((node) => {
      if (gamesFeatureBlocked.has(node) || gamesFeatureRevealed.has(node)) return;
      blockGamesFeatureElement(node);
    });

    collectRecentSidebarGameRows().forEach((row) => {
      blockRecentSidebarGameRow(row);
    });
  }

  function startGamesNavigationGuards() {
    if (!isPro || !platformEnabled) return;
    applyLeftSidebarGamesOverlay();
    scheduleLeftSidebarGamesOverlay();
    if (!gamesNavClickBound) {
      gamesNavClickBound = true;
      document.addEventListener('click', onGamesNavigationClickCapture, true);
    }
    scheduleGamesFeatureScan();
  }

  // ── Main blocking logic ─────────────────────────────────────────────────────
  function start() {
    processMedia();
    startGamesNavigationGuards();
    scheduleVideoFallbackScan();
    setInterval(() => {
      if (!isEnabled || !isPro || !platformEnabled) return;
      if (focusMode && (isAllowedPage() || isOwnContent())) return;
      hideRedditStripStyleContainers();
      scheduleGamesFeatureScan();
      scanUnhandledVideosFallback();
      scanCompactTopRowCardsHidden();
      scanRedditCustomGamePosts();
      scanRedditExternalVideoLinkPosts();
    }, 2800);

    const mo = new MutationObserver((muts) => {
      if (!isEnabled) return;
      
      muts.forEach(m => {
        if (m.type === 'childList') scheduleLeftSidebarGamesOverlay();
        if (m.type === 'attributes' && (m.attributeName === 'href' || m.attributeName === 'aria-label')) {
          scheduleLeftSidebarGamesOverlay();
        }

        // Watch for src changes (images + lazy game iframes + late-hydrated <video>)
        if (m.type === 'attributes' && (m.attributeName === 'src' || m.attributeName === 'data-src')) {
          const el = m.target;
          if (el.tagName === 'VIDEO') scheduleVideoFallbackScan();
          if (el.tagName === 'IFRAME') scheduleGamesFeatureScan();
          if (el.tagName === 'IMG' && isRedditPostImage(el) && !blocked.has(el) && !revealed.has(el)) {
            setTimeout(() => blockMedia(el), 50);
          }
        }
        
        m.addedNodes.forEach(node => {
          if (node.nodeType !== 1) return;
          
          // Videos (include shadow-hosted <video>, e.g. mux-player)
          if ((node.tagName === 'VIDEO' || node.tagName === 'SHREDDIT-PLAYER') && !blocked.has(node) && !revealed.has(node)) {
            setTimeout(() => blockMedia(node), 50);
          }
          queryAllIncludingShadow(node, 'video').forEach((vel) => {
            if (!blocked.has(vel) && !revealed.has(vel)) setTimeout(() => blockMedia(vel), 50);
          });
          node.querySelectorAll?.('shreddit-player').forEach((sp) => {
            if (!blocked.has(sp) && !revealed.has(sp)) setTimeout(() => blockMedia(sp), 50);
          });
          
          // Images
          if (node.tagName === 'IMG' && isRedditPostImage(node) && !blocked.has(node) && !revealed.has(node)) {
            setTimeout(() => blockMedia(node), 60);
          }
          node.querySelectorAll?.('img').forEach(img => {
            if (isRedditPostImage(img) && !blocked.has(img) && !revealed.has(img)) setTimeout(() => blockMedia(img), 60);
          });

          scheduleGamesFeatureScan();
          scheduleVideoFallbackScan();
        });

        if (m.type === 'childList' && m.addedNodes.length) {
          for (const node of m.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.matches?.('shreddit-post') || node.querySelector?.('shreddit-post')) {
              setTimeout(() => {
                scanRedditCustomGamePosts();
                scanRedditExternalVideoLinkPosts();
              }, 80);
              break;
            }
          }
        }
      });

    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'data-src', 'href', 'aria-label']
    });
  }

  /**
   * Fragile area: missed-video fallback must stay broad enough to catch rare escaped Reddit <video> (incl. shadow).
   * Fragile area: own-profile exception must stay narrow — only own posts on own profile; does not weaken feed/subreddit/etc.
   */
  function isVideoElementVisibleForBlocking(video) {
    if (!video || video.nodeType !== 1 || video.tagName !== 'VIDEO') return false;
    if (!video.isConnected) return false;
    try {
      const st = window.getComputedStyle(video);
      if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false;
    } catch (_) {
      return false;
    }
    const r = video.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (r.bottom < -80 || r.top > window.innerHeight + 160) return false;
    return true;
  }

  let videoFallbackScanTimer = null;
  function scheduleVideoFallbackScan() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    clearTimeout(videoFallbackScanTimer);
    videoFallbackScanTimer = setTimeout(() => {
      videoFallbackScanTimer = null;
      scanUnhandledVideosFallback();
    }, 450);
  }

  function scanUnhandledVideosFallback() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isRedditGamesPagePath()) return;

    const videos = queryAllIncludingShadow(document, 'video');
    let applied = 0;
    const maxPerTick = 28;
    for (let i = 0; i < videos.length && applied < maxPerTick; i++) {
      const vel = videos[i];
      if (blocked.has(vel) || revealed.has(vel)) continue;
      if (!isVideoElementVisibleForBlocking(vel)) continue;
      if (isOwnRedditProfilePage() && isOwnProfilePostContext(vel)) {
        revealed.add(vel);
        continue;
      }
      blockMedia(vel);
      applied++;
    }
  }

  function processMedia() {
    if (!isPro || !platformEnabled || !isEnabled) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;
    if (isRedditGamesPagePath()) return;

    hideRedditStripStyleContainers();
    scheduleGamesFeatureScan();
    scanCompactTopRowCardsHidden();
    scanRedditCustomGamePosts();
    scanRedditExternalVideoLinkPosts();

    queryAllIncludingShadow(document, 'video').forEach((vel) => {
      if (!blocked.has(vel) && !revealed.has(vel)) blockMedia(vel);
    });
    document.querySelectorAll('shreddit-player').forEach((sp) => {
      if (!blocked.has(sp) && !revealed.has(sp)) blockMedia(sp);
    });
    document.querySelectorAll('img').forEach(img => {
      if (isRedditPostImage(img) && !blocked.has(img) && !revealed.has(img)) blockMedia(img);
    });
  }

  function blockMedia(el) {
    if (!isPro || !platformEnabled) return;
    if (blocked.has(el) || revealed.has(el)) return;
    if (window.location.pathname.startsWith('/message') || window.location.pathname.startsWith('/chat')) return;
    if (focusMode && (isAllowedPage() || isOwnContent())) return;

    const isVideo = el.tagName === 'VIDEO' || el.tagName === 'SHREDDIT-PLAYER';
    const isImg = el.tagName === 'IMG';
    const mediaContextEl = isVideo ? getRedditVideoLightDomContext(el) : el;
    const htmlVideo = isVideo ? findRedditNestedVideoElement(el) : null;

    // Find the post container (post-scoped only — avoid page-wide <article>)
    const postContainer = mediaContextEl.closest('shreddit-post') ||
                         mediaContextEl.closest('[id^="post-"]') ||
                         mediaContextEl.closest('[id^="t3_"]') ||
                         mediaContextEl.closest('article[class*="Post"]') ||
                         mediaContextEl.closest('.Post');
    
    // Skip if this is own content
    if (postContainer && isOwnPost(postContainer)) {
      revealed.add(el);
      return;
    }
    
    if (isOwnContent()) {
      revealed.add(el);
      return;
    }

    const customGamePost = mediaContextEl.closest('shreddit-post');
    if (customGamePost && isRedditCustomGamePost(customGamePost)) {
      revealed.add(el);
      return;
    }

    const ytLinkPost = mediaContextEl.closest('shreddit-post');
    if (ytLinkPost && !isRedditCustomGamePost(ytLinkPost)) {
      const pt = (ytLinkPost.getAttribute('post-type') || ytLinkPost.getAttribute('data-post-type') || '').toLowerCase();
      if (pt === 'link' && redditPostHasYoutubeOutboundTarget(ytLinkPost)) {
        revealed.add(el);
        return;
      }
    }

    if (shouldSkipMediaBlockForRedditUi(isVideo ? mediaContextEl : el)) {
      revealed.add(el);
      return;
    }

    if (isImg && isCompactRedditFeedThumbnail(el)) {
      hideCompactTopRowImageCard(el);
      return;
    }

    const rawImg = isImg ? resolveRedditImageBlockContainer(el) : null;
    let container = isImg
      ? finalizeRedditImageOverlayContainer(el, rawImg)
      : resolveRedditMediaBlockContainer(mediaContextEl, false);

    if (!container) return;
    if (container.querySelector('.ns-overlay-item')) return;
    if (!isMediaBlockContainerValidForElement(container, isVideo ? mediaContextEl : el)) {
      revealed.add(el);
      return;
    }

    const clipHost = resolveRedditOverlayClipContainer(container, el, isImg, mediaContextEl);
    if (clipHost && clipHost !== container) {
      container = clipHost;
      if (container.querySelector('.ns-overlay-item')) return;
      if (!isMediaBlockContainerValidForElement(container, isVideo ? mediaContextEl : el)) {
        revealed.add(el);
        return;
      }
    }

    const safetyMedia = resolveRedditSearchBarOverlaySafety(container);
    if (!safetyMedia.allow && safetyMedia.suppress) {
      suppressRedditBlockedSurfaceForSearchBar(container);
      revealed.add(el);
      return;
    }
    if (!safetyMedia.allow) {
      revealed.add(el);
      return;
    }

    blocked.add(el);
    NS_SHARED.safeRuntimeSendMessage({ type: 'BLOCK_EVENT', platform: 'reddit' });

    let duration = null;
    const vid = htmlVideo;
    if (isVideo && vid && vid.duration && isFinite(vid.duration)) duration = Math.round(vid.duration);
    const fallback = isVideo ? 15 : 15;
    const secs = duration != null ? duration : fallback;
    const previewText = NS_SHARED.formatTimePreviewWithWillAndPlus(secs);

    if (isVideo && vid && vid.tagName === 'VIDEO') {
      NS_SHARED.safePauseVideo(vid);
      vid.style.pointerEvents = 'none';
    }

    container.setAttribute('data-ns-overlay-clip-host', '1');
    container.style.position = 'relative';
    container.style.overflow = 'hidden';
    if (safetyMedia.clipTopPx) applyRedditSearchBarClipToContainer(container, safetyMedia.clipTopPx);

    NS_SHARED.observeScrollPast(container, {
      el,
      duration: secs,
      platform: 'reddit',
      isRevealed: (x) => revealed.has(x)
    });

    // Inject styles with FIXED button alignment
    injectStyles();

    const overlay = document.createElement('div');
    overlay.className = 'ns-overlay-item';
    const effectiveMessage = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveMessage(customMessage, isPro) : customMessage;
    const effectiveDelay = window.NoScrollFeatures ? NoScrollFeatures.getEffectiveDelaySeconds(delaySeconds, isPro) : delaySeconds;
    overlay.innerHTML = buildOverlayHTML(isImg ? 'Unblock Image' : 'Unblock Video', previewText, effectiveMessage);
    container.prepend(overlay);

    overlay.querySelector('[data-ns-reveal]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const btn = e.currentTarget;
      NS_SHARED.createRevealCountdown(btn, effectiveDelay, () => {
        revealed.add(el);
        overlay.remove();
        if (isVideo && vid && vid.tagName === 'VIDEO') {
          vid.style.pointerEvents = '';
          NS_SHARED.safePlayVideo(vid);
        }
        container.removeAttribute('data-ns-overlay-clip-host');
        clearRedditSearchBarClipFromContainer(container);
        container.style.position = '';
        container.style.overflow = '';
      });
    });
  }

  /** Games friction (feed + sidebars): no green .ns-item-preview — it leaked in narrow rails and beside feed masks. */
  function buildGamesFrictionOverlayHTML(label, msg) {
    const message = msg != null ? msg : customMessage;
    return `<div class="ns-item-inner ns-item-inner--sidebar-games"><span class="ns-item-logo">NoScroll</span><p class="ns-item-msg ns-item-msg--sidebar-games">${message}</p><button class="ns-item-btn" data-ns-reveal>${label}</button></div>`;
  }

  // ── Build overlay HTML with proper centered layout ──────────────────────────
  function buildOverlayHTML(label, previewText = null, msg = null) {
    const preview = previewText ? `<p class="ns-item-preview">${previewText}</p>` : '';
    const message = msg != null ? msg : customMessage;
    return `<div class="ns-item-inner"><span class="ns-item-logo">NoScroll</span><p class="ns-item-msg">${message}</p>${preview}<button class="ns-item-btn" data-ns-reveal>${label}</button></div>`;
  }

  // ── Inject styles with FIXED alignment ──────────────────────────────────────
  function injectStyles() {
    if (document.getElementById('ns-item-styles-v8')) return;
    document.getElementById('ns-item-styles-v7')?.remove();
    document.getElementById('ns-item-styles-v6')?.remove();
    document.getElementById('ns-item-styles-v5')?.remove();
    document.getElementById('ns-item-styles-v4')?.remove();
    document.getElementById('ns-item-styles-v3')?.remove();
    document.getElementById('ns-item-styles-v2')?.remove();
    document.getElementById('ns-item-styles')?.remove();
    const s = document.createElement('style');
    s.id = 'ns-item-styles-v8';
    // Fixed: proper centering of content and button
    s.textContent = `
      [data-ns-compact-top-row-hidden="1"] {
        display: none !important;
      }
      [data-ns-strip-removed="1"] {
        display: none !important;
      }
      [data-ns-overlay-clip-host] {
        position: relative !important;
        overflow: hidden !important;
      }
      .ns-overlay-item {
        position: absolute;
        inset: 0;
        background: rgba(5,5,5,0.98);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        z-index: 99999;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: inherit;
        font-family: 'Outfit', -apple-system, sans-serif;
      }
      .ns-item-inner {
        text-align: center;
        padding: 16px 20px;
        max-width: 260px;
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
      }
      .ns-item-logo {
        display: block;
        font-size: 10px;
        font-weight: 700;
        color: #3B82F6;
        letter-spacing: 0.2em;
        text-transform: uppercase;
        margin-bottom: 10px;
      }
      .ns-item-msg {
        font-size: 13px;
        color: #EDEDED;
        line-height: 1.45;
        margin-bottom: 14px;
        text-align: center;
      }
      .ns-item-preview {
        font-size: 11px;
        color: #10B981;
        margin: 0 0 12px 0;
        max-width: 100%;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      .ns-overlay-item[data-ns-games-feature] .ns-item-msg--sidebar-games {
        margin-bottom: 14px;
      }
      .ns-overlay-item[data-ns-games-feature] p,
      .ns-overlay-item[data-ns-games-feature] span.ns-item-logo {
        position: static !important;
        left: auto !important;
        top: auto !important;
        transform: none !important;
      }
      .ns-item-btn {
        background: #3B82F6;
        color: #fff;
        border: none;
        padding: 8px 20px;
        border-radius: 99px;
        font-size: 12px;
        font-family: inherit;
        font-weight: 600;
        cursor: pointer;
        transition: background-color 0.2s;
        white-space: nowrap;
        margin: 0 auto;
      }
      .ns-item-btn:hover {
        background: #2563EB;
      }
      .ns-item-btn:disabled {
        opacity: 0.6;
        cursor: default;
      }
      .ns-sidebar-games-stack,
      .ns-narrow-rail-games-mask {
        isolation: isolate;
        contain: paint;
        background: #000 !important;
      }
      .ns-sidebar-games-overlay-pane {
        background: #000 !important;
      }
      .ns-narrow-rail-games-mask .ns-overlay-item {
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
      }
    `;
    document.head.appendChild(s);
  }

  function removeAllOverlays() {
    document.getElementById('ns-reddit-games-guard-overlay')?.remove();
    clearPendingGamesNavigation();
    document.querySelectorAll('[data-ns-games-black-overlay="1"]').forEach((el) => el.remove());
    document.querySelectorAll('[data-ns-left-sidebar-games-overlay="1"]').forEach((el) => el.remove());
    document.querySelectorAll('.ns-overlay-item').forEach(o => o.remove());
  }

  // ── Focus Mode (Profile pages and messages — safe zone) ─────────────────────────
  // Profile pages = ANY /user/ route (own or other users). Fully unblocked in Focus Mode ON.
  function isAllowedPage() {
    const path = window.location.pathname;
    // Any profile page: /user/username (posts, comments, saved, overview, etc.)
    if (path.startsWith('/user/')) return true;
    // Settings, submit, messages, chat, account
    return path.startsWith('/settings') ||
           path.startsWith('/submit') ||
           path.startsWith('/message') ||
           path.startsWith('/chat') ||
           path.startsWith('/account');
  }

  function updateFocusIndicator() {
    NS_SHARED.removeFocusIndicator();
    if (showFocusIndicator) NS_SHARED.addFocusIndicator();
  }

  function enableFocusMode() {
    if (!document.getElementById('ns-focus-css')) {
      const css = document.createElement('style');
      css.id = 'ns-focus-css';
      css.textContent = `
        /* Hide feeds only when NOT on safe zone (own profile, messages, etc.) */
        body:not(.ns-allowed-page) [data-testid="post-container"],
        body:not(.ns-allowed-page) shreddit-post,
        body:not(.ns-allowed-page) main .post,
        body:not(.ns-allowed-page) [data-testid="frontpage-sidebar"] {
          display: none !important;
        }
        /* Focus Mode popup buttons: override Reddit global styles for proper centering */
        #ns-focus-overlay button {
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          line-height: 1 !important;
          box-sizing: border-box !important;
          font-family: 'Outfit', -apple-system, sans-serif !important;
        }
      `;
      document.head.appendChild(css);
    }
    const path = window.location.pathname;
    const isBlockedPath = path === '/' || path.startsWith('/r/') || path.startsWith('/search');
    const allowed = isAllowedPage() || isOwnContent();
    document.body?.classList.toggle('ns-allowed-page', focusMode && allowed);
    if (showFocusIndicator) NS_SHARED.addFocusIndicator();
  }

  function disableFocusMode() {
    document.getElementById('ns-focus-css')?.remove();
    document.body?.classList.remove('ns-allowed-page');
    NS_SHARED.removeFocusIndicator();
    NS_SHARED.removeFocusModeOverlay();
  }
})();
