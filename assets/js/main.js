(function () {
  // 1. Theme toggle
  const root = document.documentElement;
  const themeBtn = document.getElementById('theme-toggle');
  const giscusTheme = (mode) => (mode === 'dark' ? 'noborder_dark' : 'light');
  const syncGiscusTheme = (mode) => {
    const iframe = document.querySelector('iframe.giscus-frame');
    if (iframe && iframe.contentWindow) {
      iframe.contentWindow.postMessage(
        { giscus: { setConfig: { theme: giscusTheme(mode) } } },
        'https://giscus.app'
      );
    }
  };
  const setTheme = (mode) => {
    root.setAttribute('data-theme', mode);
    try { localStorage.setItem('theme', mode); } catch (_) {}
    syncGiscusTheme(mode);
  };
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      setTheme(next);
    });
  }

  // 2. Reading progress hairline
  const progress = document.getElementById('reading-progress');
  if (progress) {
    let ticking = false;
    const update = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      progress.style.transform = 'scaleX(' + ratio + ')';
      ticking = false;
    };
    window.addEventListener('scroll', () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    }, { passive: true });
    update();
  }

  // 3. Code block copy buttons
  document.querySelectorAll('.prose pre').forEach((pre) => {
    const parent = pre.parentElement;
    const wrap = document.createElement('div');
    wrap.className = 'code-wrap';
    parent.insertBefore(wrap, pre);
    wrap.appendChild(pre);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.textContent = 'Copy';
    btn.addEventListener('click', async () => {
      const text = pre.innerText || pre.textContent || '';
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied';
        btn.classList.add('is-copied');
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('is-copied');
        }, 1800);
      } catch (_) {}
    });
    wrap.appendChild(btn);
  });

  // 4. Native <dialog> Image Lightbox
  const lightbox = document.getElementById('lightbox-dialog');
  const lightboxImg = document.getElementById('lightbox-img');
  if (lightbox && lightboxImg) {
    document.querySelectorAll('.prose figure img').forEach((img) => {
      img.addEventListener('click', () => {
        lightboxImg.src = img.currentSrc || img.src;
        lightboxImg.alt = img.alt || '';
        lightbox.showModal();
      });
    });
    lightbox.addEventListener('click', () => lightbox.close());
  }

  // 5. Active TOC highlight
  const tocLinks = Array.from(document.querySelectorAll('.toc-aside nav a'));
  if (tocLinks.length > 0 && 'IntersectionObserver' in window) {
    const map = new Map();
    tocLinks.forEach((a) => {
      const id = decodeURIComponent(a.getAttribute('href') || '').replace(/^#/, '');
      const el = document.getElementById(id);
      if (el) map.set(el, a);
    });
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          tocLinks.forEach((l) => l.classList.remove('is-active'));
          const link = map.get(entry.target);
          if (link) link.classList.add('is-active');
        }
      });
    }, { rootMargin: '-80px 0px -70% 0px' });
    map.forEach((_, el) => observer.observe(el));
  }

  // 6. Native <dialog> Instant Search
  const searchDialog = document.getElementById('search-dialog');
  const searchOpen = document.getElementById('search-open');
  const searchInput = document.getElementById('search-input');
  const searchResults = document.getElementById('search-results');
  let indexData = null;

  const loadIndex = async () => {
    if (indexData) return indexData;
    try {
      const res = await fetch(window.__BLOG_SEARCH_URL__ || '/index.json');
      indexData = await res.json();
    } catch (_) {
      indexData = [];
    }
    return indexData;
  };

  const renderResults = (query) => {
    if (!searchResults || !indexData) return;
    const q = query.trim().toLowerCase();
    const matches = q
      ? indexData.filter((item) =>
          (item.title + ' ' + item.summary + ' ' + (item.tags || []).join(' ') + ' ' + item.content)
            .toLowerCase()
            .includes(q)
        ).slice(0, 12)
      : indexData.slice(0, 8);

    if (matches.length === 0) {
      searchResults.innerHTML = '<li class="search-empty">' + (window.__BLOG_SEARCH_EMPTY__ || 'No matching posts found') + '</li>';
      return;
    }
    searchResults.innerHTML = matches.map((item) => (
      '<li><a class="search-result-link" href="' + item.permalink + '">' +
      '<div class="search-result-title">' + item.title + '</div>' +
      '<div class="search-result-meta">' + item.date + (item.summary ? ' · ' + item.summary.slice(0, 72) : '') + '</div>' +
      '</a></li>'
    )).join('');
  };

  const openSearch = async () => {
    if (!searchDialog) return;
    searchDialog.showModal();
    await loadIndex();
    renderResults(searchInput ? searchInput.value : '');
    if (searchInput) searchInput.focus();
  };

  if (searchOpen) searchOpen.addEventListener('click', openSearch);
  if (searchInput) {
    searchInput.addEventListener('input', () => renderResults(searchInput.value));
  }
  if (searchDialog) {
    searchDialog.addEventListener('click', (e) => {
      if (e.target === searchDialog) searchDialog.close();
    });
  }
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if ((e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      openSearch();
    }
  });

  // 7. GoatCounter live view counters (graceful fallback if blocked)
  const fetchCount = async (code, rawPath) => {
    const candidates = rawPath === 'TOTAL'
      ? ['TOTAL']
      : [rawPath, rawPath.replace(/\/$/, '') || '/'];
    for (const p of candidates) {
      try {
        const res = await fetch('https://' + code + '.goatcounter.com/counter/' + encodeURIComponent(p) + '.json');
        if (res.ok) {
          const data = await res.json();
          if (data && data.count) return data.count;
        }
      } catch (_) {
        return null;
      }
    }
    return null;
  };

  const initCounters = () => {
    const siteEl = document.getElementById('site-views');
    if (siteEl && siteEl.dataset.gcCode) {
      fetchCount(siteEl.dataset.gcCode, 'TOTAL').then((cnt) => {
        if (cnt) {
          siteEl.textContent = ' · ' + (siteEl.dataset.label || 'Total views') + ' ' + cnt;
          siteEl.hidden = false;
        }
      });
    }
    const postEl = document.getElementById('post-views');
    if (postEl && postEl.dataset.gcCode) {
      const path = postEl.dataset.gcPath || window.location.pathname;
      fetchCount(postEl.dataset.gcCode, path).then((cnt) => {
        if (cnt) {
          postEl.textContent = '· ' + cnt + ' ' + (postEl.dataset.suffix || 'views');
          postEl.hidden = false;
        }
      });
    }
  };

  if (document.getElementById('site-views') || document.getElementById('post-views')) {
    setTimeout(initCounters, 600);
  }

  // 8. Giscus comments (loaded dynamically with current light/dark theme)
  const giscusEl = document.getElementById('giscus-container');
  if (giscusEl && giscusEl.dataset.repo) {
    const s = document.createElement('script');
    s.src = 'https://giscus.app/client.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.setAttribute('data-repo', giscusEl.dataset.repo);
    s.setAttribute('data-repo-id', giscusEl.dataset.repoId);
    s.setAttribute('data-category', giscusEl.dataset.category);
    s.setAttribute('data-category-id', giscusEl.dataset.categoryId);
    s.setAttribute('data-mapping', 'specific');
    s.setAttribute('data-term', giscusEl.dataset.term || window.location.pathname);
    s.setAttribute('data-strict', '0');
    s.setAttribute('data-reactions-enabled', '1');
    s.setAttribute('data-emit-metadata', '0');
    s.setAttribute('data-input-position', 'top');
    s.setAttribute('data-theme', giscusTheme(root.getAttribute('data-theme') || 'light'));
    s.setAttribute('data-lang', giscusEl.dataset.lang || 'en');
    s.setAttribute('data-loading', 'lazy');
    giscusEl.appendChild(s);
  }
})();
