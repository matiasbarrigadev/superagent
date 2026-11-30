-- Compactación por tamaño: Claude Code compacta la conversación cerca de este tamaño de contexto (en tokens), sea
-- cual sea la ventana del modelo. Con modelos de 1 M de contexto, compactar por porcentaje dejaba crecer cada charla a
-- cientos de miles de tokens, y cada mensaje los releía. 0 = lo que decida Claude Code (y vale compactar_pct).
INSERT OR IGNORE INTO ajustes (clave, valor) VALUES ('compactar_tokens', '180000');
