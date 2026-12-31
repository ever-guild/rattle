import assert from 'node:assert/strict'
import { chapters, groups } from './index.mjs'

const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const clock = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 8v5l3 2M10 2h4M12 2v3M18 7l2-2"/></svg>'
const search = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg>'
const duration = chapter => chapter.number ? `${clock} ${chapter.minutes} min` : 'Quick reference'
const lessons = chapters.filter(c => c.number).length

function rail(current) {
    return groups.map(([level, list]) => `<section class="${level}">
    <h2>${level}</h2>
    ${list.map(c => `<a href="${c.id}.html"${c === current ? ' aria-current="page"' : ''}${c.number ? ` data-lesson="${c.id}"` : ''}>
      ${c.number ? `<span class="number">${c.number}</span>` : ''}${escape(c.title)}</a>`).join('\n')}
  </section>`).join('\n')
}

function cards() {
    return groups.map(([level, list]) => `<section class="${level}">
    <h3 class="badge" id="${level.toLowerCase()}">${level}</h3>
    <div class="cards">${list.filter(c => c.id !== 'index').map(c =>
        `<a class="card" href="${c.id}.html"${c.number ? ` data-lesson="${c.id}"` : ''}>
      ${c.number ? `<span class="number">${c.number}</span>` : ''}
      <strong>${escape(c.title)}</strong><span>${escape(c.goal)}</span>
      <small>${duration(c)}</small>
    </a>`).join('\n')}</div>
  </section>`).join('\n')
}

const summary = '<strong class="callout-title"><span aria-hidden="true">⚡</span> TL;DR</strong>'
function home(content) {
    const progress = `<div class="interactive" id="progress">
    <p id="resume" hidden>Continue reading <a></a></p>
    <span id="tally">${lessons} chapters · Start anywhere</span>
    <progress max="${lessons}" value="0" aria-label="Chapters completed" hidden></progress>
  </div>`
    // Keep the plain Markdown directory in the agent edition, render it as cards here.
    const directory = /<h3 id="start">[\s\S]+?(?=<h2 id="how-to-study">)/
    assert.match(content, directory)
    return content.replace(directory, cards)
        .replace('<blockquote>', progress + '<blockquote>' + summary)
}

function lesson(content, chapter) {
    const sections = [...content.matchAll(/<h2 id="([^"]+)"><a class="header" href="[^"]+">(.*?)<\/a><\/h2>/g)]
    assert.equal(sections.at(-1)?.[1], 'check-yourself', 'End with a self-check in ' + chapter.id)
    const outline = `<details open class="outline"><summary>On this page</summary><ol>
    ${sections.map(([, id, name]) => `<li><a href="#${id}">${name}</a></li>`).join('\n')}
  </ol></details>`
    const intro = /(<\/h1>)\s*<p>(.*?)<\/p>\s*<blockquote>/
    const answer = /<blockquote>\s*<p>(.*?)<\/p>\s*<\/blockquote>$/
    assert.match(content, intro, 'Expected a goal and summary in ' + chapter.id)
    assert.match(content, answer, 'Expected an answer in ' + chapter.id)
    const header = `<div class="meta ${chapter.level}"><span class="badge">${chapter.level}</span>
    Chapter ${chapter.number} <span>${duration(chapter)}</span></div>`
    return header + content.replace(intro, `$1
    <aside class="goal"><strong class="callout-title"><span aria-hidden="true">◎</span> Your goal</strong><p>$2</p></aside>
    ${outline}<blockquote>${summary}`)
        .replace(answer, '<details class="answer"><summary>Show the answer</summary><p>$1</p></details>')
        + '<button id="complete" class="interactive" aria-pressed="false">Mark as done</button>'
}

function neighbour(page, direction, label) {
    return page ? `<a class="nav-chapters ${direction}" href="${page.id}.html">
        <small>${label}</small>${escape(page.title)}</a>` : ''
}

