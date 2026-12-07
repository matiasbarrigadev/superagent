-- Espera de silencio corta (7 s) para todos: se responde rápido y, si entra algo mientras el agente procesa, el
-- chequeo antes de enviar se lo muestra. Solo cambia las instalaciones que seguían con los valores de fábrica.
UPDATE ajustes SET valor = '7' WHERE clave = 'espera_silencio_s' AND valor = '45';
UPDATE ajustes SET valor = '7' WHERE clave = 'espera_grupo_s' AND valor = '20';
INSERT OR IGNORE INTO ajustes (clave, valor) VALUES ('espera_silencio_s', '7');
