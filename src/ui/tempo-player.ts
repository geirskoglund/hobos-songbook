import {actionButton, icon} from './controls.ts';
import {element} from './dom.ts';
import {tempoText} from '../domain/song-details.ts';
import type {ClickSound} from '../domain/metronome.ts';
import {currentPage} from './layout.ts';
import {tempoPlayback, type TempoPlace} from './tempo-rules.ts';

/** Klikket: én kort, dempet tone som lages i appen. */
const clickLength = 0.03,
  clickPitch = 1600;

/**
 * Lydkilden for klikkene. Lyden lages først ved første trykk på play. Lydøkten er «ambient», så
 * enhetens demping og lydløs-bryter gjelder; appen overstyrer dem ikke. `release` slipper koblingen
 * til lyden, siden telefonen kan stenge den mens appen er i bakgrunnen; neste play lager en ny.
 */
function webAudioSound(): ClickSound & {release(): void} {
  let context: AudioContext | undefined, click: AudioBuffer | undefined;
  let sources: AudioBufferSourceNode[] = [];
  function ready() {
    if (!context) {
      const session = (navigator as Navigator & {audioSession?: {type: string}}).audioSession;
      if (session) session.type = 'ambient';
      context = new AudioContext();
      const rate = context.sampleRate,
        samples = Math.round(clickLength * rate);
      click = context.createBuffer(1, samples, rate);
      const data = click.getChannelData(0);
      for (let i = 0; i < samples; i++)
        data[i] = Math.sin((2 * Math.PI * clickPitch * i) / rate) * Math.exp((-6 * i) / samples) * 0.8;
    }
    if (context.state !== 'running') void context.resume();
    return context;
  }
  return {
    now: () => ready().currentTime * 1000,
    play(at, ended) {
      const audio = ready(),
        source = audio.createBufferSource();
      source.buffer = click!;
      source.connect(audio.destination);
      source.onended = () => {
        sources = sources.filter(item => item !== source);
        ended?.();
      };
      source.start(at / 1000);
      sources.push(source);
    },
    silence() {
      for (const source of sources) {
        source.onended = null;
        source.stop();
        source.disconnect();
      }
      sources = [];
    },
    release() {
      const old = context;
      context = undefined;
      void old?.close().catch(() => undefined);
    },
  };
}

export type TempoPlayer = ReturnType<typeof createTempoPlayer>;

/**
 * Tempoavspillingen i hele appen, med tempopillen (D11) i sangen og avspilleren på sangradene (#332). Den
 * stopper når siden forlates og når appen havner i bakgrunnen. Reglene står i tempo-rules.ts.
 */
export function createTempoPlayer() {
  const sound = webAudioSound();
  const playback = tempoPlayback({
    sound,
    frame: run => {
      const id = requestAnimationFrame(run);
      return () => cancelAnimationFrame(id);
    },
  });
  // I bakgrunnen kan telefonen stenge lyden uten at appen merker det: appen slipper den selv.
  const background = () => {
    playback.stop();
    sound.release();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') background();
  });
  addEventListener('pagehide', background);
  // Alle veier til en annen side ender i showPage, som melder ny layout.
  document.addEventListener('app-layout', () => playback.page(currentPage()));
  /** Knappen som spiller av `bpm`. Pulsen vises i `pulsing`, og play eller stopp der `mark` setter det. */
  function button(
    place: TempoPlace,
    id: string,
    bpm: number,
    parts: {className: string; content: HTMLElement[]; pulsing: HTMLElement; mark: (playing: boolean) => void},
  ) {
    const node = actionButton('', () => toggle());
    node.className = parts.className;
    node.append(...parts.content);
    const toggle = playback.add(place, id, bpm, {
      playing(on) {
        node.setAttribute('aria-label', `${on ? 'Stopp tempo' : 'Spill av tempo'}, ${tempoText(bpm)}`);
        parts.mark(on);
      },
      pulse(strength) {
        if (strength) parts.pulsing.style.setProperty('--pulse', `${strength * 100}%`);
        else parts.pulsing.style.removeProperty('--pulse');
      },
    });
    return node;
  }
  return {
    /** Siden `place` viser nå tempoene `tempo` gir; 0 for det den ikke viser. */
    shown: playback.shown,
    /** Tempopillen (D11) for sangen `songId` med tempoet `bpm`: hele pillen er én knapp. */
    pill(songId: string, bpm: number) {
      const text = element('span', tempoText(bpm), 'tempo-pill-text'),
        field = element('span', undefined, 'tempo-pill-field');
      return button('reader', songId, bpm, {
        className: 'song-key tempo-pill',
        content: [text, field],
        pulsing: text,
        mark(playing) {
          field.toggleAttribute('data-playing', playing);
          field.replaceChildren(icon(playing ? 'stopp' : 'spill'));
        },
      });
    },
    /** Avspilleren på raden `id` i Sanger eller i setlisten. */
    row(place: 'library' | 'setlist', id: string, bpm: number) {
      const field = element('span', undefined, 'row-tempo-field'),
        number = element('span', String(bpm));
      return button(place, id, bpm, {
        className: 'row-tempo',
        content: [field],
        pulsing: field,
        mark(playing) {
          field.toggleAttribute('data-playing', playing);
          field.replaceChildren(icon(playing ? 'stopp' : 'spill'), number);
        },
      });
    },
  };
}
