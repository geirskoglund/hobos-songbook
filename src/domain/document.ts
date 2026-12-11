import {unzipSync} from 'fflate';

/** Word-, LibreOffice- og RTF-dokumentene importen gjør om til ChordPro (#191, #192). */
export const documentFile = (filename: string) => /\.(?:docx|odt|rtf)$/i.test(filename);

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
}
type XmlNode = XmlElement | string;
/** Et avsnitt med linjeskiftene inne i avsnittet som `\n`, og om stilen gjør det til tittel. */
export interface Paragraph {
  text: string;
  title: boolean;
}

const entities: Record<string, string> = {lt: '<', gt: '>', amp: '&', quot: '"', apos: "'"};
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] !== '#') return entities[name] ?? match;
    return String.fromCodePoint(
      name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
    );
  });
}
/** Et lite XML-tre. Dokumentdelene i .docx og .odt er alltid velformet XML; alt annet er en skadet fil. */
function parseXml(xml: string): XmlElement {
  const root: XmlElement = {name: '', attributes: {}, children: []},
    stack = [root];
  const end = (token: string, from: number) => {
    const at = xml.indexOf(token, from);
    if (at < 0) throw new Error('Ufullstendig XML');
    return at + token.length;
  };
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf('<', at);
    if (open !== at) {
      stack.at(-1)!.children.push(decodeEntities(xml.slice(at, open < 0 ? undefined : open)));
      if (open < 0) break;
      at = open;
    }
    if (xml.startsWith('<!--', at)) at = end('-->', at);
    else if (xml.startsWith('<![CDATA[', at)) {
      const close = end(']]>', at);
      stack.at(-1)!.children.push(xml.slice(at + 9, close - 3));
      at = close;
    } else if (xml.startsWith('<?', at)) at = end('?>', at);
    else if (xml.startsWith('<!', at)) at = end('>', at);
    else {
      let close = at + 1,
        quote = '';
      while (close < xml.length && (quote || xml[close] !== '>')) {
        if (quote ? xml[close] === quote : xml[close] === '"' || xml[close] === "'") quote = quote ? '' : xml[close];
        close++;
      }
      if (close >= xml.length) throw new Error('Ufullstendig XML');
      const tag = xml.slice(at + 1, close);
      at = close + 1;
      if (tag.startsWith('/')) {
        if (stack.length < 2 || stack.pop()!.name !== tag.slice(1).trim()) throw new Error('Feil i XML');
        continue;
      }
      const element: XmlElement = {name: /^[^\s/]+/.exec(tag)?.[0] ?? '', attributes: {}, children: []};
      if (!element.name) throw new Error('Feil i XML');
      for (const [, name, double, single] of tag.matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        element.attributes[name] = decodeEntities(double ?? single);
      stack.at(-1)!.children.push(element);
      if (!tag.endsWith('/')) stack.push(element);
    }
  }
  const top = root.children.filter(child => typeof child !== 'string');
  if (stack.length !== 1 || top.length !== 1) throw new Error('Feil i XML');
  return top[0];
}
const elements = (element: XmlElement) => element.children.filter(child => typeof child !== 'string');
const child = (element: XmlElement | undefined, name: string) =>
  element && elements(element).find(e => e.name === name);
/** Tekstinnholdet i et element, uten underelementenes tagger. */
const textOf = (element: XmlElement): string =>
  element.children.map(node => (typeof node === 'string' ? node : textOf(node))).join('');
/** Tabellcellene kolonne for kolonne: hele venstre kolonne før neste. */
function byColumn(rows: Paragraph[][][]) {
  const result: Paragraph[] = [];
  for (let column = 0; rows.some(row => column < row.length); column++)
    for (const row of rows) result.push(...(row[column] ?? []));
  return result;
}

