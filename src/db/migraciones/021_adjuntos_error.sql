-- Por qué no se pudo bajar un adjunto (WAHA no lo descargó, era demasiado grande, se cortó…). El agente lo ve.
ALTER TABLE adjuntos ADD COLUMN error TEXT;
