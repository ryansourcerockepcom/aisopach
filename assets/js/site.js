/* aisopach.com — the only script on the page.
   1. mobile nav toggle
   2. the access form: POSTs JSON to its data-endpoint (services/lambdas/api/src/access.rs),
      which emails it to us. It never opens the visitor's own mail app.
   3. motion: parallax backgrounds, scroll reveals, count-up numerals.
      Transform/opacity only, one rAF loop, and all of it steps aside for
      prefers-reduced-motion. */
(function () {
  "use strict";

  var toggle = document.querySelector(".nav-toggle");
  var nav = document.getElementById("site-nav");
  if (toggle && nav) {
    toggle.addEventListener("click", function () {
      var open = nav.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    nav.addEventListener("click", function (e) {
      if (e.target.tagName === "A") { nav.classList.remove("open"); }
    });
  }

  /* ---- access form ---- */
  var form = document.querySelector("form.access");
  if (form) {
    var msg = form.querySelector(".form-msg");
    var fallback = form.getAttribute("data-fallback-email") || "access@aisopach.com";

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!form.reportValidity()) { return; }
      var data = {};
      new FormData(form).forEach(function (v, k) { data[k] = v; });
      if (msg) { msg.textContent = ""; }

      var btn = form.querySelector("button[type=submit]");
      if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
      fetch(form.getAttribute("data-endpoint"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      }).then(function (r) {
        if (!r.ok) { throw new Error("HTTP " + r.status); }
        form.reset();
        if (msg) { msg.textContent = "Received. We aim to reply within 48 hours."; }
      }).catch(function () {
        if (msg) {
          msg.textContent = "That didn't go through. Email " + fallback + " and we'll pick it up from there.";
        }
      }).then(function () {
        if (btn) { btn.disabled = false; btn.textContent = "Request access"; }
      });
    });
  }

  /* ---- product tour: one screen and caption at a time ----
     Steps are buttons. Without motion (or on narrow screens) a click just picks
     the step; with the pinned scene, a click scrolls to that step's place. */
  var tour = document.getElementById("tour-scene");
  var tourSet = null, tourPinned = function () { return false; };
  if (tour) {
    var tSteps = tour.querySelectorAll(".tour-step");
    var tImgs = tour.querySelectorAll(".tour-img");
    var tCaps = tour.querySelectorAll(".tour-cap");
    var tUrl = tour.querySelector(".tour-url");
    var tCur = -1;
    tourSet = function (n) {
      if (n === tCur) { return; }
      tCur = n;
      for (var a = 0; a < tSteps.length; a++) {
        tSteps[a].classList.toggle("active", a === n);
        tSteps[a].setAttribute("aria-current", a === n ? "step" : "false");
      }
      for (var b2 = 0; b2 < tImgs.length; b2++) { tImgs[b2].classList.toggle("active", b2 === n); }
      for (var c = 0; c < tCaps.length; c++) { tCaps[c].classList.toggle("active", c === n); }
      if (tUrl && tImgs[n]) { tUrl.textContent = tImgs[n].getAttribute("data-url") || "app.aisopach.com"; }
      // load the next screen early so the swap never shows an empty frame
      if (tImgs[n + 1]) { tImgs[n + 1].loading = "eager"; }
    };
    tourSet(0);
    [].forEach.call(tSteps, function (btn, i) {
      btn.addEventListener("click", function () {
        if (tourPinned()) {
          var sticky2 = tour.querySelector(".tour-sticky");
          var travel2 = tour.offsetHeight - sticky2.offsetHeight;
          var y = tour.getBoundingClientRect().top + window.pageYOffset - 78 + travel2 * ((i + 0.5) / tSteps.length);
          window.scrollTo({ top: y, behavior: "smooth" });
        } else {
          tourSet(i);
        }
      });
    });
  }

  /* ---- the logo's module dots ----
     Pointing at a dot, or focusing it, opens its card; the key under the logo
     opens the same cards. Dots, key and cards are links to the module's section.
     On a touch screen the first tap opens the card and the next one follows the
     link. A short delay on leaving gives the pointer time to reach the card. */
  var mark = document.getElementById("modules");
  if (mark) {
    var mods = [].slice.call(mark.querySelectorAll(".mod"));
    var keys = [].slice.call(mark.querySelectorAll(".mm-key a"));
    var openMod = null, leaving = 0;
    var showMod = function (name) {
      clearTimeout(leaving);
      openMod = name;
      mods.forEach(function (m) {
        var on = m.getAttribute("data-mod") === name;
        m.classList.toggle("open", on);
      });
      keys.forEach(function (k) { k.classList.toggle("on", k.getAttribute("data-for") === name); });
    };
    var hideSoon = function () {
      clearTimeout(leaving);
      leaving = setTimeout(function () { showMod(null); }, 260);
    };
    var wire = function (el, trigger, name) {
      var byTouch = false;
      trigger.addEventListener("pointerdown", function (e) { byTouch = e.pointerType === "touch"; });
      el.addEventListener("pointerenter", function (e) { if (e.pointerType !== "touch") { showMod(name); } });
      el.addEventListener("pointerleave", function (e) { if (e.pointerType !== "touch") { hideSoon(); } });
      trigger.addEventListener("click", function (e) {
        if (byTouch && openMod !== name) { e.preventDefault(); showMod(name); } else { showMod(null); }
        byTouch = false;
      });
    };
    mods.forEach(function (m) { wire(m, m.querySelector(".mod-dot"), m.getAttribute("data-mod")); });
    keys.forEach(function (k) { wire(k, k, k.getAttribute("data-for")); });
    mods.forEach(function (m) {
      m.querySelector(".mod-pop a").addEventListener("click", function () { showMod(null); });
      m.querySelector(".mod-dot").addEventListener("focus", function (e) {
        if (e.target.matches(":focus-visible")) { showMod(m.getAttribute("data-mod")); }
      });
    });
    mark.addEventListener("focusout", function (e) {
      if (e.relatedTarget && !mark.contains(e.relatedTarget)) { showMod(null); }
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && openMod) { showMod(null); } });
    document.addEventListener("pointerdown", function (e) { if (openMod && !mark.contains(e.target)) { showMod(null); } });
  }

  /* ---- motion ---- */
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // The background video loops, so it has a pause button; it never starts when less motion is asked for.
  var video = document.querySelector(".bg-video");
  var pause = document.querySelector(".bg-toggle");
  if (video && reduce) { video.autoplay = false; video.pause(); }
  else if (video && pause) {
    pause.hidden = false;
    pause.addEventListener("click", function () {
      var stop = !video.paused;
      // autoplay off as well, or the browser may start it again on the next scroll into view
      video.autoplay = !stop;
      if (stop) { video.pause(); } else { video.play(); }
      pause.textContent = stop ? "Play background video" : "Pause background video";
    });
  }

  document.documentElement.classList.add(reduce ? "motion-off" : "motion-on");
  if (reduce) { return; }

  // Parallax: each [data-parallax] moves against scroll by its factor, measured
  // from its parent's centre so the layer is at rest when the section is centred.
  var layers = [].slice.call(document.querySelectorAll("[data-parallax]")).map(function (el) {
    return { el: el, speed: parseFloat(el.getAttribute("data-parallax")) || 0.3, parent: el.parentElement };
  });
  var ticking = false, trail = 0;
  function frame() {
    ticking = false;
    clearTimeout(trail);
    var vh = window.innerHeight;
    for (var i = 0; i < layers.length; i++) {
      var L = layers[i];
      if (L.custom) { L.custom(); continue; }
      var r = L.parent.getBoundingClientRect();
      if (r.bottom < -vh || r.top > vh * 2) { continue; }
      var centre = r.top + r.height / 2 - vh / 2;
      L.el.style.transform = "translate3d(0," + (-centre * L.speed).toFixed(1) + "px,0)";
    }
  }
  function onScroll() {
    if (!ticking) { ticking = true; requestAnimationFrame(frame); }
    // trailing call so the resting position is always applied, even if a
    // frame is dropped while the tab is busy or not drawing
    clearTimeout(trail);
    trail = setTimeout(frame, 80);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);

  // Pipeline scene: while the strip is pinned, scroll progress picks the active
  // step and fills the progress line. Below 761px the CSS makes it a static
  // list and the scene has no extra travel, so this just selects step one.
  var scene = document.getElementById("pipeline");
  if (scene) {
    var sticky = scene.querySelector(".pipe-sticky");
    var cells = scene.querySelectorAll(".pipe > div");
    var caps = scene.querySelectorAll(".pipe-cap");
    var bar = scene.querySelector(".pipe-progress i");
    var current = -1;
    var setStep = function (n) {
      if (n === current) { return; }
      current = n;
      for (var k = 0; k < cells.length; k++) { cells[k].classList.toggle("active", k === n); }
      for (var m = 0; m < caps.length; m++) { caps[m].classList.toggle("active", m === n); }
    };
    layers.push({ custom: function () {
      var travel = scene.offsetHeight - sticky.offsetHeight;
      if (travel <= 0) { setStep(0); return; }
      var p = Math.min(Math.max((78 - scene.getBoundingClientRect().top) / travel, 0), 1);
      if (bar) { bar.style.width = (p * 100).toFixed(1) + "%"; }
      setStep(Math.min(cells.length - 1, Math.floor(p * cells.length)));
    } });
  }

  // Reveal: .reveal elements fade and rise once when they enter the viewport.
  // Siblings inside a .stagger container are delayed in order.
  var reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && reveals.length) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) { return; }
        var el = en.target;
        var group = el.parentElement.classList.contains("stagger") ? el.parentElement : null;
        if (group) {
          var idx = [].indexOf.call(group.children, el);
          el.style.transitionDelay = Math.min(idx * 90, 450) + "ms";
        }
        el.classList.add("in");
        io.unobserve(el);
      });
    }, { rootMargin: "0px 0px -10% 0px", threshold: 0.15 });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add("in"); });
  }

  // Count-up: every .stat .num whose text starts with a number counts from zero
  // the first time it is seen. Decimals and a leading $ are preserved.
  var nums = [].slice.call(document.querySelectorAll(".stat .num")).filter(function (el) {
    return el.firstChild && el.firstChild.nodeType === 3 && /^\s*\$?\d/.test(el.firstChild.nodeValue);
  });
  function countUp(el) {
    var node = el.firstChild;
    var raw = node.nodeValue.trim();
    var prefix = raw.charAt(0) === "$" ? "$" : "";
    var target = parseFloat(raw.replace(/[^0-9.]/g, ""));
    var decimals = (raw.split(".")[1] || "").length;
    var start = null, dur = 1400;
    function step(t) {
      if (start === null) { start = t; }
      var p = Math.min((t - start) / dur, 1);
      var e = 1 - Math.pow(1 - p, 3);
      node.nodeValue = prefix + (target * e).toFixed(decimals);
      if (p < 1) { requestAnimationFrame(step); } else { node.nodeValue = raw; }
    }
    requestAnimationFrame(step);
  }
  if ("IntersectionObserver" in window && nums.length) {
    var io2 = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { countUp(en.target); io2.unobserve(en.target); }
      });
    }, { threshold: 0.6 });
    nums.forEach(function (el) { io2.observe(el); });
  }

  // Thin progress line across the top of the window.
  var meter = document.querySelector(".scroll-meter i");
  if (meter) {
    layers.push({ custom: function () {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      meter.style.transform = "scaleX(" + (max > 0 ? Math.min(window.pageYOffset / max, 1) : 0).toFixed(4) + ")";
    } });
  }

  // Hero screenshot: starts tipped back and lies flat as it scrolls into view.
  var stage = document.getElementById("hero-stage");
  var heroShot = stage && stage.querySelector(".shot-hero");
  if (heroShot) {
    layers.push({ custom: function () {
      var vh2 = window.innerHeight;
      var top = stage.getBoundingClientRect().top;
      var p2 = Math.min(Math.max(1 - (top - 80) / (vh2 * 0.62), 0), 1);
      heroShot.style.setProperty("--tilt", (16 * (1 - p2)).toFixed(2) + "deg");
      heroShot.style.setProperty("--sc", (0.93 + 0.07 * p2).toFixed(4));
    } });
  }

  // Product tour: pinned on wide screens; scroll progress picks the screen.
  if (tour && tourSet) {
    var tSticky = tour.querySelector(".tour-sticky");
    var tBar = tour.querySelector(".tour-progress i");
    var tCount = tour.querySelectorAll(".tour-step").length;
    tourPinned = function () { return tour.offsetHeight - tSticky.offsetHeight > 40; };
    layers.push({ custom: function () {
      var travel = tour.offsetHeight - tSticky.offsetHeight;
      if (travel <= 40) { return; }
      var r = tour.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) { return; }
      var p = Math.min(Math.max((78 - r.top) / travel, 0), 1);
      if (tBar) { tBar.style.width = (p * 100).toFixed(1) + "%"; }
      tourSet(Math.min(tCount - 1, Math.floor(p * tCount)));
    } });
  }

  // the scene registers after the listeners, so the first frame runs last
  frame();
})();
