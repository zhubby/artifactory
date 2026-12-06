/**
 * [INPUT]: 依赖共享 Tabs、原生 Textarea 与 GitHub Flavored Markdown 解析器。
 * [OUTPUT]: 提供保留原生表单提交的 Markdown 编辑和预览。
 * [POS]: 项目表单在编辑和预览之间共用同一份草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Textarea } from "@/components/ui/input";
import { Tabs } from "@/components/ui/tabs";

export function MarkdownEditor({ name, defaultValue = "", maxLength, label, hint, editLabel, previewLabel, emptyPreview }: {
  name: string;
  defaultValue?: string;
  maxLength: number;
  label: string;
  hint: string;
  editLabel: string;
  previewLabel: string;
  emptyPreview: string;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const [value, setValue] = useState(defaultValue);
  const [mode, setMode] = useState("edit");

  return (
    <div className="markdown-editor">
      <label htmlFor={id} className="font-medium">{label}</label>
      <Tabs value={mode} onChange={setMode} label={label} items={[
        { value: "edit", label: editLabel },
        { value: "preview", label: previewLabel },
      ]}>
        {(activeMode) => <>
          <div hidden={activeMode !== "edit"}>
            <Textarea
              id={id}
              name={name}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              maxLength={maxLength}
              aria-describedby={hintId}
            />
          </div>
          {activeMode === "preview" && <div className="markdown-preview">
            {value.trim() ? (
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                skipHtml
                components={{
                  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
                  img: ({ alt }) => alt,
                }}
              >
                {value}
              </ReactMarkdown>
            ) : <p className="text-muted-foreground">{emptyPreview}</p>}
          </div>}
        </>}
      </Tabs>
      <p id={hintId} className="text-xs leading-5 text-muted-foreground">{hint}</p>
    </div>
  );
}
