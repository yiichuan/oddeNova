export interface GenreAnnotation {
  sha256: string;
  heard: string;
  styles: { id: string; role: string; reason: string }[];
}
