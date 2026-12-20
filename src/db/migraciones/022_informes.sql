-- Informes: una consulta fija a un conector de solo lectura, con sus columnas. La define un Propietario.
CREATE TABLE informes (
  cuenta_id INTEGER NOT NULL DEFAULT 1,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  descripcion TEXT,
  conexion_id INTEGER NOT NULL,
  consulta TEXT NOT NULL,             -- con :opcion, que el gateway completa con un id de consulta_opciones
  consulta_opciones TEXT NOT NULL,    -- devuelve id y nombre
  columnas TEXT NOT NULL,             -- JSON: exactamente lo que sale en el archivo
  datos_personales TEXT,
  creado_por INTEGER,
  creado INTEGER NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1   -- no se edita: se quita y se crea otro
);
CREATE UNIQUE INDEX informes_nombre ON informes (nombre) WHERE activo = 1;

-- Permiso de una persona (no de su rol) para pedir un informe por su chat privado, sin aprobación cada vez.
CREATE TABLE permisos_informe (
  cuenta_id INTEGER NOT NULL DEFAULT 1,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  informe_id INTEGER NOT NULL,
  persona_id INTEGER NOT NULL,
  telefono TEXT NOT NULL,             -- si cambian el número o el rol, el permiso deja de valer
  rol_id INTEGER NOT NULL,
  tope_diario INTEGER NOT NULL,
  dado_por INTEGER NOT NULL,
  dado INTEGER NOT NULL,
  vence INTEGER,
  quitado INTEGER,
  quitado_por INTEGER
);
CREATE UNIQUE INDEX permisos_informe_vigente ON permisos_informe (informe_id, persona_id) WHERE quitado IS NULL;

-- Cada entrega, sin el contenido.
CREATE TABLE entregas_informe (
  cuenta_id INTEGER NOT NULL DEFAULT 1,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  permiso_id INTEGER NOT NULL,
  informe_id INTEGER NOT NULL,
  persona_id INTEGER NOT NULL,
  opcion_id TEXT NOT NULL,
  opcion TEXT,
  filas INTEGER,
  corrida_id INTEGER,
  archivo_id INTEGER,
  salida_id INTEGER,
  estado TEXT NOT NULL,               -- armando | en_cola | enviado | fallido
  error TEXT,
  creada INTEGER NOT NULL
);