/** Elementene i .docx som ikke er sangtekst: bilder, figurer, slettet tekst, feltkoder og henvisninger. */
const docxSkipped = new Set([
  'w:pPr',
  'w:rPr',
  'w:del',
  'w:moveFrom',
  'w:delText',
  'w:instrText',
  'w:delInstrText',
  'w:drawing',
  'w:pict',
  'w:object',
  'mc:AlternateContent',
  'w:footnoteReference',
  'w:endnoteReference',
  'w:commentReference',
  'w:sectPr',
  'w:tblPr',
  'w:tblGrid',
  'w:trPr',
  'w:tcPr',
  'w:sdtPr',
]);
function docxParagraphs(files: Record<string, string>): Paragraph[] {
  const body = child(parseXml(files['word/document.xml']), 'w:body');
  if (!body) throw new Error('Mangler dokumentet');
  // Stil-ID-en er oversatt i norsk Word (Tittel, Overskrift1); navnet på de innebygde stilene er alltid engelsk.
  const titles = new Set<string>();
  if (files['word/styles.xml'])
    for (const style of elements(parseXml(files['word/styles.xml'])))
      if (/^(?:title|heading [1-9])$/i.test(child(style, 'w:name')?.attributes['w:val'] ?? ''))
        titles.add(style.attributes['w:styleId']);
  function paragraph(p: XmlElement): Paragraph {
    let text = '';
    const walk = (element: XmlElement) => {
      for (const node of elements(element)) {
        if (docxSkipped.has(node.name)) continue;
        if (node.name === 'w:t') text += textOf(node);
        else if (node.name === 'w:tab') text += '\t';
        else if (node.name === 'w:noBreakHyphen') text += '-';
        else if (node.name === 'w:cr') text += '\n';
        else if (node.name === 'w:br') {
          // Et spalte- eller sideskift først i avsnittet er bare et nytt sted på siden, ikke en ny linje.
          if (!['page', 'column'].includes(node.attributes['w:type']) || text) text += '\n';
        } else walk(node);
      }
    };
    walk(p);
    const style = child(child(p, 'w:pPr'), 'w:pStyle')?.attributes['w:val'];
    return {text, title: Boolean(style && titles.has(style))};
  }
  function blocks(element: XmlElement): Paragraph[] {
    return elements(element).flatMap(node => {
      if (docxSkipped.has(node.name)) return [];
      if (node.name === 'w:p') return [paragraph(node)];
      if (node.name === 'w:tbl')
        return byColumn(
          elements(node)
            .filter(row => row.name === 'w:tr')
            .map(row =>
              elements(row)
                .filter(cell => cell.name === 'w:tc')
                .map(cell => blocks(cell)),
            ),
        );
      return blocks(node);
    });
  }
  return blocks(body);
}

/** Elementene i .odt som ikke er sangtekst: rammer med bilder og tekstbokser, kommentarer, fotnoter og sporede endringer. */
const odtSkipped =
  /^(?:draw|svg|dr3d|chart|form|office:annotation|office:annotation-end|text:note|text:tracked-changes)\b/;
function odtParagraphs(files: Record<string, string>): Paragraph[] {
  if (files.mimetype?.trim() !== 'application/vnd.oasis.opendocument.text') throw new Error('Ikke et tekstdokument');
  if (files['META-INF/manifest.xml']?.includes('encryption-data')) throw new Error('Passordbeskyttet');
  const content = parseXml(files['content.xml']);
  const body = child(child(content, 'office:body'), 'office:text');
  if (!body) throw new Error('Mangler dokumentet');
  // Navnet på en stil følges gjennom foreldrestilene. Word oversetter navnet (Tittel); LibreOffice bruker Title.
  const styles = new Map<string, XmlElement>();
  for (const root of [files['styles.xml'] && parseXml(files['styles.xml']), content])
    for (const group of root ? elements(root) : [])
      for (const style of elements(group))
        if (style.name === 'style:style') styles.set(style.attributes['style:name'], style);
  const titleStyle = (name: string | undefined, depth = 0): boolean => {
    const style = name === undefined ? undefined : styles.get(name);
    if (!style || depth > 20) return false;
    if ([name, style.attributes['style:display-name']].some(value => /^(?:title|tittel)$/i.test(value ?? '')))
      return true;
    return titleStyle(style.attributes['style:parent-style-name'], depth + 1);
  };
  function paragraph(p: XmlElement): Paragraph {
    let text = '';
    const walk = (element: XmlElement) => {
      for (const node of element.children) {
        // Mellomrom i XML-teksten er ett mellomrom; flere mellomrom og tabulatorer står som egne elementer.
        if (typeof node === 'string') text += node.replace(/[ \t\r\n]+/g, ' ');
        else if (odtSkipped.test(node.name)) continue;
        else if (node.name === 'text:s') text += ' '.repeat(Number(node.attributes['text:c'] ?? 1) || 1);
        else if (node.name === 'text:tab') text += '\t';
        else if (node.name === 'text:line-break') text += '\n';
        else walk(node);
      }
    };
    walk(p);
    return {text, title: p.name === 'text:h' || titleStyle(p.attributes['text:style-name'])};
  }
  function rows(table: XmlElement): XmlElement[] {
    return elements(table).flatMap(node =>
      node.name === 'table:table-row'
        ? [node]
        : /^table:table-(?:header-)?rows?(?:-group)?$/.test(node.name)
          ? rows(node)
          : [],
    );
  }
  function blocks(element: XmlElement): Paragraph[] {
    return elements(element).flatMap(node => {
      if (odtSkipped.test(node.name)) return [];
      if (node.name === 'text:p' || node.name === 'text:h') return [paragraph(node)];
      if (node.name === 'table:table')
        return byColumn(
          rows(node).map(row =>
            elements(row)
              .filter(cell => cell.name === 'table:table-cell' || cell.name === 'table:covered-table-cell')
              .map(cell => blocks(cell)),
          ),
        );
      return blocks(node);
    });
  }
  return blocks(body);
}

