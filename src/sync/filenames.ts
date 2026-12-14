export {songFilename, setlistFilename} from '../domain/import.ts';
export function numberedPath(path: string, number: number) {
  if (number === 1) return path;
  const dot = path.lastIndexOf('.'),
    slash = path.lastIndexOf('/');
  return dot > slash ? `${path.slice(0, dot)} (${number})${path.slice(dot)}` : `${path} (${number})`;
}
