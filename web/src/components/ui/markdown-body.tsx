/**
 * [INPUT]: 依赖 Markdown 字符串和 GitHub Flavored Markdown 解析器。
 * [OUTPUT]: 提供只读正文。链接在新标签打开，图片显示替代文字。
 * [POS]: 供表单预览和构建计划共用 Markdown 渲染。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownBody({ source }: { source: string }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
          img: ({ alt }) => alt,
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
