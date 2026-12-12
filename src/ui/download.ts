/**
 * Laster ned en tekstfil i UTF-8 gjennom nettleserens vanlige nedlasting, uten dialog i appen (#206). Alt
 * skjer på enheten, så det virker uten nett.
 */
export function downloadFile(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], {type: 'text/plain;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
