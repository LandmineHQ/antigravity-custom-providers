/** Raw terminal input parser supporting keyboard keys, SGR/X10 mouse clicks & wheel, and bracketed paste. */

export type KeyName =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'enter'
  | 'escape'
  | 'tab'
  | 'shift-tab'
  | 'backspace'
  | 'delete'
  | 'home'
  | 'end'
  | 'pageup'
  | 'pagedown'
  | 'ctrl-c'
  | 'ctrl-u'
  | 'ctrl-a'
  | 'ctrl-e'
  | 'ctrl-l'
  | 'ctrl-r'
  | 'space'
  | 'char';

export interface KeyInputEvent {
  type: 'key';
  name: KeyName;
  char?: string;
}

export interface MouseInputEvent {
  type: 'mouse';
  action: 'click' | 'release' | 'wheel-up' | 'wheel-down';
  button: 'left' | 'middle' | 'right';
  /** 1-based terminal column */
  x: number;
  /** 1-based terminal row */
  y: number;
}

export interface PasteInputEvent {
  type: 'paste';
  text: string;
}

export type InputEvent = KeyInputEvent | MouseInputEvent | PasteInputEvent;

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const SGR_MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;

export class TerminalInputParser {
  private inPaste = false;
  private pasteBuffer = '';

  feed(chunk: Buffer | string): InputEvent[] {
    const raw = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk;
    const events: InputEvent[] = [];
    let i = 0;

    while (i < raw.length) {
      if (this.inPaste) {
        const endIdx = raw.indexOf(PASTE_END, i);
        if (endIdx === -1) {
          this.pasteBuffer += raw.slice(i);
          break;
        }
        this.pasteBuffer += raw.slice(i, endIdx);
        events.push({ type: 'paste', text: this.pasteBuffer });
        this.pasteBuffer = '';
        this.inPaste = false;
        i = endIdx + PASTE_END.length;
        continue;
      }

      if (raw.startsWith(PASTE_START, i)) {
        this.inPaste = true;
        this.pasteBuffer = '';
        i += PASTE_START.length;
        continue;
      }

      const ch = raw[i];

      // Escape sequences
      if (ch === '\x1b') {
        const rest = raw.slice(i);

        // SGR 1006 mouse sequence: \x1b[<Cb;Cx;CyM or m
        const sgr = SGR_MOUSE_RE.exec(rest);
        if (sgr) {
          const cb = Number(sgr[1]);
          const x = Number(sgr[2]);
          const y = Number(sgr[3]);
          const kind = sgr[4];
          const event = decodeSgrMouse(cb, x, y, kind === 'M');
          if (event) events.push(event);
          i += sgr[0].length;
          continue;
        }

        // Legacy X10 mouse sequence: \x1b[M<cb><cx><cy>
        if (rest.startsWith('\x1b[M') && rest.length >= 6) {
          const cb = rest.charCodeAt(3) - 32;
          const x = rest.charCodeAt(4) - 32;
          const y = rest.charCodeAt(5) - 32;
          if (cb >= 0 && x > 0 && y > 0) {
            const event = decodeSgrMouse(cb, x, y, (cb & 3) !== 3);
            if (event) events.push(event);
          }
          i += 6;
          continue;
        }

        // Standard CSI / SS3 keys
        const seqMap: [string, KeyName][] = [
          ['\x1b[A', 'up'],
          ['\x1bOA', 'up'],
          ['\x1b[B', 'down'],
          ['\x1bOB', 'down'],
          ['\x1b[C', 'right'],
          ['\x1bOC', 'right'],
          ['\x1b[D', 'left'],
          ['\x1bOD', 'left'],
          ['\x1b[Z', 'shift-tab'],
          ['\x1b[3~', 'delete'],
          ['\x1b[H', 'home'],
          ['\x1b[1~', 'home'],
          ['\x1bOH', 'home'],
          ['\x1b[F', 'end'],
          ['\x1b[4~', 'end'],
          ['\x1bOF', 'end'],
          ['\x1b[5~', 'pageup'],
          ['\x1b[6~', 'pagedown'],
        ];
        let matched = false;
        for (const [seq, name] of seqMap) {
          if (rest.startsWith(seq)) {
            events.push({ type: 'key', name });
            i += seq.length;
            matched = true;
            break;
          }
        }
        if (matched) continue;

        // Skip unrecognized CSI sequence cleanly
        const unknownCsi = /^\x1b\[[0-9;?]*[A-Za-z~]/.exec(rest);
        if (unknownCsi) {
          i += unknownCsi[0].length;
          continue;
        }

        events.push({ type: 'key', name: 'escape' });
        i += 1;
        continue;
      }

      // Control characters
      const code = raw.codePointAt(i) ?? 0;
      if (code === 3) {
        events.push({ type: 'key', name: 'ctrl-c' });
        i += 1;
        continue;
      }
      if (code === 1) {
        events.push({ type: 'key', name: 'ctrl-a' });
        i += 1;
        continue;
      }
      if (code === 5) {
        events.push({ type: 'key', name: 'ctrl-e' });
        i += 1;
        continue;
      }
      if (code === 12) {
        events.push({ type: 'key', name: 'ctrl-l' });
        i += 1;
        continue;
      }
      if (code === 18) {
        events.push({ type: 'key', name: 'ctrl-r' });
        i += 1;
        continue;
      }
      if (code === 21) {
        events.push({ type: 'key', name: 'ctrl-u' });
        i += 1;
        continue;
      }
      if (code === 9) {
        events.push({ type: 'key', name: 'tab' });
        i += 1;
        continue;
      }
      if (code === 13 || code === 10) {
        // Swallow \n immediately following \r
        events.push({ type: 'key', name: 'enter' });
        i += code === 13 && raw[i + 1] === '\n' ? 2 : 1;
        continue;
      }
      if (code === 127 || code === 8) {
        events.push({ type: 'key', name: 'backspace' });
        i += 1;
        continue;
      }
      if (code === 32) {
        events.push({ type: 'key', name: 'space', char: ' ' });
        i += 1;
        continue;
      }
      if (code >= 32) {
        const char = String.fromCodePoint(code);
        events.push({ type: 'key', name: 'char', char });
        i += char.length;
        continue;
      }
      i += 1;
    }

    return events;
  }
}

function decodeSgrMouse(cb: number, x: number, y: number, pressed: boolean): MouseInputEvent | null {
  // Ignore pure motion events (bit 32)
  if ((cb & 32) !== 0) return null;
  // Scroll wheel (bits 64)
  if ((cb & 64) !== 0) {
    const wheelUp = (cb & 1) === 0;
    return {
      type: 'mouse',
      action: wheelUp ? 'wheel-up' : 'wheel-down',
      button: 'left',
      x,
      y,
    };
  }
  const btnCode = cb & 3;
  const button: MouseInputEvent['button'] =
    btnCode === 1 ? 'middle' : btnCode === 2 ? 'right' : 'left';
  return {
    type: 'mouse',
    action: pressed ? 'click' : 'release',
    button,
    x,
    y,
  };
}
