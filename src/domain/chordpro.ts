import {parseGridRow, gridOptions, type GridRow, type GridOptions} from './grid.ts';
interface Segment {
  chord?: string;
  text: string;
}
export type DynamicLevel = 1 | 2 | 3 | 4 | 5;
interface DynamicDirective {
  kind: 'dynamic';
  level: DynamicLevel;
  sourceLine?: number;
}
type GridContent = GridRow | DynamicDirective | {kind: 'comment' | 'unknown'; text: string; sourceLine?: number};
export interface GridBlock {
  kind: 'grid';
  options: GridOptions;
  rows: GridContent[];
}
export type Content =
  | {kind: 'line'; segments: Segment[]; sourceLine?: number}
  | {kind: 'comment' | 'unknown'; text: string; sourceLine?: number}
  | DynamicDirective
  | GridBlock;
export type Block =
  | Content
  | {kind: 'chorus'; content: Content[]; sourceLine: number}
  | {kind: 'reference'; occurrence: string; content: Content[] | null};
export interface ParsedSong {
  title: string;
  key: string | null;
  time: string;
  /** Slag per minutt fra første `{tempo}`, eller null uten gyldig tempo over 0. */
  tempo: number | null;
  hasDynamics: boolean;
  blocks: Block[];
}

// Deliberately conservative: bracketed prose/legacy markers remain readable text.
export function isChord(value: string): boolean {
  return /^(?:[A-GH](?:#|b|♯|♭)?(?:(?:maj|min|dim|aug|sus|add|omit|no|m|M|Δ|ø|°|\+|-)|\d|[#b♯♭(),])*?(?:\/[A-GH](?:#|b|♯|♭)?)?|N\.?C\.?)$/.test(
    value,
  );
}
export function parseLine(line: string): Segment[] {
  const result: Segment[] = [];
  let text = '',
    chord: string | undefined;
  // Etter siste `]` er det ingen akkorder. Å lete der tar lang tid når linjen har mange `[` (#315).
  const end = line.lastIndexOf(']') + 1;
  for (const token of [...line.slice(0, end).split(/(\[[^\]\r\n]*\])/), line.slice(end)]) {
    if (token.startsWith('[') && token.endsWith(']') && isChord(token.slice(1, -1))) {
      if (text || chord) result.push({chord, text});
      text = '';
      chord = token.slice(1, -1);
    } else text += token;
  }
  if (text || chord || !result.length) result.push({chord, text});
  return result;
}
/**
 * Taggen på linjen, med navn og verdi, om linjen er en tagg. Leses i steg: ett uttrykk for hele taggen kan bruke
 * minutter på en lang linje med mange mellomrom (#315).
 */
export function directive(line: string): {name: string; value: string} | undefined {
  const text = line.trim(),
    start = /^\{([a-z_]+)/i.exec(text);
  if (!start || !text.endsWith('}')) return;
  const rest = text.slice(start[0].length, -1),
    after = rest.trimStart(),
    colon = after.startsWith(':');
  // Mellom navnet og verdien står det kolon eller mellomrom.
  if (after && after === rest && !colon) return;
  const value = (colon ? after.slice(1) : after).trim();
  return /[\n\r\u2028\u2029]/.test(value) ? undefined : {name: start[1].toLowerCase(), value};
}
export function parseChordPro(original: string, fallbackTitle: string): ParsedSong {
  const song: ParsedSong = {
    title: fallbackTitle,
    key: null,
    time: '4/4',
    tempo: null,
    hasDynamics: false,
    blocks: [],
  };
  let chorus: Content[] | null = null,
    previous: Content[] | null = null,
    chorusLine = 0;
  let grid: GridBlock | null = null,
    previousGrid: GridOptions | undefined,
    timeSeen = false,
    tempoSeen = false;
  const emit = (block: Content) => {
    if (chorus) chorus.push(block);
    else song.blocks.push(block);
  };
  const finishGrid = () => {
    if (grid) {
      emit(grid);
      grid = null;
    }
  };
  const emitInstruction = (
    block: DynamicDirective | {kind: 'comment' | 'unknown'; text: string; sourceLine?: number},
  ) => {
    if (grid) grid.rows.push(block);
    else emit(block);
  };
  const finish = () => {
    if (chorus) {
      song.blocks.push({kind: 'chorus', content: chorus, sourceLine: chorusLine});
      previous = chorus;
      chorus = null;
    }
  };
  // Only this derived working copy normalizes line endings/BOM.
  original
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\n|\r/)
    .forEach((line, index) => {
      const tag = directive(line);
      if (!tag) {
        if (grid) grid.rows.push(parseGridRow(line));
        else emit({kind: 'line', segments: parseLine(line), sourceLine: index});
        return;
      }
      const {name, value} = tag;
      switch (name) {
        case 'title':
        case 't':
          if (value.trim()) song.title = value.trim();
          break;
        case 'key':
          song.key = value.trim() || null;
          break;
        case 'time':
          if (value.trim()) {
            const time = /^(?:[1-9]\d*(?:\s*\+\s*[1-9]\d*)*\s*\/\s*[1-9]\d*|C\|?)$/.test(value.trim())
              ? value.replace(/\s/g, '')
              : value.trim();
            if (!timeSeen) song.time = time;
            else emitInstruction({kind: 'comment', text: time, sourceLine: index});
            timeSeen = true;
          }
          break;
        case 'tempo': {
          // Bare første tagg teller. En ugyldig tagg er som 0: ingen tempo. Ingen tempotagg vises i sangteksten.
          if (!tempoSeen) {
            const valid = /^\s*\d+\s*$/.test(value) && Number(value) <= 1200;
            song.tempo = valid && Number(value) > 0 ? Number(value) : null;
          }
          tempoSeen = true;
          break;
        }
        case 'comment':
        case 'c':
          emitInstruction({kind: 'comment', text: value, sourceLine: index});
          break;
        case 'x_dyn':
          if (/^[1-5]$/.test(value.trim())) {
            song.hasDynamics = true;
            emitInstruction({kind: 'dynamic', level: Number(value.trim()) as DynamicLevel, sourceLine: index});
          } else
            emitInstruction({
              kind: 'comment',
              text: `Ugyldig dynamikknivå «${value}». Bruk 1–5; forrige nivå beholdes.`,
            });
          break;
        case 'start_of_grid':
        case 'sog':
          finishGrid();
          previousGrid = gridOptions(value, previousGrid);
          grid = {kind: 'grid', options: previousGrid, rows: []};
          break;
        case 'end_of_grid':
        case 'eog':
          finishGrid();
          break;
        case 'soc':
        case 'start_of_chorus':
          finishGrid();
          finish();
          chorus = [];
          chorusLine = index;
          break;
        case 'eoc':
        case 'end_of_chorus':
          finishGrid();
          finish();
          break;
        case 'chorus':
          finishGrid();
          finish();
          song.blocks.push({
            kind: 'reference',
            occurrence: `line:${index}`,
            content:
              previous
                ?.filter(item => item.kind !== 'dynamic')
                .map(item =>
                  item.kind === 'grid' ? {...item, rows: item.rows.filter(row => row.kind !== 'dynamic')} : item,
                ) ?? null,
          });
          break;
        default:
          emitInstruction({kind: 'unknown', text: line, sourceLine: index});
      }
    });
  finishGrid();
  finish();
  return song;
}
