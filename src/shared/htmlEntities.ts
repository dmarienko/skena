const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Html character references back to text, in one pass: named ones (`&lt;` `&gt;` `&amp;` `&quot;` `&apos;`,
 * `&nbsp;` as a plain space) and numeric ones (`&#60;`, `&#x3C;`, as the host's markdown writes `<` and `&`).
 * One pass, so `&amp;lt;` comes out as the text `&lt;`. A reference it does not know is left as it is.
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g, (ref: string, hex?: string, dec?: string, name?: string) => {
    if (hex !== undefined || dec !== undefined) {
      const code = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ref;
    }
    return NAMED[name!] ?? ref;
  });
}
