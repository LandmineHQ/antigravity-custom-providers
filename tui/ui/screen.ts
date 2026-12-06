import { displayWidth, fitAnsi, paint, STYLE, TERM, truncateAnsi, truncatePlain } from './ansi';

export interface HitRegion {
  id: string;
  /** 1-based inclusive bounding box */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  onClick: () => void;
}

export interface ButtonSpec {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'success';
  focused?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export interface ScreenFrame {
  width: number;
  height: number;
  lines: string[];
  hitRegions: HitRegion[];
  fullClear?: boolean;
}

export interface ScreenCanvasOptions {
  /** Use pure ASCII box borders (+, -, |) for terminals like classic Windows ConHost CP936. */
  asciiBorders?: boolean;
}

/**
 * Detect classic Windows ConHost (no Windows Terminal / modern terminal emulator),
 * where CJK raster fonts (e.g. NSimSun under CP936) clip or widen Unicode box-drawing glyphs.
 */
export function shouldUseAsciiBorders(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== 'win32') return false;
  if (env.WT_SESSION || env.TERM_PROGRAM || env.TERM) return false;
  return true;
}

/**
 * Row-oriented screen composer with clickable hit-region registration.
 * Coordinates are 1-based (row 1 = top line, col 1 = leftmost column) to match SGR mouse events.
 */
export class ScreenCanvas {
  readonly width: number;
  readonly height: number;
  readonly asciiBorders: boolean;
  private readonly rows: string[];
  readonly hitRegions: HitRegion[] = [];

  constructor(width: number, height: number, options: ScreenCanvasOptions = {}) {
    this.width = Math.max(1, Math.floor(width || 80));
    this.height = Math.max(1, Math.floor(height || 24));
    this.asciiBorders = Boolean(options.asciiBorders);
    this.rows = Array.from({ length: this.height }, () => '');
  }

  /** Set the full content of a 1-based row (clamped strictly to screen width; last row avoids bottom-right cell). */
  setRow(row: number, content: string): void {
    if (row < 1 || row > this.height) return;
    const maxCols = row === this.height ? Math.max(1, this.width - 1) : this.width;
    this.rows[row - 1] = truncateAnsi(content, maxCols, '');
  }

  /** Register a 1-based clickable bounding box. */
  addHit(region: HitRegion): void {
    if (region.y1 < 1 || region.y1 > this.height || region.x1 > this.width) return;
    this.hitRegions.push({
      ...region,
      x1: Math.max(1, region.x1),
      x2: Math.min(this.width, region.x2),
      y1: Math.max(1, region.y1),
      y2: Math.min(this.height, region.y2),
    });
  }

