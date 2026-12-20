import * as fs from 'fs';
import * as path from 'path';

export type TollPlazaSeedRow = {
  plazaId: number;
  name: string;
  section: string | null;
  lat: number;
  lng: number;
  tEjeLig: number | null;
  tAutobus2: number | null;
  tAutobus3: number | null;
  tAutobus4: number | null;
  tCamion2: number | null;
  tCamion3: number | null;
  tCamion4: number | null;
  tCamion5: number | null;
  tCamion6: number | null;
  tCamion7: number | null;
  tCamion8: number | null;
  tCamion9: number | null;
  tEjePes: number | null;
};

/** Rutas usadas por migraciones de catálogo (local, dist, Docker). */
export function tollPlazaSeedJsonCandidates(fromDirname: string): string[] {
  return [
    path.join(fromDirname, '..', 'tolls', 'data', 'toll-plazas.seed.json'),
    path.join(process.cwd(), 'dist', 'src', 'tolls', 'data', 'toll-plazas.seed.json'),
    path.join(process.cwd(), 'src', 'tolls', 'data', 'toll-plazas.seed.json'),
    path.join(process.cwd(), 'data', 'tolls', 'toll-plazas.seed.json'),
  ];
}

export function loadTollPlazaSeedRows(fromDirname: string): TollPlazaSeedRow[] {
  for (const filePath of tollPlazaSeedJsonCandidates(fromDirname)) {
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as TollPlazaSeedRow[];
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error(`Seed de casetas vacío: ${filePath}`);
    }
    return raw;
  }
  throw new Error(
    'No se encontró toll-plazas.seed.json (dist/src/tolls/data, src/tolls/data o data/tolls).',
  );
}