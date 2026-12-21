import {directive, isChord, parseChordPro} from './chordpro.ts';

// Rå tagger i en sang hentet fra nettet ryddes før sangen vises (#324). Filene er fremmede: linjene leses i steg, så
// ingen linje kan låse appen.

interface Tag {
  name: string;
  value: string;
  /** Verdien står etter kolon. */
  colon: boolean;
}
/** En linje slik den blir: en tagg appen kjenner, en tekst, en kommentar, eller en kommentar som hører til tittelen. */
interface Line {
  kind: 'tag' | 'text' | 'comment' | 'credit';
  text: string;
}

const credits = /^(?:artist|st|subtitle)$/,
  comments = /^(?:c|comment|ci|comment_italic|comment_box|cb|highlight)$/,
  parts = /^(?:start_of_[a-z_]+|so[vtb])$/,
  /** Tagger uten verdi som også kjennes igjen midt i en linje. Andre ord i klammer der er tekst, som «{STOP}». */
  bare = /^(?:(?:start|end)_of_[a-z_]+|[se]o[cvtbg]|chorus|n[sgpl])$/;

/** Taggene appen kjenner, slått opp i tolkeren av sanger. */
const knownNames = new Map<string, boolean>();
function known(name: string) {
  let result = knownNames.get(name);
  if (result === undefined) {
    result = /^[a-z_]+$/.test(name) && parseChordPro(`{${name}}`, '').blocks[0]?.kind !== 'unknown';
    // Navnene kommer fra fremmede filer, så bare taggene appen kjenner, huskes.
    if (result) knownNames.set(name, result);
  }
  return result;
}

/** Taggen i `inner`, det som står mellom klammene. Også med feil som mellomrom først og semikolon for kolon. */
function readTag(inner: string): Tag | undefined {
  const text = inner.trim(),
    name = /^[a-z_][a-z_-]*/i.exec(text)?.[0] ?? '',
    rest = text.slice(name.length),
    after = rest.trimStart(),
    colon = /^[:;]/.test(after);
  if (/^define/i.test(name)) return {name: 'define', value: '', colon};
  if (rest ? !colon && (!name || after === rest) : !name) return;
  return {name: name.toLowerCase(), value: (colon ? after.slice(1) : after).trim(), colon};
}

/** Navnet på delen. Egenskaper som `x="100%"` er ikke et navn, men `label` er det. */
function partName(value: string) {
  const label = /\blabel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(value);
  if (label) return (label[1] ?? label[2]).trim();
  return /(?:^|\s)[\w-]+\s*=\s*["'\d]/.test(value) ? '' : value;
}

/** Linjen taggen blir til, eller ingenting når taggen fjernes. `source` er taggen slik den står i filen. */
function converted({name, value}: Tag, source: string): Line | undefined {
  if (known(name)) return {kind: 'tag', text: directive(source) ? source : `{${name}: ${value}}`};
  const text = parts.test(name) ? partName(value) : credits.test(name) || comments.test(name) ? value : '';
  if (text) return {kind: credits.test(name) ? 'credit' : 'comment', text};
}

/** Akkorder fjernes aldri: et notat i klammer med akkorder i er ikke en tagg. */
const hasChords = (value: string) => value.split('[').some(part => isChord(part.slice(0, part.indexOf(']'))));

/** En tagg der én av klammene mangler eller er byttet ut, som `{key: G]`. */
function brokenTag(inner: string): Tag | undefined {
  const tag = readTag(inner);
  if (!tag) return;
  const {name, value, colon} = tag,
    ours = known(name) || credits.test(name) || comments.test(name) || parts.test(name);
  if (!ours || !(colon || (comments.test(name) && value))) return;
  const wrong = [')(', ']['].some(([end, start]) => value.endsWith(end) && !value.includes(start));
  return {...tag, value: wrong ? value.slice(0, -1).trimEnd() : value};
}

/** Klammene som hører sammen, fra plassen til den første til plassen til den andre. */
function pairs(line: string) {
  const open: number[] = [],
    found = new Map<number, number>();
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '{') open.push(i);
    else if (line[i] === '}' && open.length) found.set(open.pop()!, i);
  }
  return found;
}

