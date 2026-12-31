# About this guide

Find the exact tools behind the examples and reproduce the checks.

## Which Rattle is this?

This book follows [Ever Guild’s Rattle](https://github.com/ever-guild/rattle), a community continuation of the research project. [AnTT & Rattle, Step by Step](https://feldeisen.de/learn/rattle/) by x0ptr inspired its learning paths and reading experience.

{{#include ../setup.md}}

## What the build checks

The site build takes the deposit function from the pinned release. It runs the JavaScript host, checks the WebAssembly digest and exercises deposits 1 through 80 against the same module embedded in the lab.

For the first proof it expects an open goal, an accepted proof and a specific counterexample after removing one premise. It checks each complete AnTT code block in its own project with caching disabled and compares the published code in HTML and Markdown.

The slower certificate replay and removal of a host assumption are separate, optional checks. A successful book build alone makes no claim that they ran. General WASM translation still carries `proof: unchecked`.

## Read offline

From the repository root, run `bash .github/scripts/site.sh /tmp/rattle-site` with an unused output path. See `guide/README.md` in the same checkout for prerequisites. For a pull request, download its site archive from the **Documentation preview** workflow. Extract the complete directory and open `guide/index.html`. Search and the deposit lab run locally. External references and tool downloads require a connection.

The reader saves settings, a timer and chapter progress in browser storage when available. Private browsing, local files and isolated previews may limit persistence. Use **Aa** to reset progress.

## Share a lesson

Open **Markdown** on a chapter for the plain text version or [llms.txt](../llms.txt) for the complete list. When reporting an issue, include the chapter, release, exact command and the first unexpected result.
