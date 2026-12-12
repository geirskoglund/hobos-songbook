import {paintAnnotations} from './annotations.ts';
import {createChartDock} from './chart-dock.ts';
import {element} from './dom.ts';
import {renderContent, type DynamicsContext} from './song-content.ts';
import type {parseChordPro} from '../domain/chordpro.ts';
import {gripKey, transposeChord, transposeGrid} from '../domain/personal.ts';
import {selectSongGrid} from '../domain/song-grid.ts';
import {shownTempo} from '../domain/song-details.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import {importedSong} from '../domain/song.ts';

export interface SongViewOptions {
  song: Song;
  parsed: ReturnType<typeof parseChordPro>;
  /** Personlig tilstand slik den er når visningen tegnes. */
  personal: SongPersonal;
  /** Personlig tilstand slik den er nå, også etter at et refrengvalg er lagret. */
  current: () => SongPersonal;
  /** Redigeringsverktøylinjen, når sangen vises i redigeringsmodus. */
  toolbar?: HTMLElement;
  /** Tempopillen (D11), som selv er play-knappen, når tempoet er over 0. */
  tempoButton: (bpm: number) => HTMLElement;
  chartReleased: boolean;
  chartChanged: (released: boolean) => void;
  /** Lagrer om en gjentatt refrengforekomst skal vises utfoldet. */
  saveChorus: (occurrence: string, expanded: boolean) => Promise<void>;
  chorusSaved: () => void;
  chorusFailed: () => void;
}

export interface SongView {
  title: HTMLElement;
  metadata: HTMLElement;
  chartArea: HTMLElement;
  body: HTMLElement;
  disposeChart: () => void;
}

/**
 * Tegner sangen i `article`: tittel, metadata, akkordskjema og sangtekst med refreng. Med `previous`
 * fylles den viste sangflaten på stedet, uten at den byttes ut eller tømmes (#220).
 */
export function renderSongView(article: HTMLElement, options: SongViewOptions, previous?: SongView): SongView {
  const {song, parsed, personal, current, toolbar} = options,
    editing = Boolean(toolbar);
  const title = previous?.title ?? element('h1'),
    metadata = previous?.metadata ?? element('div', undefined, 'song-metadata'),
    chartArea = previous?.chartArea ?? element('div', undefined, 'chart-area'),
    body = previous?.body ?? element('div');
  title.textContent = parsed.title;
  title.id = 'song-title';
  title.tabIndex = -1;
  if (!previous) article.replaceChildren(...(toolbar ? [toolbar] : []), title, metadata, chartArea, body);
  const pills = document.createDocumentFragment();
  if (parsed.key) {
    const key = element('span', parsed.key, 'song-key');
    key.setAttribute('aria-label', `Toneart: ${parsed.key}`);
    pills.append(key);
  }
  let disposeDock = () => {};
  let chartReleased = options.chartReleased;
  showMetadata();
  // Pillene: toneart, capo, stemming, takt, tempo.
  const time = element('span', parsed.time, 'song-key');
  time.setAttribute('aria-label', `Takt: ${parsed.time}`);
  pills.append(time);
  // Eget tempo vises bare i en importert sang uten tempo, uten egen merking (#223).
  const tempo = shownTempo(parsed.tempo, current(), importedSong(song));
  if (tempo) pills.append(options.tempoButton(tempo));
  else if (editing) pills.append(element('span', 'Uten tempo', 'song-key'));
  metadata.replaceChildren(pills);
  showChart();
  function showMetadata() {
    const state = current();
    if (state.capo || editing) {
      const key = gripKey(parsed.key, state.capo ?? 0);
      pills.append(
        element('span', state.capo ? `Capo ${state.capo}${key ? `: ${key}` : ''}` : 'Uten capo', 'song-key'),
      );
    }
    if (state.tuning || editing)
      pills.append(element('span', state.tuning || 'Standard stemming', 'song-key song-tuning'));
  }
  function showChart() {
    const state = current(),
      capo = state.capo ?? 0;
    const chosen = selectSongGrid(parsed, state);
    if (chosen) {
      const dock = createChartDock(
        chosen.grids.map(grid => transposeGrid(grid, capo)),
        chosen.source,
        {
          sticky: !editing && !chartReleased,
          interactive: !editing,
          change: sticky => {
            chartReleased = !sticky;
            options.chartChanged(chartReleased);
          },
        },
      );
      chartArea.replaceChildren(dock.element);
      disposeDock = dock.dispose;
    } else chartArea.replaceChildren();
  }
  const capo = personal.capo ?? 0;
  body.id = 'song-body';
  const content = document.createDocumentFragment();
  const dynamicsContext: DynamicsContext = {level: 3, chord: value => transposeChord(value, capo)};
  for (const block of parsed.blocks) {
    dynamicsContext.occurrence = block.kind === 'reference' ? block.occurrence : 'source';
    if (block.kind === 'chorus') {
      const section = element('section', undefined, 'chorus');
      section.dataset.chorusStart = String(block.sourceLine);
      const text = element('div', undefined, 'chorus-text');
      text.append(renderContent(block.content, dynamicsContext));
      const heading = element('h2', 'Refreng');
      heading.dataset.sourceLine = String(block.sourceLine);
      section.append(heading, text);
      content.append(section);
    } else if (block.kind === 'reference') {
      if (!block.content) {
        const missing = element('section', undefined, 'chorus reference'),
          heading = element('h2', 'Refreng');
        missing.dataset.referenceLine = heading.dataset.sourceLine = block.occurrence.replace('line:', '');
        missing.append(heading);
        content.append(missing);
        continue;
      }
      const section = element('section', undefined, 'chorus reference');
      section.dataset.referenceLine = block.occurrence.replace('line:', '');
      const heading = element('h2'),
        button = element('button', 'Refreng');
      button.type = 'button';
      heading.dataset.sourceLine = block.occurrence.replace('line:', '');
      button.setAttribute('aria-label', 'Refreng');
      const text = element('div', undefined, 'chorus-text');
      text.id = `chorus-${block.occurrence.replace(':', '-')}`;
      text.append(renderContent(block.content, dynamicsContext));
      dynamicsContext.spokenLevel = undefined; // The following content stays accessible when this body is collapsed.
      let expanded = !editing && personal.chorus[block.occurrence] === true;
      const reflect = () => {
        button.setAttribute('aria-expanded', String(expanded));
        text.hidden = !expanded;
      };
      button.setAttribute('aria-controls', text.id);
      reflect();
      const toggle = async () => {
        button.disabled = true;
        try {
          await options.saveChorus(block.occurrence, !expanded);
          expanded = !expanded;
          reflect();
          paintAnnotations(body, song, current());
          options.chorusSaved();
        } catch {
          options.chorusFailed();
        } finally {
          button.disabled = false;
        }
      };
      // toggle() viser selv feilen, og lytteren har ingen som venter.
      button.addEventListener('click', () => void toggle());
      if (editing) heading.textContent = 'Refreng';
      else heading.append(button);
      section.append(heading, text);
      content.append(section);
    } else content.append(renderContent([block], dynamicsContext));
  }
  body.replaceChildren(content);
  paintAnnotations(body, song, current());
  return {title, metadata, chartArea, body, disposeChart: () => disposeDock()};
}
