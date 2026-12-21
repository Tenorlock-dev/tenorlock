// Illustrative wallet check for the TENORLOCK coming soon page.
// Synthetic figures only. Exact integer cents (BigInt). No network, storage or third-party code.
// Without JavaScript the page shows the same example fixed at $200.
'use strict'
;(function () {
  var root = document.getElementById('check')
  if (!root) return

  // Read the synthetic ledger from the page so the HTML stays the single source of figures.
  var cents = function (s) {
    var m = /^(−|-)?\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)\.([0-9]{2})$/.exec(String(s).trim())
    if (!m) throw new Error('bad ledger amount: ' + s)
    var v = BigInt(m[2].replace(/,/g, '')) * 100n + BigInt(m[3])
    return m[1] ? -v : v
  }
  var balance = cents(root.getAttribute('data-balance'))
  var available = cents(root.getAttribute('data-available'))
  var deductions = root.getAttribute('data-deductions').split(' ').map(function (d) { return cents('$' + d) })
  var total = deductions.reduce(function (a, b) { return a + b }, 0n)
  if (balance - total !== available) throw new Error('ledger does not add up')

  var money = function (v) {
    var neg = v < 0n
    var a = neg ? -v : v
    var whole = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    // Whole dollars show no cents ($50); anything else shows both places ($0.01).
    var c = a % 100n
    return (neg ? '−' : '') + '$' + whole + (c === 0n ? '' : '.' + c.toString().padStart(2, '0'))
  }

  // Accepts 200, 200.5, 200.50, $1,000 or 1000.00. At most two decimal places.
  var parse = function (raw) {
    var s = String(raw).trim().replace(/^\$\s*/, '')
    if (!/^(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,9})(?:\.[0-9]{1,2})?$/.test(s)) return null
    var parts = s.replace(/,/g, '').split('.')
    return BigInt(parts[0]) * 100n + BigInt((parts[1] || '').padEnd(2, '0'))
  }

  var input = root.querySelector('#amount')
  var result = root.querySelector('[data-result]')
  var proposed = root.querySelector('[data-proposed]')
  var verdict = root.querySelector('[data-verdict]')
  var buttons = root.querySelectorAll('[data-amount]')

  var say = function (state, label, rest) {
    result.setAttribute('data-state', state)
    verdict.textContent = ''
    var b = document.createElement('b')
    b.textContent = label
    verdict.append(b, ' ' + rest)
  }

  var render = function () {
    var raw = input.value
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', String(parse(buttons[i].getAttribute('data-amount')) === parse(raw) && parse(raw) !== null))
    }
    var v = parse(raw)
    if (v === null) {
      proposed.textContent = 'Proposed: not a valid amount'
      return say('invalid', 'Check the amount.', 'Use dollars with up to two decimal places, like 200 or 49.99.')
    }
    if (v === 0n) {
      proposed.textContent = 'Proposed: $0'
      return say('invalid', 'Enter an amount above zero.', '')
    }
    proposed.textContent = 'Proposed: ' + money(v)
    var left = available - v
    if (left > 0n) return say('fits', 'Fits.', money(left) + ' left to commit.')
    if (left === 0n) return say('exact', 'Fits exactly.', 'Nothing left to commit.')
    // Above the balance itself the balance says no too, so "the balance says yes" would be wrong.
    if (v > balance) return say('over', money(-left) + ' short.', 'That is more than the whole balance.')
    return say('short', money(-left) + ' short.', 'The balance says yes. The commitments say no.')
  }

  input.addEventListener('input', render)
  for (var i = 0; i < buttons.length; i++) {
    buttons[i].addEventListener('click', function (e) {
      input.value = e.currentTarget.getAttribute('data-amount')
      render()
    })
  }
  root.querySelector('[data-controls]').hidden = false
  render()
})()
