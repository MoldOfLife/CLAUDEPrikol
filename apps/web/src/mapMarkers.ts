/**
 * The team's own places with their names, on the map once it is close to their city. Positions are those of the address on Google Maps
 * (checked in December 2026). Text is shown as plain text (never as HTML).
 */
export interface MapMarker {
  /** the name on the map */
  title: string;
  /** shown on hover / tap */
  note?: string;
  lat: number;
  lon: number;
  icon: 'yard' | 'trailer';
  /** where the name goes from the point: neighbours take different sides, so they never cover each other */
  side: 'left' | 'right';
}

export const MAP_MARKERS: MapMarker[] = [
  { title: 'Yard', note: '3033 Losee Rd, North Las Vegas, NV 89030', lat: 36.2146628, lon: -115.1300702, icon: 'yard', side: 'left' },
  { title: 'Boxwheel', note: 'Boxwheel Trailer Leasing, 3568 Losee Rd, North Las Vegas, NV 89030', lat: 36.2257269, lon: -115.1209716, icon: 'trailer', side: 'right' },
];

/** The places appear from this zoom on: the city with its surroundings fills the screen. Farther out there is nothing. */
export const PLACES_FROM_ZOOM = 9;

/** Drops anything that is not a sane US-area marker (bad edits of the list must not break the map). */
export function validMarkers(list: MapMarker[]): MapMarker[] {
  return list.filter((m) => typeof m.title === 'string' && m.title.trim() && Number.isFinite(m.lat) && Number.isFinite(m.lon)
    && m.lat >= 15 && m.lat <= 72 && m.lon >= -180 && m.lon <= -60).slice(0, 200);
}