/** Linjene `line` blir til. Sangtekst og akkorder står som før. */
function cleanLine(line: string): Line[] {
  const trimmed = line.trim(),
    unchanged: Line[] = [{kind: 'text', text: line}];
  if (!line.includes('{')) {
    // Bare den første klammen mangler: «st:Navn}».
    const tag = trimmed.endsWith('}') ? brokenTag(trimmed.replace(/^\[/, '').slice(0, -1)) : undefined,
      result = tag?.colon ? converted(tag, '') : undefined;
    return result ? [result] : unchanged;
  }
  // En linje som bare er en plassholder for en verdi, som «Key: %{key}».
  if (/^[^:{}]*:\s*%\{[^{}]*\}$/.test(trimmed)) return [];
  const closing = pairs(trimmed);
  if (closing.get(0) === trimmed.length - 1) {
    const tag = readTag(trimmed.slice(1, -1));
    if (!tag) return unchanged;
    if (known(tag.name) && directive(line)) return [{kind: 'tag', text: line}];
    const result = converted(tag, trimmed);
    if (result) return [result];
    return hasChords(tag.value) ? unchanged : [];
  }
  return cleanMixed(line, pairs(line)) ?? unchanged;
}

/** En linje med både tagger og annet, eller ingenting når den ikke har tagger. */
function cleanMixed(line: string, closing: Map<number, number>): Line[] | undefined {
  const lines: Line[] = [];
  let text = '',
    changed = false;
  const flush = () => {
    // Klammer til overs etter en tagg hører til den.
    if (/[^\s}]/.test(text)) lines.push({kind: 'text', text});
    text = '';
  };
  for (let i = 0; i < line.length;) {
    if (line[i] !== '{') {
      const next = line.indexOf('{', i),
        end = next < 0 ? line.length : next;
      text += line.slice(i, end);
      i = end;
      continue;
    }
    const end = closing.get(i),
      first = !/[^\s}]/.test(text);
    if (end === undefined) {
      const next = line.indexOf('{', i + 1),
        stop = next < 0 ? line.length : next,
        tag = brokenTag(line.slice(i + 1, stop)),
        result = tag && converted(tag, '');
      if (tag && first) {
        flush();
        if (result) lines.push(result);
        changed = true;
        i = stop;
        continue;
      }
      if (tag?.colon && comments.test(tag.name)) {
        changed = true;
        i += /^\{\s*[a-z_]+\s*[:;]/i.exec(line.slice(i, stop))![0].length;
        continue;
      }
    } else if (line[i - 1] === '%') {
      text = text.slice(0, -1);
      changed = true;
      i = end + 1;
      continue;
    } else {
      const source = line.slice(i, end + 1),
        tag = readTag(source.slice(1, -1));
      if (tag && (tag.colon || (bare.test(tag.name) && (!tag.value || parts.test(tag.name))))) {
        const result = converted(tag, source);
        if (!result && hasChords(tag.value)) {
          text += source;
          i = end + 1;
          continue;
        }
        if (first || (result?.kind === 'tag' && !comments.test(tag.name))) {
          flush();
          if (result) lines.push(result);
        } else if (result) text += result.kind === 'tag' ? tag.value : result.text;
        changed = true;
        i = end + 1;
        continue;
      }
    }
    text += '{';
    i++;
  }
  if (!changed) return;
  flush();
  return lines;
}

/** Linjene uten rammene av stjerner med `meta`, som `{comment:**  meta: countin: 4}`. */
function withoutFrames(lines: string[]) {
  const stars = lines.map(line => {
      const tag = directive(line);
      return tag && /^(?:c|comment)$/.test(tag.name) && tag.value.startsWith('*') ? tag.value : undefined;
    }),
    taken = new Set<number>();
  for (let start = 0; start < lines.length; start++) {
    let end = start,
      meta = false;
    for (; stars[end] !== undefined; end++) meta ||= /^\*+\s*meta\s*:/i.test(stars[end]!);
    if (meta) for (let i = start; i < end; i++) if (/^\*+(?:$|\s*meta\s*:)/i.test(stars[i]!)) taken.add(i);
    start = end;
  }
  return taken;
}

/** Teksten i en sangfil fra nettet uten rå tagger. */
export function withoutRawTags(text: string): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '',
    // Annenhver linje og linjeskift.
    pieces = text.slice(bom.length).split(/(\r\n|\n|\r)/),
    lines = pieces.filter((_, i) => i % 2 === 0),
    usual = pieces[1] ?? '\n',
    frames = withoutFrames(lines),
    out: {text: string; end: string}[] = [],
    /** Det som skal stå rett under tittelen, etter plassen i `out`. */
    under = new Map<number, {text: string; end: string}[]>(),
    shown = new Set<string>();
  let title = 0,
    titled = false,
    content = false;
  lines.forEach((line, index) => {
    if (frames.has(index)) return;
    const end = pieces[index * 2 + 1] ?? '',
      commented = /^\s*#+\s*\{/.exec(line)?.[0].length;
    // En tagg filen selv har kommentert ut.
    if (commented && cleanLine(line.slice(commented - 1)).every(({kind}) => kind !== 'text')) return;
    for (const {kind, text} of cleanLine(line)) {
      if (kind === 'credit') {
        const same = text.toLowerCase().replace(/\s+/g, ' ');
        if (shown.has(same)) continue;
        shown.add(same);
        const credit = {text: `{comment: ${text}}`, end};
        if (under.has(title)) under.get(title)!.push(credit);
        else under.set(title, [credit]);
        continue;
      }
      const blank = kind === 'text' && !text.trim();
      if (blank && out.length && !out.at(-1)!.text.trim()) continue;
      out.push({text: kind === 'comment' ? `{comment: ${text}}` : text, end});
      const name = kind === 'tag' ? directive(text)?.name : undefined;
      if (name === 'title' || name === 't') {
        // Tekst før den første tittelen vises under tittelen i appen.
        if (titled || !content) title = out.length;
        titled = true;
      } else if (!blank && (kind !== 'tag' || (name && comments.test(name)))) content = true;
    }
  });
  const all = [...(under.get(0) ?? []), ...out.flatMap((line, i) => [line, ...(under.get(i + 1) ?? [])])];
  return bom + all.map(({text, end}, i) => text + (end || (i < all.length - 1 ? usual : ''))).join('');
}
