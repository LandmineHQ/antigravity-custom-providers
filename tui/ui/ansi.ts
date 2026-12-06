/** ANSI escape sequences, styling helpers, and CJK-accurate display width utilities. */

export const ESC = '\x1b';

export const TERM = {
  altScreenOn: `${ESC}[?1049h`,
  altScreenOff: `${ESC}[?1049l`,
  wrapOff: `${ESC}[?7l`,
  wrapOn: `${ESC}[?7h`,
  cursorHide: `${ESC}[?25l`,
  cursorShow: `${ESC}[?25h`,
  mouseOn: `${ESC}[?1000h${ESC}[?1006h`,
  mouseOff: `${ESC}[?1006l${ESC}[?1000l`,
  pasteOn: `${ESC}[?2004h`,
  pasteOff: `${ESC}[?2004l`,
  clear: `${ESC}[2J${ESC}[H`,
  clearLine: `${ESC}[2K`,
  reset: `${ESC}[0m`,
  moveTo: (row: number, col: number) => `${ESC}[${row};${col}H`,
};

export const STYLE = {
  reset: `${ESC}[0m`,
  bold: `${ESC}[1m`,
  dim: `${ESC}[2m`,
  underline: `${ESC}[4m`,
  inverse: `${ESC}[7m`,
  fg: {
    black: `${ESC}[30m`,
    red: `${ESC}[31m`,
    green: `${ESC}[32m`,
    yellow: `${ESC}[33m`,
    blue: `${ESC}[34m`,
    magenta: `${ESC}[35m`,
    cyan: `${ESC}[36m`,
    white: `${ESC}[37m`,
    gray: `${ESC}[90m`,
    brightRed: `${ESC}[91m`,
    brightGreen: `${ESC}[92m`,
    brightYellow: `${ESC}[93m`,
    brightBlue: `${ESC}[94m`,
    brightCyan: `${ESC}[96m`,
    brightWhite: `${ESC}[97m`,
  },
  bg: {
    blue: `${ESC}[44m`,
    cyan: `${ESC}[46m`,
    green: `${ESC}[42m`,
    yellow: `${ESC}[43m`,
    red: `${ESC}[41m`,
    gray: `${ESC}[100m`,
    darkBlue: `${ESC}[48;5;24m`,
    slate: `${ESC}[48;5;236m`,
    deep: `${ESC}[48;5;234m`,
  },
};

export function paint(text: string, ...codes: string[]): string {
  if (!codes.length) return text;
  return `${codes.join('')}${text}${STYLE.reset}`;
}

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

/** Return visual terminal column width (0, 1, or 2) of a Unicode code point. */
export function codePointWidth(cp: number): number {
  if (cp === 0) return 0;
  // Control chars
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // Combining marks & zero-width joiners
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfe0e ||
    cp === 0xfe0f
  ) {
    return 0;
  }
  // East Asian Wide & Fullwidth & common emoji blocks
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2614 && cp <= 0x2615) ||
    (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f ||
    cp === 0x2693 ||
    cp === 0x26a1 ||
    (cp >= 0x26aa && cp <= 0x26ab) ||
    (cp >= 0x26bd && cp <= 0x26be) ||
    (cp >= 0x26c4 && cp <= 0x26c5) ||
    cp === 0x26ce ||
    cp === 0x26d4 ||
    cp === 0x26ea ||
    (cp >= 0x26f2 && cp <= 0x26f3) ||
    cp === 0x26f5 ||
    cp === 0x26fa ||
    cp === 0x26fd ||
    cp === 0x2705 ||
    (cp >= 0x270a && cp <= 0x270b) ||
    cp === 0x2728 ||
    cp === 0x274c ||
    cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) ||
    cp === 0x2757 ||
    (cp >= 0x2795 && cp <= 0x2797) ||
    cp === 0x27b0 ||
    cp === 0x27bf ||
    (cp >= 0x2b1b && cp <= 0x2b1c) ||
    cp === 0x2b50 ||
    cp === 0x2b55 ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97c) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

