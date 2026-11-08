/**
 * The fonts of rendered markdown under the factors theme (skena.markdownFontFamily,
 * skena.markdownCodeFontFamily, skena.markdownFontSize), as the CSS custom properties markdown.css reads:
 * a setting left empty (or a size of 0) sets none, and the theme's own font or size applies. No vscode or
 * DOM import: the webview (App) and the HTML export both set them.
 */

export interface MarkdownFonts { text?: string; code?: string; size?: number }

/** - the custom properties every font setting gives; a property absent here is to be removed */
export const MARKDOWN_FONT_VARS = ['--skena-md-font', '--skena-md-code-font', '--skena-md-size'] as const;

// - a font-family list as one CSS value: no ; { } or < that could end it or the style it sits in
const familyValue = (s: string | undefined): string | undefined => {
  const v = s?.replace(/[;{}<>]/g, '').trim();
  return v ? v : undefined;
};

export function markdownFontVars(f: MarkdownFonts | undefined): Partial<Record<(typeof MARKDOWN_FONT_VARS)[number], string>> {
  const text = familyValue(f?.text), code = familyValue(f?.code);
  const size = typeof f?.size === 'number' && Number.isFinite(f.size) && f.size > 0 ? Math.min(f.size, 48) : undefined;
  return {
    ...(text ? { '--skena-md-font': text } : {}),
    ...(code ? { '--skena-md-code-font': code } : {}),
    ...(size ? { '--skena-md-size': `${size}px` } : {}),
  };
}
