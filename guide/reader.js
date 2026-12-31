// Static pages and ordinary links remain usable without scripting or storage.
(() => {
    const $ = selector => document.querySelector(selector)
    const all = selector => [...document.querySelectorAll(selector)]
    const root = document.documentElement
    const id = document.body.dataset.page
    const key = 'ever-guild.rattle.guide.v1'
    const temporary = () => {
        $('#storage').textContent = 'This view keeps changes only until you leave the page.'
    }
    let state = {}
    try {
        state = JSON.parse(localStorage.getItem(key)) || {}
    } catch { temporary() }
    function save() {
        try {
            localStorage.setItem(key, JSON.stringify(state))
        } catch { temporary() }
    }
    if (location.protocol === 'about:' || location.protocol === 'file:') temporary()

    const menu = $('#menu')
    const rail = $('#chapters')
    function showChapters(open) {
        rail.classList.toggle('open', open)
        menu.setAttribute('aria-expanded', String(open))
        const here = rail.querySelector('[aria-current]')
        if (here.offsetTop + here.offsetHeight > rail.clientHeight) {
            rail.scrollTop = here.offsetTop - rail.clientHeight / 3
        }
    }
    menu.onclick = () => showChapters(!rail.classList.contains('open'))
    document.addEventListener('click', event => {
        if (rail.classList.contains('open') && !event.target.closest('#menu, #chapters')) showChapters(false)
    })
    for (const button of all('[data-dialog]')) {
        button.onclick = () => document.getElementById(button.dataset.dialog).showModal()
    }
    for (const button of all('.close')) button.onclick = () => button.closest('dialog').close()
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') showChapters(false)
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
            event.target.closest('input, select, textarea, dialog, [contenteditable]') || $('dialog[open]')) return
        if (event.key === '/') {
            event.preventDefault()
            $('#search').showModal()
        }
        if (event.key === 'ArrowLeft') $('.previous')?.click()
        if (event.key === 'ArrowRight') $('.next')?.click()
    })

    const dark = matchMedia('(prefers-color-scheme: dark)')
    function applySettings() {
        for (const field of all('#settings [name]')) {
            let value = field.type === 'checkbox' ? field.checked : field.value
            if (value === 'auto' && dark.matches) value = 'dark'
            root.dataset[field.name] = value
        }
    }
    state.settings ||= {}
    for (const field of all('#settings [name]')) {
        const stored = state.settings[field.name]
        if (field.type === 'checkbox') field.checked = stored === true
        else if ([...field.options].some(option => option.value === stored)) field.value = stored
        field.onchange = () => {
            state.settings[field.name] = field.type === 'checkbox' ? field.checked : field.value
            applySettings()
            save()
        }
    }
    dark.addEventListener('change', applySettings)
    applySettings()
    root.classList.add('js')
    showChapters(false)

    const lessons = all('#chapters [data-lesson]')
    const complete = $('#complete')
    const done = new Set(lessons.map(a => a.dataset.lesson).filter(name => state.done?.includes(name)))
    function updateProgress() {
        for (const link of all('[data-lesson]')) {
            link.classList.toggle('done', done.has(link.dataset.lesson))
        }
        if (complete) {
            complete.setAttribute('aria-pressed', String(done.has(id)))
            complete.textContent = done.has(id) ? '✓ Done · Undo' : 'Mark as done'
        }
        if (id === 'index') {
            const last = guideIndex.find(([name]) => name === state.last)
            $('#resume').hidden = !last
            if (last) {
                $('#resume a').href = last[0] + '.html'
                $('#resume a').textContent = last[1]
            }
            $('progress').value = done.size
            $('progress').hidden = done.size === 0
            $('#tally').textContent = done.size
                ? `${done.size} of ${lessons.length} chapters completed`
                : `${lessons.length} chapters · Start anywhere`
        }
        state.done = [...done]
        save()
    }
    if (complete) {
        state.last = id
        complete.onclick = () => {
            if (done.has(id)) done.delete(id)
            else done.add(id)
            updateProgress()
        }
    }
    $('#reset').onclick = () => {
        done.clear()
        delete state.last
        updateProgress()
        $('#settings').close()
    }
    updateProgress()

    const query = $('#search input')
    query.oninput = () => {
        const results = $('#results')
        const term = query.value.trim().toLowerCase()
        results.replaceChildren()
        if (!term) return
        for (const [name, title, text] of guideIndex) {
            const at = text.toLowerCase().indexOf(term)
            if (at === -1) continue
            const link = document.createElement('a')
            link.href = name + '.html'
            link.textContent = title
            const snippet = document.createElement('small')
            snippet.textContent = (at > 35 ? '…' : '') + text.slice(Math.max(0, at - 35), at + 95)
            link.append(snippet)
            results.append(link)
        }
        if (!results.childElementCount) results.textContent = 'No matching chapters.'
    }

    function copyButton(target, label) {
        const button = document.createElement('button')
        button.textContent = label
        button.onclick = async () => {
            try {
                await navigator.clipboard.writeText(target.textContent)
                button.textContent = 'Copied'
            } catch {
                const range = document.createRange()
                range.selectNodeContents(target)
                const selection = getSelection()
                selection.removeAllRanges()
                selection.addRange(range)
                button.textContent = 'Selected'
            }
            setTimeout(() => { button.textContent = label }, 1800)
        }
        return button
    }
    for (const code of all('main pre > code')) {
        const bar = document.createElement('div')
        bar.className = 'code-bar'
        const kind = code.className.replace('language-', '')
        bar.textContent = kind === 'antt' ? 'AnTT · src/Lib.antt' : kind
        bar.append(copyButton(code, 'Copy'))
        code.parentElement.before(bar)
    }
    if (id === 'symbols') {
        for (const symbol of $('main table').querySelectorAll('tbody td:first-child code')) {
            symbol.after(' ', copyButton(symbol, 'Copy'))
        }
    }

    const timerLabel = $('[data-dialog="timer"] span')
    let seconds = 25 * 60
    function tick() {
        if (state.until) {
            seconds = Math.max(0, Math.ceil((state.until - Date.now()) / 1000))
            if (!seconds) {
                document.title = 'Time’s up · ' + document.title
                delete state.until
                save()
            }
        }
        const pad = n => String(n).padStart(2, '0')
        const time = pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60)
        timerLabel.textContent = state.until ? time : seconds === 0 ? 'Done' : ''
        $('#timer output').value = time
        $('#start-timer').disabled = !!state.until || !seconds
        $('#stop-timer').disabled = !state.until
    }
    function setTimer(until) {
        state.until = until
        save()
        tick()
    }
    for (const button of all('#timer button[value]')) {
        button.onclick = () => {
            seconds = Number(button.value) * 60
            setTimer(null)
        }
    }
    $('#start-timer').onclick = () => setTimer(Date.now() + seconds * 1000)
    $('#stop-timer').onclick = () => setTimer(null)
    tick()
    setInterval(() => { if (state.until) tick() }, 1000)
})()
