// HocNhanhTN — Scroll scenes, quiet motion layer & chapter-aware navigation
// Built on tasteskill Stage (assets/scenes/stage.js + references/motion.md).
(() => {
  'use strict';

  const html = document.documentElement;
  const isNotHome = () =>
    html.classList.contains('hntn-not-home-route') ||
    html.classList.contains('hntn-is-auth-route') ||
    document.body.classList.contains('minimal-mode') ||
    (() => {
      const app = document.getElementById('mainAppContainer');
      const auth = document.getElementById('authContainer');
      const admin = document.getElementById('adminContainer');
      const nav = document.getElementById('azotaNavbar');
      const legalModal = document.getElementById('legalInfoModal');
      const isDisplayed = (el) => {
        if (!el || !el.style) return false;
        const d = el.style.display;
        return d === 'block' || d === 'flex' || d === 'grid';
      };
      const authOpen = !!(
        auth &&
        !auth.classList.contains('hidden') &&
        auth.style.display !== 'none' &&
        (auth.classList.contains('page-mode') || auth.classList.contains('modal-mode'))
      );
      return (
        isDisplayed(app) ||
        isDisplayed(admin) ||
        isDisplayed(nav) ||
        isDisplayed(legalModal) ||
        authOpen
      );
    })();

  // If this load is not the public homepage, force scenes to rest and never start Lenis.
  if (html.classList.contains('hntn-not-home-route')) {
    document.querySelectorAll('.scene').forEach((s) => s.classList.add('is-rest'));
    return;
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // =========================================================================
  // 1. SCROLL SCENES (GSAP ScrollTrigger via Stage.scene)
  // =========================================================================
  const PIPELINE_STEPS = [
    {
      count: 'Bước 1 trên 3',
      caption: 'Mẫu đề Word chuẩn hóa với ký hiệu đáp án rõ ràng, hỗ trợ MathType và công thức LaTeX.',
    },
    {
      count: 'Bước 2 trên 3',
      caption: 'Trình biên tập kép tự động bóc tách 3 phần GDPT 2018, rà soát lỗi và hiển thị xem trước tức thì.',
    },
    {
      count: 'Bước 3 trên 3',
      caption: 'Phòng thi trực tuyến sẵn sàng cho học sinh với đồng hồ đếm ngược, bảng câu hỏi và chống gian lận.',
    },
  ];

  const EXAM_BEATS = [
    {
      count: 'Phòng thi trực tuyến · 1 trên 2',
      caption: 'Giao diện làm bài trực quan trên mọi thiết bị, hiển thị sắc nét công thức toán học và bảng câu hỏi.',
    },
    {
      count: 'Chấm điểm & lời giải tức thì · 2 trên 2',
      caption: 'Tự động chấm điểm ngay khi nộp bài, lọc nhanh câu đúng sai và hiển thị lời giải chi tiết từng câu.',
    },
  ];

  if (window.Scenes && window.Stage) {
    window.Scenes['pipeline-flow'] = (root, opts = {}) =>
      window.Stage.scene(root, {
        hold: opts.hold ?? 2.2,
        scrub: true,
        phone: 'rest',
        beats: 3,
        build(tl, { q }) {
          const shots = q('[data-pipeline-shot]');
          const steps = q('[data-pipeline-step]');
          const bar = root.querySelector('.hntn-pipeline-progress-fill');
          const countEl = root.querySelector('.scene-step-count');
          const captionEl = root.querySelector('.hntn-pipeline-caption');

          if (shots[1]) {
            const img1 = shots[1].querySelector('img');
            tl.fromTo(
              shots[1],
              { clipPath: 'inset(100% 0% 0% 0%)' },
              { clipPath: 'inset(0% 0% 0% 0%)', duration: 0.28 },
              0.28
            );
            if (img1) {
              tl.fromTo(img1, { scale: 1.05 }, { scale: 1, duration: 0.28 }, 0.28);
            }
          }

          if (shots[2]) {
            const img2 = shots[2].querySelector('img');
            tl.fromTo(
              shots[2],
              { clipPath: 'inset(100% 0% 0% 0%)' },
              { clipPath: 'inset(0% 0% 0% 0%)', duration: 0.28 },
              0.62
            );
            if (img2) {
              tl.fromTo(img2, { scale: 1.05 }, { scale: 1, duration: 0.28 }, 0.62);
            }
          }

          if (bar) {
            tl.fromTo(bar, { scaleX: 0.333 }, { scaleX: 1, duration: 0.94 }, 0.03);
          }

          let lastBeat = -1;
          const syncBeat = (p) => {
            const beat = p < 0.33 ? 0 : p < 0.66 ? 1 : 2;
            if (beat === lastBeat) return;
            lastBeat = beat;
            root.dataset.beat = String(beat);
            steps.forEach((el, idx) => {
              el.classList.toggle('is-active', idx === beat);
              el.setAttribute('aria-current', idx === beat ? 'step' : 'false');
            });
            const meta = PIPELINE_STEPS[beat] || PIPELINE_STEPS[0];
            if (countEl) countEl.textContent = meta.count;
            if (captionEl) captionEl.textContent = meta.caption;
          };

          tl.eventCallback('onUpdate', () => syncBeat(tl.progress()));
          syncBeat(0);
        },
        rest({ q }) {
          q('[data-pipeline-shot]').forEach((el) => {
            el.style.clipPath = '';
            const img = el.querySelector('img');
            if (img) img.style.transform = '';
          });
          q('[data-pipeline-step]').forEach((el, idx) => {
            el.classList.toggle('is-active', idx === 0);
          });
        },
      });

    window.Scenes['exam-reveal'] = (root, opts = {}) =>
      window.Stage.scene(root, {
        hold: opts.hold ?? 1.5,
        scrub: true,
        phone: 'rest',
        beats: 2,
        build(tl, { q }) {
          const shots = q('[data-exam-shot]');
          const countEl = root.querySelector('.hntn-exam-count');
          const captionEl = root.querySelector('.hntn-exam-caption');

          if (shots[0]) {
            const img0 = shots[0].querySelector('img');
            tl.fromTo(
              shots[0],
              { clipPath: 'inset(4% 6% 4% 6%)' },
              { clipPath: 'inset(0% 0% 0% 0%)', duration: 0.42 },
              0.02
            );
            if (img0) {
              tl.fromTo(img0, { scale: 1.06 }, { scale: 1, duration: 0.42 }, 0.02);
            }
          }

          if (shots[1]) {
            const img1 = shots[1].querySelector('img');
            tl.fromTo(
              shots[1],
              { clipPath: 'inset(100% 0% 0% 0%)' },
              { clipPath: 'inset(0% 0% 0% 0%)', duration: 0.42 },
              0.5
            );
            if (img1) {
              tl.fromTo(img1, { scale: 1.04 }, { scale: 1, duration: 0.42 }, 0.5);
            }
          }

          let lastBeat = -1;
          const syncBeat = (p) => {
            const beat = p < 0.5 ? 0 : 1;
            if (beat === lastBeat) return;
            lastBeat = beat;
            root.dataset.beat = String(beat);
            const meta = EXAM_BEATS[beat] || EXAM_BEATS[0];
            if (countEl) countEl.textContent = meta.count;
            if (captionEl) captionEl.textContent = meta.caption;
          };

          tl.eventCallback('onUpdate', () => syncBeat(tl.progress()));
          syncBeat(0);
        },
        rest({ q }) {
          q('[data-exam-shot]').forEach((el) => {
            el.style.clipPath = '';
            const img = el.querySelector('img');
            if (img) img.style.transform = '';
          });
        },
      });
  }

  // Click step buttons in pipeline scene to scroll to that beat
  document.querySelectorAll('#quy-trinh [data-pipeline-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const root = document.getElementById('quy-trinh');
      if (!root) return;
      const idx = Number(btn.getAttribute('data-pipeline-step') || '0');
      if (!root.classList.contains('is-live')) return;
      const rect = root.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      const span = Math.max(0, root.offsetHeight - window.innerHeight);
      const frac = idx === 0 ? 0.05 : idx === 1 ? 0.48 : 0.92;
      const y = Math.round(top + span * frac);
      if (window.Stage && window.Stage.lenis) {
        window.Stage.lenis.scrollTo(y);
      } else {
        window.scrollTo({ top: y, behavior: reduced ? 'auto' : 'smooth' });
      }
    });
  });

  // =========================================================================
  // 2. QUIET MOTION LAYER (Rolling figures, Lines rise, Reveals, Ink fill)
  // =========================================================================
  const initRollingFigures = () => {
    const els = [...document.querySelectorAll('[data-roll]')];
    if (!els.length) return;

    const specs = els.map((el) => {
      const target = el.textContent.trim();
      const match = target.match(/^(.*?)(\d+)(.*)$/);
      return {
        el,
        target,
        prefix: match ? match[1] : '',
        num: match ? parseInt(match[2], 10) : null,
        suffix: match ? match[3] : '',
      };
    });

    if (reduced || !('IntersectionObserver' in window)) {
      els.forEach((el) => el.classList.add('is-in'));
      return;
    }

    const animate = (spec) => {
      const { el, target, prefix, num, suffix } = spec;
      el.classList.add('is-in');
      if (num === null || num === 0) {
        el.textContent = target;
        return;
      }
      const duration = 900;
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const current = Math.round(num * eased);
        el.textContent = `${prefix}${current}${suffix}`;
        if (t < 1) requestAnimationFrame(step);
        else el.textContent = target;
      };
      requestAnimationFrame(step);
    };

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          const spec = specs.find((s) => s.el === e.target);
          if (spec) animate(spec);
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.05 }
    );
    els.forEach((el) => io.observe(el));
  };

  const initLinesOnScroll = () => {
    const els = [...document.querySelectorAll('[data-lines]')];
    if (!els.length || !('IntersectionObserver' in window) || reduced) return;

    const restore = (el) => {
      if (el.dataset.text) el.textContent = el.dataset.text;
      el.classList.remove('is-split', 'is-in');
    };

    const split = (el) => {
      const text = el.textContent.trim().replace(/\s+/g, ' ');
      if (!text) return;
      el.dataset.text = text;
      el.textContent = '';
      const words = text.split(' ').map((word) => {
        const s = document.createElement('span');
        s.style.display = 'inline-block';
        s.textContent = word;
        el.append(s, ' ');
        return s;
      });
      const lines = [];
      for (const w of words) {
        const last = lines.at(-1);
        if (last && Math.abs(last.top - w.offsetTop) < 5) last.words.push(w.textContent);
        else lines.push({ top: w.offsetTop, words: [w.textContent] });
      }
      el.textContent = '';
      lines.forEach((line, i) => {
        const mask = document.createElement('span');
        const inner = document.createElement('span');
        mask.className = 'line';
        inner.style.setProperty('--i', String(i));
        inner.textContent = line.words.join(' ');
        mask.append(inner);
        el.append(mask, ' ');
      });
      el.classList.add('is-split');
    };

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          e.target.classList.add('is-in');
          const lastInner = e.target.querySelector('.line:last-of-type > span');
          if (lastInner) {
            lastInner.addEventListener('transitionend', () => restore(e.target), { once: true });
            setTimeout(() => {
              if (e.target.classList.contains('is-split')) restore(e.target);
            }, 1300);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.05 }
    );

    const start = () => {
      els.forEach((el) => {
        split(el);
        io.observe(el);
      });
    };

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(start).catch(start);
    } else {
      start();
    }

    let width = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      els.filter((el) => el.matches('.is-split:not(.is-in)')).forEach((el) => {
        io.unobserve(el);
        restore(el);
      });
    });
  };

  const initReveals = () => {
    const els = [...document.querySelectorAll('[data-reveal]')];
    if (!els.length) return;
    if (reduced || !('IntersectionObserver' in window)) {
      els.forEach((el) => el.classList.add('is-in'));
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('is-in');
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.05 }
    );

    els.forEach((el) => io.observe(el));

    // Ensure elements already above or inside the viewport on fast scroll jumps reveal cleanly
    const sweepVisible = () => {
      const vh = window.innerHeight || 900;
      els.forEach((el) => {
        if (el.classList.contains('is-in')) return;
        const r = el.getBoundingClientRect();
        if (r.top < vh * 0.95) {
          el.classList.add('is-in');
          io.unobserve(el);
        }
      });
    };
    window.addEventListener('scroll', sweepVisible, { passive: true });
    sweepVisible();
  };

  const initInkFill = () => {
    if (!CSS.supports('animation-timeline: view()') || reduced) return;
    document.querySelectorAll('[data-fill]').forEach((el) => {
      const words = el.textContent.trim().split(/\s+/);
      el.textContent = '';
      words.forEach((word, i) => {
        const s = document.createElement('span');
        s.textContent = word;
        el.append(s, i < words.length - 1 ? ' ' : '');
      });
      el.classList.add('is-filling');
    });
  };

  // =========================================================================
  // 3. CHAPTER-AWARE HEADER INK
  // =========================================================================
  const initChapterHeader = () => {
    const header = document.getElementById('publicHeader');
    if (!header) return;
    const chapters = [...document.querySelectorAll('[data-chapter]')];
    if (!chapters.length) return;

    let raf = 0;
    const update = () => {
      raf = 0;
      if (isNotHome()) return;
      const probeY = Math.min(48, (header.offsetHeight || 72) * 0.65);
      let activeTheme = 'light';
      for (const ch of chapters) {
        const r = ch.getBoundingClientRect();
        if (r.top <= probeY && r.bottom >= probeY) {
          activeTheme = ch.getAttribute('data-chapter') || 'light';
          break;
        }
      }
      if (header.getAttribute('data-nav-theme') !== activeTheme) {
        header.setAttribute('data-nav-theme', activeTheme);
      }
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };

    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    update();
  };

  // =========================================================================
  // 4. GDPT 2018 FORMAT SPECIMEN SWITCHER
  // =========================================================================
  const FORMAT_DATA = {
    mc: {
      img: '/images/huong-dan/huong-dan-trac-nghiem-bon-lua-chon.png',
      alt: 'Giao diện đề thi Phần I trắc nghiệm nhiều lựa chọn 4 phương án A B C D trên HocNhanhTN Studio',
      title: 'Phần I · Trắc nghiệm nhiều lựa chọn',
      rule1Label: 'Cấu trúc câu hỏi',
      rule1Value: '4 phương án A, B, C, D với duy nhất 1 đáp án đúng.',
      rule2Label: 'Chấm điểm & đảo đề',
      rule2Value: '0.25 điểm mỗi câu, tự động xáo trộn thứ tự câu và đáp án.',
    },
    tf: {
      img: '/images/huong-dan/huong-dan-trac-nghiem-dung-sai.png',
      alt: 'Giao diện đề thi Phần II trắc nghiệm đúng sai 4 ý a b c d chuẩn GDPT 2018 trên HocNhanhTN Studio',
      title: 'Phần II · Trắc nghiệm đúng / sai',
      rule1Label: 'Cấu trúc 4 mệnh đề',
      rule1Value: 'Mỗi câu gồm 4 ý độc lập a, b, c, d chọn Đúng hoặc Sai.',
      rule2Label: 'Thang điểm lũy tiến Bộ GD&ĐT',
      rule2Value: '1 ý: 0.1đ · 2 ý: 0.25đ · 3 ý: 0.5đ · 4 ý: 1.0đ.',
    },
    sa: {
      img: '/images/huong-dan/huong-dan-trac-nghiem-tra-loi-ngan.png',
      alt: 'Giao diện đề thi Phần III trắc nghiệm trả lời ngắn tự điền giá trị số trên HocNhanhTN Studio',
      title: 'Phần III · Trắc nghiệm trả lời ngắn',
      rule1Label: 'Định dạng đáp án',
      rule1Value: 'Thí sinh tự tính toán và điền số nguyên, số thập phân hoặc phân số.',
      rule2Label: 'Khớp số thông minh',
      rule2Value: 'Tự động chuẩn hóa dấu chấm và dấu phẩy thập phân (15.5 và 15,5).',
    },
  };

  const initFormatSwitcher = () => {
    const tabs = [...document.querySelectorAll('[data-format-tab]')];
    const imgEl = document.getElementById('hntnFormatImage');
    const titleEl = document.getElementById('hntnFormatTitle');
    const r1LabelEl = document.getElementById('hntnFormatRule1Label');
    const r1ValEl = document.getElementById('hntnFormatRule1Val');
    const r2LabelEl = document.getElementById('hntnFormatRule2Label');
    const r2ValEl = document.getElementById('hntnFormatRule2Val');
    if (!tabs.length || !imgEl) return;

    const activate = (key) => {
      const data = FORMAT_DATA[key];
      if (!data) return;
      tabs.forEach((btn) => {
        const active = btn.getAttribute('data-format-tab') === key;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      imgEl.classList.add('is-swapping');
      const apply = () => {
        imgEl.src = data.img;
        imgEl.alt = data.alt;
        if (titleEl) titleEl.textContent = data.title;
        if (r1LabelEl) r1LabelEl.textContent = data.rule1Label;
        if (r1ValEl) r1ValEl.textContent = data.rule1Value;
        if (r2LabelEl) r2LabelEl.textContent = data.rule2Label;
        if (r2ValEl) r2ValEl.textContent = data.rule2Value;
        requestAnimationFrame(() => imgEl.classList.remove('is-swapping'));
      };
      if (reduced) apply();
      else setTimeout(apply, 140);
    };

    tabs.forEach((btn) => {
      btn.addEventListener('click', () => activate(btn.getAttribute('data-format-tab')));
    });
  };

  // =========================================================================
  // 5. CTA MODE SWITCHER (Học sinh / Giáo viên)
  // =========================================================================
  const initCtaSwitcher = () => {
    const tabs = [...document.querySelectorAll('[data-cta-mode]')];
    const studentPane = document.getElementById('ctaStudentPane');
    const teacherPane = document.getElementById('ctaTeacherPane');
    const ctaForm = document.getElementById('ctaQuizJoinForm');
    const ctaInput = document.getElementById('ctaQuizCodeInput');

    if (tabs.length && studentPane && teacherPane) {
      tabs.forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.getAttribute('data-cta-mode');
          tabs.forEach((b) => {
            const on = b === btn;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
          });
          studentPane.hidden = mode !== 'student';
          teacherPane.hidden = mode !== 'teacher';
        });
      });
    }

    if (ctaForm && ctaInput) {
      ctaForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = ctaInput.value.trim();
        if (!raw) {
          if (typeof window.startDemoQuiz === 'function') window.startDemoQuiz();
          return;
        }
        const heroInput = document.getElementById('heroQuizCodeInput');
        if (heroInput) heroInput.value = raw;
        if (typeof window.joinQuizByCode === 'function') {
          window.joinQuizByCode();
        } else {
          window.location.href = '/?id=' + encodeURIComponent(raw);
        }
      });
    }
  };

  // =========================================================================
  // 6. ANCHOR NAVIGATION & LIFECYCLE GUARD (App / Auth / Quiz switches)
  // =========================================================================
  const initAnchors = () => {
    document.querySelectorAll('#publicHeader a[href^="#"], #mainLandingContent a[href^="#"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        const href = link.getAttribute('href');
        if (!href || href === '#') return;
        const target = document.querySelector(href);
        if (!target) return;
        e.preventDefault();
        if (window.Stage && window.Stage.lenis && !isNotHome()) {
          window.Stage.lenis.scrollTo(target, { offset: -72 });
        } else {
          target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
        }
      });
    });
  };

  const initAppSwitchObserver = () => {
    let wasApp = isNotHome();
    const syncAppState = (force = false) => {
      const nowApp = isNotHome();
      if (!force && nowApp === wasApp) return;
      wasApp = nowApp;
      if (nowApp) {
        if (window.Stage && typeof window.Stage.unsmooth === 'function') {
          window.Stage.unsmooth();
        }
        html.classList.remove('is-smooth', 'lenis', 'lenis-smooth', 'lenis-stopped', 'lenis-scrolling');
        if (window.ScrollTrigger) {
          window.ScrollTrigger.getAll().forEach((st) => st.disable(false));
        }
      } else {
        if (window.ScrollTrigger) {
          window.ScrollTrigger.getAll().forEach((st) => st.enable(false));
          window.ScrollTrigger.refresh();
        }
        if (!reduced && window.Stage && !window.Stage.touch && !isNotHome()) {
          window.Stage.smooth({ lerp: 0.12 });
          requestAnimationFrame(() => {
            if (window.Stage && window.Stage.lenis && !isNotHome()) {
              window.Stage.lenis.resize();
            }
          });
        }
      }
    };

    const obs = new MutationObserver(() => syncAppState(false));
    ['mainAppContainer', 'authContainer', 'adminContainer', 'azotaNavbar', 'legalInfoModal'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) obs.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
    });
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    if (window.Stage) {
      window.Stage.syncHomeScroll = () => syncAppState(true);
    }
    window.addEventListener('pageshow', () => syncAppState(true));
  };

  // =========================================================================
  // BOOT
  // =========================================================================
  const boot = () => {
    if (isNotHome()) {
      document.querySelectorAll('.scene').forEach((s) => s.classList.add('is-rest'));
      return;
    }
    initRollingFigures();
    initLinesOnScroll();
    initReveals();
    initInkFill();
    initChapterHeader();
    initFormatSwitcher();
    initCtaSwitcher();
    initAnchors();
    initAppSwitchObserver();

    if (reduced) {
      document.querySelectorAll('.scene').forEach((s) => s.classList.add('is-rest'));
      return;
    }

    if (window.Stage) {
      window.Stage.smooth({ lerp: 0.12 });
      window.Stage.init();
      window.Stage.ready();
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