  /** Render a bordered card starting at `topRow` (1-based) and return the next free row. */
  drawCard(
    topRow: number,
    title: string,
    bodyLines: string[],
    options: { borderColor?: string; titleColor?: string } = {},
  ): number {
    const border = options.borderColor ?? STYLE.fg.gray;
    const titleColor = options.titleColor ?? STYLE.fg.brightCyan;
    const box = this.asciiBorders
      ? { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' }
      : { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│' };
    const innerWidth = Math.max(1, this.width - 4);
    const titleText = title && innerWidth > 4 ? ` ${truncatePlain(title, innerWidth - 4)} ` : '';
    const titleW = displayWidth(titleText);
    const topFill = Math.max(0, this.width - 3 - titleW);

    this.setRow(
      topRow,
      paint(box.tl + box.h, border) +
        (titleText ? paint(titleText, STYLE.bold, titleColor) : '') +
        paint(box.h.repeat(topFill) + box.tr, border),
    );

    let r = topRow + 1;
    for (const line of bodyLines) {
      if (r >= this.height) break;
      const fitted = fitAnsi(line, innerWidth);
      this.setRow(r, `${paint(box.v, border)} ${fitted} ${paint(box.v, border)}`);
      r++;
    }

    if (r <= this.height) {
      this.setRow(r, paint(`${box.bl}${box.h.repeat(Math.max(0, this.width - 2))}${box.br}`, border));
    }
    return r + 1;
  }

  /**
   * Render a horizontal row of clickable buttons at 1-based `row`, starting at `startCol`,
   * registering exact hit regions for every enabled button that fits within screen width.
   */
  drawButtonRow(row: number, startCol: number, buttons: ButtonSpec[], prefix = ''): void {
    if (row < 1 || row > this.height) return;
    let col = startCol;
    let line = prefix;
    for (const btn of buttons) {
      const text = ` ${btn.label} `;
      const raw = btn.focused ? `>${text}<` : `[${text}]`;
      const w = displayWidth(raw);
      if (col > this.width) break;
      let styled: string;
      if (btn.disabled) {
        styled = paint(raw, STYLE.dim, STYLE.fg.gray);
      } else if (btn.focused) {
        const bg =
          btn.variant === 'danger'
            ? STYLE.bg.red
            : btn.variant === 'success'
              ? STYLE.bg.green
              : STYLE.bg.cyan;
        styled = paint(raw, STYLE.bold, STYLE.fg.black, bg);
      } else if (btn.variant === 'primary') {
        styled = paint(raw, STYLE.bold, STYLE.fg.brightCyan);
      } else if (btn.variant === 'danger') {
        styled = paint(raw, STYLE.bold, STYLE.fg.brightRed);
      } else if (btn.variant === 'success') {
        styled = paint(raw, STYLE.bold, STYLE.fg.brightGreen);
      } else {
        styled = paint(raw, STYLE.fg.white);
      }
      if (!btn.disabled && col + w - 1 <= this.width) {
        this.addHit({
          id: btn.id,
          x1: col,
          y1: row,
          x2: col + w - 1,
          y2: row,
          onClick: btn.onClick,
        });
      }
      line += styled + '  ';
      col += w + 2;
    }
    this.setRow(row, line);
  }

  /** Format a clickable checkbox line and register its hit region on `row`. */
  formatCheckbox(
    row: number,
    col: number,
    checked: boolean,
    label: string,
    opts: { id: string; focused?: boolean; disabled?: boolean; onClick: () => void },
  ): string {
    const mark = checked ? paint('[x]', STYLE.bold, STYLE.fg.brightGreen) : paint('[ ]', STYLE.fg.gray);
    const maxLabelWidth = Math.max(8, this.width - col - 8);
    const shownLabel = truncatePlain(label, maxLabelWidth);
    const plain = `[ ] ${shownLabel}`;
    const text = opts.focused
      ? paint(`> `, STYLE.bold, STYLE.fg.brightCyan) + mark + ' ' + paint(shownLabel, STYLE.bold, STYLE.fg.brightWhite, STYLE.underline)
      : `  ${mark} ${opts.disabled ? paint(shownLabel, STYLE.dim, STYLE.fg.gray) : shownLabel}`;
    if (!opts.disabled) {
      this.addHit({
        id: opts.id,
        x1: col,
        y1: row,
        x2: Math.min(this.width - 2, col + displayWidth(plain) + 4),
        y2: row,
        onClick: opts.onClick,
      });
    }
    return text;
  }

  /** Format a clickable radio button line and register its hit region on `row`. */
  formatRadio(
    row: number,
    col: number,
    selected: boolean,
    label: string,
    opts: { id: string; focused?: boolean; onClick: () => void },
  ): string {
    const dot = selected ? paint('(*)', STYLE.bold, STYLE.fg.brightCyan) : paint('( )', STYLE.fg.gray);
    const maxLabelWidth = Math.max(8, this.width - col - 8);
    const shownLabel = truncatePlain(label, maxLabelWidth);
    const plain = `( ) ${shownLabel}`;
    const text = opts.focused
      ? paint(`> `, STYLE.bold, STYLE.fg.brightCyan) + dot + ' ' + paint(shownLabel, STYLE.bold, STYLE.fg.brightWhite, STYLE.underline)
      : `  ${dot} ${shownLabel}`;
    this.addHit({
      id: opts.id,
      x1: col,
      y1: row,
      x2: Math.min(this.width - 2, col + displayWidth(plain) + 4),
      y2: row,
      onClick: opts.onClick,
    });
    return text;
  }

  /** Format a single-line editable text box and register its clickable focus region. */
  formatTextInput(
    row: number,
    col: number,
    boxWidth: number,
    value: string,
    placeholder: string,
    opts: { id: string; focused: boolean; onClick: () => void },
  ): string {
    const safeBoxWidth = Math.max(10, Math.min(boxWidth, Math.max(10, this.width - col - 1)));
    const inner = Math.max(6, safeBoxWidth - 4);
    let shown: string;
    if (!value) {
      shown = opts.focused
        ? paint('|', STYLE.bold, STYLE.fg.brightCyan) + paint(truncatePlain(placeholder, inner - 1), STYLE.dim, STYLE.fg.gray)
        : paint(truncatePlain(placeholder, inner), STYLE.dim, STYLE.fg.gray);
    } else {
      // Keep the tail visible when typing long paths
      let visible = value;
      while (displayWidth(visible) > inner - (opts.focused ? 1 : 0)) {
        const chars = Array.from(visible);
        chars.shift();
        visible = chars.join('');
      }
      shown = opts.focused
        ? paint(visible, STYLE.fg.brightWhite) + paint('|', STYLE.bold, STYLE.fg.brightCyan)
        : paint(visible, STYLE.fg.white);
    }
    const padded = fitAnsi(shown, inner, '');
    const borderColor = opts.focused ? STYLE.fg.brightCyan : STYLE.fg.gray;
    const rendered =
      paint('[ ', borderColor) + padded + paint(' ]', borderColor);
    this.addHit({
      id: opts.id,
      x1: col,
      y1: row,
      x2: Math.min(this.width - 2, col + safeBoxWidth - 1),
      y2: row,
      onClick: opts.onClick,
    });
    return rendered;
  }

  build(options: { fullClear?: boolean } = {}): ScreenFrame {
    return {
      width: this.width,
      height: this.height,
      lines: [...this.rows],
      hitRegions: [...this.hitRegions],
      ...(options.fullClear ? { fullClear: true } : {}),
    };
  }
}

/** Find the topmost clickable hit region at 1-based terminal coordinates `(x, y)`. */
export function hitTest(regions: HitRegion[], x: number, y: number): HitRegion | null {
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2) {
      return r;
    }
  }
  return null;
}

