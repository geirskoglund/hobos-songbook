/**
 * Laster ned en fil gjennom nettleserens vanlige nedlasting, uten dialog i appen: tekst i UTF-8 (#206)
 * eller en ZIP (#207). Alt skjer på enheten, så det virker uten nett.
 */
export function downloadFile(filename: string, data: string | Uint8Array) {
  const part = typeof data === 'string' ? data : new Uint8Array(data),
    type = typeof data === 'string' ? 'text/plain;charset=utf-8' : 'application/zip';
  const url = URL.createObjectURL(new Blob([part], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
