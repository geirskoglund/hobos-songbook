import type {DynamicLevel} from '../domain/chordpro.ts';
import {dynamicsWaveform, strokeHeight, waveformWidth, type LevelStart} from './dynamics-waveform.ts';

/** A waveform from a fixed left edge. Width and colour follow the level at explicit level changes. */
export function attachDynamicsProfile(body: HTMLElement, hasDynamics: boolean): () => void {
  body.dataset.hasDynamics = String(hasDynamics);
  if (!hasDynamics)
    return () => {
      delete body.dataset.hasDynamics;
    };
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const paths = ([1, 2, 3, 4, 5] as const).map(level => {
    const path = document.createElementNS(ns, 'path');
    path.dataset.level = String(level);
    return {level, path};
  });
  svg.id = 'dynamics-profile';
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.append(...paths.map(({path}) => path));
  body.prepend(svg);
  let frame = 0,
    disposed = false;
  function draw() {
    frame = 0;
    if (disposed) return;
    const bounds = body.getBoundingClientRect(),
      height = body.offsetHeight;
    const starts: LevelStart[] = [];
    for (const row of body.querySelectorAll<HTMLElement>('.dynamic-row')) {
      const rect = row.getBoundingClientRect();
      if (!rect.height || !rect.width) continue;
      const level = Number(row.dataset.dynamicLevel) as DynamicLevel;
      // Whole layout units (1/64 px), so that the scroll position cannot move a level change by a rounding error.
      const y = Math.max(0, Math.round((rect.top - bounds.top) * 64) / 64);
      if (starts.at(-1)?.level !== level) starts.push({y: starts.length ? y : 0, level});
    }
    // An inactive page already hides its descendants. Retain the last valid geometry
    // instead of scheduling a display:none write that can outlive the hidden page.
    if (!starts.length || !height) return;
    svg.style.width = `${waveformWidth}px`;
    svg.style.height = `${height}px`;
    svg.setAttribute('viewBox', `0 0 ${waveformWidth} ${height}`);
    const strokes = dynamicsWaveform(starts, height);
    for (const {level, path} of paths)
      path.setAttribute(
        'd',
        strokes
          .filter(stroke => stroke.level === level)
          .map(({y, width}) => `M0 ${y}h${width.toFixed(1)}v${strokeHeight}H0z`)
          .join(''),
      );
  }
  const schedule = () => {
    if (!frame && !disposed) frame = requestAnimationFrame(draw);
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(body);
  body.querySelectorAll('.dynamic-row').forEach(row => resize.observe(row));
  const mutation = new MutationObserver(schedule);
  mutation.observe(body, {subtree: true, attributes: true, attributeFilter: ['hidden']});
  const refresh = () => {
    cancelAnimationFrame(frame);
    draw();
  };
  document.addEventListener('app-layout', refresh);
  schedule();
  return () => {
    disposed = true;
    document.removeEventListener('app-layout', refresh);
    cancelAnimationFrame(frame);
    resize.disconnect();
    mutation.disconnect();
    svg.remove();
    delete body.dataset.hasDynamics;
  };
}