function dialog(id, title, body) {
    return `<dialog id="${id}" aria-labelledby="${id}-title">
    <button class="close" aria-label="Close">×</button>
    <h2 id="${id}-title">${title}</h2>${body}</dialog>`
}

function choice(name, label, options) {
    return `<label>${label}<select name="${name}">
        ${options.map(value => `<option value="${value.toLowerCase()}">${value}</option>`).join('')}
    </select></label>`
}

const dialogs = [
    dialog('search', 'Search the book', `
    <input id="mdbook-searchbar" autofocus type="search" aria-label="Search all chapters" placeholder="Try omega, transport, credit…">
    <ul id="mdbook-searchresults" aria-live="polite"></ul>`),
    dialog('timer', 'Focus timer', `
    <p>Choose a session. The clock stops quietly when time is up.</p>
    <output>25:00</output>
    <div>${[5, 10, 15, 25].map(n => `<button value="${n}">${n} min</button>`).join(' ')}</div>
    <button id="start-timer">Start</button> <button id="stop-timer">Stop</button>`),
    dialog('settings', 'Reading settings', `
    <p id="storage">Settings and progress stay in this browser.</p>
    ${choice('theme', 'Theme', ['Auto', 'Light', 'Paper', 'Dark'])}
    ${choice('size', 'Text size', ['Normal', 'Small', 'Large', 'Larger'])}
    ${choice('font', 'Font', ['Sans', 'Serif', 'Wide'])}
    ${choice('spacing', 'Spacing', ['Normal', 'Airy'])}
    <label>Focus mode <input type="checkbox" name="focus"></label>
    <button id="reset">Reset progress</button>`)
].join('\n')

export function render(chapter, content, tag, wasm) {
    const { id, title, number } = chapter
    const i = chapters.indexOf(chapter)
    const demo = id === 'credit' ? `<link rel="stylesheet" href="credit.css">
    <script defer src="credit.js" data-wasm="${wasm}"></script>` : ''
    const article = id === 'index' ? home(content) : number ? lesson(content, chapter) : content
    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escape(title)} - Rattle &amp; AnTT</title>
    <link rel="icon" href="../rattle.svg">
    <link rel="alternate" type="text/markdown" href="${id}.md">
    <link rel="describedby" type="text/plain" href="../llms.txt">
    <link rel="stylesheet" href="reader.css">
    <script defer src="search.js"></script>
    <script defer src="reader.js"></script>
    ${demo}
</head>
<body data-page="${id}">
<a class="skip" href="#main">Skip to content</a>
<header>
    <button class="interactive" id="menu" aria-label="Chapters" aria-controls="chapters" aria-expanded="false">☰</button>
    <a class="brand" href="index.html"><span aria-hidden="true">◇</span> Rattle &amp; AnTT <span>Step by step</span></a>
    <a class="format" href="${id}.md" aria-label="Markdown" title="Open this page as Markdown">MD</a>
    <button id="mdbook-search-toggle" class="interactive" data-dialog="search" title="Search (/)" aria-label="Search">${search}</button>
    <button class="interactive" data-dialog="timer" title="Focus timer" aria-label="Focus timer">${clock}<span></span></button>
    <button class="interactive" data-dialog="settings" title="Reading settings" aria-label="Reading settings">Aa</button>
</header>
<nav id="chapters" aria-label="Chapters">${rail(chapter)}</nav>
<main id="main" tabindex="-1">
    ${article}
    <nav class="pager" aria-label="Read in order">
        ${neighbour(chapters[i - 1], 'previous', '← Previous')}
        ${neighbour(chapters[i + 1], 'next', 'Next →')}
    </nav>
    <footer><a href="../index.html">Ever Guild · Rattle</a> · ${tag} · <a href="${id}.md">Markdown</a> · <a href="../llms.txt">llms.txt</a>
    <p>Research software. Read <a href="trust.html">the limits of a check</a> before relying on its result.</p></footer>
</main>
${dialogs}
</body>
</html>
`
}
