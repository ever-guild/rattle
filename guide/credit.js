// Keep the chapter readable when the browser cannot run the module
(() => {
  const heading = document.querySelector('main h2')
  const wasm = document.currentScript?.dataset.wasm
  if (!heading || !wasm || document.querySelector('.credit-demo')) return

  const trap = () => {
    throw new Error('WebAssembly guest trapped')
  }
  let credit
  try {
    const bytes = Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0))
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
      rattle: { abort: trap, trap, remainder: (a, b) => a % b },
      ffi: { 'app::limit': (account) => (account === 7n ? 100n : 0n) }
    })
    credit = instance.exports.credit
  } catch {
    return
  }

  const demo = document.createElement('section')
  demo.className = 'credit-demo'
  demo.setAttribute('aria-labelledby', 'credit-title')
  demo.innerHTML = `
    <strong id="credit-title">Try a deposit</strong>
    <small id="credit-hint">Each run starts at 60 with a limit of 100</small>
    <dl>
      <div><dt>Balance</dt><dd>60</dd></div>
      <div><dt>Deposit</dt><dd id="credit-amount"></dd></div>
      <div><dt>Returned</dt><dd id="credit-returned"></dd></div>
    </dl>
    <label for="credit-slider">Change the deposit</label>
    <input id="credit-slider" type="range" min="1" max="80" value="50" aria-describedby="credit-hint">
    <div class="credit-actions">
      <button type="button" value="40">+40</button>
      <button type="button" value="41">+41</button>
      <button type="button" value="50">+50</button>
      <output for="credit-slider" aria-live="polite" aria-atomic="true"></output>
    </div>`

  const slider = demo.querySelector('input')
  const result = demo.querySelector('output')
  function refresh() {
    const amount = slider.value
    try {
      const balance = BigInt.asUintN(64, credit(7n, 60n, BigInt(amount)))
      demo.querySelector('#credit-amount').textContent = amount
      demo.querySelector('#credit-returned').textContent = String(balance)
      const verdict = balance === 60n ? 'declined' : 'accepted'
      result.textContent = `Deposit of ${amount} ${verdict}, balance ${balance}`
    } catch {
      demo.remove()
    }
  }
  slider.addEventListener('input', refresh)
  for (const button of demo.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      slider.value = button.value
      refresh()
    })
  }
  heading.before(demo)
  refresh()
})()
