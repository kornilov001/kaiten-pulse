import { useMemo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import DOMPurify from "dompurify";
import { openUrl } from "../lib/platform";

const looksLikeHtml = (s: string) => /^\s*<[a-z][\s\S]*<\/[a-z]+>/i.test(s);

/**
 * Card descriptions and comments as Kaiten stores them: Markdown by default,
 * HTML for some cards. Links open in the system browser, never inside the popover.
 */
export function RichText({ text, html }: { text: string; html?: boolean }) {
  const asHtml = html ?? looksLikeHtml(text);
  const clean = useMemo(
    () => (asHtml ? DOMPurify.sanitize(text, { FORBID_TAGS: ["style", "form", "input", "iframe"], FORBID_ATTR: ["style"] }) : ""),
    [asHtml, text],
  );

  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) openUrl(href);
  };

  return (
    <div className="rich select-text" onClick={onClick}>
      {asHtml ? <div dangerouslySetInnerHTML={{ __html: clean }} /> : <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>}
    </div>
  );
}