/** Diff-flush a rendered frame to an output stream with zero flicker. */
export class ScreenFlusher {
  private prevLines: string[] = [];
  private prevWidth = 0;
  private prevHeight = 0;

  reset(): void {
    this.prevLines = [];
    this.prevWidth = 0;
    this.prevHeight = 0;
  }

  flush(write: (text: string) => void, frame: ScreenFrame): void {
    const resized = frame.width !== this.prevWidth || frame.height !== this.prevHeight;
    const fullClear = resized || Boolean(frame.fullClear);
    let out = '';
    if (fullClear) {
      out += `${STYLE.reset}${TERM.wrapOff}${TERM.clear}`;
      this.prevLines = [];
      this.prevWidth = frame.width;
      this.prevHeight = frame.height;
    }
    const nextLines: string[] = [];
    for (let i = 0; i < frame.lines.length; i++) {
      const maxCols = i === frame.lines.length - 1 ? Math.max(1, frame.width - 1) : frame.width;
      const next = truncateAnsi(frame.lines[i] ?? '', maxCols, '');
      nextLines.push(next);
      if (fullClear || this.prevLines[i] !== next) {
        if (!out) out += TERM.wrapOff;
        out += `${TERM.moveTo(i + 1, 1)}${STYLE.reset}${TERM.clearLine}${next}${STYLE.reset}`;
      }
    }
    if (out) write(out);
    this.prevLines = nextLines;
  }
}
