import {unzipSync} from 'fflate';

/** Word- og LibreOffice-dokumentene importen gjør om til ChordPro (#191). */
export const documentFile = (filename: string) => /\.(?:docx|odt)$/i.test(filename);

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
}
type XmlNode = XmlElement | string;
/** Et avsnitt med linjeskiftene inne i avsnittet som `\n`, og om stilen gjør det til tittel. */
interface Paragraph {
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

/**
 * Teksten i et Word- eller LibreOffice-dokument som ChordPro (#191): ett avsnitt per linje i dokumentets
 * rekkefølge, linjeskift inne i avsnitt som nye linjer og høyst én tom linje på rad. Er første avsnitt med
 * tekst formatert som Tittel eller Overskrift, blir det `{title: …}`. Kaster når dokumentet ikke kan leses
 * eller ikke har tekst.
 */
export function readDocument(filename: string, bytes: Uint8Array): string {
  const docx = /\.docx$/i.test(filename);
  const parts = docx
    ? ['word/document.xml', 'word/styles.xml']
    : ['mimetype', 'content.xml', 'styles.xml', 'META-INF/manifest.xml'];
  const zip = unzipSync(bytes, {filter: file => parts.includes(file.name)});
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const files = Object.fromEntries(Object.entries(zip).map(([name, data]) => [name, decoder.decode(data)]));
  if (!files[parts[docx ? 0 : 1]]) throw new Error('Mangler dokumentet');
  const paragraphs = docx ? docxParagraphs(files) : odtParagraphs(files);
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
