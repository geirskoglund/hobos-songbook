import {actionButton, icon} from './controls.ts';
import {currentPage} from './layout.ts';
import {createMetronome, type ClickSound} from '../domain/metronome.ts';

/** Klikket: én kort, dempet tone som lages i appen. */
const clickLength = 0.03,
  clickPitch = 1600;

/**
 * Lydkilden for klikkene. Lyden lages først ved første trykk på play. Lydøkten er «ambient», så
 * enhetens demping og lydløs-bryter gjelder; appen overstyrer dem ikke.
 */
function webAudioSound(): ClickSound {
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
    play(at) {
      const audio = ready(),
        source = audio.createBufferSource();
      source.buffer = click!;
      source.connect(audio.destination);
      source.onended = () => (sources = sources.filter(item => item !== source));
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
  };
}

/**
 * Play-knappen ved tempoet i sangvisningen. Avspillingen overlever at sangen tegnes på nytt, men stopper
 * når en annen sang eller et annet tempo vises, når sangvisningen forlates og når appen havner i bakgrunnen.
 */
export function createTempoPlayer() {
  let button: HTMLButtonElement | undefined;
  const metronome = createMetronome({
    sound: webAudioSound(),
    later: (run, ms) => {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    },
    changed: () => reflect(),
  });
  function reflect() {
    if (!button) return;
    const playing = metronome.playing();
    button.setAttribute('aria-label', playing ? 'Stopp tempo' : 'Spill av tempo');
    button.replaceChildren(icon(playing ? 'stopp' : 'spill'));
  }
  const stop = () => metronome.stop();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stop();
  });
  addEventListener('pagehide', stop);
  document.addEventListener('app-layout', () => {
    if (currentPage() !== 'reader') stop();
  });
  return {
    /** Sangvisningen viser sangen `songId` med tempoet `bpm` (0 uten tempo). */
    shown: (songId: string | null, bpm: number) => metronome.shown(songId, bpm),
    stop,
    /** Knappen for sangen `songId` med tempoet `bpm`. */
    button(songId: string, bpm: number) {
      const node = actionButton('', () => {
        if (metronome.playing()) metronome.stop();
        else metronome.start(songId, bpm);
      });
      node.className = 'tempo-play';
      button = node;
      reflect();
      return node;
    },
  };
}
