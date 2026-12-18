import {actionButton, icon} from './controls.ts';
import {element} from './dom.ts';
import {tempoText} from '../domain/song-details.ts';
import {createMetronome, type ClickSound} from '../domain/metronome.ts';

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
    heard: () => (context ? (context.currentTime - (context.outputLatency || 0)) * 1000 : 0),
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

/**
 * Tempopillen (D11) med avspilling og puls. Avspillingen overlever at pillen tegnes på nytt, men stopper når
 * en annen sang eller et annet tempo vises og når appen havner i bakgrunnen. Siden som viser pillen, kaller
 * `stop` når den forlates.
 */
export function createTempoPlayer() {
  let button: {node: HTMLButtonElement; text: HTMLElement; field: HTMLElement; bpm: number} | undefined;
  const sound = webAudioSound();
  const metronome = createMetronome({
    sound,
    changed: () => {
      reflect();
      pulse();
    },
  });
  let pulseFrame = 0;
  /** Viser pulsen i tempoteksten, bilde for bilde til den er ferdig. */
  function pulse() {
    cancelAnimationFrame(pulseFrame);
    const strength = metronome.pulse();
    if (strength) button?.text.style.setProperty('--pulse', `${strength * 100}%`);
    else button?.text.style.removeProperty('--pulse');
    if (strength !== undefined) pulseFrame = requestAnimationFrame(pulse);
  }
  function reflect() {
    if (!button) return;
    const playing = metronome.playing();
    button.node.setAttribute('aria-label', `${playing ? 'Stopp tempo' : 'Spill av tempo'}, ${tempoText(button.bpm)}`);
    button.field.toggleAttribute('data-playing', playing);
    button.field.replaceChildren(icon(playing ? 'stopp' : 'spill'));
  }
  const stop = () => {
    metronome.stop();
    pulse();
  };
  // I bakgrunnen kan telefonen stenge lyden uten at appen merker det: appen slipper den selv.
  const background = () => {
    stop();
    sound.release();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') background();
  });
  addEventListener('pagehide', background);
  return {
    /** Sangvisningen viser sangen `songId` med tempoet `bpm` (0 uten tempo). */
    shown: (songId: string | null, bpm: number) => metronome.shown(songId, bpm),
    stop,
    /** Tempopillen (D11) for sangen `songId` med tempoet `bpm`: hele pillen er én knapp. */
    button(songId: string, bpm: number) {
      const node = actionButton('', () => {
        if (metronome.playing()) metronome.stop();
        else metronome.start(songId, bpm);
      });
      node.className = 'song-key tempo-pill';
      const text = element('span', tempoText(bpm), 'tempo-pill-text'),
        field = element('span', undefined, 'tempo-pill-field');
      node.append(text, field);
      button = {node, text, field, bpm};
      reflect();
      return node;
    },
  };
}
