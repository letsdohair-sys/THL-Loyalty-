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

  // ---- Landing entrance (home page only) ----
  // The reveal plays on its own the moment the page loads — no click
  // required. Sound tries to play automatically too, but this is a hard
  // browser rule, not a choice: unmuted audio is blocked before any click
  // has happened anywhere on the page, on a first visit in most browsers.
  // When that happens the attempt just fails quietly and the small sound
  // toggle stays there for anyone who wants to turn it on themselves.
  const landing = document.querySelector('.landing');
  if (landing) {
    const sig      = document.getElementById('thlSound');
    const skipBtn  = landing.querySelector('.landing__skip');
    const soundBtn = landing.querySelector('.landing__sound');

    let muted = localStorage.getItem('thl-muted') === '1';
    const paintSound = () => soundBtn && soundBtn.classList.toggle('is-muted', muted);
    paintSound();

    function play(el, vol) {
      if (muted || !el) return;
      try {
        el.currentTime = 0;
        el.volume = vol;
        el.play().catch(() => {});   // blocked before any click on this page — expected, not an error
      } catch (err) {}
    }

    const skip = () => {
      if (sig) sig.pause();
      landing.classList.add('is-started', 'is-skipped');
    };

    if (soundBtn) {
      soundBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        muted = !muted;
        localStorage.setItem('thl-muted', muted ? '1' : '0');
        paintSound();
        // This click is itself a valid gesture — use it to start the sound
        // if it was blocked on load and the visitor just turned it on.
        if (!muted) play(sig, 0.75);
      });
    }

    const alreadySeen  = sessionStorage.getItem('thl-intro-seen');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (alreadySeen || reduceMotion) {
      skip();   // returning visitors, or anyone who's asked for less motion, see it settled
    } else {
      play(sig, 0.75);                       // attempt immediately, no gesture required from here
      landing.classList.add('is-started');   // the visual reveal always plays, regardless of audio
    }

    if (skipBtn) skipBtn.addEventListener('click', skip);

    sessionStorage.setItem('thl-intro-seen', '1');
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