/** Gruppene i RTF som ikke er sangtekst. Grupper som starter med `\*`, hoppes også over. */
const rtfSkipped = new Set([
  'colortbl',
  'info',
  'pict',
  'object',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf',
  'footnote',
  'annotation',
  'shp',
  'shprslt',
  'shppict',
  'nonshppict',
  'do',
  'fldinst',
  'xe',
  'tc',
  'txe',
  'pntext',
  'listtext',
  'falt',
  'upr',
  'template',
  'revtbl',
  'rsidtbl',
  'listtable',
  'listoverridetable',
  'filetbl',
  'pgdsctbl',
  'ftnsep',
  'ftnsepc',
  'ftncn',
  'aftnsep',
  'aftnsepc',
  'aftncn',
  'pnseclvl',
]);
/** Tegnene RTF har egne kontrollord for. */
const rtfCharacters: Record<string, string> = {
  emdash: '\u2014',
  endash: '\u2013',
  emspace: '\u2003',
  enspace: '\u2002',
  qmspace: '\u2005',
  bullet: '\u2022',
  lquote: '\u2018',
  rquote: '\u2019',
  ldblquote: '\u201C',
  rdblquote: '\u201D',
};
/** Tegnsettet til et skrifttegnsett (`\fcharsetN`); 0 og 1 er dokumentets eget. */
const rtfCharsets: Record<number, number> = {
  77: 10000,
  128: 932,
  129: 949,
  134: 936,
  136: 950,
  161: 1253,
  162: 1254,
  163: 1258,
  177: 1255,
  178: 1256,
  186: 1257,
  204: 1251,
  222: 874,
  238: 1250,
};
const codepageLabels: Record<number, string> = {
  10000: 'macintosh',
  932: 'shift_jis',
  949: 'euc-kr',
  936: 'gbk',
  950: 'big5',
};
const decoders = new Map<number, TextDecoder>();
function codepageDecoder(codepage: number) {
  let decoder = decoders.get(codepage);
  if (!decoder) {
    try {
      decoder = new TextDecoder(codepageLabels[codepage] ?? `windows-${codepage}`);
    } catch {
      decoder = new TextDecoder('windows-1252');
    }
    decoders.set(codepage, decoder);
  }
  return decoder;
}
interface RtfState {
  /** text: sangtekst; skip: ikke sangtekst; fonts og styles: skrift- og stiltabellen. */
  mode: 'text' | 'skip' | 'fonts' | 'styles';
  /** Antall reservetegn etter `\uN`. */
  uc: number;
  font: number | undefined;
  style: number;
  /** Skjult tekst eller slettet tekst i sporede endringer. */
  hidden: boolean;
  table: boolean;
}
/** Avsnittene i et RTF-dokument (#192). Tabeller leses kolonne for kolonne, som i #191. */
function rtfParagraphs(bytes: Uint8Array): Paragraph[] {
  if (!/^\{\\rtf/.test(String.fromCharCode(...bytes.subarray(0, 5)))) throw new Error('Ikke en RTF-fil');
  let codepage = 1252,
    defaultFont: number | undefined;
  const fonts = new Map<number, number>(),
    titles = new Set<number>();
  // Oppføringen i skrift- eller stiltabellen som leses: nummer, tegnsett og navn fram til semikolon.
  let entry = {number: 0, codepage: 0, kind: 's', name: ''};
  const result: Paragraph[] = [];
  let rows: Paragraph[][][] = [],
    row: Paragraph[][] = [],
    cell: Paragraph[] = [];
  let text = '',
    pending: number[] = [],
    pendingCodepage = 0,
    fallback = 0;
  let state: RtfState = {mode: 'text', uc: 1, font: undefined, style: 0, hidden: false, table: false};
  const stack: RtfState[] = [];
  const fontCodepage = () => fonts.get(state.font ?? defaultFont ?? -1) || codepage;
  const flush = () => {
    if (pending.length) text += codepageDecoder(pendingCodepage).decode(new Uint8Array(pending));
    pending = [];
  };
  const add = (value: string) => {
    if (state.mode === 'skip' || (state.mode === 'text' && state.hidden)) return;
    flush();
    if (state.mode === 'text') text += value;
    else entry.name += value;
  };
  const addByte = (byte: number) => {
    if (state.mode !== 'text' || state.hidden) {
      if (state.mode === 'fonts' || state.mode === 'styles') entry.name += String.fromCharCode(byte);
      return;
    }
    const current = fontCodepage();
    if (pending.length && current !== pendingCodepage) flush();
    pendingCodepage = current;
    pending.push(byte);
  };
  const endEntry = () => {
    if (state.mode === 'fonts') fonts.set(entry.number, entry.codepage);
    else if (
      entry.kind === 's' &&
      entry.name.split(',').some(name => /^(?:title|tittel|heading [1-9]|overskrift [1-9])$/i.test(name.trim()))
    )
      titles.add(entry.number);
    entry = {number: 0, codepage: 0, kind: 's', name: ''};
  };
  const flushTable = () => {
    if (cell.length) row.push(cell);
    if (row.length) rows.push(row);
    if (rows.length) result.push(...byColumn(rows));
    rows = [];
    row = [];
    cell = [];
  };
  const endParagraph = () => {
    flush();
    const paragraph = {text: text.replace(/[\u2028\u2029]/g, '\n'), title: titles.has(state.style)};
    text = '';
    if (state.table) cell.push(paragraph);
    else {
      flushTable();
      result.push(paragraph);
    }
  };
  const control = (word: string, parameter: number | undefined) => {
    if (state.mode === 'fonts' || state.mode === 'styles') {
      if (state.mode === 'fonts' ? word === 'f' : ['s', 'cs', 'ts', 'ds'].includes(word)) {
        entry.number = parameter ?? 0;
        entry.kind = state.mode === 'fonts' ? 's' : word;
      } else if (word === 'fcharset') entry.codepage = rtfCharsets[parameter ?? 0] ?? 0;
      else if (word === 'cpg') entry.codepage = parameter ?? 0;
      else if (rtfSkipped.has(word)) state.mode = 'skip';
      return;
    }
    if (state.mode === 'skip') return;
    if (rtfSkipped.has(word)) state.mode = 'skip';
    else if (word === 'fonttbl') state.mode = 'fonts';
    else if (word === 'stylesheet') state.mode = 'styles';
    else if (word === 'ansicpg') codepage = parameter ?? codepage;
    else if (word === 'mac') codepage = 10000;
    else if (word === 'deff') defaultFont = parameter;
    else if (word === 'uc') state.uc = parameter ?? 1;
    else if (word === 'f') state.font = parameter;
    else if (word === 's') state.style = parameter ?? 0;
    else if (word === 'v' || word === 'deleted') state.hidden = parameter !== 0;
    else if (word === 'plain') {
      state.hidden = false;
      state.font = undefined;
    } else if (word === 'pard') {
      state.style = 0;
      state.table = false;
    } else if (word === 'intbl') state.table = true;
    // Et avsnitt som er skjult i sin helhet, med avsnittstegnet, forsvinner uten å gi en tom linje.
    else if (word === 'par' || word === 'nestcell') {
      flush();
      if (state.hidden && !text) return;
      endParagraph();
    }
    // Word avslutter avsnittet før et seksjonsskift med \sect i stedet for \par, men skriver også \par \sect.
    else if (word === 'sect') {
      flush();
      if (text) endParagraph();
    } else if (word === 'cell') {
      endParagraph();
      row.push(cell);
      cell = [];
    } else if (word === 'row') {
      rows.push(row);
      row = [];
    } else if (word === 'line') add('\n');
    else if (word === 'tab') add('\t');
    // Et spalte- eller sideskift først i avsnittet er bare et nytt sted på siden, ikke en ny linje.
    else if (word === 'page' || word === 'column') {
      flush();
      if (text) add('\n');
    } else if (word === 'u' && parameter !== undefined) {
      add(String.fromCharCode(parameter < 0 ? parameter + 65536 : parameter));
      fallback = state.uc;
    } else if (rtfCharacters[word]) add(rtfCharacters[word]);
  };
  let at = 0;
  while (at < bytes.length) {
    const byte = bytes[at++];
    if (byte === 0x7b) {
      stack.push(state);
      state = {...state};
      fallback = 0;
      // En gruppe som starter med \*, er en tilvalgt del som hoppes over.
      if (bytes[at] === 0x5c && bytes[at + 1] === 0x2a) state.mode = 'skip';
    } else if (byte === 0x7d) {
      if (!stack.length) throw new Error('Feil i RTF');
      flush();
      state = stack.pop()!;
      fallback = 0;
    } else if (byte === 0x5c) {
      const next = bytes[at];
      if (next === undefined) throw new Error('Ufullstendig RTF');
      if ((next >= 0x61 && next <= 0x7a) || (next >= 0x41 && next <= 0x5a)) {
        let end = at;
        while (end < bytes.length && /[a-zA-Z]/.test(String.fromCharCode(bytes[end]))) end++;
        const word = String.fromCharCode(...bytes.subarray(at, end));
        let digits = end;
        if (bytes[digits] === 0x2d) digits++;
        while (digits < bytes.length && bytes[digits] >= 0x30 && bytes[digits] <= 0x39) digits++;
        const number = String.fromCharCode(...bytes.subarray(end, digits));
        const parameter = /\d/.test(number) ? Number(number) : undefined;
        at = /\d/.test(number) ? digits : end;
        if (bytes[at] === 0x20) at++;
        // \binN står foran N byte med binærdata.
        if (word === 'bin') at += parameter ?? 0;
        else if (fallback > 0 && word !== 'u') fallback--;
        else control(word, parameter);
      } else if (next === 0x27) {
        const hex = String.fromCharCode(bytes[at + 1], bytes[at + 2]);
        at += 3;
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new Error('Feil i RTF');
        if (fallback > 0) fallback--;
        else addByte(parseInt(hex, 16));
      } else {
        at++;
        if (fallback > 0) fallback--;
        else if (next === 0x5c || next === 0x7b || next === 0x7d) add(String.fromCharCode(next));
        else if (next === 0x0a || next === 0x0d) control('par', undefined);
        else if (next === 0x7e) add('\u00A0');
        else if (next === 0x5f) add('-');
      }
    } else if (byte === 0x0a || byte === 0x0d) continue;
    else if (fallback > 0) fallback--;
    else if (byte === 0x3b && (state.mode === 'fonts' || state.mode === 'styles')) endEntry();
    else if (byte === 0x09) add('\t');
    else if (byte >= 0x80) addByte(byte);
    else if (byte >= 0x20) add(String.fromCharCode(byte));
  }
  if (stack.length) throw new Error('Ufullstendig RTF');
  endParagraph();
  flushTable();
  return result;
}

/** Avsnittene i et Word- eller LibreOffice-dokument, som er en zip-fil med XML. */
function zipParagraphs(filename: string, bytes: Uint8Array): Paragraph[] {
  const docx = /\.docx$/i.test(filename);
  const parts = docx
    ? ['word/document.xml', 'word/styles.xml']
    : ['mimetype', 'content.xml', 'styles.xml', 'META-INF/manifest.xml'];
  const zip = unzipSync(bytes, {filter: file => parts.includes(file.name)});
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const files = Object.fromEntries(Object.entries(zip).map(([name, data]) => [name, decoder.decode(data)]));
  if (!files[parts[docx ? 0 : 1]]) throw new Error('Mangler dokumentet');
  return docx ? docxParagraphs(files) : odtParagraphs(files);
}

/**
 * Avsnittene som ChordPro (#191, #192, #193): ett avsnitt per linje i rekkefølge, linjeskift inne i avsnitt som nye
 * linjer og høyst én tom linje på rad. Er første avsnitt med tekst en tittel, blir det `{title: …}`. Kaster når
 * avsnittene ikke har tekst.
 */
export function documentText(paragraphs: Paragraph[]): string {
  const first = paragraphs.find(p => p.text.trim());
  if (!first) throw new Error('Dokumentet har ingen tekst');
  const lines: string[] = [];
  for (const p of paragraphs) {
    if (p === first && p.title) continue;
    for (const line of p.text.split('\n'))
      if (line.trim()) lines.push(line);
      else if (lines.length && lines.at(-1)) lines.push('');
  }
  while (lines.length && !lines.at(-1)) lines.pop();
  const title = first.title ? [`{title: ${first.text.replace(/\s+/g, ' ').trim()}}`] : [];
  return [...title, ...lines].join('\n') + '\n';
}

/**
 * Teksten i et Word-, LibreOffice- eller RTF-dokument som ChordPro (#191, #192). Er første avsnitt med tekst
 * formatert som Tittel eller Overskrift, blir det `{title: …}`. Kaster når dokumentet ikke kan leses eller ikke har
 * tekst.
 */
export function readDocument(filename: string, bytes: Uint8Array): string {
  return documentText(/\.rtf$/i.test(filename) ? rtfParagraphs(bytes) : zipParagraphs(filename, bytes));
}
