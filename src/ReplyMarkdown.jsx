import React from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { List } from 'lucide-react'
import 'katex/dist/katex.min.css'
import CodeBlock from './CodeBlock.jsx'

function link(url) {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) ? url : '' }
  catch { return '' }
}

const inlineBlocks = new Set(['paragraph', 'heading', 'tableCell'])
function citationNode(indexes) {
  return { type: 'answerReference', data: { hName: 'span', hProperties: { 'data-citations': indexes.join(' ') } } }
}

function remarkCitations({ marks } = {}) {
  return (tree, file) => {
    if (!marks?.length) return
    const blocks = []
    const collect = node => {
      if (inlineBlocks.has(node.type)) blocks.push(node)
      else node.children?.forEach(collect)
    }
    collect(tree)
    const byBlock = new Map()
    for (const mark of marks.toSorted((a, b) => a.offset - b.offset)) {
      const block = blocks.find(node => node.position.start.offset < mark.offset && mark.offset <= node.position.end.offset)
        ?? blocks.findLast(node => node.position.end.offset <= mark.offset &&
          !String(file.value).slice(node.position.end.offset, mark.offset).trim())
      if (!block) continue
      const refs = byBlock.get(block) ?? []
      refs.push(mark)
      byBlock.set(block, refs)
    }
    for (const [block, refs] of byBlock) {
      const children = []
      let index = 0
      for (const node of block.children) {
        const { start, end } = node.position
        const exactText = node.type === 'text' && String(file.value).slice(start.offset, end.offset) === node.value
        const trailingRefs = new Set()
        let read = 0
        while (index < refs.length && refs[index].offset <= end.offset) {
          const { offset, indexes } = refs[index++]
          if (exactText && offset > start.offset && offset < end.offset) {
            const cut = offset - start.offset
            if (cut > read) children.push({ type: 'text', value: node.value.slice(read, cut) })
            children.push(citationNode(indexes))
            read = cut
          } else indexes.forEach(number => trailingRefs.add(number))
        }
        if (read < node.value?.length || !exactText) {
          children.push(read ? { type: 'text', value: node.value.slice(read) } : node)
        }
        if (trailingRefs.size) children.push(citationNode([...trailingRefs]))
      }
      if (index < refs.length) children.push(citationNode([...new Set(refs.slice(index).flatMap(ref => ref.indexes))]))
      block.children = children
    }
  }
}

export default function ReplyMarkdown({ text, complete, thinking = false, sources = [], marks, onSources }) {
  return <Markdown remarkPlugins={[remarkGfm, remarkMath, [remarkCitations, { marks }]]} rehypePlugins={[rehypeKatex]}
    components={{
      a: ({ href, children }) => !thinking && link(href) ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>,
      img: ({ alt }) => <span>{alt}</span>,
      pre: ({ children }) => thinking ? <pre>{children}</pre> : <CodeBlock complete={complete}>{children}</CodeBlock>,
      span: ({ node, children, ...props }) => {
        const refs = node?.properties?.['data-citations']
        if (!refs) return <span {...props}>{children}</span>
        const selected = String(refs).split(' ').map(id => sources[Number(id) - 1]).filter(Boolean)
        return <span className="answer-citations">
          {selected.slice(0, 2).map(source => <a href={source.url} key={source.url} target="_blank" rel="noreferrer" title={source.title}
            aria-label={`引用 ${source.number} · ${source.title}`}>{source.number}</a>)}
          {selected.length > 2 && <button type="button" aria-label={`查看此处全部 ${selected.length} 个引用`} onClick={() => onSources(selected)}><List size={12} /></button>}
        </span>
      },
    }}>{text}</Markdown>
}
