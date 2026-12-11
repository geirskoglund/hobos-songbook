import {documentText, type Paragraph} from './document.ts';

/** PDF-filene importen gjør om til ChordPro (#193). */
export const pdfFile = (filename: string) => /\.pdf$/i.test(filename);

/** En tekstbit på siden: grunnlinjen y regnes oppover fra bunnen av siden, som i PDF. */
interface Piece {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
}
interface Line {
  pieces: Piece[];
  y: number;
  size: number;
}
/** En ferdig linje med startposisjon og bredde for hvert tegn, så linjen over kan måle seg mot den. */
interface Built {
  chars: string[];
  starts: number[];
  widths: number[];
}

/**
 * Tekstbitene side for side. PDF-leseren (pdf.js) lastes først her, som egne deler av appen. Den eldre utgaven av
 * pdf.js virker også i eldre nettlesere og i Node. Arbeideren lastes som en vanlig modul, så pdf.js leser i samme
 * tråd uten egen arbeiderfil eller nettadresse.
 */
async function readPages(bytes: Uint8Array): Promise<Piece[][]> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.mjs'),
  ]);
  (globalThis as {pdfjsWorker?: unknown}).pdfjsWorker = worker;
  // pdf.js tar over bufferen den får; kopien lar filens bytes være urørt.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const pages: Piece[][] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const content = await (await document.getPage(number)).getTextContent();
      pages.push(
        content.items.flatMap(item => {
          if (!('str' in item) || !item.str.trim()) return [];
          const [, , c, d, x, y] = item.transform as number[];
          return [{text: item.str, x, y, width: item.width, size: Math.hypot(c, d)}];
        }),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Omtrentlig bredde på et tegn i en vanlig proporsjonal skrift, i forhold til de andre tegnene. */
const weight = (char: string) =>
  /[ijl.,:;!'|]/.test(char)
    ? 0.25
    : /[ftrI\s()-]/.test(char)
      ? 0.33
      : /[mwMW]/.test(char)
        ? 0.85
        : /\p{Lu}/u.test(char)
          ? 0.67
          : 0.55;
/** Den vanligste skriftstørrelsen, regnet etter antall tegn. */
function bodySize(pieces: Piece[]) {
  const counts = new Map<number, number>();
  for (const piece of pieces) {
    const size = Math.round(piece.size * 10) / 10;
    counts.set(size, (counts.get(size) ?? 0) + piece.text.length);
  }
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [0, 0])[0];
}
/** Tekstbitene på samme høyde blir én linje, linjene ovenfra og ned og bitene fra venstre mot høyre. */
function linesOf(pieces: Piece[]): Line[] {
  const lines: Line[] = [];
  for (const piece of [...pieces].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && line.y - piece.y <= 0.4 * Math.min(line.size, piece.size)) {
      line.pieces.push(piece);
      line.size = Math.max(line.size, piece.size);
    } else lines.push({pieces: [piece], y: piece.y, size: piece.size});
  }
  for (const line of lines) line.pieces.sort((a, b) => a.x - b.x);
  return lines;
}
const pageNumber = (line: Line) => /^\d{1,4}$/.test(line.pieces.map(piece => piece.text.trim()).join(''));
/** Linjene med bitene på én side av en loddrett grense. */
const side = (lines: Line[], boundary: number, right: boolean) =>
  lines.flatMap(line => {
    const pieces = line.pieces.filter(piece => piece.x >= boundary === right);
    return pieces.length ? [{...line, pieces}] : [];
  });
/**
 * Grensen mellom to spalter: et loddrett mellomrom på minst `gutter` som ingen tekstbit krysser, med tekst på minst
 * to linjer på hver side og en høyre spalte der minst halvparten av linjene starter langs samme kant.
 */
function columnBoundary(lines: Line[], gutter: number): number | undefined {
  const pieces = lines.flatMap(line => line.pieces).sort((a, b) => a.x - b.x);
  let reach = -Infinity;
  for (const piece of pieces) {
    if (reach > -Infinity && piece.x - reach >= gutter) {
      const boundary = (reach + piece.x) / 2,
        left = side(lines, boundary, false),
        right = side(lines, boundary, true);
      const edge = Math.min(...right.map(line => line.pieces[0].x));
      const aligned = right.filter(line => line.pieces[0].x - edge <= line.size).length;
      if (left.length >= 2 && right.length >= 2 && aligned * 2 >= right.length) return boundary;
    }
    reach = Math.max(reach, piece.x + piece.width);
  }
  return undefined;
}
const crosses = (line: Line, boundary: number) =>
  line.pieces[0].x < boundary && Math.max(...line.pieces.map(piece => piece.x + piece.width)) > boundary;
/**
 * Linjene i leserekkefølge: tekst over begge spaltene først, så hele venstre spalte og så høyre. Teksten over
 * spaltene må gå over grensen og være kortere enn spaltene; ellers er det de siste linjene i én spalte, for
 * eksempel akkorder langt til høyre.
 */
