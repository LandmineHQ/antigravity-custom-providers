import { displayWidth, padRight, paint, STYLE, TERM, truncatePlain } from './ansi';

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
}

/**
 * Row-oriented screen composer with clickable hit-region registration.
 * Coordinates are 1-based (row 1 = top line, col 1 = leftmost column) to match SGR mouse events.
 */
export class ScreenCanvas {
  readonly width: number;
  readonly height: number;
  private readonly rows: string[];
  readonly hitRegions: HitRegion[] = [];

  constructor(width: number, height: number) {
    this.width = Math.max(40, width);
    this.height = Math.max(16, height);
    this.rows = Array.from({ length: this.height }, () => '');
  }

  /** Set the full content of a 1-based row. */
  setRow(row: number, content: string): void {
    if (row < 1 || row > this.height) return;
    this.rows[row - 1] = content;
  }

  /** Register a 1-based clickable bounding box. */
  addHit(region: HitRegion): void {
    this.hitRegions.push(region);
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
    const innerWidth = Math.max(10, this.width - 4);
    const titleText = title ? ` ${truncatePlain(title, innerWidth - 4)} ` : '';
    const titleW = displayWidth(titleText);
    const topFill = Math.max(0, this.width - 2 - 1 - titleW);

    this.setRow(
      topRow,
      paint('╭─', border) +
        (titleText ? paint(titleText, STYLE.bold, titleColor) : '') +
        paint('─'.repeat(topFill) + '╮', border),
    );

    let r = topRow + 1;
    for (const line of bodyLines) {
      if (r >= this.height) break;
      const padded = padRight(line, innerWidth);
      this.setRow(r, `${paint('│', border)} ${padded} ${paint('│', border)}`);
      r++;
    }

    if (r <= this.height) {
      this.setRow(r, paint(`╰${'─'.repeat(Math.max(0, this.width - 2))}╯`, border));
    }
    return r + 1;
  }

  /**
   * Render a horizontal row of clickable buttons at 1-based `row`, starting at `startCol`,
   * registering exact hit regions for every enabled button.
   */
  drawButtonRow(row: number, startCol: number, buttons: ButtonSpec[], prefix = ''): void {
    if (row < 1 || row > this.height) return;
    let col = startCol;
    let line = prefix;
    for (const btn of buttons) {
      const text = ` ${btn.label} `;
      const raw = btn.focused ? `▸${text}◂` : `[${text}]`;
      const w = displayWidth(raw);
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
      if (!btn.disabled) {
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
    const mark = checked ? paint('[✓]', STYLE.bold, STYLE.fg.brightGreen) : paint('[ ]', STYLE.fg.gray);
    const plain = `[ ] ${label}`;
    const text = opts.focused
      ? paint(`▸ `, STYLE.bold, STYLE.fg.brightCyan) + mark + ' ' + paint(label, STYLE.bold, STYLE.fg.brightWhite, STYLE.underline)
      : `  ${mark} ${opts.disabled ? paint(label, STYLE.dim, STYLE.fg.gray) : label}`;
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
    const dot = selected ? paint('(●)', STYLE.bold, STYLE.fg.brightCyan) : paint('( )', STYLE.fg.gray);
    const plain = `( ) ${label}`;
    const text = opts.focused
      ? paint(`▸ `, STYLE.bold, STYLE.fg.brightCyan) + dot + ' ' + paint(label, STYLE.bold, STYLE.fg.brightWhite, STYLE.underline)
      : `  ${dot} ${label}`;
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
    const inner = Math.max(12, boxWidth - 4);
    let shown: string;
    if (!value) {
      shown = opts.focused
        ? paint('▏', STYLE.bold, STYLE.fg.brightCyan) + paint(truncatePlain(placeholder, inner - 1), STYLE.dim, STYLE.fg.gray)
        : paint(truncatePlain(placeholder, inner), STYLE.dim, STYLE.fg.gray);
    } else {
      // Keep the tail visible when typing long paths
      let visible = value;
      while (displayWidth(visible) > inner - (opts.focused ? 1 : 0)) {
        visible = visible.slice(1);
      }
      shown = opts.focused
        ? paint(visible, STYLE.fg.brightWhite) + paint('▏', STYLE.bold, STYLE.fg.brightCyan)
        : paint(visible, STYLE.fg.white);
    }
    const padded = padRight(shown, inner);
    const borderColor = opts.focused ? STYLE.fg.brightCyan : STYLE.fg.gray;
    const rendered =
      paint('[ ', borderColor) + padded + paint(' ]', borderColor);
    this.addHit({
      id: opts.id,
      x1: col,
      y1: row,
      x2: Math.min(this.width - 2, col + boxWidth - 1),
      y2: row,
      onClick: opts.onClick,
    });
    return rendered;
  }

  build(): ScreenFrame {
    return {
      width: this.width,
      height: this.height,
      lines: [...this.rows],
      hitRegions: [...this.hitRegions],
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
    let out = '';
    if (resized) {
      out += TERM.clear;
      this.prevLines = [];
      this.prevWidth = frame.width;
      this.prevHeight = frame.height;
    }
    for (let i = 0; i < frame.lines.length; i++) {
      const next = frame.lines[i] ?? '';
      if (resized || this.prevLines[i] !== next) {
        out += `${TERM.moveTo(i + 1, 1)}${TERM.clearLine}${next}${STYLE.reset}`;
      }
    }
    if (out) write(out);
    this.prevLines = [...frame.lines];
  }
}
