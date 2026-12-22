/** En sangfil på GitHub: bare det som trengs for å finne og hente den. */
export interface RegisterEntry {
  title: string;
  artist: string;
  source: string;
  url: string;
}

/** Registeret følger med appen som en egen fil. Den leses først når denne kalles, og bare én gang. */
export const loadSongRegister = async (): Promise<RegisterEntry[]> =>
  (await import('../../assets/song-register/register.json')).default;