function columns(lines: Line[], gutter: number): Line[][] {
  for (let start = 0; start < lines.length - 1; start++) {
    const below = lines.slice(start),
      boundary = columnBoundary(below, gutter);
    if (boundary === undefined) continue;
    if (start > below.length || lines.slice(0, start).some(line => !crosses(line, boundary))) continue;
    return [
      ...(start ? [lines.slice(0, start)] : []),
      ...columns(side(below, boundary, false), gutter),
      ...columns(side(below, boundary, true), gutter),
    ];
  }
  return lines.length ? [lines] : [];
}
/**
 * Linjen som tekst. Avstanden til forrige bit blir ingen, ett eller flere mellomrom; et større mellomrom og innrykk
 * måles i tegn med `column`, slik at en akkord havner over samme tegn i linjen under.
 */
function build(line: Line, left: number, column: (x: number) => number): Built {
  const built: Built = {chars: [], starts: [], widths: []};
  let end = left;
  const add = (char: string, start: number, width: number) => {
    built.chars.push(char);
    built.starts.push(start);
    built.widths.push(width);
  };
  for (const [index, piece] of line.pieces.entries()) {
    const gap = piece.x - end,
      space = /\s/.test(built.chars.at(-1) ?? '') || /^\s/.test(piece.text);
    const spaces = !index
      ? column(piece.x)
      : gap <= 0.1 * piece.size
        ? 0
        : gap <= 0.6 * piece.size
          ? Number(!space)
          : Math.max(1, column(piece.x) - built.chars.length);
    for (let n = 0; n < spaces; n++) add(' ', end + (n * gap) / spaces, gap / spaces);
    const chars = [...piece.text],
      total = chars.reduce((sum, char) => sum + weight(char), 0);
    let at = piece.x;
    for (const char of chars) {
      const width = (piece.width * weight(char)) / total;
      add(char, at, width);
      at += width;
    }
    end = piece.x + piece.width;
  }
  return built;
}
/** Kolonnen for en x-posisjon, målt i tegnene i linjen under eller med en gjennomsnittlig tegnbredde. */
const ruler = (below: Built | undefined, left: number, charWidth: number) => (x: number) => {
  const count = below?.chars.length ?? 0;
  if (!below || !count) return Math.max(0, Math.round((x - left) / charWidth));
  let column = 0;
  while (column < count && below.starts[column] + below.widths[column] / 2 <= x) column++;
  if (column < count) return column;
  return count + Math.max(0, Math.round((x - below.starts[count - 1] - below.widths[count - 1]) / charWidth));
};

/**
 * Teksten i en PDF som ChordPro (#193). Tekstbitene på samme høyde blir én linje, side for side og spalte for
 * spalte. Et tydelig sprang mellom linjene og et sideskift blir én tom linje; et spalteskift gir ingen. Et sidetall
 * alene øverst eller nederst på siden tas ikke med. Er den første teksten på første side minst 1,3 ganger så stor
 * som teksten ellers, blir den `{title: …}`. Kaster når PDF-en ikke kan leses eller ikke har tekst.
 */
export async function readPdf(bytes: Uint8Array): Promise<string> {
  const pages = await readPages(bytes);
  const all = pages.flat(),
    body = bodySize(all);
  const bodyPieces = all.filter(piece => Math.abs(piece.size - body) < 0.1);
  const charWidth =
    bodyPieces.reduce((sum, piece) => sum + piece.width, 0) /
    Math.max(
      1,
      bodyPieces.reduce((sum, piece) => sum + [...piece.text].length, 0),
    );
  const groups = pages.flatMap((pieces, page) => {
    const lines = linesOf(pieces);
    if (lines.length && pageNumber(lines[0])) lines.shift();
    if (lines.length && pageNumber(lines.at(-1)!)) lines.pop();
    return columns(lines, 2 * body).map(lines => ({page, lines}));
  });
  // Vanlig linjeavstand: den minste avstanden mellom to linjer som ikke overlapper.
  let step = Infinity;
  for (const {lines: group} of groups)
    for (let index = 1; index < group.length; index++) {
      const distance = group[index - 1].y - group[index].y;
      if (distance >= 0.9 * group[index].size) step = Math.min(step, distance);
    }
  const gapBefore = (group: Line[], index: number) => index > 0 && group[index - 1].y - group[index].y > 1.7 * step;
  const paragraphs: Paragraph[] = [];
  for (const [number, {page, lines: group}] of groups.entries()) {
    // Et sideskift gir én tom linje; documentText slår sammen flere tomme linjer på rad til én.
    if (number && page !== groups[number - 1].page) paragraphs.push({text: '', title: false});
    const left = Math.min(...group.map(line => line.pieces[0].x));
    const built: Built[] = [];
    for (let index = group.length - 1; index >= 0; index--) {
      const below = index + 1 < group.length && !gapBefore(group, index + 1) ? built[index + 1] : undefined;
      built[index] = build(group[index], left, ruler(below, left, charWidth));
    }
    for (const [index, line] of built.entries()) {
      if (gapBefore(group, index)) paragraphs.push({text: '', title: false});
      const title = !number && !index && !page && group[0].size >= 1.3 * body;
      paragraphs.push({text: line.chars.join(''), title});
    }
  }
  return documentText(paragraphs);
}
