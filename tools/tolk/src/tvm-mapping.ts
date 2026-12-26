import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { Cell } from '@ton/core'
import { canonical } from './abi.ts'
import { parseUnique } from './json.ts'
import { base, digest, sha, json } from './proof.ts'
import { actonBinary } from './snapshot-acton.ts'
import { local } from './snapshot-input.ts'
import { ToolError } from './types.ts'

type Range = { file: string; line: number; column: number; end_line: number; end_column: number }
type Mapping = { source: Range; assembly_ranges: { start_line: number; end_line: number }[] }
type Disassembly = { success: boolean; assembly: string; blocks?: Mapping[] }
type Mark = { kind: string; mark_id: number; stack?: number[]; range?: number[] }
type SourceMap = {
    files: { file_name: string }[]
    debug_marks: Mark[]
    marks_dict: Record<string, [number, number][]>
}
type Source = { file: string; compilerName: string; contents: string; sha256: string }
export type Build = {
    settings: { acton: string; tolk: string; binary: string; sourceMap: boolean; entry?: string }
    codeBoc: string
    codeHash: string
    sources: Source[]
    fift?: string
    sourceMap?: SourceMap
    disassembly: Disassembly
}

export function buildProgram(root: string, code: Cell, entry?: string): Build {
    const binary = actonBinary()
    const run = (...args: string[]) =>
        execFileSync(binary, args, { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 32 << 20 })
    const scratch = mkdtempSync(join(tmpdir(), 'acton-map-'))
    const boc = join(scratch, 'code.boc'),
        map = join(scratch, 'source.json'),
        fift = join(scratch, 'program.fif')
    try {
        const sources: Source[] = []
        let sourceMap: SourceMap | undefined
        if (entry) {
            const source = local(root, entry)
            run('compile', source, '--boc', boc, '--source-map', map, '--fift', fift)
            sourceMap = parseUnique(readFileSync(map, 'utf8')) as SourceMap
            for (const { file_name: compilerName } of sourceMap.files) {
                if (compilerName.startsWith('@stdlib/')) continue
                const file = local(root, compilerName, 5)
                const contents = readFileSync(file, 'utf8')
                sources.push({ file: relative(root, file), compilerName, contents, sha256: sha(contents) })
            }
            if (!sources.some((s) => s.file === relative(root, source)))
                throw new ToolError(5, 'SOURCE_MISSING', entry)
        } else writeFileSync(boc, code.toBoc())
        const bytes = readFileSync(boc)
        const roots = Cell.fromBoc(bytes)
        if (roots.length !== 1 || !roots[0].equals(code))
            throw new ToolError(5, 'BUILD_CODE', 'Compiled code differs from the supplied cell')
        const disassembly = parseUnique(
            run(
                'disasm',
                boc,
                '--show-hashes',
                '--show-offsets',
                '--json',
                ...(entry ? ['--source-map', map] : [])
            )
        ) as Disassembly
        if (!disassembly.success) throw new ToolError(5, 'DISASSEMBLY', 'No instruction map')
        return {
            settings: {
                acton: run('--version').trim(),
                tolk: json(join(base, 'fixtures/baseline.json')).tolk,
                binary: digest(binary),
                entry,
                sourceMap: !!entry
            },
            codeBoc: bytes.toString('base64'),
            codeHash: code.hash().toString('hex'),
            sources,
            sourceMap,
            fift: entry ? readFileSync(fift, 'utf8') : undefined,
            disassembly
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}

export type Instruction = {
    id: string
    block: string
    codeCellHash: string
    bitOffset: number
    instructionLength: number
    opcode: string
    operands: string[]
    assemblyLine: number
    source: Range[]
    marks: number[]
    slots?: number[]
}
type Row = Instruction & { indent: number; occurrence: number }
type Block = { id: string; instructions: string[]; successors: string[]; incomingValues: string[] }

// Acton 1.2.1 gives zero-based assembly ranges. An inline continuation occupies bits of its parent instruction
export function mapTvm(build: Build, root: string) {
    const stale = build.sources.some(
        (s) => sha(s.contents) !== s.sha256 || digest(local(root, s.file, 5)) !== s.sha256
    )
    const sourceMap = stale ? undefined : build.sourceMap
    const code = Cell.fromBase64(build.codeBoc)
    if (code.hash().toString('hex') !== build.codeHash)
        throw new ToolError(5, 'BUILD_CODE', 'Code hash changed')
    const widths = new Map<string, number>()
    function visit(cell: Cell) {
        const hash = cell.hash().toString('hex')
        if (widths.has(hash)) return
        widths.set(hash, cell.bits.length)
        for (const ref of cell.refs) visit(ref)
    }
    visit(code)
    const rows: Row[] = []
    const children = new Map<string, string>()
    const frames = [{ hash: build.codeHash, block: build.codeHash, occurrence: 0 }]
    for (const [line, raw] of build.disassembly.assembly.split('\n').entries()) {
        const match = /^\s*(\d*)\s*│ ( *)(.*)$/.exec(raw)
        if (!match) continue
        const [, offset, pad, text] = match
        if (text.startsWith('}')) {
            if (frames.length > 1) frames.pop()
            continue
        }
        const frame = frames.at(-1)!
        const nested = /\{ \/\/ ([0-9A-F]{64})/.exec(text)?.[1]?.toLowerCase()
        let id = frame.block
        if (offset !== '') {
            const [opcode, ...operands] = text
                .split(' //')[0]
                .replace(/ [\[{]$/, '')
                .split(/\s+/)
            id = frame.hash + ':' + offset
            const source = sourceMap
                ? (build.disassembly.blocks ?? []).flatMap((b) => {
                      if (!b.assembly_ranges.some((r) => r.start_line <= line && line <= r.end_line))
                          return []
                      const file = build.sources.find((s) => s.compilerName === b.source.file)
                      return file ? [{ ...b.source, file: file.file }] : []
                  })
                : []
            const marks = (sourceMap?.marks_dict[frame.hash.toUpperCase()] ?? [])
                .filter(([at]) => at === Number(offset))
                .map(([, i]) => i)
            const slots = marks
                .map((i) => sourceMap?.debug_marks[i])
                .findLast((m) => m?.kind === 'stack')?.stack
            rows.push({
                id,
                occurrence: frame.occurrence,
                block: frame.block,
                codeCellHash: frame.hash,
                bitOffset: Number(offset),
                instructionLength: 0,
                opcode,
                operands,
                assemblyLine: line,
                source,
                marks,
                slots,
                indent: pad.length
            })
        }
        if (nested) {
            // An inline continuation shares its parent's offsets. Each printed reference starts afresh
            const inline = nested === frame.hash
            const block = inline && offset !== '' ? 'child:' + id : nested
            if (offset !== '') children.set(id, block)
            frames.push({ hash: nested, block, occurrence: inline ? frame.occurrence : line + 1 })
        }
    }
    const unique = new Map<string, Instruction>()
    for (const [i, { indent, occurrence, ...row }] of rows.entries()) {
        if (row.opcode !== 'ref') {
            const next = rows.slice(i + 1).find((n) => n.occurrence === occurrence && n.indent <= indent)
            const end = next?.bitOffset ?? widths.get(row.codeCellHash)
            if (end === undefined || end <= row.bitOffset)
                throw new ToolError(5, 'INSTRUCTION_LENGTH', row.id)
            row.instructionLength = end - row.bitOffset
        }
        const previous = unique.get(row.id)
        if (!previous) unique.set(row.id, row)
        else {
            if (
                previous.opcode !== row.opcode ||
                previous.instructionLength !== row.instructionLength ||
                canonical(previous.operands) !== canonical(row.operands)
            )
                throw new ToolError(5, 'DISASSEMBLY', 'Conflicting instructions at ' + row.id)
            for (const range of row.source)
                if (!previous.source.some((s) => canonical(s) === canonical(range)))
                    previous.source.push(range)
        }
    }
    const blocks = new Map<string, Block>()
    function block(id: string) {
        if (!blocks.has(id)) blocks.set(id, { id, instructions: [], successors: [], incomingValues: [] })
        return blocks.get(id)!
    }
    const last = new Map<string, Block>()
    for (const row of unique.values()) {
        const group = row.block
        const current = last.get(group) ?? block(group)
        current.instructions.push(row.id)
        row.block = current.id
        if (row.opcode !== 'IFELSE') continue
        const choices = current.instructions.slice(-3, -1).map((id) => blocks.get(children.get(id) ?? ''))
        if (choices.length !== 2 || choices.some((c) => !c)) continue
        const join = block('return:' + row.id)
        for (const target of choices) {
            current.successors.push(target!.id)
            const exit = last.get(target!.id) ?? target!
            exit.successors.push(join.id)
            const producer = exit.instructions.at(-1)
            if (producer && /^(ADD|SUB|SUBR|MUL|PUSHINT(_.*)?)$/.test(unique.get(producer)!.opcode))
                join.incomingValues.push(producer)
        }
        last.set(group, join)
    }
    const instructions = [...unique.values()]
    return {
        buildId: sha(canonical(build)),
        status: stale ? 'stale' : sourceMap ? 'compiler-map' : 'unavailable',
        translation: 'not-verified',
        instructions,
        blocks: [...blocks.values()]
    }
}

export function sourceToInstructions(
    instructions: Instruction[],
    file: string,
    line: number,
    column?: number
) {
    return instructions.filter((i) =>
        i.source.some(
            (s) =>
                s.file === file &&
                s.line <= line &&
                s.end_line >= line &&
                (column === undefined ||
                    ((line !== s.line || s.column <= column) &&
                        (line !== s.end_line || column < s.end_column)))
        )
    )
}