/** Visual column width of a string (ignoring ANSI escape codes). */
export function displayWidth(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (const ch of plain) {
    width += codePointWidth(ch.codePointAt(0) ?? 0);
  }
  return width;
}

/** Truncate a plain string to fit within `maxWidth` columns without splitting CJK glyphs. */
export function truncatePlain(text: string, maxWidth: number, ellipsis = '...'): string {
  if (maxWidth <= 0) return '';
  if (displayWidth(text) <= maxWidth) return text;
  const ellWidth = displayWidth(ellipsis);
  if (maxWidth <= ellWidth) {
    let tiny = '';
    let used = 0;
    for (const ch of ellipsis) {
      const w = codePointWidth(ch.codePointAt(0) ?? 0);
      if (used + w > maxWidth) break;
      tiny += ch;
      used += w;
    }
    return tiny;
  }
  const limit = maxWidth - ellWidth;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const w = codePointWidth(ch.codePointAt(0) ?? 0);
    if (used + w > limit) break;
    out += ch;
    used += w;
  }
  return out + ellipsis;
}

/**
 * Truncate a possibly ANSI-styled string to fit strictly within `maxWidth` terminal columns.
 * Preserves ANSI CSI sequences and resets styling at the end when truncated so colors never leak.
 */
export function truncateAnsi(text: string, maxWidth: number, ellipsis = '...'): string {
  if (maxWidth <= 0) return '';
  if (displayWidth(text) <= maxWidth) return text;
  const ellWidth = displayWidth(ellipsis);
  const useEllipsis = ellWidth > 0 && maxWidth > ellWidth;
  const limit = useEllipsis ? maxWidth - ellWidth : maxWidth;
  // eslint-disable-next-line no-control-regex
  const csiSticky = /\x1b\[[0-9;?]*[A-Za-z]/y;
  let out = '';
  let used = 0;
  let sawAnsi = false;
  let i = 0;
  while (i < text.length) {
    if (text[i] === ESC) {
      csiSticky.lastIndex = i;
      const match = csiSticky.exec(text);
      if (match) {
        out += match[0];
        sawAnsi = true;
        i = csiSticky.lastIndex;
        continue;
      }
    }
    const cp = text.codePointAt(i) ?? 0;
    const ch = String.fromCodePoint(cp);
    const w = codePointWidth(cp);
    if (used + w > limit) break;
    out += ch;
    used += w;
    i += ch.length;
  }
  if (useEllipsis) out += ellipsis;
  if (sawAnsi) out += STYLE.reset;
  return out;
}

/** Fit a (possibly ANSI-styled) string to exact `width` columns by truncating if wider and padding if shorter. */
export function fitAnsi(text: string, width: number, ellipsis = '...'): string {
  if (width <= 0) return '';
  const clipped = truncateAnsi(text, width, ellipsis);
  const w = displayWidth(clipped);
  return w < width ? clipped + ' '.repeat(width - w) : clipped;
}

/** Pad a (possibly ANSI-styled) string on the right to exact visual width. */
export function padRight(text: string, width: number): string {
  const w = displayWidth(text);
  if (w >= width) return text;
  return text + ' '.repeat(width - w);
}

/** Wrap plain text into lines that each fit within `maxWidth` terminal columns. */
export function wrapText(text: string, maxWidth: number): string[] {
  if (maxWidth <= 1) return [text];
  const result: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    if (!paragraph) {
      result.push('');
      continue;
    }
    let line = '';
    let lineWidth = 0;
    for (const ch of paragraph) {
      const w = codePointWidth(ch.codePointAt(0) ?? 0);
      if (lineWidth + w > maxWidth && line.length > 0) {
        result.push(line);
        line = ch;
        lineWidth = w;
      } else {
        line += ch;
        lineWidth += w;
      }
    }
    if (line.length > 0) result.push(line);
  }
  return result.length ? result : [''];
}
