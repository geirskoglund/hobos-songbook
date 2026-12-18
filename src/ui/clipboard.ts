export async function copyText(text: string, mount: HTMLElement) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(text);
  } catch {
    const focus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.className = 'sr-only';
    mount.append(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error('Utklippstavlen er utilgjengelig.');
    } finally {
      field.remove();
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus({preventScroll: true});
    }
  }
}

/**
 * Skriver til utklippstavlen straks, med teksten som kommer senere, så telefonen godtar det som en del av
 * brukerens trykk (#297). Avvises `text`, kopieres ingenting. Uten ClipboardItem, eller når skrivingen
 * nektes, kopieres teksten som før når den er klar.
 */
export async function copyWhenReady(text: Promise<string>, mount: HTMLElement) {
  let written: Promise<void> | undefined;
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      written = navigator.clipboard.write([
        new ClipboardItem({'text/plain': text.then(value => new Blob([value], {type: 'text/plain'}))}),
      ]);
      written.catch(() => {});
    }
  } catch {
    written = undefined;
  }
  const value = await text;
  try {
    if (!written) throw new Error();
    await written;
  } catch {
    await copyText(value, mount);
  }
}
