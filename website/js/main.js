// Nav scroll state + mobile toggle
document.addEventListener('DOMContentLoaded', () => {
  const nav = document.querySelector('.nav');
  const toggle = document.querySelector('.nav__toggle');
  const links = document.querySelector('.nav__links');

  if (nav) {
    const onScroll = () => nav.classList.toggle('is-scrolled', window.scrollY > 20);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  if (toggle && links) {
    toggle.addEventListener('click', () => links.classList.toggle('is-open'));
    links.querySelectorAll('a').forEach(a =>
      a.addEventListener('click', () => links.classList.remove('is-open'))
    );
  }

  // ---- Intro (home page only) ----
  const intro = document.querySelector('.intro');
  if (intro) {
    const sig = document.getElementById('thlSound');
    const soundBtn = intro.querySelector('.intro__sound');

    // Sound preference persists across pages/visits.
    let muted = localStorage.getItem('thl-muted') === '1';
    const paintSound = () => soundBtn && soundBtn.classList.toggle('is-muted', muted);
    paintSound();

    if (soundBtn) {
      soundBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        muted = !muted;
        localStorage.setItem('thl-muted', muted ? '1' : '0');
        paintSound();
        if (!muted) play(sig, 0.45);   // preview so they hear what they turned on
      });
    }

    function play(el, vol) {
      if (muted || !el) return;
      try {
        el.currentTime = 0;
        el.volume = vol;
        el.play().catch(() => {});   // browsers block audio without a gesture; fail quietly
      } catch (err) {}
    }

    const hide = () => {
      intro.classList.add('is-hidden');
      sessionStorage.setItem('thl-intro-seen', '1');
      document.body.style.overflow = '';
    };

    // The snip plays on the click that enters the site — browsers require a gesture.
    const enterSite = () => {
      play(sig, 0.75);
      setTimeout(hide, 620);   // let the first note land before the plate lifts
    };

    const alreadySeen = sessionStorage.getItem('thl-intro-seen');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (alreadySeen || reduceMotion) {
      intro.classList.add('is-hidden');
    } else {
      document.body.style.overflow = 'hidden';
      window.setTimeout(hide, 11000);   // long fallback; the visitor normally clicks
    }

    const enterBtn = intro.querySelector('.intro__enter');
    const skipBtn  = intro.querySelector('.intro__skip');
    if (enterBtn) enterBtn.addEventListener('click', enterSite);
    if (skipBtn)  skipBtn.addEventListener('click', hide);

    // Clicking anywhere on the plate also enters.
    intro.addEventListener('click', (e) => {
      if (e.target.closest('.intro__sound') || e.target.closest('.intro__skip')) return;
      enterSite();
    });
  }

  // ---- Scroll reveal ----
  const revealEls = document.querySelectorAll('.reveal');
  if (revealEls.length) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.15 });
    revealEls.forEach(el => io.observe(el));
  }
});
