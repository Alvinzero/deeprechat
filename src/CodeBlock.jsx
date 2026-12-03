import React, { useEffect, useState } from 'react'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import sql from 'highlight.js/lib/languages/sql'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'

for (const [language, lexer] of Object.entries({ javascript, typescript, python, bash, json, sql, xml, css })) {
  hljs.registerLanguage(language, lexer)
}

let mermaid
const render = async (id, source) => {
  if (!mermaid) {
    mermaid = import('mermaid').then(module => {
      module.default.initialize({ startOnLoad: false, securityLevel: 'strict', maxTextSize: 4200, maxEdges: 80, suppressErrorRendering: true,
        flowchart: { htmlLabels: false } })
      return module.default
    })
  }
  const library = await mermaid
  return (await library.render(id, source)).svg
}

function Diagram({ source }) {
  const [url, setUrl] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true, resource
    setUrl(null)
    setError('')
    if (source.length > 4200 || /^\s*---/m.test(source) || /%%\{|(^|\n)\s*(?:click|link)\s/iu.test(source)) {
      setError('此图表含当前阅读器无法预览的配置或超过长度限制。')
      return
    }
    render('diagram-' + crypto.randomUUID(), source).then(svg => {
      if (!alive) return
      resource = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
      setUrl(resource)
    }).catch(() => { if (alive) setError('图表语法无法预览。') })
    return () => { alive = false; if (resource) URL.revokeObjectURL(resource) }
  }, [source])
  return <figure className="diagram">
    {url ? <img src={url} alt="Mermaid 图表" /> : <figcaption>{error || '正在绘制图表…'}</figcaption>}
    <details><summary>查看 Mermaid 源码</summary><pre><code>{source}</code></pre></details>
  </figure>
}

export default function CodeBlock({ children, complete }) {
  const code = React.isValidElement(children) ? children : null
  const lang = code?.props?.className?.match(/(?:^| )language-([^ ]+)/)?.[1]
  const source = typeof code?.props.children === 'string' ? code.props.children : null
  if (complete && source && lang === 'mermaid') return <Diagram source={source} />
  if (source && source.length < 15000 && lang && hljs.getLanguage(lang)) {
    const value = hljs.highlight(source, { language: lang, ignoreIllegals: true }).value
    return <pre><code className={code.props.className} dangerouslySetInnerHTML={{ __html: value }} /></pre>
  }
  return <pre>{children}</pre>
}
