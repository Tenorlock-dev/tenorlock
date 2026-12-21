// One-time entrances for the TENORLOCK coming soon page, matching the homepage (site/pages/index.astro).
// The animations themselves live in site.css inside @media (prefers-reduced-motion: no-preference), so
// reduced motion and no JavaScript both show the finished page. This script only holds sections that
// start below the fold at their first frame until they are half in view; a visitor who jumps past one
// gets its end state. Each plays at most once per visit. No network, storage or third-party code.
'use strict'
;(function () {
  if (!('IntersectionObserver' in window)) return
  var els = document.querySelectorAll('.wallet, .example, .tiles li, .pics li, .chat')
  for (var i = 0; i < els.length; i++) hold(els[i])

  function hold (el) {
    if (el.getBoundingClientRect().top <= window.innerHeight * 0.8) return
    el.classList.add('wait')
    var io = new window.IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) { el.classList.remove('wait'); done() }
    }, { threshold: 0.35 })
    // A jump straight past (a link, a fast fling) never intersects, so a passive scroll check catches it.
    var past = function () {
      if (el.getBoundingClientRect().bottom >= 0) return
      el.classList.remove('wait')
      if (el.getAnimations) el.getAnimations({ subtree: true }).forEach(function (a) { a.finish() })
      done()
    }
    var done = function () { io.disconnect(); window.removeEventListener('scroll', past) }
    io.observe(el)
    window.addEventListener('scroll', past, { passive: true })
  }
})()
